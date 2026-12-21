import * as THREE from 'three';

// =========================================================================
// 1. СМЕТА ПО МАТЕРИАЛАМ И ОБЕЗЛИЧЕННОЙ ФУРНИТУРЕ (БЕЗ УКАЗАНИЯ ФИРМ)
// =========================================================================

const ROOM_OBJ_RE = /(?:^|[^а-яё])стен[аыуе](?![а-яё]*к)|сена|перегород|^пол$|пол\s|потолок|окно|окон|колонн|плинтус\s*помещ|пол\s*помещ|подокон/i;
const FURNITURE_PANEL_RE = /задн|боков|стенк|столешн|бортик|фартук|фасад|двер|полк|короб|царг|боковин|дно|крыш|цокол|нащельн|фальш|ящик/i;
const HOLE_NOISE_RE = /^(отверст|присадк|наколк|сверл|паз|пропил|\d+[.,]?\d*\s*[xх×]\s*\d+[.,]?\d*|\d{1,2}$|глух|сквоз|d\d+)/i;

function isRoomPanel(name, thick) {
  if (FURNITURE_PANEL_RE.test(name)) return false;
  if (ROOM_OBJ_RE.test(name)) return true;
  if (thick >= 60) return true;
  return false;
}

// Чистка названия листового материала от артикула после \r и лишних пробелов
function cleanMaterialTitle(raw) {
  let s = String(raw || '').split('\r')[0].trim();
  s = s.replace(/\s*\|\s*Размер\s*[\d\sхx×]+мм/gi, '').trim();
  s = s.replace(/\s+/g, ' ');
  return s || 'Без материала';
}

// Расчёт чистой площади панели в м² (по полигону контура или по dims)
function computePanelAreaM2(node) {
  const loops = node?.geom?.loops;
  if (Array.isArray(loops) && loops.length > 0) {
    let maxArea = 0;
    for (const lp of loops) {
      if (!Array.isArray(lp) || lp.length < 3) continue;
      let a = 0;
      for (let i = 0; i < lp.length; i++) {
        const [x1, y1] = lp[i];
        const [x2, y2] = lp[(i + 1) % lp.length];
        a += x1 * y2 - x2 * y1;
      }
      const absA = Math.abs(a) * 0.5;
      if (absA > maxArea) maxArea = absA;
    }
    if (maxArea > 10) return maxArea / 1e6;
  }
  const dims = node?.dims;
  if (Array.isArray(dims) && dims.length >= 2) {
    const sorted = [...dims].map(Number).filter((v) => v > 0).sort((a, b) => b - a);
    if (sorted.length >= 2) return (sorted[0] * sorted[1]) / 1e6;
  }
  return 0;
}

function getStandardSheetAreaM2(matName) {
  const lo = matName.toLowerCase();
  if (/фанер|фсф|фк/i.test(lo)) return 2.44 * 1.22; // 2440x1220
  if (/столешн/i.test(lo)) return 3.0 * 0.6;
  const m = matName.match(/(\d{4})\s*[xх×]\s*(\d{4})/);
  if (m) {
    const a = (Number(m[1]) * Number(m[2])) / 1e6;
    if (a > 1 && a < 12) return a;
  }
  return 2.8 * 2.07; // Стандарт Egger 2800x2070
}

// Извлечение стандартной глубины направляющих (250..650 мм)
function extractSlideDepth(text) {
  const s = String(text || '');
  // Приоритетные паттерны: L=500, НД=500, M500, C500, D500, K500, N500, 500мм, _500
  const patterns = [
    /(?:L|НД|NL|длина|глуб[а-я]*)\s*[=:\s]\s*(250|270|300|320|350|380|400|420|450|470|500|520|550|600|650)\b/i,
    /[A-ZА-ЯЁ](250|270|300|350|400|450|500|550|600|650)(?:\b|[^\d])/i,
    /(?:^|[^\d])(250|270|300|350|400|450|500|550|600|650)\s*(?:мм|mm|мп|\b)/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) return Number(m[1]);
  }
  return null;
}

// Классификация обезличенной фурнитуры (строго БЕЗ брендов!)
function classifySlide(combinedText) {
  const s = combinedText.toLowerCase();
  // Исключаем выдвижные штанги для одежды и их направляющие
  if (/штанга|вешал|брючниц|галстуч|chloe|medici|285\s*ш/i.test(s)) return null;
  let type = null;
  if (/метабокс|metabox/i.test(s)) {
    type = 'Метабокс';
  } else if (/тандембокс|tandembox|артбокс|artbox|антар|antaro|леграбокс|legrabox|иннотех|innotech|авантек|avantech|система\s*выдвиж|комплект\s*ящик|бокс.*ящик|ящик.*бокс|slimbox|swimbox|modern\s*box|axis\s*pro|vertex/i.test(s)) {
    type = 'Тандембокс';
  } else if (/скрыт|tandem(?!box)|мовенто|movento|квадро|quadro|актро|actro|скрытого/i.test(s)) {
    type = 'Скрытого монтажа';
  } else if (/шарик|телескоп|полн.*выдв/i.test(s)) {
    type = 'Шариковые';
  } else if (/ролик/i.test(s)) {
    type = 'Роликовые';
  } else if (/направляющ/i.test(s)) {
    type = 'Направляющие';
  }
  if (!type) return null;
  const depth = extractSlideDepth(combinedText);
  const label = depth
    ? `Направляющие: ${type}, глубина ${depth} мм`
    : `Направляющие: ${type}`;
  return { category: 'slides', key: `${type}_${depth || 0}`, label, unit: 'к-т' };
}

function classifyHinge(combinedText) {
  const s = combinedText.toLowerCase();
  if (!/петл|hinge/i.test(s)) return null;
  // Пропускаем чисто служебные детали, если попали сами по себе без блока
  if (/^(ответн|заглушк|винт|саморез|евровинт)/i.test(s.trim())) return null;

  let kind = 'накладная';
  if (/полунакл|п[./\-\s]?накл|half/i.test(s)) {
    kind = 'полунакладная';
  } else if (/внутр|вкладн|inset/i.test(s)) {
    kind = 'внутренняя';
  } else if (/углов|фальш|карусел|трансформ|165|170|135|45\s*°|30\s*°|-?\d{2,3}\s*град/i.test(s)) {
    const ang = s.match(/\b(30|45|90|135|155|165|170|175|180)\b/);
    kind = ang ? `угловая ${ang[1]}°` : 'угловая';
  } else if (/накл|прям|overlay|110|105|100/i.test(s)) {
    kind = 'накладная';
  }
  return { category: 'hinges', key: `hinge_${kind}`, label: `Петля ${kind}`, unit: 'шт' };
}

function classifyOtherHardware(name, parentName) {
  const raw = String(name || '').trim();
  const comb = `${raw} ${parentName || ''}`.trim();
  if (!raw || HOLE_NOISE_RE.test(raw)) return null;

  // Крепёж (в отдельный справочный раздел)
  if (/евровинт|конфирмат/i.test(raw)) {
    return { category: 'fasteners', key: 'confirmat', label: 'Евровинт (конфирмат)', unit: 'шт' };
  }
  if (/шкант/i.test(raw)) {
    return { category: 'fasteners', key: 'dowel', label: 'Шкант деревянный', unit: 'шт' };
  }
  if (/эксцентрик|минификс|стяжк|рафикс|vb\s*35/i.test(raw)) {
    return { category: 'fasteners', key: 'cam', label: 'Стяжка эксцентриковая', unit: 'шт' };
  }
  if (/саморез|шуруп|винт\b/i.test(raw)) {
    return { category: 'fasteners', key: 'screw', label: 'Саморез / винт', unit: 'шт' };
  }

  // Основная фурнитура (строго обезличенно, без брендов!)
  if (/опор|ножк/i.test(comb)) {
    const h = comb.match(/(?:h|н)\s*=\s*(\d{2,3})/i) || comb.match(/(\d{2,3})\s*мм/i);
    const lbl = h ? `Опора регулируемая h=${h[1]} мм` : 'Опора регулируемая';
    return { category: 'other', key: `leg_${h ? h[1] : 0}`, label: lbl, unit: 'шт' };
  }
  if (/ручк/i.test(raw) && !/фасад|двер|створк|шкаф|тумб|модул|секц|короб|ящик/i.test(raw)) {
    const len = raw.match(/(?:L|l)\s*=\s*(\d{2,4})/) || raw.match(/\b(96|128|160|192|224|256|320|416|480|600|800|1000)\b/);
    const lbl = len ? `Ручка мебельная L=${len[1]} мм` : 'Ручка мебельная';
    return { category: 'other', key: `handle_${len ? len[1] : 0}`, label: lbl, unit: 'шт' };
  }
  if (/полкодерж/i.test(comb)) {
    return { category: 'other', key: 'shelf_pin', label: 'Полкодержатель', unit: 'шт' };
  }
  if (/штанга/i.test(comb)) {
    if (/штангодерж|фланец/i.test(raw)) {
      return { category: 'other', key: 'rod_holder', label: 'Штангодержатель', unit: 'шт' };
    }
    if (/выдвиж/i.test(comb)) {
      const len = comb.match(/\b(250|285|300|350|400|450|500)\b/);
      return { category: 'other', key: `pull_rod_${len ? len[1] : 0}`, label: len ? `Штанга выдвижная ${len[1]} мм` : 'Штанга выдвижная', unit: 'шт' };
    }
    return { category: 'other', key: 'rod', label: 'Штанга для одежды', unit: 'шт' };
  }
  if (/крюч/i.test(comb)) {
    return { category: 'other', key: 'hook', label: 'Крючок мебельный', unit: 'шт' };
  }
  if (/газлифт|подъ[её]мн|авентос|aventos|лифт/i.test(comb)) {
    return { category: 'other', key: 'lift', label: 'Подъёмный механизм / газлифт', unit: 'шт' };
  }
  if (/сушк|посудосуш/i.test(comb)) {
    return { category: 'other', key: 'dish_rack', label: 'Посудосушитель', unit: 'шт' };
  }
  if (/бутылочн|карго|выкатн.*корзин|корзин.*бель/i.test(comb)) {
    return { category: 'other', key: 'basket', label: 'Выкатная корзина / бутылочница', unit: 'шт' };
  }
  if (/навес.*шкаф|регулируем.*навес|шина\s*монтаж/i.test(comb)) {
    return { category: 'other', key: 'hanger', label: 'Навес шкафа', unit: 'шт' };
  }
  if (/заглушк.*кабел|кабель-канал/i.test(comb)) {
    return { category: 'other', key: 'cable_cap', label: 'Заглушка кабель-канал', unit: 'шт' };
  }
  if (/кронштейн/i.test(comb)) {
    return { category: 'other', key: 'bracket', label: 'Кронштейн', unit: 'шт' };
  }
  if (/цокол.*клипс|клипс.*цокол/i.test(comb)) {
    return { category: 'other', key: 'plinth_clip', label: 'Клипса цокольная', unit: 'шт' };
  }
  return null;
}

/**
 * Собирает полную смету из sceneData:
 * - листовые материалы (площадь м², кол-во деталей, ~листов)
 * - кромка (если есть в данных)
 * - обезличенная фурнитура (Направляющие с типом и глубиной, Петли с типом, Прочее, Крепёж)
 */
export function buildProjectEstimate(sceneData) {
  const matLookup = new Map();
  for (const m of (sceneData.materials || [])) {
    matLookup.set(m.id, m);
  }

  const sheetMaterials = new Map(); // cleanName -> { name, thickness, count, areaM2, sheetAreaM2 }
  const edgeTotals = new Map();     // edgeLabel -> meters
  const slidesMap = new Map();
  const hingesMap = new Map();
  const otherMap = new Map();
  const fastenersMap = new Map();

  function addCount(map, item, qty = 1) {
    if (!item) return;
    const prev = map.get(item.key);
    if (prev) prev.qty += qty;
    else map.set(item.key, { ...item, qty });
  }

  // Рекурсивный обход дерева: с флагами inSlide / inHinge, чтобы не дублировать фурнитуру внутри сборочного блока,
  // но при этом не пропускать панели (дно, ЗС, фасады) и ручки внутри блоков ящиков!
  function walk(nodes, ancestorNames = [], flags = {}) {
    for (const n of (nodes || [])) {
      const name = String(n.name || '').trim();
      const parentName = ancestorNames[ancestorNames.length - 1] || '';
      const chain = ancestorNames.length ? `${name} ${parentName}` : name;

      // 1. Панели (Type 4002) -> Листовые материалы + кромка
      if (n.type === 4002) {
        if (flags.inLeg || flags.inHandle || flags.inHinge) continue;
        const thick = Number(n.geom?.thickness || (Array.isArray(n.dims) ? Math.min(...n.dims) : 0)) || 0;
        if (flags.inSlide && thick <= 6) continue;
        if (!isRoomPanel(name, thick)) {
          const matId = n.geom?.material || n.matId;
          const mObj = matLookup.get(matId);
          const rawName = mObj?.name || matId || 'Без материала';
          const clean = cleanMaterialTitle(rawName);
          const thickRound = thick > 0 ? Math.round(thick) : 0;
          const key = `${clean}__${thickRound}`;
          const area = computePanelAreaM2(n);
          const entry = sheetMaterials.get(key) || {
            name: clean,
            thickness: thickRound,
            count: 0,
            areaM2: 0,
            sheetAreaM2: getStandardSheetAreaM2(clean),
          };
          entry.count += 1;
          entry.areaM2 += area;
          sheetMaterials.set(key, entry);

          // Кромка (если выгружена)
          if (Array.isArray(n.edges)) {
            for (const ed of n.edges) {
              if (!ed) continue;
              const lenMm = Number(ed.length || ed.len || 0);
              const eName = cleanMaterialTitle(ed.name || (ed.thickness ? `Кромка ${ed.thickness} мм` : 'Кромка'));
              if (lenMm > 0) {
                edgeTotals.set(eName, (edgeTotals.get(eName) || 0) + lenMm / 1000);
              }
            }
          }
        }
        continue;
      }

      // 2. Сборочные блоки / группы (Type 1005 / 1006 / 1001)
      const isGroup = Array.isArray(n.children) && n.children.length > 0;
      if (isGroup) {
        let nextFlags = flags;
        const kidsNames = n.children.map((c) => String(c.name || '')).join(' ');

        // Одиночный блок петли (содержит чашку/плечо/ответную планку)
        const isSingleHingeBlock =
          !flags.inHinge &&
          /петл/i.test(name) &&
          !/сим|групп|набор|комплект/i.test(name) &&
          /чашк|плеч|ответн|поворот|35x12/i.test(kidsNames);
        if (isSingleHingeBlock) {
          addCount(hingesMap, classifyHinge(chain), 1);
          nextFlags = { ...nextFlags, inHinge: true };
        }

        // Одиночный блок комплекта направляющих / ящика (TANDEMBOX_antaro_M500, M’Artbox 13M Soft Комплект ящика, Скрытые 450 и т.д.)
        const SLIDE_UNIT_RE = /(?:tandembox|тандембокс|metabox|метабокс|артбокс|artbox|антар|antaro|legrabox|леграбокс|movento|мовенто|quadro|квадро|комплект\s*ящик|скрыт.*направ|направ.*скрыт|шарик.*направ|направ.*шарик)/i;
        const SLIDE_SUBPART_RE = /релинг|держател|креплени|заглушк|царга\s*(лев|прав)/i;
        const isExactDrawerKit = /комплект\s*ящик|(?:tandembox|тандембокс|metabox|метабокс|артбокс|artbox|legrabox|леграбокс).*(?:500|450|400|350|300|550|600|270)/i.test(name);
        const hasChildSlideBlock = !isExactDrawerKit && n.children.some((c) =>
          Array.isArray(c.children) &&
          c.children.length > 0 &&
          SLIDE_UNIT_RE.test(String(c.name || ''))
        );
        const looksLikeDrawerHardwareUnit =
          !flags.inSlide &&
          !hasChildSlideBlock &&
          SLIDE_UNIT_RE.test(name) &&
          !SLIDE_SUBPART_RE.test(name);

        if (looksLikeDrawerHardwareUnit) {
          const slide = classifySlide(`${name} ${kidsNames} ${parentName}`);
          if (slide) {
            addCount(slidesMap, slide, 1);
            nextFlags = { ...nextFlags, inSlide: true };
          }
        }

        // Блок одной ручки или опоры (только если само имя узла — ручка/опора, НЕ фасад/дверь!)
        const hasSubPanel = n.children.some((c) => c.type === 4002);
        if (!hasSubPanel && !flags.inHandle && /ручк/i.test(name) && !/фасад|двер|створк|шкаф|тумб|модул|ручки\s|комплект/i.test(name)) {
          const hItem = classifyOtherHardware(name, '');
          if (hItem) {
            addCount(otherMap, hItem, 1);
            nextFlags = { ...nextFlags, inHandle: true };
          }
        }
        if (!hasSubPanel && !flags.inLeg && /(?:опор|ножк)/i.test(name) && !/опоры|подиум|ножки/i.test(name)) {
          const legItem = classifyOtherHardware(name, parentName);
          if (legItem) {
            addCount(otherMap, legItem, 1);
            nextFlags = { ...nextFlags, inLeg: true };
          }
        }

        walk(n.children, [...ancestorNames, name], nextFlags);
        continue;
      }

      // 3. Листовой элемент фурнитуры (Type 3001 — крепёж/фурнитура из базы БАЗИС)
      if (n.type === 3001) {
        if (HOLE_NOISE_RE.test(name)) continue;

        // Петля (одиночный Type 3001, как 'Петли блюм 110 с ответной под евро' в родителе 'Петли накл симм 120')
        if (!flags.inHinge) {
          const h = classifyHinge(chain);
          if (h) {
            // Пропускаем только составные части разобранной петли (если блок не был пойман выше)
            if (/,\s*(плеч|ответн|поворот)|^(ответная\s*планк|плечо\s*петл|поворот)/i.test(name)) continue;
            addCount(hingesMap, h, 1);
            continue;
          }
        }

        // Направляющая (одиночный Type 3001)
        if (!flags.inSlide) {
          const sl = classifySlide(chain);
          if (sl) {
            const isSingleSide = /\b(лев|прав|left|right|lh|rh)\b/i.test(name);
            addCount(slidesMap, sl, isSingleSide ? 0.5 : 1);
            continue;
          }
        }

        // Прочая фурнитура и крепёж
        const oth = classifyOtherHardware(name, parentName);
        if (oth) {
          if (oth.category === 'fasteners') addCount(fastenersMap, oth, 1);
          else if ((oth.key.startsWith('handle_') && flags.inHandle) || (oth.key.startsWith('leg_') && flags.inLeg)) continue;
          else addCount(otherMap, oth, 1);
        }
      }
    }
  }

  walk(sceneData.nodes || [], []);

  // Округляем половинки комплектов направляющих вверх
  const slides = [...slidesMap.values()]
    .map((x) => ({ ...x, qty: Math.max(1, Math.round(x.qty)) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ru'));

  const hinges = [...hingesMap.values()].sort((a, b) => b.qty - a.qty);
  const other = [...otherMap.values()].sort((a, b) => b.qty - a.qty);
  const fasteners = [...fastenersMap.values()].sort((a, b) => b.qty - a.qty);
  const materials = [...sheetMaterials.values()].sort((a, b) => b.areaM2 - a.areaM2);
  const edges = [...edgeTotals.entries()].map(([name, meters]) => ({ name, meters })).sort((a, b) => b.meters - a.meters);

  return { materials, edges, slides, hinges, other, fasteners };
}

export function renderEstimatePanel(container, sceneData, { showBanner }) {
  if (!container) return;
  const est = buildProjectEstimate(sceneData);
  const totalArea = est.materials.reduce((s, m) => s + m.areaM2, 0);
  const totalParts = est.materials.reduce((s, m) => s + m.count, 0);

  const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const fmtM2 = (v) => v.toFixed(2).replace('.', ',');

  let html = `
    <div class="est-summary-bar">
      <div><strong>${totalParts}</strong> дет. • <strong>${fmtM2(totalArea)} м²</strong></div>
      <div style="display:flex;gap:5px">
        <button id="est-copy-btn" class="mini-btn" type="button" title="Скопировать смету текстом для WhatsApp/Telegram">📋 Копировать</button>
        <button id="est-csv-btn" class="mini-btn primary" type="button" title="Скачать таблицу Excel (.csv)">📥 Excel</button>
      </div>
    </div>
  `;

  // 1. Листовые материалы
  html += `<div class="est-section-title">Листовые материалы</div>`;
  if (est.materials.length === 0) {
    html += `<div class="est-empty">Листовых деталей не найдено</div>`;
  } else {
    html += `<div class="est-list">`;
    for (const m of est.materials) {
      const estSheets = Math.max(1, Math.ceil((m.areaM2 * 1.15) / m.sheetAreaM2));
      html += `
        <div class="est-row">
          <div class="est-row-main">
            <div class="est-row-name">${esc(m.name)}</div>
            <div class="est-row-sub">${m.thickness ? `Толщина ${m.thickness} мм • ` : ''}${m.count} дет. • ориентир ~${estSheets} л.</div>
          </div>
          <div class="est-row-qty">${fmtM2(m.areaM2)} м²</div>
        </div>`;
    }
    html += `</div>`;
  }

  // 2. Кромка (если есть в модели)
  if (est.edges.length > 0) {
    html += `<div class="est-section-title">Кромка</div><div class="est-list">`;
    for (const e of est.edges) {
      html += `
        <div class="est-row">
          <div class="est-row-main"><div class="est-row-name">${esc(e.name)}</div></div>
          <div class="est-row-qty">${e.meters.toFixed(1).replace('.', ',')} м.п.</div>
        </div>`;
    }
    html += `</div>`;
  }

  // 3. Фурнитура (без указания фирм!)
  const hasMainFurn = est.slides.length + est.hinges.length + est.other.length > 0;
  html += `<div class="est-section-title">Фурнитура <span class="est-pill-muted">без брендов</span></div>`;
  if (!hasMainFurn) {
    html += `<div class="est-empty">Фурнитура в модели не обнаружена</div>`;
  } else {
    html += `<div class="est-list">`;
    for (const item of [...est.slides, ...est.hinges, ...est.other]) {
      html += `
        <div class="est-row">
          <div class="est-row-main"><div class="est-row-name">${esc(item.label)}</div></div>
          <div class="est-row-qty">${item.qty} ${item.unit}</div>
        </div>`;
    }
    html += `</div>`;
  }

  // 4. Крепёж (свёрнут по умолчанию)
  if (est.fasteners.length > 0) {
    html += `
      <details class="est-details">
        <summary>Крепёж (справочно: ${est.fasteners.reduce((s, f) => s + f.qty, 0)} шт)</summary>
        <div class="est-list" style="margin-top:6px">
          ${est.fasteners.map((f) => `
            <div class="est-row">
              <div class="est-row-main"><div class="est-row-name">${esc(f.label)}</div></div>
              <div class="est-row-qty">${f.qty} ${f.unit}</div>
            </div>`).join('')}
        </div>
      </details>`;
  }

  html += `<div class="est-footnote">* Расчёт листов ориентировочный (+15% на раскрой). Названия фирм-производителей фурнитуры скрыты автоматически.</div>`;
  container.innerHTML = html;

  function buildPlainText() {
    const title = sceneData?.meta?.title || 'Проект';
    const lines = [`СМЕТА МАТЕРИАЛОВ: ${title}`, ''];
    lines.push('ЛИСТОВЫЕ МАТЕРИАЛЫ:');
    for (const m of est.materials) {
      const estSheets = Math.max(1, Math.ceil((m.areaM2 * 1.15) / m.sheetAreaM2));
      lines.push(`- ${m.name}: ${fmtM2(m.areaM2)} м² (${m.count} дет., ~${estSheets} л.)`);
    }
    if (est.edges.length) {
      lines.push('', 'КРОМКА:');
      for (const e of est.edges) lines.push(`- ${e.name}: ${e.meters.toFixed(1).replace('.', ',')} м.п.`);
    }
    lines.push('', 'ФУРНИТУРА:');
    for (const it of [...est.slides, ...est.hinges, ...est.other]) {
      lines.push(`- ${it.label}: ${it.qty} ${it.unit}`);
    }
    return lines.join('\n');
  }

  function downloadCsv() {
    const rows = [['Раздел', 'Наименование', 'Количество', 'Ед. изм.', 'Примечание']];
    for (const m of est.materials) {
      const estSheets = Math.max(1, Math.ceil((m.areaM2 * 1.15) / m.sheetAreaM2));
      rows.push(['Материал', m.name, m.areaM2.toFixed(2).replace('.', ','), 'м²', `${m.count} дет., ~${estSheets} л.`]);
    }
    for (const e of est.edges) {
      rows.push(['Кромка', e.name, e.meters.toFixed(1).replace('.', ','), 'м.п.', '']);
    }
    for (const it of [...est.slides, ...est.hinges, ...est.other]) {
      rows.push(['Фурнитура', it.label, String(it.qty), it.unit, '']);
    }
    for (const f of est.fasteners) {
      rows.push(['Крепёж', f.label, String(f.qty), f.unit, '']);
    }
    const csv = '\uFEFF' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${(sceneData?.meta?.title || 'smeta').replace(/[\\/:*?"<>|]+/g, '_')}_smeta.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  container.querySelector('#est-copy-btn')?.addEventListener('click', async () => {
    const txt = buildPlainText();
    try {
      await navigator.clipboard.writeText(txt);
      showBanner('Смета скопирована в буфер обмена!', 2000);
    } catch {
      prompt('Скопируйте смету:', txt);
    }
  });
  container.querySelector('#est-csv-btn')?.addEventListener('click', () => {
    downloadCsv();
    showBanner('Файл сметы Excel (.csv) скачан', 2000);
  });
}

// =========================================================================
// 2. ОТДЕЛЬНЫЙ РЕЖИМ ДЛЯ КЛИЕНТА (?mode=client) + СМЕНА ЦВЕТА КОРПУСА/ФАСАДОВ
// =========================================================================

const CLIENT_SOLID_PRESETS = [
  { code: 'W1100', name: 'Белый Альпийский', hex: '#fefffa' },
  { code: 'W1000', name: 'Белый премиум', hex: '#fcfdf5' },
  { code: 'U156',  name: 'Бежевый песок', hex: '#e8d6c2' },
  { code: 'U702',  name: 'Кашемир серый', hex: '#dbcac0' },
  { code: 'U201',  name: 'Серая галька', hex: '#b8aea2' },
  { code: 'U708',  name: 'Светло-серый', hex: '#d3d0c9' },
  { code: 'U727',  name: 'Серый камень', hex: '#a99989' },
  { code: 'U732',  name: 'Серый пыльный', hex: '#848484' },
  { code: 'U963',  name: 'Диамант серый', hex: '#4a4a4a' },
  { code: 'U961',  name: 'Чёрный графит', hex: '#3f3b38' },
  { code: 'U999',  name: 'Чёрный матовый', hex: '#1c1d20' },
  { code: 'U608',  name: 'Фисташковый', hex: '#cbd1c3' },
  { code: 'U606',  name: 'Зелёный лес', hex: '#153e2c' },
  { code: 'U507',  name: 'Дымчато-голубой', hex: '#647a91' },
  { code: 'U599',  name: 'Синий индиго', hex: '#282f39' },
  { code: 'U399',  name: 'Красный гранат', hex: '#5f1e24' },
];

const CLIENT_TEXTURE_CODES = [
  'H1180', 'H1176', 'H1181', 'H1145', 'H3303', 'H3331',
  'H1714', 'H3700', 'H1250', 'H3430', 'F186', 'F187', 'F204', 'F206',
];

const COUNTERTOP_RE = /столешн|бортик|фартук|скинал/i;

export function createClientShowroomController({
  allNodeRecords,
  isFacadeNode,
  isWallNode,
  renderer,
  textureLoader,
  decorCatalog,
  basePath,
  viewerMode,
  refreshMaterialModes,
  getShowTextures,
  showBanner,
  onPanelToggle,
}) {
  const isClientMode = new URLSearchParams(location.search).get('mode') === 'client';
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 4);

  // Классифицируем все мебельные меши по понятным клиенту зонам: Фасады / Корпус / Столешница
  const zones = {
    facades: { id: 'facades', label: 'Фасады', meshes: [], clonedMat: null, activeLabel: 'Как в проекте' },
    corpus: { id: 'corpus', label: 'Корпус', meshes: [], clonedMat: null, activeLabel: 'Как в проекте' },
    countertop: { id: 'countertop', label: 'Столешница', meshes: [], clonedMat: null, activeLabel: 'Как в проекте' },
  };
  const originalMatByMesh = new Map();

  function classifyMeshes() {
    for (const rec of allNodeRecords) {
      if (!rec.meshes || !rec.meshes.length) continue;
      if (rec.isHardware || isWallNode(rec)) continue;
      const nm = String(rec.name || '');
      const dims = Array.isArray(rec.dims) ? rec.dims.map(Number).filter((v) => v > 0) : [];
      const thick = dims.length ? Math.min(...dims) : 0;
      // Стены, ниши, пол, потолок (в т.ч. названные «Фронтальная» / «Вертикальная» толщиной >= 60 мм) НЕ трогаем!
      if (isRoomPanel(nm, thick)) continue;
      if (thick >= 60 && !COUNTERTOP_RE.test(nm)) continue;
      // Исключаем окна, розетки и явный декор/металл ручек
      if (/окно|окон|розетк|выключат|ручк|петл|опор|ножк|штанга|крюч|светильн|техник|мойк|смесит/i.test(nm)) continue;

      let targetZone = null;
      if (COUNTERTOP_RE.test(nm)) {
        targetZone = zones.countertop;
      } else if (isFacadeNode(rec)) {
        targetZone = zones.facades;
      } else if (rec.type === 4002 || rec.isPanel) {
        targetZone = zones.corpus;
      } else {
        // Обычные 3D-элементы корпуса (не фурнитура и не стены)
        const matName = String(rec.materialName || '');
        if (/лдсп|мдф|шпон|фанер|дерев|эмал|пластик|бел|сер|черн|чёрн|дуб|орех/i.test(matName)) {
          targetZone = zones.corpus;
        }
      }

      if (!targetZone) continue;
      for (const mesh of rec.meshes) {
        if (!mesh.material || originalMatByMesh.has(mesh)) continue;
        // Стекло и зеркала в витринных фасадах оставляем нетронутыми при смене цвета фасадов
        const mName = String(mesh.material.userData?.name || '');
        if (mesh.material.transparent || /стекл|зеркал|glass|mirror|рассеив/i.test(mName)) continue;
        originalMatByMesh.set(mesh, mesh.material);
        targetZone.meshes.push(mesh);
      }
    }
  }

  classifyMeshes();

  function ensureZoneMaterial(zone) {
    if (zone.clonedMat) return zone.clonedMat;
    const sample = zone.meshes[0];
    const baseMat = sample ? originalMatByMesh.get(sample) : null;
    // Создаём новый MeshStandardMaterial напрямую (без baseMat.clone(), т.к. Three.js делает JSON.stringify(userData) с цикличными ссылками на meshes!)
    const cloned = new THREE.MeshStandardMaterial({
      color: baseMat && baseMat.color ? baseMat.color.clone() : new THREE.Color(0xd9dce2),
      roughness: baseMat?.roughness ?? 0.65,
      metalness: baseMat?.metalness ?? 0.04,
      side: baseMat?.side ?? THREE.DoubleSide,
      clippingPlanes: baseMat?.clippingPlanes || [],
      transparent: Boolean(baseMat?.transparent),
      opacity: baseMat?.opacity ?? 1,
    });
    cloned.userData = {
      id: `__client_${zone.id}`,
      name: zone.label,
      meshes: zone.meshes,
      baseColorObj: cloned.color.clone(),
      baseColorHex: '#' + cloned.color.getHexString(),
      loadedTex: baseMat?.userData?.loadedTex || null,
    };
    zone.clonedMat = cloned;
    for (const m of zone.meshes) m.material = cloned;
    return cloned;
  }

  function resolveEggerUrl(relPath) {
    if (!relPath) return '';
    return viewerMode === 'static' ? `${basePath}${relPath}` : `/${relPath}`;
  }

  function applyColorToZone(zone, hex, labelText) {
    if (!zone.meshes.length) return;
    const mat = ensureZoneMaterial(zone);
    const col = new THREE.Color(hex);
    mat.userData.baseColorObj = col.clone();
    mat.userData.baseColorHex = '#' + col.getHexString();
    mat.userData.loadedTex = null;
    mat.map = null;
    mat.color.copy(col);
    mat.roughness = 0.62;
    mat.needsUpdate = true;
    zone.activeLabel = labelText || hex;
    refreshMaterialModes();
    showBanner(`${zone.label}: ${zone.activeLabel}`, 1800);
    updateZoneBadges();
  }

  function applyTextureToZone(zone, texUrl, fallbackHex, labelText) {
    if (!zone.meshes.length) return;
    const mat = ensureZoneMaterial(zone);
    const col = new THREE.Color(fallbackHex || '#c8b8a4');
    mat.userData.baseColorObj = col.clone();
    mat.userData.baseColorHex = '#' + col.getHexString();
    const tex = textureLoader.load(texUrl);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    mat.userData.loadedTex = tex;
    const showTex = getShowTextures ? getShowTextures() : true;
    mat.map = showTex ? tex : null;
    mat.color.copy(showTex ? new THREE.Color('#ffffff') : col);
    mat.roughness = 0.66;
    mat.needsUpdate = true;
    zone.activeLabel = labelText || 'Текстура';
    refreshMaterialModes();
    showBanner(`${zone.label}: ${zone.activeLabel}`, 1800);
    updateZoneBadges();
  }

  function resetAllZones() {
    for (const z of Object.values(zones)) {
      for (const m of z.meshes) {
        const orig = originalMatByMesh.get(m);
        if (orig) m.material = orig;
      }
      z.clonedMat = null;
      z.activeLabel = 'Как в проекте';
    }
    refreshMaterialModes();
    updateZoneBadges();
    showBanner('Цвета возвращены к исходному проекту', 2000);
  }

  // ===== ПОСТРОЕНИЕ UI ПАНЕЛИ «🎨 ЦВЕТА КОРПУСА И ФАСАДОВ» =====
  const panelEl = document.getElementById('client-colors-panel');
  const btnColorsTop = document.getElementById('btn-client-colors');
  const btnColorsDock = document.getElementById('btn-dock-colors');
  let activeZoneId = zones.facades.meshes.length ? 'facades' : (zones.corpus.meshes.length ? 'corpus' : 'countertop');

  function updateZoneBadges() {
    if (!panelEl) return;
    panelEl.querySelectorAll('.cz-tab').forEach((b) => {
      const zid = b.dataset.zone;
      b.classList.toggle('active', zid === activeZoneId);
      const sub = b.querySelector('.cz-tab-sub');
      if (sub && zones[zid]) sub.textContent = zones[zid].activeLabel;
    });
  }

  function renderClientColorsUI() {
    if (!panelEl) return;
    const availableZones = [zones.facades, zones.corpus, zones.countertop].filter((z) => z.meshes.length > 0);
    if (!availableZones.length) return;
    if (!zones[activeZoneId] || !zones[activeZoneId].meshes.length) {
      activeZoneId = availableZones[0].id;
    }

    const tabsHtml = availableZones.map((z) => `
      <button type="button" class="cz-tab ${z.id === activeZoneId ? 'active' : ''}" data-zone="${z.id}">
        <span class="cz-tab-name">${z.label}</span>
        <span class="cz-tab-sub">${z.activeLabel}</span>
      </button>`).join('');

    const solidHtml = CLIENT_SOLID_PRESETS.map((p) => `
      <button type="button" class="cz-swatch" data-hex="${p.hex}" data-label="${p.name} (${p.code})" title="${p.name} ${p.code}">
        <span class="cz-dot" style="background:${p.hex}"></span>
        <span class="cz-cap">${p.name}</span>
      </button>`).join('');

    const eggerTexMap = decorCatalog?.eggerTextures || {};
    const eggerColors = decorCatalog?.colors || {};
    const eggerLabels = decorCatalog?.labels || {};

    const texHtml = CLIENT_TEXTURE_CODES
      .filter((code) => eggerTexMap[code])
      .map((code) => {
        const url = resolveEggerUrl(eggerTexMap[code]);
        const fullLbl = eggerLabels[code] || code;
        const shortLbl = fullLbl.replace(/\s+[HF]\d{3,4}.*$/, '').trim() || code;
        return `
          <button type="button" class="cz-tex-card" data-tex="${url}" data-hex="${eggerColors[code] || '#bfa486'}" data-label="${fullLbl}" title="${fullLbl}">
            <span class="cz-tex-img" style="background-image:url('${url}')"></span>
            <span class="cz-cap">${shortLbl}</span>
          </button>`;
      }).join('');

    const bodyEl = panelEl.querySelector('#client-colors-body');
    if (!bodyEl) return;
    bodyEl.innerHTML = `
      <div class="cz-tabs">${tabsHtml}</div>
      <div class="cz-search-row">
        <input id="cz-search" class="panel-search" type="search" placeholder="Поиск по Egger и RAL (напр. дуб, мрамор, U702, RAL 7016)…" style="flex:1" />
        <input id="cz-custom-color" type="color" class="mp-color" value="#cccccc" title="Выбрать любой свой цвет" />
      </div>
      <div id="cz-search-results" class="cz-grid-tex hidden"></div>

      <div class="cz-group-title">Однотонные цвета и эмали</div>
      <div class="cz-grid-solid">${solidHtml}</div>

      ${texHtml ? `<div class="cz-group-title">Дерево и камень (текстуры Egger)</div><div class="cz-grid-tex">${texHtml}</div>` : ''}

      <div class="cz-footer">
        <button id="cz-reset-btn" type="button" class="mini-btn" style="flex:1">↺ Сбросить к проекту</button>
        <button id="cz-shot-btn" type="button" class="mini-btn primary" style="flex:1">📷 Сохранить фото</button>
      </div>
    `;

    bodyEl.querySelectorAll('.cz-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeZoneId = btn.dataset.zone;
        updateZoneBadges();
      });
    });

    bodyEl.querySelectorAll('.cz-swatch').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyColorToZone(zones[activeZoneId], btn.dataset.hex, btn.dataset.label);
      });
    });

    bodyEl.querySelectorAll('.cz-tex-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        applyTextureToZone(zones[activeZoneId], btn.dataset.tex, btn.dataset.hex, btn.dataset.label);
      });
    });

    const customInp = bodyEl.querySelector('#cz-custom-color');
    customInp?.addEventListener('input', () => {
      applyColorToZone(zones[activeZoneId], customInp.value, `Свой цвет ${customInp.value.toUpperCase()}`);
    });

    bodyEl.querySelector('#cz-reset-btn')?.addEventListener('click', resetAllZones);
    bodyEl.querySelector('#cz-shot-btn')?.addEventListener('click', () => {
      document.getElementById('btn-shot-png')?.click();
    });

    // Поиск по всему каталогу (257 Egger + 214 RAL = 471 декор)
    const searchInp = bodyEl.querySelector('#cz-search');
    const resBox = bodyEl.querySelector('#cz-search-results');
    const allCatalogItems = [];
    for (const [code, hex] of Object.entries(eggerColors)) {
      const label = eggerLabels[code] || code;
      const texRel = eggerTexMap[code] || '';
      allCatalogItems.push({
        code,
        hex,
        label,
        texUrl: texRel ? resolveEggerUrl(texRel) : '',
        hay: `${code} ${label}`.toLowerCase(),
      });
    }

    searchInp?.addEventListener('input', () => {
      const q = searchInp.value.trim().toLowerCase();
      if (!q) {
        resBox.classList.add('hidden');
        resBox.innerHTML = '';
        return;
      }
      const hits = allCatalogItems.filter((it) => it.hay.includes(q)).slice(0, 24);
      resBox.classList.remove('hidden');
      if (!hits.length) {
        resBox.innerHTML = '<div style="grid-column:1/-1;font-size:12px;color:#64748b;padding:6px">Ничего не найдено</div>';
        return;
      }
      resBox.innerHTML = '';
      for (const it of hits) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cz-tex-card';
        b.title = it.label;
        const previewStyle = it.texUrl
          ? `background-image:url('${it.texUrl}')`
          : `background:${it.hex}`;
        b.innerHTML = `<span class="cz-tex-img" style="${previewStyle}"></span><span class="cz-cap">${it.label.slice(0, 24)}</span>`;
        b.addEventListener('click', () => {
          if (it.texUrl) applyTextureToZone(zones[activeZoneId], it.texUrl, it.hex, it.label);
          else applyColorToZone(zones[activeZoneId], it.hex, it.label);
        });
        resBox.append(b);
      }
    });
  }

  function setColorsPanelOpen(open) {
    if (!panelEl) return;
    panelEl.classList.toggle('hidden', !open);
    btnColorsTop?.classList.toggle('active', open);
    btnColorsDock?.classList.toggle('active', open);
    if (onPanelToggle) onPanelToggle(open);
  }

  function toggleColorsPanel() {
    if (!panelEl) return;
    setColorsPanelOpen(panelEl.classList.contains('hidden'));
  }

  btnColorsTop?.addEventListener('click', toggleColorsPanel);
  btnColorsDock?.addEventListener('click', toggleColorsPanel);
  document.getElementById('btn-close-client-colors')?.addEventListener('click', () => setColorsPanelOpen(false));

  renderClientColorsUI();

  // Активация «Режима для клиента» (?mode=client)
  if (isClientMode) {
    document.body.classList.add('client-mode');
    if (btnColorsTop) btnColorsTop.style.display = 'inline-flex';
    if (btnColorsDock) btnColorsDock.style.display = 'inline-flex';
  }

  return {
    isClientMode,
    openColorsPanel: () => setColorsPanelOpen(true),
    closeColorsPanel: () => setColorsPanelOpen(false),
    isColorsOpen: () => Boolean(panelEl && !panelEl.classList.contains('hidden')),
    resetAllZones,
  };
}

// =========================================================================
// 3. ЧЕРТЕЖИ ПРОЕКТА (PDF / ФОТО / DXF — ПРОСМОТР, ЗАГРУЗКА И УДАЛЕНИЕ В 3D) И КНОПКА «🏭 ЦЕХ»
// =========================================================================

const STAFF_SESSION_KEY = 'mebel3d_staff_session_v2';
const GH_API = 'https://api.github.com';

function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}
function strToB64(str) {
  return bytesToB64(new TextEncoder().encode(str));
}
function b64ToStr(b64) {
  const bin = atob(String(b64 || '').replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

function getOwnStaffSession(sceneMeta) {
  try {
    const raw = localStorage.getItem(STAFF_SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s || !s.token) return null;
    const mAuthor = String(sceneMeta?.author || '').trim().toLowerCase();
    const mLogin = String(sceneMeta?.authorLogin || '').trim().toLowerCase();
    const sName = String(s.name || '').trim().toLowerCase();
    const sLogin = String(s.login || '').trim().toLowerCase();
    const isOwner = (mLogin && sLogin && mLogin === sLogin) || (mAuthor && sName && mAuthor === sName);
    return isOwner ? s : null;
  } catch {
    return null;
  }
}

export async function initWorkshopExtrasController({ slug, viewerMode, basePath, config, sceneMeta, showBanner, isClientMode }) {
  if (isClientMode) return;
  const btnDocs = document.getElementById('btn-docs');
  const docsBadge = document.getElementById('docs-badge');
  const btnCeh = document.getElementById('btn-open-ceh');
  const modal = document.getElementById('docs-modal');
  const listEl = document.getElementById('docs-list');
  const previewEl = document.getElementById('docs-preview');
  const openTabEl = document.getElementById('docs-open-tab');
  const dlLinkEl = document.getElementById('docs-download-link');
  const subEl = document.getElementById('docs-modal-sub');
  const uploadBtn = document.getElementById('docs-upload-btn');
  const uploadInput = document.getElementById('docs-upload-input');

  const staffSession = viewerMode === 'static' ? getOwnStaffSession(sceneMeta) : null;
  const ghMeta = config?.github || {};
  const canManageDocs = viewerMode === 'local' || Boolean(staffSession && ghMeta.owner && ghMeta.repo);

  async function ghReq(method, endpoint, body) {
    const headers = {
      Authorization: `Bearer ${staffSession.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    const opts = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(`${GH_API}${endpoint}`, opts);
    const txt = await r.text();
    let d = null;
    try { d = txt ? JSON.parse(txt) : null; } catch { d = { message: txt }; }
    return { ok: r.ok, status: r.status, data: d };
  }

  async function ghGetFile(repoPath) {
    const enc = repoPath.split('/').map(encodeURIComponent).join('/');
    const branch = ghMeta.branch || 'main';
    const r = await ghReq('GET', `/repos/${encodeURIComponent(ghMeta.owner)}/${encodeURIComponent(ghMeta.repo)}/contents/${enc}?ref=${encodeURIComponent(branch)}&_=${Date.now()}`);
    return r.ok ? r.data : null;
  }

  async function ghPutFile(repoPath, b64Content, msg, sha) {
    const enc = repoPath.split('/').map(encodeURIComponent).join('/');
    const branch = ghMeta.branch || 'main';
    let useSha = sha;
    if (!useSha) {
      const ex = await ghGetFile(repoPath);
      if (ex?.sha) useSha = ex.sha;
    }
    const payload = { message: msg, content: b64Content, branch };
    if (useSha) payload.sha = useSha;
    const r = await ghReq('PUT', `/repos/${encodeURIComponent(ghMeta.owner)}/${encodeURIComponent(ghMeta.repo)}/contents/${enc}`, payload);
    if (!r.ok) throw new Error(r.data?.message || `HTTP ${r.status}`);
  }

  async function ghDeleteFile(repoPath, msg) {
    const ex = await ghGetFile(repoPath);
    if (!ex?.sha) return;
    const enc = repoPath.split('/').map(encodeURIComponent).join('/');
    const branch = ghMeta.branch || 'main';
    await ghReq('DELETE', `/repos/${encodeURIComponent(ghMeta.owner)}/${encodeURIComponent(ghMeta.repo)}/contents/${enc}`, {
      message: msg,
      sha: ex.sha,
      branch,
    });
  }

  async function syncRemoteExtras(nextDocs, hasCehFlag) {
    const payload = {
      hasCeh: Boolean(hasCehFlag),
      cehUrl: hasCehFlag ? `models/${encodeURIComponent(slug)}/ceh.html` : '',
      docs: nextDocs,
      updatedAt: new Date().toISOString(),
    };
    await ghPutFile(`models/${slug}/extras.json`, strToB64(JSON.stringify(payload, null, 2)), `${staffSession.name}: update extras (${slug})`);
    // Обновляем счётчик docsCount в models/index.json
    const idxFile = await ghGetFile('models/index.json');
    if (idxFile && idxFile.content) {
      try {
        const list = JSON.parse(b64ToStr(idxFile.content));
        if (Array.isArray(list)) {
          const nextList = list.map((x) => (x.slug === slug ? { ...x, docsCount: nextDocs.length, updatedAt: payload.updatedAt } : x));
          await ghPutFile('models/index.json', strToB64(JSON.stringify(nextList, null, 2)), `${staffSession.name}: docs count (${slug})`, idxFile.sha);
        }
      } catch {}
    }
  }

  const extrasUrl = viewerMode === 'static'
    ? `${basePath}models/${encodeURIComponent(slug)}/extras.json?v=${Date.now()}`
    : `/api/models/${encodeURIComponent(slug)}/extras`;

  let data = { hasCeh: false, cehUrl: '', docs: [] };
  try {
    const r = await fetch(extrasUrl);
    if (r.ok) data = await r.json();
  } catch {}

  const resolveUrl = (u) => {
    if (!u) return '';
    if (/^https?:\/\//i.test(u) || u.startsWith('/')) return u;
    return `${basePath}${u}`;
  };

  if (data.hasCeh && data.cehUrl && btnCeh) {
    btnCeh.href = resolveUrl(data.cehUrl);
    btnCeh.style.display = 'inline-flex';
  }

  let docs = Array.isArray(data.docs) ? data.docs : [];
  if (!btnDocs || !modal) return;
  if (!docs.length && !canManageDocs) return;

  if (canManageDocs && uploadBtn) {
    uploadBtn.style.display = 'inline-flex';
  }

  function updateDocsButton() {
    if (docsBadge) {
      docsBadge.textContent = String(docs.length);
      docsBadge.style.display = docs.length > 0 ? '' : 'none';
    }
    btnDocs.style.display = (docs.length > 0 || canManageDocs) ? 'inline-flex' : 'none';
  }
  updateDocsButton();

  const fmtSize = (b) => b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} МБ` : `${Math.max(1, Math.round((b || 0) / 1024))} КБ`;
  const kindIcon = (k) => k === 'pdf' ? '📕' : (k === 'dxf' ? '📐' : '🖼');
  let activeIdx = 0;

  function showDoc(idx) {
    if (!docs.length) {
      if (openTabEl) openTabEl.style.display = 'none';
      if (dlLinkEl) dlLinkEl.style.display = 'none';
      if (subEl) subEl.textContent = canManageDocs ? 'Нажмите «+ Загрузить чертёж» чтобы добавить PDF, фото или DXF' : 'Чертежей пока нет';
      previewEl.innerHTML = `
        <div class="docs-dxf-box">
          <div style="font-size:44px">📄</div>
          <div style="font-size:15px;font-weight:700">Чертежей в этом проекте пока нет</div>
          <div style="font-size:13px;color:#64748b">Поддерживаются файлы PDF, PNG, JPG и DXF</div>
        </div>`;
      return;
    }
    activeIdx = Math.max(0, Math.min(idx, docs.length - 1));
    const d = docs[activeIdx];
    const url = resolveUrl(d.url);
    if (openTabEl) { openTabEl.style.display = 'inline-flex'; openTabEl.href = url; }
    if (dlLinkEl) { dlLinkEl.style.display = 'inline-flex'; dlLinkEl.href = url; dlLinkEl.download = d.file || 'drawing'; }
    if (subEl) subEl.textContent = `${d.file} • ${fmtSize(d.size || 0)}`;

    listEl.querySelectorAll('.docs-item').forEach((el, i) => el.classList.toggle('active', i === activeIdx));

    if (d.kind === 'pdf') {
      previewEl.innerHTML = `<iframe src="${url}#view=FitH" title="${d.file.replace(/"/g, '&quot;')}"></iframe>`;
    } else if (d.kind === 'image') {
      previewEl.innerHTML = `<div class="docs-img-wrap"><img src="${url}" alt=""></div>`;
    } else {
      previewEl.innerHTML = `
        <div class="docs-dxf-box">
          <div style="font-size:44px">📐</div>
          <div style="font-size:16px;font-weight:700">${d.file.replace(/</g, '&lt;')}</div>
          <div style="font-size:13px;color:#64748b">Редактируемый векторный чертёж DXF для БАЗИС-Мебельщика / AutoCAD (${fmtSize(d.size || 0)})</div>
          <a class="pill-btn primary" href="${url}" download style="text-decoration:none;margin-top:8px">⬇ Скачать DXF</a>
        </div>`;
    }
  }

  async function removeDoc(doc) {
    if (!confirm(`Удалить файл «${doc.file}» из этого проекта (включая облако)?`)) return;
    if (showBanner) showBanner(`Удаляем «${doc.file}»…`, 2500);
    try {
      if (viewerMode === 'local') {
        const r = await fetch(`/api/models/${encodeURIComponent(slug)}/docs/${encodeURIComponent(doc.file)}`, { method: 'DELETE' });
        if (!r.ok) throw new Error('Не удалось удалить файл');
        const resData = await r.json();
        docs = resData.docs || [];
      } else if (staffSession) {
        await ghDeleteFile(`models/${slug}/docs/${doc.file}`, `${staffSession.name}: remove doc ${doc.file}`);
        docs = docs.filter((x) => x.file !== doc.file);
        await syncRemoteExtras(docs, data.hasCeh);
      }
      updateDocsButton();
      renderList();
      showDoc(Math.min(activeIdx, Math.max(0, docs.length - 1)));
      if (showBanner) showBanner('Файл удалён из проекта!', 2200);
    } catch (err) {
      alert('Ошибка удаления: ' + err.message);
    }
  }

  async function addDocs(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    if (showBanner) showBanner(`Загружаем файлов: ${files.length}…`, 3000);
    for (const f of files) {
      try {
        if (viewerMode === 'local') {
          const r = await fetch(`/api/models/${encodeURIComponent(slug)}/docs?filename=${encodeURIComponent(f.name)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: f,
          });
          if (!r.ok) {
            const err = await r.json().catch(() => ({}));
            throw new Error(err.error || r.status);
          }
          const resData = await r.json();
          docs = resData.docs || docs;
        } else if (staffSession) {
          const m = f.name.match(/(\.[^.]+)$/);
          const ext = m ? m[1].toLowerCase() : '';
          if (!new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.dxf']).has(ext)) {
            throw new Error('Поддерживаются только PDF, PNG, JPG, WEBP, DXF');
          }
          const cleanBase = f.name.slice(0, -ext.length).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110);
          const safeFile = `${cleanBase}${ext}`;
          const bytes = new Uint8Array(await f.arrayBuffer());
          await ghPutFile(`models/${slug}/docs/${safeFile}`, bytesToB64(bytes), `${staffSession.name}: add doc ${safeFile}`);
          const url = `models/${encodeURIComponent(slug)}/docs/${encodeURIComponent(safeFile)}`;
          docs = docs.filter((x) => x.file !== safeFile);
          docs.push({
            file: safeFile,
            name: cleanBase,
            ext,
            kind: ext === '.pdf' ? 'pdf' : (ext === '.dxf' ? 'dxf' : 'image'),
            size: bytes.length,
            url,
          });
          docs.sort((a, b) => a.file.localeCompare(b.file, 'ru'));
          await syncRemoteExtras(docs, data.hasCeh);
        }
      } catch (err) {
        alert(`Ошибка загрузки ${f.name}: ${err.message}`);
      }
    }
    updateDocsButton();
    renderList();
    showDoc(docs.length - 1);
    if (showBanner) showBanner('Чертежи загружены в проект!', 2500);
  }

  function renderList() {
    listEl.innerHTML = '';
    if (!docs.length) {
      listEl.innerHTML = '<div style="font-size:12px;color:#64748b;padding:8px">Список пуст</div>';
      return;
    }
    docs.forEach((d, idx) => {
      const row = document.createElement('div');
      row.className = 'docs-item' + (idx === activeIdx ? ' active' : '');
      row.innerHTML = `
        <span class="docs-item-ico">${kindIcon(d.kind)}</span>
        <span class="docs-item-meta" style="flex:1">
          <span class="docs-item-name"></span>
          <span class="docs-item-sub">${(d.ext || '').replace('.', '').toUpperCase()} • ${fmtSize(d.size || 0)}</span>
        </span>
        ${canManageDocs ? '<button type="button" class="docs-item-del" title="Удалить файл из проекта">🗑</button>' : ''}
      `;
      row.querySelector('.docs-item-name').textContent = d.name || d.file;
      row.addEventListener('click', () => showDoc(idx));
      const delBtn = row.querySelector('.docs-item-del');
      if (delBtn) {
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          removeDoc(d);
        });
      }
      listEl.append(row);
    });
  }

  renderList();

  uploadBtn?.addEventListener('click', () => uploadInput?.click());
  uploadInput?.addEventListener('change', async () => {
    await addDocs(uploadInput.files);
    uploadInput.value = '';
  });

  btnDocs.addEventListener('click', () => {
    modal.classList.remove('hidden');
    renderList();
    showDoc(activeIdx);
  });
  document.getElementById('docs-close-btn')?.addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) modal.classList.add('hidden');
  });
}

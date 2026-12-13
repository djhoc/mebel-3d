import * as THREE from 'three';

/**
 * Конвертирует цветовую температуру (3000K..6800K) в THREE.Color (hex).
 */
export function kelvinToHex(kelvin) {
  const t = Math.max(2500, Math.min(8000, Number(kelvin) || 5000)) / 100;
  let r, g, b;
  if (t <= 66) {
    r = 255;
    g = Math.max(0, Math.min(255, 99.4708025861 * Math.log(t) - 161.1195681661));
    b = t <= 19 ? 0 : Math.max(0, Math.min(255, 138.5177312231 * Math.log(t - 10) - 305.0447927307));
  } else {
    r = Math.max(0, Math.min(255, 329.698727446 * Math.pow(t - 60, -0.1332047592)));
    g = Math.max(0, Math.min(255, 288.1221695283 * Math.pow(t - 60, -0.0755148492)));
    b = 255;
  }
  return ((Math.round(r) & 0xff) << 16) | ((Math.round(g) & 0xff) << 8) | (Math.round(b) & 0xff);
}

/**
 * ===== ВЫНОСНАЯ КРУГЛАЯ ЛУПА ДЛЯ ЗАМЕРОВ ПАЛЬЦЕМ (ТАЧ) =====
 */
export function createTouchLoupe(renderer) {
  const el = document.getElementById('touch-loupe');
  const canvas = document.getElementById('touch-loupe-canvas');
  const tagEl = document.getElementById('touch-loupe-tag');
  const ctx = canvas ? canvas.getContext('2d') : null;

  function show(clientX, clientY, snapInfo) {
    if (!el || !ctx) return;
    const rect = renderer.domElement.getBoundingClientRect();
    const dpr = renderer.getPixelRatio ? renderer.getPixelRatio() : (window.devicePixelRatio || 1);
    const sx = (clientX - rect.left) * dpr;
    const sy = (clientY - rect.top) * dpr;
    const zoom = 2.5;
    const srcW = (canvas.width / zoom) * dpr;
    const srcH = (canvas.height / zoom) * dpr;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    try {
      ctx.drawImage(
        renderer.domElement,
        sx - srcW / 2,
        sy - srcH / 2,
        srcW,
        srcH,
        0,
        0,
        canvas.width,
        canvas.height
      );
    } catch {}

    if (snapInfo) {
      const dx = (snapInfo.screenX - clientX) * zoom;
      const dy = (snapInfo.screenY - clientY) * zoom;
      const cx = canvas.width / 2 + dx;
      const cy = canvas.height / 2 + dy;
      const colors = { vertex: '#22c55e', mid: '#3b82f6', edge: '#eab308', face: '#ef4444' };
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.fillStyle = colors[snapInfo.kind] || '#22c55e';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      const names = { vertex: 'Угол', mid: 'Середина', edge: 'Ребро', face: 'Грань' };
      tagEl.textContent = names[snapInfo.kind] || '';
      tagEl.style.display = tagEl.textContent ? 'block' : 'none';
    } else {
      tagEl.style.display = 'none';
    }

    el.style.left = `${Math.max(70, Math.min(window.innerWidth - 70, clientX))}px`;
    el.style.top = `${Math.max(150, clientY)}px`;
    el.classList.remove('hidden');
  }

  function hide() {
    if (el) el.classList.add('hidden');
  }

  return { show, hide };
}

/**
 * ===== РЕЖИМ «ДЕТАЛЬНО / ПРИСАДКА ОДНОЙ ДЕТАЛИ (-R)» =====
 */
export function createDetailRController({ collectRecordMeshes, holeMeshes, showBanner }) {
  const modal = document.getElementById('detail-r-modal');
  const titleEl = document.getElementById('dr-title');
  const subEl = document.getElementById('dr-sub');
  const svgWrap = document.getElementById('dr-svg-wrap');
  const tableWrap = document.getElementById('dr-table-wrap');
  const originBtn = document.getElementById('dr-origin-btn');
  const closeBtn = document.getElementById('dr-close-btn');
  const downloadBtn = document.getElementById('dr-download-btn');
  const sideBtns = Array.from(document.querySelectorAll('[data-dr-side]'));

  const ORIGINS = [
    { key: 'bl', label: 'Нижний-левый' },
    { key: 'tl', label: 'Верхний-левый' },
    { key: 'tr', label: 'Верхний-правый' },
    { key: 'br', label: 'Нижний-правый' },
  ];

  let curData = null;
  let originIdx = 0;
  let sideFilter = 'all';
  let activeHoleIdx = -1;

  function extractPanelHoles(rec) {
    const meshes = collectRecordMeshes(rec);
    // Выбираем основной меш панели (с наибольшим объёмом / площадью)
    let panelMesh = null;
    let bestVol = -1;
    for (const m of meshes) {
      if (!m.geometry) continue;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      const s = new THREE.Vector3();
      m.geometry.boundingBox.getSize(s);
      const vol = s.x * s.y * s.z;
      if (vol > bestVol) {
        bestVol = vol;
        panelMesh = m;
      }
    }
    if (!panelMesh) return null;

    panelMesh.updateWorldMatrix(true, false);
    const bb = panelMesh.geometry.boundingBox;
    const rawSz = new THREE.Vector3();
    bb.getSize(rawSz);

    // Определяем оси: 2 наибольших размера = L (uAxis) и H (vAxis), наименьший = T (wAxis)
    const axes = [
      { key: 'x', size: rawSz.x, min: bb.min.x, max: bb.max.x },
      { key: 'y', size: rawSz.y, min: bb.min.y, max: bb.max.y },
      { key: 'z', size: rawSz.z, min: bb.min.z, max: bb.max.z },
    ].sort((a, b) => b.size - a.size);

    const uAx = axes[0];
    const vAx = axes[1];
    const wAx = axes[2];

    const L = Math.max(1, Math.round(uAx.size * 10) / 10);
    const H = Math.max(1, Math.round(vAx.size * 10) / 10);
    const T = Math.max(1, Math.round(wAx.size * 10) / 10);

    const invMat = panelMesh.matrixWorld.clone().invert();
    const invNormalMat = new THREE.Matrix3().setFromMatrix4(invMat);

    const up = new THREE.Vector3(0, 1, 0);
    const holes = [];
    const tol = 3.0;

    for (const hm of holeMeshes) {
      hm.updateWorldMatrix(true, false);
      const info = hm.userData.holeInfo || {};
      const r = info.r || hm.geometry?.parameters?.radiusTop || 4;
      const depth = info.depth || hm.geometry?.parameters?.height || 10;

      // Ось цилиндра в локале hm = +Y; точка входа = центр - dir * (depth/2)
      const dirWorld = up.clone().applyQuaternion(hm.getWorldQuaternion(new THREE.Quaternion())).normalize();
      const centerWorld = hm.getWorldPosition(new THREE.Vector3());
      const entryWorld = centerWorld.clone().addScaledVector(dirWorld, -depth * 0.5);
      const tipWorld = centerWorld.clone().addScaledVector(dirWorld, depth * 0.5);

      const entryLoc = entryWorld.clone().applyMatrix4(invMat);
      const tipLoc = tipWorld.clone().applyMatrix4(invMat);
      const dirLoc = tipLoc.clone().sub(entryLoc).normalize();

      // Проверяем попадание хотя бы входа или середины цилиндра в габарит панели
      const midLoc = entryLoc.clone().lerp(tipLoc, 0.35);
      const inBox = (pt) =>
        pt[uAx.key] >= uAx.min - tol && pt[uAx.key] <= uAx.max + tol &&
        pt[vAx.key] >= vAx.min - tol && pt[vAx.key] <= vAx.max + tol &&
        pt[wAx.key] >= wAx.min - tol && pt[wAx.key] <= wAx.max + tol;

      if (!inBox(entryLoc) && !inBox(midLoc)) continue;

      const u = Math.max(0, Math.min(L, entryLoc[uAx.key] - uAx.min));
      const v = Math.max(0, Math.min(H, entryLoc[vAx.key] - vAx.min));
      const w = entryLoc[wAx.key] - wAx.min;

      const du = dirLoc[uAx.key];
      const dv = dirLoc[vAx.key];
      const dw = dirLoc[wAx.key];

      let side = 'front';
      let sideLabel = 'Лицо (А)';
      if (Math.abs(dw) >= Math.abs(du) && Math.abs(dw) >= Math.abs(dv)) {
        // Пласть (сверление по толщине)
        if (w <= T * 0.5) {
          side = 'front';
          sideLabel = depth >= T - 0.6 ? 'Сквозное (А)' : 'Лицо (А)';
        } else {
          side = 'back';
          sideLabel = depth >= T - 0.6 ? 'Сквозное (Б)' : 'Тыльная (Б)';
        }
      } else if (Math.abs(du) >= Math.abs(dv)) {
        side = 'edge';
        sideLabel = u < L * 0.5 ? 'Торец левый' : 'Торец правый';
      } else {
        side = 'edge';
        sideLabel = v < H * 0.5 ? 'Торец нижний' : 'Торец верхний';
      }

      // Дедупликация почти совпадающих отверстий
      const dup = holes.some(
        (x) =>
          x.side === side &&
          Math.abs(x.u - u) < 0.8 &&
          Math.abs(x.v - v) < 0.8 &&
          Math.abs(x.diam - r * 2) < 0.5
      );
      if (dup) continue;

      holes.push({
        u: Math.round(u * 10) / 10,
        v: Math.round(v * 10) / 10,
        w: Math.round(w * 10) / 10,
        diam: Math.round(r * 20) / 10,
        depth: Math.round(depth * 10) / 10,
        through: Math.abs(dw) > 0.7 && depth >= T - 0.6,
        side,
        sideLabel,
        edgeDir: side === 'edge' ? (Math.abs(du) >= Math.abs(dv) ? (u < L * 0.5 ? 'left' : 'right') : (v < H * 0.5 ? 'bottom' : 'top')) : null,
      });
    }

    // Сортируем по стороне, затем по X, затем по Y
    holes.sort((a, b) => {
      const ord = { front: 0, back: 1, edge: 2 };
      if (ord[a.side] !== ord[b.side]) return ord[a.side] - ord[b.side];
      if (Math.abs(a.u - b.u) > 0.5) return a.u - b.u;
      return a.v - b.v;
    });

    return { rec, L, H, T, holes };
  }

  function mapCoordsForOrigin(u, v, L, H, originKey) {
    if (originKey === 'bl') return { x: u, y: v };
    if (originKey === 'tl') return { x: u, y: Math.round((H - v) * 10) / 10 };
    if (originKey === 'tr') return { x: Math.round((L - u) * 10) / 10, y: Math.round((H - v) * 10) / 10 };
    return { x: Math.round((L - u) * 10) / 10, y: v };
  }

  function render() {
    if (!curData) return;
    const { rec, L, H, T, holes } = curData;
    const orig = ORIGINS[originIdx];
    originBtn.textContent = `⇄ Ноль: ${orig.label}`;

    const filtered = holes.filter((h) => sideFilter === 'all' || h.side === sideFilter);
    titleEl.textContent = `${rec.pos ? `[Поз. ${rec.pos}] ` : ''}${rec.name} — Присадка (-R)`;
    subEl.textContent = `Габариты: ${L} × ${H} × ${T} мм • Материал: ${rec.materialName || '—'} • Отверстий: ${filtered.length} из ${holes.length}`;

    // Строим чёткий чертёжный SVG
    const padL = 74, padR = 54, padT = 62, padB = 68;
    const maxDrawW = 540, maxDrawH = 380;
    const scale = Math.min(maxDrawW / L, maxDrawH / H);
    const drawW = Math.max(120, L * scale);
    const drawH = Math.max(90, H * scale);
    const svgW = Math.round(drawW + padL + padR);
    const svgH = Math.round(drawH + padT + padB);

    const sx = (u) => padL + u * scale;
    const sy = (v) => padT + (H - v) * scale; // Y вверх (как в БАЗИСе!)

    // Координаты выбранного угла нуля на SVG
    const origSvgX = orig.key === 'bl' || orig.key === 'tl' ? padL : padL + drawW;
    const origSvgY = orig.key === 'bl' || orig.key === 'br' ? padT + drawH : padT;

    const uniqueX = [];
    const uniqueY = [];
    for (const h of filtered) {
      if (!uniqueX.some((x) => Math.abs(x - h.u) < 2)) uniqueX.push(h.u);
      if (!uniqueY.some((y) => Math.abs(y - h.v) < 2)) uniqueY.push(h.v);
    }
    uniqueX.sort((a, b) => a - b);
    uniqueY.sort((a, b) => a - b);

    let svg = `<svg id="dr-svg-el" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" style="font-family:system-ui,sans-serif;background:#fff">`;
    // Фон-сетка
    svg += `<rect x="${padL}" y="${padT}" width="${drawW}" height="${drawH}" fill="#f8fafc" stroke="#0f172a" stroke-width="2" />`;

    // Общие габариты панели (красным как на чертежах)
    svg += `<line x1="${padL}" y1="${padT + drawH + 34}" x2="${padL + drawW}" y2="${padT + drawH + 34}" stroke="#dc2626" stroke-width="1.2" />`;
    svg += `<line x1="${padL}" y1="${padT + drawH}" x2="${padL}" y2="${padT + drawH + 40}" stroke="#dc2626" stroke-width="0.9" />`;
    svg += `<line x1="${padL + drawW}" y1="${padT + drawH}" x2="${padL + drawW}" y2="${padT + drawH + 40}" stroke="#dc2626" stroke-width="0.9" />`;
    svg += `<text x="${padL + drawW / 2}" y="${padT + drawH + 50}" text-anchor="middle" fill="#dc2626" font-size="13" font-weight="700">${L} мм</text>`;

    svg += `<line x1="${padL - 44}" y1="${padT}" x2="${padL - 44}" y2="${padT + drawH}" stroke="#dc2626" stroke-width="1.2" />`;
    svg += `<line x1="${padL - 50}" y1="${padT}" x2="${padL}" y2="${padT}" stroke="#dc2626" stroke-width="0.9" />`;
    svg += `<line x1="${padL - 50}" y1="${padT + drawH}" x2="${padL}" y2="${padT + drawH}" stroke="#dc2626" stroke-width="0.9" />`;
    svg += `<text x="${padL - 52}" y="${padT + drawH / 2}" text-anchor="middle" fill="#dc2626" font-size="13" font-weight="700" transform="rotate(-90 ${padL - 52} ${padT + drawH / 2})">${H} мм</text>`;

    // Цепочки ординат по X (сверху)
    const maxLabelsX = 14;
    const stepX = Math.max(1, Math.ceil(uniqueX.length / maxLabelsX));
    uniqueX.forEach((u, i) => {
      if (i % stepX !== 0 && i !== uniqueX.length - 1) return;
      const px = sx(u);
      const val = mapCoordsForOrigin(u, 0, L, H, orig.key).x;
      svg += `<line x1="${px}" y1="${padT - 20}" x2="${px}" y2="${padT}" stroke="#94a3b8" stroke-width="0.8" stroke-dasharray="2 2" />`;
      svg += `<text x="${px}" y="${padT - 24}" text-anchor="middle" fill="#dc2626" font-size="10.5" font-weight="700">${val}</text>`;
    });

    // Цепочки ординат по Y (справа)
    const maxLabelsY = 12;
    const stepY = Math.max(1, Math.ceil(uniqueY.length / maxLabelsY));
    uniqueY.forEach((v, i) => {
      if (i % stepY !== 0 && i !== uniqueY.length - 1) return;
      const py = sy(v);
      const val = mapCoordsForOrigin(0, v, L, H, orig.key).y;
      svg += `<line x1="${padL + drawW}" y1="${py}" x2="${padL + drawW + 16}" y2="${py}" stroke="#94a3b8" stroke-width="0.8" stroke-dasharray="2 2" />`;
      svg += `<text x="${padL + drawW + 20}" y="${py + 3.5}" fill="#dc2626" font-size="10.5" font-weight="700">${val}</text>`;
    });

    // Значок базового угла (ноль координат 0,0)
    svg += `<circle cx="${origSvgX}" cy="${origSvgY}" r="7" fill="#dc2626" fill-opacity="0.18" stroke="#dc2626" stroke-width="2" />`;
    svg += `<text x="${origSvgX + (origSvgX === padL ? 10 : -26)}" y="${origSvgY + (origSvgY === padT ? 15 : -8)}" fill="#dc2626" font-size="10" font-weight="800">0,0</text>`;

    // Отверстия
    filtered.forEach((h, idx) => {
      const cx = sx(h.u);
      const cy = sy(h.v);
      const isAct = idx === activeHoleIdx;
      const rr = Math.max(4, Math.min(18, (h.diam / 2) * scale));
      if (h.side === 'edge') {
        const lenPx = Math.max(10, Math.min(34, h.depth * scale));
        let x2 = cx, y2 = cy;
        if (h.edgeDir === 'left') x2 = cx + lenPx;
        else if (h.edgeDir === 'right') x2 = cx - lenPx;
        else if (h.edgeDir === 'bottom') y2 = cy - lenPx;
        else y2 = cy + lenPx;
        svg += `<line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" stroke="${isAct ? '#dc2626' : '#ea580c'}" stroke-width="${Math.max(3, Math.min(8, h.diam * scale))}" stroke-linecap="round" opacity="0.85" />`;
        svg += `<circle cx="${cx}" cy="${cy}" r="3.5" fill="#fff" stroke="#ea580c" stroke-width="2" />`;
      } else if (h.side === 'back') {
        svg += `<circle cx="${cx}" cy="${cy}" r="${rr}" fill="${isAct ? '#fde047' : '#dcfce7'}" stroke="${isAct ? '#dc2626' : '#16a34a'}" stroke-width="${isAct ? 2.5 : 1.6}" stroke-dasharray="3 2" />`;
      } else {
        svg += `<circle cx="${cx}" cy="${cy}" r="${rr}" fill="${isAct ? '#fde047' : '#dbeafe'}" stroke="${isAct ? '#dc2626' : '#2563eb'}" stroke-width="${isAct ? 2.5 : 1.7}" />`;
      }
      if (isAct) {
        svg += `<line x1="${padL}" y1="${cy}" x2="${cx}" y2="${cy}" stroke="#dc2626" stroke-width="1" stroke-dasharray="4 3" />`;
        svg += `<line x1="${cx}" y1="${padT + drawH}" x2="${cx}" y2="${cy}" stroke="#dc2626" stroke-width="1" stroke-dasharray="4 3" />`;
      }
      svg += `<text x="${cx + rr + 3}" y="${cy - 3}" fill="#0f172a" font-size="9.5" font-weight="700">#${idx + 1}</text>`;
    });

    svg += '</svg>';
    svgWrap.innerHTML = svg;

    // Таблица отверстий
    if (filtered.length === 0) {
      tableWrap.innerHTML = '<div style="padding:18px;color:#64748b;font-size:13px;text-align:center">На этой стороне детали отверстий присадки не найдено.<br><br>Совет: если на детали есть присадка в .b3d, попробуйте переключить фильтр на «Все».</div>';
      return;
    }

    let rowsHtml = `<table class="dr-table"><thead><tr><th>#</th><th>Сторона</th><th>X</th><th>Y</th><th>Ø × Глуб.</th></tr></thead><tbody>`;
    filtered.forEach((h, idx) => {
      const c = mapCoordsForOrigin(h.u, h.v, L, H, orig.key);
      rowsHtml += `<tr data-hidx="${idx}" class="${idx === activeHoleIdx ? 'active' : ''}">
        <td><b>${idx + 1}</b></td>
        <td>${h.sideLabel}</td>
        <td><b>${c.x}</b></td>
        <td><b>${c.y}</b></td>
        <td>Ø${h.diam} × ${h.depth}${h.through ? ' (скв.)' : ''}</td>
      </tr>`;
    });
    rowsHtml += '</tbody></table>';
    tableWrap.innerHTML = rowsHtml;

    tableWrap.querySelectorAll('tbody tr').forEach((tr) => {
      tr.addEventListener('click', () => {
        activeHoleIdx = Number(tr.dataset.hidx);
        render();
      });
    });
  }

  function open(rec) {
    if (!rec) return;
    const data = extractPanelHoles(rec);
    if (!data) {
      showBanner('Не удалось построить схему присадки для этого элемента', 2200);
      return;
    }
    curData = data;
    activeHoleIdx = -1;
    sideFilter = 'all';
    sideBtns.forEach((b) => b.classList.toggle('active', b.dataset.drSide === 'all'));
    modal.classList.remove('hidden');
    render();
  }

  function close() {
    modal.classList.add('hidden');
  }

  originBtn.addEventListener('click', () => {
    originIdx = (originIdx + 1) % ORIGINS.length;
    render();
  });

  sideBtns.forEach((b) => {
    b.addEventListener('click', () => {
      sideFilter = b.dataset.drSide;
      activeHoleIdx = -1;
      sideBtns.forEach((x) => x.classList.toggle('active', x === b));
      render();
    });
  });

  downloadBtn.addEventListener('click', () => {
    const svgEl = document.getElementById('dr-svg-el');
    if (!svgEl || !curData) return;
    const xml = new XMLSerializer().serializeToString(svgEl);
    const img = new Image();
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = svgEl.viewBox.baseVal.width * 2;
      c.height = svgEl.viewBox.baseVal.height * 2;
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const a = document.createElement('a');
      a.download = `prisadka_${(curData.rec.pos || curData.rec.name || 'part').replace(/[^\wа-яА-Я0-9-]+/g, '_')}.png`;
      a.href = c.toDataURL('image/png');
      a.click();
      showBanner('Схема присадки сохранена в PNG', 1800);
    };
    img.src = url;
  });

  closeBtn.addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

  return { open, close, isOpen: () => !modal.classList.contains('hidden') };
}

/**
 * ===== КОММЕНТАРИИ И ПОМЕТКИ ПРЯМО НА 3D-МОДЕЛИ (💬) =====
 */
export function createCommentsController({
  slug,
  viewerMode,
  basePath,
  projectToScreen,
  focusCameraOnPoint,
  showBanner,
  onPanelToggle,
}) {
  const btnComments = document.getElementById('btn-comments');
  const badgeEl = document.getElementById('comments-badge');
  const panelEl = document.getElementById('comments-panel');
  const closeBtn = document.getElementById('btn-close-comments');
  const addModeBtn = document.getElementById('btn-add-comment-mode');
  const togglePinsBtn = document.getElementById('btn-toggle-pins');
  const exportBtn = document.getElementById('btn-export-comments');
  const composeEl = document.getElementById('comment-compose');
  const composeTargetEl = document.getElementById('comment-compose-target');
  const authorEl = document.getElementById('comment-author');
  const textEl = document.getElementById('comment-text');
  const saveBtn = document.getElementById('btn-comment-save');
  const cancelBtn = document.getElementById('btn-comment-cancel');
  const listEl = document.getElementById('comments-list');
  const pinsLayer = document.getElementById('comment-pins-layer');

  const STORAGE_KEY = `mebel3d_comments_${slug}`;
  let comments = [];
  let placingMode = false;
  let pinsVisible = true;
  let pendingPoint = null;
  let activeId = null;
  const pinEls = new Map();

  // Запоминаем имя автора
  try {
    authorEl.value = localStorage.getItem('mebel3d_comment_author') || '';
  } catch {}

  function saveLocalFallback() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(comments)); } catch {}
  }

  function updateBadge() {
    const openCount = comments.filter((c) => !c.resolved).length;
    badgeEl.textContent = String(openCount);
    badgeEl.classList.toggle('hidden', openCount === 0);
  }

  function renderPins() {
    pinsLayer.innerHTML = '';
    pinEls.clear();
    if (!pinsVisible) return;
    comments.forEach((c, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `comment-pin${c.resolved ? ' resolved' : ''}${c.id === activeId ? ' active' : ''}`;
      btn.textContent = String(idx + 1);
      btn.title = `${c.author}: ${c.text}`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        activeId = c.id;
        openPanel(true);
        focusCameraOnPoint(new THREE.Vector3(...c.pos));
        renderList();
        renderPins();
      });
      pinsLayer.append(btn);
      pinEls.set(c.id, btn);
    });
  }

  function updatePinPositions() {
    if (!pinsVisible || pinEls.size === 0) return;
    const v = new THREE.Vector3();
    for (const c of comments) {
      const el = pinEls.get(c.id);
      if (!el) continue;
      v.set(c.pos[0], c.pos[1], c.pos[2]);
      const scr = projectToScreen(v);
      if (!scr || scr.z > 1) {
        el.style.display = 'none';
      } else {
        el.style.display = 'inline-flex';
        el.style.left = `${scr.x}px`;
        el.style.top = `${scr.y}px`;
      }
    }
  }

  function renderList() {
    updateBadge();
    listEl.innerHTML = '';
    if (comments.length === 0) {
      listEl.innerHTML = '<div style="padding:14px 6px;font-size:12.5px;color:var(--muted);line-height:1.5">Пока нет пометок.<br>Нажмите <b>«+ Поставить пометку»</b> выше (или ПКМ по любой детали) и кликните на нужное место 3D-модели.</div>';
      return;
    }
    comments.forEach((c, idx) => {
      const card = document.createElement('div');
      card.className = `comment-card${c.resolved ? ' resolved' : ''}${c.id === activeId ? ' active' : ''}`;
      const dt = c.createdAt ? new Date(c.createdAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
      card.innerHTML = `
        <div class="comment-card-top">
          <span class="comment-num">${idx + 1}</span>
          <strong></strong>
          <span style="margin-left:auto;font-size:11px;color:var(--muted)">${dt}</span>
        </div>
        <div class="comment-body-text"></div>
        <div class="comment-meta-sub">
          <span class="cm-part"></span>
          <span>${c.resolved ? '✓ Решено' : 'Открыто'}</span>
        </div>
        <div class="comment-card-acts">
          <button type="button" class="mini-btn cm-resolve">${c.resolved ? 'Открыть снова' : '✓ Решено'}</button>
          <button type="button" class="mini-btn cm-del">Удалить</button>
        </div>
      `;
      card.querySelector('strong').textContent = c.author || 'Клиент';
      card.querySelector('.comment-body-text').textContent = c.text;
      card.querySelector('.cm-part').textContent = c.partName ? `${c.partPos ? `[${c.partPos}] ` : ''}${c.partName}` : '';

      card.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        activeId = c.id;
        focusCameraOnPoint(new THREE.Vector3(...c.pos));
        renderList();
        renderPins();
      });

      card.querySelector('.cm-resolve').addEventListener('click', async () => {
        c.resolved = !c.resolved;
        if (viewerMode === 'local') {
          try {
            await fetch(`/api/models/${encodeURIComponent(slug)}/comments/${encodeURIComponent(c.id)}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ resolved: c.resolved }),
            });
          } catch {}
        } else {
          saveLocalFallback();
        }
        renderList();
        renderPins();
      });

      card.querySelector('.cm-del').addEventListener('click', async () => {
        comments = comments.filter((x) => x.id !== c.id);
        if (viewerMode === 'local') {
          try {
            await fetch(`/api/models/${encodeURIComponent(slug)}/comments/${encodeURIComponent(c.id)}`, { method: 'DELETE' });
          } catch {}
        } else {
          saveLocalFallback();
        }
        renderList();
        renderPins();
      });

      listEl.append(card);
    });
  }

  async function load() {
    try {
      const url = viewerMode === 'static'
        ? `${basePath}models/${encodeURIComponent(slug)}/comments.json?v=${Date.now()}`
        : `/api/models/${encodeURIComponent(slug)}/comments`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        comments = Array.isArray(data) ? data : (Array.isArray(data.comments) ? data.comments : []);
      }
    } catch {}

    if (viewerMode === 'static') {
      try {
        const local = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
        if (Array.isArray(local)) {
          const ids = new Set(comments.map((x) => x.id));
          for (const it of local) {
            if (it && !ids.has(it.id)) comments.push(it);
          }
        }
      } catch {}
    }

    renderList();
    renderPins();
  }

  function openPanel(open) {
    const isHidden = panelEl.classList.contains('hidden');
    const nextOpen = open !== undefined ? open : isHidden;
    panelEl.classList.toggle('hidden', !nextOpen);
    btnComments.classList.toggle('active', nextOpen);
    if (onPanelToggle) onPanelToggle(nextOpen);
    if (nextOpen && viewerMode === 'local') {
      // Отмечаем прочитанными при просмотре локально
      fetch(`/api/models/${encodeURIComponent(slug)}/comments/mark-read`, { method: 'POST' }).catch(() => {});
    }
  }

  function startComposeAt(worldPoint, rec) {
    placingMode = false;
    addModeBtn.classList.remove('active');
    addModeBtn.textContent = '+ Поставить пометку кликом по модели';
    pendingPoint = {
      pos: [Math.round(worldPoint.x * 10) / 10, Math.round(worldPoint.y * 10) / 10, Math.round(worldPoint.z * 10) / 10],
      partName: rec ? rec.name : '',
      partPos: rec && rec.pos ? rec.pos : '',
      partId: rec ? rec.id : null,
    };
    composeTargetEl.textContent = rec
      ? `Точка на: ${rec.pos ? `[Поз. ${rec.pos}] ` : ''}${rec.name}`
      : 'Точка на 3D-модели';
    composeEl.classList.remove('hidden');
    openPanel(true);
    textEl.focus();
  }

  btnComments.addEventListener('click', () => openPanel());
  closeBtn.addEventListener('click', () => openPanel(false));

  addModeBtn.addEventListener('click', () => {
    placingMode = !placingMode;
    addModeBtn.classList.toggle('active', placingMode);
    addModeBtn.textContent = placingMode ? 'Кликните по любой точке 3D-модели…' : '+ Поставить пометку кликом по модели';
    if (placingMode) showBanner('Кликните по точке на 3D-модели, чтобы поставить пометку 💬', 3000);
  });

  togglePinsBtn.addEventListener('click', () => {
    pinsVisible = !pinsVisible;
    togglePinsBtn.classList.toggle('active', pinsVisible);
    togglePinsBtn.textContent = pinsVisible ? 'Пины на модели: Вкл' : 'Пины на модели: Выкл';
    renderPins();
  });

  exportBtn.addEventListener('click', async () => {
    if (!comments.length) { showBanner('Нет пометок для копирования', 1600); return; }
    const lines = comments.map((c, i) => `${i + 1}. [${c.resolved ? 'Решено' : 'Правка'}] ${c.author}${c.partName ? ` (${c.partName})` : ''}: ${c.text}`);
    const out = `Пометки по 3D-проекту:\n${lines.join('\n')}`;
    try {
      await navigator.clipboard.writeText(out);
      showBanner('Список пометок скопирован в буфер!', 2000);
    } catch {
      prompt('Скопируйте пометки:', out);
    }
  });

  cancelBtn.addEventListener('click', () => {
    pendingPoint = null;
    composeEl.classList.add('hidden');
    textEl.value = '';
  });

  saveBtn.addEventListener('click', async () => {
    if (!pendingPoint) return;
    const text = textEl.value.trim();
    if (!text) { textEl.focus(); return; }
    const author = authorEl.value.trim() || (viewerMode === 'local' ? 'Конструктор' : 'Клиент');
    try { localStorage.setItem('mebel3d_comment_author', author); } catch {}

    const payload = { ...pendingPoint, author, text };
    if (viewerMode === 'local') {
      try {
        const res = await fetch(`/api/models/${encodeURIComponent(slug)}/comments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const d = await res.json();
        if (res.ok && d.comment) {
          comments.push(d.comment);
          activeId = d.comment.id;
        }
      } catch {}
    } else {
      const localItem = {
        id: 'loc_' + Date.now().toString(36),
        ...payload,
        resolved: false,
        createdAt: new Date().toISOString(),
      };
      comments.push(localItem);
      activeId = localItem.id;
      saveLocalFallback();
    }

    pendingPoint = null;
    textEl.value = '';
    composeEl.classList.add('hidden');
    renderList();
    renderPins();
    showBanner('Пометка добавлена на 3D-модель 💬', 1800);
  });

  return {
    load,
    isPlacing: () => placingMode,
    startComposeAt,
    updatePinPositions,
    openPanel,
    closePanel: () => openPanel(false),
    isOpen: () => !panelEl.classList.contains('hidden'),
  };
}

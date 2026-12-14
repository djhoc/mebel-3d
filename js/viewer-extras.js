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


/**
 * ===== РЕЖИМ СБОРЩИКА: ВЗРЫВ-СХЕМА (0–100%) + СИНИЕ БИРКИ ПОЗИЦИЙ В 3D =====
 */
export function createAssemblyController({
  allNodeRecords,
  computeRecordWorldBox,
  isObjectVisibleWorld,
  projectToScreen,
  getModelCenter,
  getModelSize,
  getSelectedRecord,
  selectRecord,
  focusCameraOnRecord,
  showBanner,
  onExplodeChange,
}) {
  const slExplode = document.getElementById('sl-explode');
  const valExplode = document.getElementById('val-explode');
  const btnAll = document.getElementById('btn-explode-all');
  const btnBlock = document.getElementById('btn-explode-block');
  const btnReset = document.getElementById('btn-explode-reset');
  const btnBadges = document.getElementById('btn-pos-badges');
  const badgesLayer = document.getElementById('pos-badges-layer');

  let explodeScope = 'all'; // 'all' | 'block'
  let explodeTargetBlock = null;
  let explodePct = 0;
  let badgesManual = false;
  let badgesAutoFromExplode = false;
  const origPositions = new Map();
  const explodeVectors = new Map(); // rec -> local offset Vector3 at 100%
  const badgeItems = []; // [{ rec, el }]

  function ensureOrigPos(rec) {
    if (!origPositions.has(rec)) {
      origPositions.set(rec, rec.obj.position.clone());
    }
  }

  function resetAllPositions() {
    for (const [rec, orig] of origPositions.entries()) {
      rec.obj.position.copy(orig);
    }
  }

  function computeExplodeVectors() {
    resetAllPositions();
    explodeVectors.clear();

    let scopeRecs;
    let centerWorld;
    let spanSize;

    if (explodeScope === 'block' && explodeTargetBlock) {
      const box = computeRecordWorldBox(explodeTargetBlock);
      if (box.isEmpty()) return;
      centerWorld = box.getCenter(new THREE.Vector3());
      const sz = box.getSize(new THREE.Vector3());
      spanSize = Math.max(sz.x, sz.y, sz.z, 300);
      scopeRecs = [];
      (function collectLeaf(r) {
        if (r.meshes && r.meshes.length > 0) scopeRecs.push(r);
        for (const ch of r.children || []) collectLeaf(ch);
      })(explodeTargetBlock);
    } else {
      centerWorld = getModelCenter().clone();
      const sz = getModelSize();
      spanSize = Math.max(sz.x, sz.y, sz.z, 500);
      scopeRecs = allNodeRecords.filter((r) => r.meshes && r.meshes.length > 0 && !/стен|пол$|потолок|перегород/i.test(r.name || ''));
    }

    const maxShift = Math.min(900, Math.max(220, spanSize * 0.42));
    const invParentQuat = new THREE.Quaternion();
    const parentScale = new THREE.Vector3();

    for (const rec of scopeRecs) {
      ensureOrigPos(rec);
      const box = computeRecordWorldBox(rec);
      if (box.isEmpty()) continue;
      const partCenter = box.getCenter(new THREE.Vector3());
      const deltaWorld = partCenter.clone().sub(centerWorld);
      const dist = deltaWorld.length();
      if (dist < 1e-2) {
        deltaWorld.set(0, 1, 0);
      } else {
        deltaWorld.divideScalar(dist);
      }
      // Чем дальше деталь от центра (или пропорционально расстоянию), тем ровнее "шар" без пересечений
      const weight = Math.min(1.25, 0.35 + (dist / Math.max(spanSize * 0.5, 1)) * 0.9);
      const shiftWorld = deltaWorld.multiplyScalar(maxShift * weight);

      // Переводим мировой вектор сдвига в локальные координаты родителя rec.obj.parent
      const parent = rec.obj.parent;
      if (parent) {
        parent.updateWorldMatrix(true, false);
        parent.getWorldQuaternion(invParentQuat).invert();
        parent.getWorldScale(parentScale);
        shiftWorld.applyQuaternion(invParentQuat);
        if (Math.abs(parentScale.x) > 1e-4) shiftWorld.x /= parentScale.x;
        if (Math.abs(parentScale.y) > 1e-4) shiftWorld.y /= parentScale.y;
        if (Math.abs(parentScale.z) > 1e-4) shiftWorld.z /= parentScale.z;
      }
      explodeVectors.set(rec, shiftWorld);
    }
  }

  function applyExplode(pct) {
    explodePct = Math.max(0, Math.min(100, Number(pct) || 0));
    if (slExplode) slExplode.value = String(Math.round(explodePct));
    if (valExplode) valExplode.textContent = `${Math.round(explodePct)}%`;

    if (explodePct > 0 && explodeVectors.size === 0) {
      computeExplodeVectors();
    }

    const k = explodePct / 100;
    if (k === 0) {
      resetAllPositions();
      explodeVectors.clear();
    } else {
      for (const [rec, vec] of explodeVectors.entries()) {
        const orig = origPositions.get(rec);
        if (orig) rec.obj.position.copy(orig).addScaledVector(vec, k);
      }
    }

    // Автоматически включаем бирки позиций при взрыве > 12%
    const nextAuto = explodePct >= 12;
    if (nextAuto !== badgesAutoFromExplode) {
      badgesAutoFromExplode = nextAuto;
      rebuildBadges();
    }
    if (onExplodeChange) onExplodeChange(explodePct);
  }

  function isBadgesVisible() {
    return badgesManual || badgesAutoFromExplode;
  }

  function rebuildBadges() {
    if (!badgesLayer) return;
    badgesLayer.innerHTML = '';
    badgeItems.length = 0;
    btnBadges?.classList.toggle('active', isBadgesVisible());
    if (!isBadgesVisible()) return;

    const candidates = allNodeRecords.filter(
      (r) =>
        r.meshes &&
        r.meshes.length > 0 &&
        r.pos &&
        !/стен|пол$|потолок/i.test(r.name || '')
    );

    // Если позиций нет — показываем номера для крупных панелей
    const list = candidates.length > 0
      ? candidates
      : allNodeRecords.filter((r) => r.meshes && r.meshes.length > 0 && !/стен|пол$|потолок|шуруп|винт|стяжк|евровинт/i.test(r.name || '')).slice(0, 40);

    for (const rec of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pos-badge-3d';
      btn.textContent = rec.pos ? `#${rec.pos}` : rec.name.slice(0, 10);
      btn.title = `${rec.pos ? `[Поз. ${rec.pos}] ` : ''}${rec.name}`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        selectRecord(rec);
        focusCameraOnRecord(rec);
      });
      badgesLayer.append(btn);
      badgeItems.push({ rec, el: btn });
    }
  }

  function updateBadgePositions() {
    if (!isBadgesVisible() || badgeItems.length === 0) return;
    const center = new THREE.Vector3();
    for (const item of badgeItems) {
      const vis = item.rec.meshes.some((m) => isObjectVisibleWorld(m));
      if (!vis) { item.el.style.display = 'none'; continue; }
      const box = computeRecordWorldBox(item.rec);
      if (box.isEmpty()) { item.el.style.display = 'none'; continue; }
      box.getCenter(center);
      const scr = projectToScreen(center);
      if (!scr || scr.z > 1) {
        item.el.style.display = 'none';
      } else {
        item.el.style.display = 'inline-block';
        item.el.style.left = `${scr.x}px`;
        item.el.style.top = `${scr.y}px`;
      }
    }
  }

  function setScope(scope, explicitBlock = null) {
    explodeScope = scope;
    if (scope === 'block') {
      const sel = explicitBlock || getSelectedRecord();
      explodeTargetBlock = sel ? (sel.blockRecord || sel) : null;
      if (!explodeTargetBlock) {
        explodeScope = 'all';
        showBanner('Сначала кликните по любому шкафу/блоку, чтобы взорвать только его', 2400);
      }
    } else {
      explodeTargetBlock = null;
    }
    btnAll?.classList.toggle('active', explodeScope === 'all');
    btnBlock?.classList.toggle('active', explodeScope === 'block');
    explodeVectors.clear();
    if (explodePct > 0) applyExplode(explodePct);
  }

  slExplode?.addEventListener('input', () => applyExplode(slExplode.value));
  btnAll?.addEventListener('click', () => setScope('all'));
  btnBlock?.addEventListener('click', () => setScope('block'));
  btnReset?.addEventListener('click', () => {
    badgesAutoFromExplode = false;
    applyExplode(0);
    rebuildBadges();
  });
  btnBadges?.addEventListener('click', () => {
    badgesManual = !badgesManual;
    rebuildBadges();
  });

  return {
    applyExplode,
    explodeBlock: (rec) => {
      setScope('block', rec);
      applyExplode(55);
      showBanner(`Взрыв блока: ${(rec.blockRecord || rec).name}`, 2000);
    },
    updateBadgePositions,
    isActive: () => explodePct > 0 || isBadgesVisible(),
  };
}

/**
 * ===== АВТОРАЗМЕРЫ: СТИКЕРЫ НА ФАСАДАХ + ПРОЁМЫ В СВЕТУ МЕЖДУ ПОЛКАМИ =====
 */
export function createAutoDimsController({
  allNodeRecords,
  computeRecordWorldBox,
  isObjectVisibleWorld,
  projectToScreen,
  getSelectedRecord,
  showBanner,
}) {
  const layer = document.getElementById('auto-dims-layer');
  let active = false;
  const items = []; // [{ worldPos, el }]

  function isFacadeRecord(rec) {
    if (!rec.meshes || !rec.meshes.length) return false;
    if (/фасад|двер|створк|фронт/i.test(rec.name || '')) return true;
    if (rec.animRecord && !/корпус|каркас|бок|дно|крыш/i.test(rec.name || '')) return true;
    return false;
  }

  function rebuild() {
    if (!layer) return;
    layer.innerHTML = '';
    items.length = 0;
    if (!active) return;

    const sel = getSelectedRecord();
    // 1. Если выбрана деталь (например полка или панель) — показываем чистые проёмы сверху и снизу!
    if (sel && sel.meshes && sel.meshes.length > 0) {
      const selBox = computeRecordWorldBox(sel);
      if (!selBox.isEmpty()) {
        const selCenter = selBox.getCenter(new THREE.Vector3());
        const selSz = selBox.getSize(new THREE.Vector3());
        const isHorizShelf = selSz.y <= Math.min(selSz.x, selSz.z) * 0.45;
        let gapAbove = null;
        let gapBelow = null;

        if (isHorizShelf) {
          for (const other of allNodeRecords) {
            if (other === sel || !other.meshes || !other.meshes.length) continue;
            if (!other.meshes.some((m) => isObjectVisibleWorld(m))) continue;
            if (/стен|пол$|потолок/i.test(other.name || '')) continue;
            const ob = computeRecordWorldBox(other);
            if (ob.isEmpty()) continue;
            // Перекрытие по X и Z
            const overlapX = Math.min(selBox.max.x, ob.max.x) - Math.max(selBox.min.x, ob.min.x);
            const overlapZ = Math.min(selBox.max.z, ob.max.z) - Math.max(selBox.min.z, ob.min.z);
            if (overlapX < 40 || overlapZ < 40) continue;

            if (ob.min.y >= selBox.max.y - 2) {
              const d = Math.round(ob.min.y - selBox.max.y);
              if (d > 10 && (!gapAbove || d < gapAbove.d)) {
                gapAbove = { d, yMid: (selBox.max.y + ob.min.y) * 0.5 };
              }
            } else if (ob.max.y <= selBox.min.y + 2) {
              const d = Math.round(selBox.min.y - ob.max.y);
              if (d > 10 && (!gapBelow || d < gapBelow.d)) {
                gapBelow = { d, yMid: (selBox.min.y + ob.max.y) * 0.5 };
              }
            }
          }
        }

        const addGapPill = (text, pt) => {
          const el = document.createElement('div');
          el.className = 'autodims-pill gap';
          el.textContent = text;
          layer.append(el);
          items.push({ worldPos: pt, el });
        };
        if (gapAbove) addGapPill(`↕ Проём сверху: ${gapAbove.d} мм`, new THREE.Vector3(selCenter.x, gapAbove.yMid, selBox.max.z));
        if (gapBelow) addGapPill(`↕ Проём снизу: ${gapBelow.d} мм`, new THREE.Vector3(selCenter.x, gapBelow.yMid, selBox.max.z));
      }
    }

    // 2. Синие стикеры Ш × В прямо на видимых фасадах/дверях
    const facades = allNodeRecords.filter(
      (r) => isFacadeRecord(r) && r.meshes.some((m) => isObjectVisibleWorld(m))
    );
    for (const rec of facades) {
      const box = computeRecordWorldBox(rec);
      if (box.isEmpty()) continue;
      const sz = box.getSize(new THREE.Vector3());
      const dims = [Math.round(sz.x), Math.round(sz.y), Math.round(sz.z)].sort((a, b) => b - a);
      if (dims[0] < 80 || dims[1] < 80) continue;
      const center = box.getCenter(new THREE.Vector3());
      // Слегка выносим к передней стороне фасада
      center.z = box.max.z + 4;
      const el = document.createElement('div');
      el.className = 'autodims-pill';
      el.textContent = `${dims[1]} × ${dims[0]}`;
      layer.append(el);
      items.push({ worldPos: center, el });
    }
  }

  function updatePositions() {
    if (!active || items.length === 0) return;
    for (const it of items) {
      const scr = projectToScreen(it.worldPos);
      if (!scr || scr.z > 1) {
        it.el.style.display = 'none';
      } else {
        it.el.style.display = 'block';
        it.el.style.left = `${scr.x}px`;
        it.el.style.top = `${scr.y}px`;
      }
    }
  }

  function setActive(val) {
    active = Boolean(val);
    rebuild();
    if (active) showBanner('Авторазмеры включены: размеры фасадов и проёмы при клике на полку', 2600);
  }

  return {
    isActive: () => active,
    setActive,
    toggle: () => setActive(!active),
    rebuild,
    updatePositions,
  };
}

/**
 * ===== ПОИСК ДЕТАЛИ ПО QR-КОДУ С БУМАЖНОЙ БИРКИ (TSC TE310 / KUZNECOV_100x50.brx) =====
 */
export function createQrScannerController({ allNodeRecords, selectRecord, focusCameraOnRecord, showBanner }) {
  const modal = document.getElementById('qr-modal');
  const closeBtn = document.getElementById('qr-close-btn');
  const video = document.getElementById('qr-video');
  const statusEl = document.getElementById('qr-cam-status');
  const manualInput = document.getElementById('qr-manual-input');
  const manualBtn = document.getElementById('qr-manual-btn');

  let stream = null;
  let rafId = null;
  let detector = null;

  function findPartByCode(rawCode) {
    const clean = String(rawCode || '').trim();
    if (!clean) return false;
    // Из кода вида "12_510X380" или "12_510X380_Bok" или "Поз. 106" извлекаем токен позиции
    const firstToken = clean.replace(/^поз\.?\s*|^#/i, '').split(/[_\s/\\]+/)[0].trim().toLowerCase();
    const fullLower = clean.toLowerCase();

    const exactPos = allNodeRecords.find(
      (r) => r.meshes && r.meshes.length > 0 && r.pos && (String(r.pos).toLowerCase() === firstToken || String(r.pos).toLowerCase() === fullLower)
    );
    const byName = !exactPos && allNodeRecords.find(
      (r) => r.meshes && r.meshes.length > 0 && (r.name || '').toLowerCase().includes(fullLower)
    );
    const found = exactPos || byName;
    if (!found) {
      showBanner(`Деталь с кодом «${clean}» не найдена в этой модели`, 2600);
      return false;
    }
    close();
    selectRecord(found);
    focusCameraOnRecord(found);
    showBanner(`Найдена по QR: ${found.pos ? `[Поз. ${found.pos}] ` : ''}${found.name}`, 3000);
    return true;
  }

  function stopCamera() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    if (stream) {
      for (const tr of stream.getTracks()) tr.stop();
      stream = null;
    }
    if (video) video.srcObject = null;
  }

  async function open() {
    if (!modal) return;
    modal.classList.remove('hidden');
    manualInput.value = '';
    statusEl.textContent = 'Запрос доступа к камере…';

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        statusEl.textContent = 'Камера недоступна — введите номер позиции ниже';
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();

      if ('BarcodeDetector' in window) {
        detector = new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'ean_13'] });
        statusEl.textContent = 'Наведите камеру на QR-код или штрихкод бирки';
        const scanLoop = async () => {
          if (!stream) return;
          try {
            const codes = await detector.detect(video);
            if (codes && codes.length > 0 && codes[0].rawValue) {
              if (findPartByCode(codes[0].rawValue)) return;
            }
          } catch {}
          rafId = requestAnimationFrame(scanLoop);
        };
        rafId = requestAnimationFrame(scanLoop);
      } else {
        statusEl.textContent = 'Автосканер не поддерживается браузером — введите номер позиции ниже';
      }
    } catch {
      statusEl.textContent = 'Нет доступа к камере — введите номер позиции с бирки ниже';
    }
  }

  function close() {
    stopCamera();
    if (modal) modal.classList.add('hidden');
  }

  closeBtn?.addEventListener('click', close);
  modal?.addEventListener('click', (e) => { if (e.target === modal) close(); });
  manualBtn?.addEventListener('click', () => findPartByCode(manualInput.value));
  manualInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') findPartByCode(manualInput.value); });

  return { open, close, isOpen: () => modal && !modal.classList.contains('hidden') };
}

/**
 * ===== ВИДОИСКАТЕЛЬ ДЛЯ AI-РЕНДЕРА (1:1 / 4:3 / 16:9 / 9:16 + АВТОПРОМПТ) =====
 */
export function createAiViewfinderController({ renderer, scene, getCamera, getSceneMeta, getMaterialsList, showBanner }) {
  const overlay = document.getElementById('ai-frame-overlay');
  const box = document.getElementById('ai-frame-box');
  const labelEl = document.getElementById('ai-frame-label');
  const styleSel = document.getElementById('ai-style-sel');
  const captureBtn = document.getElementById('btn-ai-capture');
  const closeBtn = document.getElementById('btn-ai-close');
  const ratioBtns = Array.from(document.querySelectorAll('[data-ai-ratio]'));

  let curRatio = '4:3';

  const STYLE_PROMPTS = {
    minimal: 'современный минималистичный интерьер, мягкий дневной свет из окна, спокойные матовые стены, чистая архитектурная визуализация',
    scandi: 'светлый скандинавский интерьер, тёплый дубовый паркет, белые матовые стены, естественный рассеянный свет, уютный декор',
    neoclassic: 'тёплая современная неоклассика, молдинги на светлых стенах, мягкое тёплое освещение 3500K, благородные фактуры, журнал AD',
    loft: 'уютный современный лофт, светлый микроцемент на стенах, тёплая архитектурная подсветка, натуральное дерево',
    catalog: 'студийная съёмка на чистом нейтрально-белом фоне, мягкие естественные тени на полу, фотореализм для каталога и маркетплейса',
  };

  function layoutBox() {
    if (!box) return;
    const [rw, rh] = curRatio.split(':').map(Number);
    const maxW = Math.min(window.innerWidth - 48, 860);
    const maxH = Math.min(window.innerHeight - 230, 560);
    let w = maxW;
    let h = (w * rh) / rw;
    if (h > maxH) {
      h = maxH;
      w = (h * rw) / rh;
    }
    box.style.width = `${Math.round(w)}px`;
    box.style.height = `${Math.round(h)}px`;
    if (labelEl) labelEl.textContent = `Кадр ${curRatio} — покрутите 3D-модель, чтобы красиво вписать её в рамку`;
  }

  function open() {
    if (!overlay) return;
    overlay.classList.remove('hidden');
    layoutBox();
  }

  function close() {
    if (overlay) overlay.classList.add('hidden');
  }

  ratioBtns.forEach((b) => {
    b.addEventListener('click', () => {
      curRatio = b.dataset.aiRatio;
      ratioBtns.forEach((x) => x.classList.toggle('active', x === b));
      layoutBox();
    });
  });

  window.addEventListener('resize', () => {
    if (overlay && !overlay.classList.contains('hidden')) layoutBox();
  });

  captureBtn?.addEventListener('click', async () => {
    const cam = getCamera();
    renderer.render(scene, cam);
    const cRect = renderer.domElement.getBoundingClientRect();
    const bRect = box.getBoundingClientRect();
    const dpr = renderer.getPixelRatio ? renderer.getPixelRatio() : (window.devicePixelRatio || 1);

    const sx = Math.max(0, (bRect.left - cRect.left) * dpr);
    const sy = Math.max(0, (bRect.top - cRect.top) * dpr);
    const sw = Math.min(renderer.domElement.width - sx, bRect.width * dpr);
    const sh = Math.min(renderer.domElement.height - sy, bRect.height * dpr);

    const out = document.createElement('canvas');
    out.width = Math.round(sw);
    out.height = Math.round(sh);
    out.getContext('2d').drawImage(renderer.domElement, sx, sy, sw, sh, 0, 0, out.width, out.height);

    const meta = getSceneMeta() || {};
    const mats = (getMaterialsList() || []).filter((n) => n && !/стен|пол$|рассеиват/i.test(n)).slice(0, 8);
    const styleText = STYLE_PROMPTS[styleSel?.value || 'minimal'] || STYLE_PROMPTS.minimal;
    const promptText = `Фотореалистичная интерьерная визуализация мебели «${meta.title || 'Проект мебели'}» строго по приложенному 3D-референсу (сохранить 100% геометрию, пропорции, количество фасадов, фрезеровку и ручки без изменений). Материалы: ${mats.join(', ') || 'по референсу'}. Стиль: ${styleText}. Снято на полнокадровую камеру 35 мм, естественные мягкие тени, высокое качество, формат ${curRatio}.`;

    const a = document.createElement('a');
    a.download = `ai_frame_${(meta.slug || 'model')}_${curRatio.replace(':', 'x')}.png`;
    a.href = out.toDataURL('image/png');
    a.click();

    try {
      await navigator.clipboard.writeText(promptText);
      showBanner('Кадр PNG скачан + AI-промпт скопирован в буфер! Вставьте в нейросеть ✨', 3800);
    } catch {
      showBanner('Кадр PNG сохранён!', 2200);
    }
    close();
  });

  closeBtn?.addEventListener('click', close);

  return { open, close, isOpen: () => overlay && !overlay.classList.contains('hidden') };
}

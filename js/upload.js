import { parseB3DArrayBuffer } from './b3d-parser-browser.js';

const API_BASE = 'https://api.github.com';
const STORAGE_KEY_SESSION = 'mebel3d_staff_session_v2';

const TRANSLIT = {
  а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',
  к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',
  х:'h',ц:'ts',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya',
};

let publicConfig = null;
let gh = null; // { owner, repo, branch, baseUrl, token }
let staffName = '';
let staffLogin = '';
let onlyMineFilter = false;
let allModels = [];
let pendingFile = null;
let replaceSlug = null;
let cehUploadSlug = null;

function isOwnModel(m) {
  if (!m) return false;
  if (m.authorLogin && staffLogin && String(m.authorLogin).toLowerCase() === staffLogin.toLowerCase()) return true;
  if (m.author && staffName && String(m.author).trim().toLowerCase() === staffName.trim().toLowerCase()) return true;
  return false;
}

function sanitizeDocName(filename) {
  const m = String(filename || '').match(/(\.[^.]+)$/);
  const ext = m ? m[1].toLowerCase() : '';
  const allowed = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.dxf']);
  if (!allowed.has(ext)) throw new Error('Поддерживаются чертежи: .pdf, .png, .jpg, .webp, .dxf');
  const rawBase = String(filename).slice(0, -ext.length);
  const cleanBase = rawBase.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 110);
  if (!cleanBase) throw new Error('Некорректное имя файла');
  return { file: `${cleanBase}${ext}`, name: cleanBase, ext, kind: ext === '.pdf' ? 'pdf' : (ext === '.dxf' ? 'dxf' : 'image') };
}

async function fetchModelExtras(slug) {
  const f = await getRepoFile(`models/${slug}/extras.json`);
  if (!f || !f.content) return { data: { hasCeh: false, cehUrl: '', docs: [] }, sha: null };
  try {
    const parsed = JSON.parse(base64ToStr(f.content));
    return {
      data: {
        hasCeh: Boolean(parsed.hasCeh),
        cehUrl: parsed.cehUrl || (parsed.hasCeh ? `models/${encodeURIComponent(slug)}/ceh.html` : ''),
        docs: Array.isArray(parsed.docs) ? parsed.docs : [],
      },
      sha: f.sha,
    };
  } catch {
    return { data: { hasCeh: false, cehUrl: '', docs: [] }, sha: f.sha };
  }
}

async function saveModelExtras(slug, nextData, knownSha) {
  const payload = {
    hasCeh: Boolean(nextData.hasCeh),
    cehUrl: nextData.hasCeh ? `models/${encodeURIComponent(slug)}/ceh.html` : '',
    docs: Array.isArray(nextData.docs) ? nextData.docs : [],
    updatedAt: new Date().toISOString(),
  };
  await putRepoFile(
    `models/${slug}/extras.json`,
    strToBase64(JSON.stringify(payload, null, 2)),
    `${staffName}: update extras.json (${slug})`,
    knownSha || undefined
  );
  await saveModelsIndex(
    (list) => list.map((x) => (x.slug === slug ? { ...x, hasCeh: payload.hasCeh, docsCount: payload.docs.length, updatedAt: payload.updatedAt } : x)),
    `${staffName}: update counters (${slug})`
  );
  return payload;
}

async function uploadDocForModel(slug, fileObj) {
  const info = sanitizeDocName(fileObj.name);
  const bytes = new Uint8Array(await fileObj.arrayBuffer());
  await putRepoFile(`models/${slug}/docs/${info.file}`, bytesToBase64(bytes), `${staffName}: add doc ${info.file} (${slug})`);
  const { data, sha } = await fetchModelExtras(slug);
  const url = `models/${encodeURIComponent(slug)}/docs/${encodeURIComponent(info.file)}`;
  const nextDocs = data.docs.filter((d) => d.file !== info.file);
  nextDocs.push({ file: info.file, name: info.name, ext: info.ext, kind: info.kind, size: bytes.length, url });
  nextDocs.sort((a, b) => a.file.localeCompare(b.file, 'ru'));
  return await saveModelExtras(slug, { ...data, docs: nextDocs }, sha);
}

async function deleteDocForModel(slug, filename) {
  await deleteRepoFile(`models/${slug}/docs/${filename}`, `${staffName}: remove doc ${filename} (${slug})`);
  const { data, sha } = await fetchModelExtras(slug);
  const nextDocs = data.docs.filter((d) => d.file !== filename);
  return await saveModelExtras(slug, { ...data, docs: nextDocs }, sha);
}

async function uploadCehForModel(slug, fileObj) {
  let htmlText = await fileObj.text();
  const viewerUrl = `${gh.baseUrl.replace(/\/+$/, '')}/m/${encodeURIComponent(slug)}/`;
  if (htmlText.includes('/*__CLOUD_VIEWER_URL__*/""')) {
    htmlText = htmlText.replace('/*__CLOUD_VIEWER_URL__*/""', JSON.stringify(viewerUrl));
  }
  await putRepoFile(`models/${slug}/ceh.html`, strToBase64(htmlText), `${staffName}: upload ceh.html (${slug})`);
  const { data, sha } = await fetchModelExtras(slug);
  return await saveModelExtras(slug, { ...data, hasCeh: true }, sha);
}

async function deleteCehForModel(slug) {
  await deleteRepoFile(`models/${slug}/ceh.html`, `${staffName}: remove ceh.html (${slug})`);
  const { data, sha } = await fetchModelExtras(slug);
  return await saveModelExtras(slug, { ...data, hasCeh: false }, sha);
}

async function updateOwnModelMeta(slug, { title, note }) {
  const prev = allModels.find((x) => x.slug === slug);
  if (!prev || !isOwnModel(prev)) throw new Error('Редактировать можно только свои проекты');
  const nextTitle = (title && title.trim()) || prev.title;
  const nextNote = note !== undefined ? String(note).trim() : (prev.note || '');
  const updated = { ...prev, title: nextTitle, note: nextNote, updatedAt: new Date().toISOString() };

  // Обновляем страницу m/<slug>/index.html
  const html = await buildStaticModelHtml(updated);
  await putRepoFile(`m/${slug}/index.html`, strToBase64(html), `${staffName}: update meta (${slug})`);

  // Обновляем meta внутри scene.json
  const sceneFile = await getRepoFile(`models/${slug}/scene.json`);
  if (sceneFile && sceneFile.content) {
    try {
      const sceneObj = JSON.parse(base64ToStr(sceneFile.content));
      sceneObj.meta = { ...(sceneObj.meta || {}), title: nextTitle, note: nextNote };
      await putRepoFile(`models/${slug}/scene.json`, strToBase64(JSON.stringify(sceneObj)), `${staffName}: update scene meta (${slug})`, sceneFile.sha);
    } catch {}
  }

  await saveModelsIndex((list) => list.map((x) => (x.slug === slug ? updated : x)), `${staffName}: update index meta (${slug})`);
  return updated;
}

const toastEl = document.getElementById('toast');
let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 3400);
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function makeSlug(title) {
  const base = String(title || 'project')
    .toLowerCase()
    .split('')
    .map((ch) => (TRANSLIT[ch] !== undefined ? TRANSLIT[ch] : ch))
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const randBytes = new Uint8Array(3);
  crypto.getRandomValues(randBytes);
  const rand = Array.from(randBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return base ? `${base}-${rand}` : rand;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function strToBase64(str) {
  return bytesToBase64(new TextEncoder().encode(str));
}

function base64ToBytes(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function base64ToStr(b64) {
  return new TextDecoder('utf-8').decode(base64ToBytes(b64));
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function decryptTeamRecord(record, normLogin, password, iterations = 100000) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(`${normLogin}:${password}`),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: base64ToBytes(record.s),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(record.i) },
    aesKey,
    base64ToBytes(record.d)
  );
  return JSON.parse(new TextDecoder('utf-8').decode(plainBuf));
}

async function fetchTeamAccessFile() {
  const res = await fetch(`./team-access.json?v=${Date.now()}`);
  if (!res.ok) return null;
  return await res.json();
}

async function ghFetch(method, endpoint, body) {
  const headers = {
    Authorization: `Bearer ${gh.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const opts = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${API_BASE}${endpoint}`, opts);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  return { ok: res.ok, status: res.status, data };
}

async function getRepoFile(repoPath) {
  const enc = repoPath.split('/').map(encodeURIComponent).join('/');
  const res = await ghFetch(
    'GET',
    `/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${enc}?ref=${encodeURIComponent(gh.branch)}&_=${Date.now()}`
  );
  if (!res.ok) return null;
  return res.data;
}

async function putRepoFile(repoPath, base64Content, message, knownSha) {
  const enc = repoPath.split('/').map(encodeURIComponent).join('/');
  const endpoint = `/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${enc}`;
  let sha = knownSha;
  if (!sha) {
    const existing = await getRepoFile(repoPath);
    if (existing?.sha) sha = existing.sha;
  }
  const payload = { message, content: base64Content, branch: gh.branch };
  if (sha) payload.sha = sha;
  const res = await ghFetch('PUT', endpoint, payload);
  if (!res.ok) {
    throw new Error(`Ошибка GitHub (${repoPath}): ${res.data?.message || res.status}`);
  }
  return res.data;
}

async function deleteRepoFile(repoPath, message) {
  const existing = await getRepoFile(repoPath);
  if (!existing?.sha) return;
  const enc = repoPath.split('/').map(encodeURIComponent).join('/');
  await ghFetch(
    'DELETE',
    `/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents/${enc}`,
    { message, sha: existing.sha, branch: gh.branch }
  );
}

async function buildStaticModelHtml(meta) {
  const brandName = publicConfig?.brand?.name || '3D-просмотр';
  const baseUrl = gh.baseUrl.replace(/\/+$/, '');
  const thumbUrl = meta.hasThumb ? `${baseUrl}/models/${encodeURIComponent(meta.slug)}/thumb.png` : '';
  const pageTitle = `${meta.title} — ${brandName}`;
  const desc = meta.note || `Интерактивный 3D-просмотр проекта «${meta.title}»`;

  const ver = Date.now();
  try {
    const tplRes = await fetch(`./viewer-template.html?v=${ver}`);
    if (tplRes.ok) {
      let tpl = await tplRes.text();
      if (tpl.includes('__MODEL_SLUG__')) {
        return tpl
          .replace(/__PAGE_TITLE__/g, escapeHtml(pageTitle))
          .replace(/__OG_TITLE__/g, escapeHtml(meta.title))
          .replace(/__OG_DESC__/g, escapeHtml(desc))
          .replace(/__OG_IMAGE__/g, escapeHtml(thumbUrl))
          .replace(/__MODEL_SLUG__/g, escapeHtml(meta.slug))
          .replace(/__VIEWER_MODE__/g, 'static')
          .replace(/__BASE_PATH__/g, '../../')
          .replace(/href="\/css\/style\.css[^"]*"/g, `href="../../css/style.css?v=${ver}"`)
          .replace(/src="\/js\/viewer\.js[^"]*"/g, `src="../../js/viewer.js?v=${ver}"`);
      }
    }
  } catch {}
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <title>${escapeHtml(pageTitle)}</title>
  <meta property="og:title" content="${escapeHtml(meta.title)}" />
  <meta property="og:description" content="${escapeHtml(desc)}" />
  <meta property="og:image" content="${escapeHtml(thumbUrl)}" />
  <meta property="og:type" content="website" />
  <link rel="stylesheet" href="../../css/style.css?v=${ver}" />
  <script type="importmap">
    {
      "imports": {
        "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js",
        "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/"
      }
    }
  </script>
</head>
<body class="viewer-body" data-slug="${escapeHtml(meta.slug)}" data-mode="static" data-base="../../">
  <div id="loader" class="loader-overlay"><div class="spinner"></div><div id="loader-text" style="font-weight:600;color:#374151">Загрузка 3D-модели…</div></div>
  <div id="canvas-wrap"></div>
  <div id="viewcube-wrap" class="viewcube-wrap" title="Кликните по грани или углу куба (или перетащите для вращения)">
    <button id="btn-fit" class="viewcube-home" type="button" title="Вписать в экран (3D изометрия)">⌂</button>
    <canvas id="viewcube-canvas"></canvas>
    <div class="nav-mini-rail">
      <button id="btn-help" class="nav-mini-btn" type="button" title="Справка по управлению">?</button>
      <button id="btn-pan-mode" class="nav-mini-btn" type="button" title="Режим перемещения одним пальцем (вверх/вниз/влево/вправо)"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/></svg></button>
      <button id="btn-zoom-in" class="nav-mini-btn" type="button" title="Приблизить">+</button>
      <button id="btn-zoom-out" class="nav-mini-btn" type="button" title="Отдалить">−</button>
    </div>
  </div>
  <header class="topbar">
    <div class="brand-card"><div class="brand-dot" id="brand-initials">3D</div><div class="brand-meta"><div class="brand-title" id="model-title">Загрузка…</div><div class="brand-sub" id="brand-name">3D-просмотр проекта</div></div></div>
    <div class="top-actions" id="top-actions"><a id="btn-contact" class="pill-btn primary" href="#" target="_blank" rel="noopener" style="display:none"><span>Связаться</span></a><button id="btn-panel" class="pill-btn" title="Состав, поиск и материалы"><span>Состав</span></button></div>
  </header>
  <button id="btn-show-all" class="show-all-fab hidden" type="button">Показать все</button>
  <div id="status-banner" class="status-banner hidden"></div>
  <div id="note-box" class="note-box hidden"></div>
  <section id="part-card" class="part-card hidden">
    <div class="part-card-head"><div style="min-width:0"><div class="part-card-title"><span id="pc-pos" class="part-pos-badge" style="display:none"></span><span id="pc-name">Деталь</span></div><div id="pc-block" class="part-card-block" style="display:none"></div></div><button id="pc-close" class="panel-close" type="button" title="Снять выделение (Esc)">×</button></div>
    <div class="part-kv">
      <div class="part-kv-row"><span class="part-kv-label">Материал</span><span class="part-kv-val"><span id="pc-swatch" class="tree-swatch"></span><span id="pc-mat">—</span></span></div>
      <div class="part-kv-row"><span class="part-kv-label">Габариты</span><span class="part-kv-val" id="pc-dims">—</span></div>
      <div class="part-kv-row" id="pc-edges-row" style="display:none"><span class="part-kv-label">Кромка</span><span class="part-kv-val" id="pc-edges">—</span></div>
    </div>
    <div class="part-card-actions"><button id="pc-hide" class="mini-btn" type="button">Скрыть</button><button id="pc-isolate" class="mini-btn" type="button">Изолировать</button><button id="pc-zoom" class="mini-btn primary" type="button">Приблизить</button><button id="pc-anim" class="mini-btn" type="button" style="display:none">Открыть</button></div>
  </section>
  <section id="view-popover" class="dock-popover hidden">
    <div class="pop-title"><span>Отображение</span><button id="btn-view-close" class="panel-close" type="button">×</button></div>
    <div class="chip-row"><button class="chip-btn active" id="btn-edges" type="button">Контуры</button><button class="chip-btn" id="btn-wireframe" type="button">Каркас</button><button class="chip-btn" id="btn-xray" type="button">Прозрачно</button><button class="chip-btn active" id="btn-textures" type="button">Текстуры</button><button class="chip-btn" id="btn-holes" type="button" style="display:none">Присадка</button></div>
    <div class="pop-title" style="margin-top:2px"><span>Освещение</span></div>
    <div class="chip-row"><button class="chip-btn" data-light="soft" type="button">Мягкий</button><button class="chip-btn active" data-light="studio" type="button">Студийный</button><button class="chip-btn" data-light="contrast" type="button">Контрастный</button></div>
    <div class="light-slider-row"><span>Яркость</span><input id="sl-brightness" type="range" min="60" max="170" value="108" /><span id="val-brightness">108%</span></div>
  </section>
  <section id="bg-popover" class="dock-popover compact hidden">
    <div class="pop-title"><span>Цвет фона</span><button id="btn-bg-close" class="panel-close" type="button">×</button></div>
    <div class="bg-swatches"><button class="bg-dot" data-bg="white" title="Белый" style="background:#f8fafc"></button><button class="bg-dot active" data-bg="gray" title="Серый" style="background:#e3e7ee"></button><button class="bg-dot" data-bg="blue" title="Голубой" style="background:#d9e8f7"></button><button class="bg-dot" data-bg="dark" title="Чёрный (тёмная тема)" style="background:#181c24"></button></div>
  </section>
  <section id="clip-panel" class="clip-panel hidden">
    <div class="clip-head"><span>Разрез модели</span><div style="display:flex;gap:6px;align-items:center"><button id="btn-clip-reset" class="clip-reset" type="button">Сбросить</button><button id="btn-clip-close" class="panel-close" type="button" title="Закрыть">×</button></div></div>
    <div class="clip-axis"><div class="clip-axis-head"><span>Ось X (слева — справа)</span><span id="clip-x-val">0 — 100%</span></div><div class="dual-range"><div class="dual-track"></div><div class="dual-fill" id="clip-x-fill"></div><input id="clip-x-min" type="range" min="0" max="1000" value="0" /><input id="clip-x-max" type="range" min="0" max="1000" value="1000" /></div></div>
    <div class="clip-axis"><div class="clip-axis-head"><span>Ось Y (снизу — сверху)</span><span id="clip-y-val">0 — 100%</span></div><div class="dual-range"><div class="dual-track"></div><div class="dual-fill" id="clip-y-fill"></div><input id="clip-y-min" type="range" min="0" max="1000" value="0" /><input id="clip-y-max" type="range" min="0" max="1000" value="1000" /></div></div>
    <div class="clip-axis"><div class="clip-axis-head"><span>Ось Z (сзади — спереди)</span><span id="clip-z-val">0 — 100%</span></div><div class="dual-range"><div class="dual-track"></div><div class="dual-fill" id="clip-z-fill"></div><input id="clip-z-min" type="range" min="0" max="1000" value="0" /><input id="clip-z-max" type="range" min="0" max="1000" value="1000" /></div></div>
  </section>
  <aside id="side-panel" class="side-panel hidden">
    <div class="panel-header"><div class="panel-tabs"><button class="panel-tab active" data-tab="objects">Состав</button><button class="panel-tab" data-tab="materials">Материалы</button></div><button id="btn-close-panel" class="panel-close" title="Закрыть">×</button></div>
    <div class="panel-tools" id="panel-objects-tools"><input id="tree-search" class="panel-search" type="search" placeholder="Поиск по позиции (12) или названию…" /><div class="seg-switch"><button class="seg-btn active" id="mode-part-btn" type="button">Клик: Деталь</button><button class="seg-btn" id="mode-block-btn" type="button">Клик: Блок</button><button class="seg-btn" id="panel-show-all-btn" type="button" style="flex:0.75">Все</button></div></div>
    <div class="panel-body" id="panel-objects"></div>
    <div class="panel-body" id="panel-materials" style="display:none"></div>
  </aside>
  <div id="help-modal-bg" class="help-modal-bg hidden"><div class="help-modal"><h3><span>Управление 3D-просмотрщиком</span><button id="btn-help-close" class="panel-close" type="button">×</button></h3><div class="help-list"><div><b>Вращение:</b> левая кнопка мыши (или 1 палец на экране)</div><div><b>Сдвиг:</b> правая кнопка мыши (или 2 пальца)</div><div><b>Масштаб:</b> колёсико мыши (или щипок 2 пальцами)</div><div><b>Клик по детали:</b> подсветка, размеры, материал, «Скрыть / Изолировать / Приблизить»</div><div><b>Двойной клик по дверце/ящику:</b> открыть или закрыть элемент</div><div><b>Видовой куб:</b> клик по грани или углу — плавный перелёт; домик ⌂ — вписать</div><div><b>Линейка:</b> «По точкам» (магнит к углам), «По осям» (Shift), «Между» (расстояние между деталями), «Габариты» (Ш × В × Г)</div><div><b>Esc:</b> снять выделение или закрыть активный инструмент</div></div></div></div>
  <nav class="dock"><button class="dock-btn" id="btn-anim" style="display:none">Открыть</button><button class="dock-btn" id="btn-view-pop">Вид</button><button class="dock-btn" id="btn-clip">Разрез</button><button class="dock-btn" id="btn-ruler">Линейка</button><div class="dock-sep"></div><button class="dock-btn" id="btn-bg-pop">Фон</button><button class="dock-btn" id="btn-shot">Фото</button></nav>
  <script type="module" src="../../js/viewer.js?v=${ver}"></script>
</body>
</html>`;
}

// Чтение и атомарное обновление общего списка проектов models/index.json
async function fetchModelsIndex() {
  const file = await getRepoFile('models/index.json');
  if (!file || !file.content) return { list: [], sha: null };
  try {
    const parsed = JSON.parse(base64ToStr(file.content));
    return { list: Array.isArray(parsed) ? parsed : [], sha: file.sha };
  } catch {
    return { list: [], sha: file.sha };
  }
}

async function saveModelsIndex(updater, commitMsg) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { list, sha } = await fetchModelsIndex();
    const nextList = updater(list);
    try {
      await putRepoFile('models/index.json', strToBase64(JSON.stringify(nextList, null, 2)), commitMsg, sha || undefined);
      allModels = nextList;
      return nextList;
    } catch (err) {
      if (attempt === 2) throw err;
    }
  }
}

function setProgress(pct, text) {
  const bar = document.getElementById('progress-bar');
  const fill = document.getElementById('progress-fill');
  const st = document.getElementById('upload-status');
  if (pct === null) {
    bar.style.display = 'none';
    st.textContent = text || '';
  } else {
    bar.style.display = 'block';
    fill.style.width = `${pct}%`;
    st.textContent = text || '';
  }
}

async function publishB3DFile(file, { title, note, existingSlug }) {
  setProgress(10, 'Разбираем геометрию .b3d в браузере…');
  const ab = await file.arrayBuffer();
  const parsed = await parseB3DArrayBuffer(ab);

  const baseName = file.name.replace(/\.(b3d|f3d)$/i, '');
  const finalTitle = (title && title.trim()) || parsed.meta.name || baseName || 'Проект мебели';
  const slug = existingSlug || makeSlug(finalTitle);
  const now = new Date().toISOString();
  const publicUrl = `${gh.baseUrl.replace(/\/+$/, '')}/m/${encodeURIComponent(slug)}/`;

  const prev = existingSlug ? allModels.find((x) => x.slug === existingSlug) : null;
  const meta = {
    slug,
    title: finalTitle,
    note: note !== undefined ? note.trim() : (prev?.note || ''),
    author: staffName || prev?.author || 'Команда',
    authorLogin: staffLogin || prev?.authorLogin || '',
    originalFilename: file.name,
    hasThumb: Boolean(parsed.thumbnail),
    hasCeh: Boolean(prev?.hasCeh),
    docsCount: prev?.docsCount || 0,
    meshCount: parsed.meta.meshCount,
    animCount: parsed.meta.animCount,
    materialCount: parsed.meta.materialCount,
    publicUrl,
    createdAt: prev?.createdAt || now,
    updatedAt: now,
  };

  setProgress(35, 'Загружаем 3D-сцену в облако…');
  const sceneJson = JSON.stringify({
    meta,
    materials: parsed.materials,
    furnMeshes: parsed.furnMeshes || {},
    furnHoles: parsed.furnHoles || {},
    nodes: parsed.nodes,
  });
  await putRepoFile(`models/${slug}/scene.json`, strToBase64(sceneJson), `${staffName}: scene ${slug}`);

  if (parsed.thumbnail) {
    setProgress(60, 'Загружаем превью…');
    await putRepoFile(`models/${slug}/thumb.png`, bytesToBase64(parsed.thumbnail), `${staffName}: thumb ${slug}`);
  }

  setProgress(80, 'Создаём страницу для клиента…');
  const html = await buildStaticModelHtml(meta);
  await putRepoFile(`m/${slug}/index.html`, strToBase64(html), `${staffName}: page ${slug}`);

  setProgress(92, 'Обновляем общий список проектов…');
  await saveModelsIndex((list) => {
    const filtered = list.filter((x) => x.slug !== slug);
    filtered.unshift(meta);
    return filtered;
  }, `${staffName}: update index (${slug})`);

  setProgress(null, '');
  return meta;
}

// ===== UI =====
const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const selectedFileEl = document.getElementById('selected-file');
const titleInput = document.getElementById('title-input');
const noteInput = document.getElementById('note-input');
const uploadBtn = document.getElementById('upload-btn');
const replaceInput = document.getElementById('replace-input');
const searchInput = document.getElementById('search-input');
const authorFilter = document.getElementById('author-filter');

function selectFile(file) {
  if (!file) return;
  pendingFile = file;
  selectedFileEl.innerHTML = `Выбран файл: <strong>${escapeHtml(file.name)}</strong> (${(file.size / 1024).toFixed(0)} КБ)`;
  if (!titleInput.value.trim()) titleInput.value = file.name.replace(/\.(b3d|f3d)$/i, '');
  uploadBtn.disabled = false;
}

dropZone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => selectFile(fileInput.files[0]));
dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('dragover'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  if (e.dataTransfer.files[0]) selectFile(e.dataTransfer.files[0]);
});

uploadBtn.addEventListener('click', async () => {
  if (!pendingFile) return;
  uploadBtn.disabled = true;
  try {
    const meta = await publishB3DFile(pendingFile, {
      title: titleInput.value,
      note: noteInput.value,
    });
    try { await navigator.clipboard.writeText(meta.publicUrl); } catch {}
    toast('Опубликовано 24/7! Постоянная ссылка скопирована (станет доступна через ~20–40 сек)');
    pendingFile = null;
    fileInput.value = '';
    titleInput.value = '';
    noteInput.value = '';
    selectedFileEl.textContent = 'Разбор идёт прямо в вашем браузере — исходный .b3d остаётся на ПК';
    renderModels();
  } catch (err) {
    setProgress(null, 'Ошибка: ' + err.message);
    uploadBtn.disabled = false;
  }
});

replaceInput.addEventListener('change', async () => {
  const file = replaceInput.files[0];
  if (!file || !replaceSlug) return;
  try {
    const meta = await publishB3DFile(file, { existingSlug: replaceSlug });
    toast(`Проект «${meta.title}» обновлён по старой ссылке!`);
    renderModels();
  } catch (err) {
    setProgress(null, '');
    toast('Ошибка обновления: ' + err.message);
  } finally {
    replaceInput.value = '';
    replaceSlug = null;
  }
});

function fmtDate(iso) {
  return new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function updateAuthorFilter() {
  const current = authorFilter.value;
  const authors = Array.from(new Set(allModels.map((m) => m.author).filter(Boolean))).sort();
  authorFilter.innerHTML = '<option value="">Все сотрудники</option>';
  for (const a of authors) {
    const opt = document.createElement('option');
    opt.value = a;
    opt.textContent = a;
    if (a === current) opt.selected = true;
    authorFilter.append(opt);
  }
}

function renderModels() {
  updateAuthorFilter();
  const q = searchInput.value.trim().toLowerCase();
  const author = authorFilter.value;
  const filtered = allModels.filter((m) => {
    if (onlyMineFilter && !isOwnModel(m)) return false;
    if (author && m.author !== author) return false;
    if (q && !`${m.title} ${m.note || ''} ${m.author || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });

  document.getElementById('models-count').textContent = `Проектов: ${filtered.length} из ${allModels.length}`;
  const grid = document.getElementById('models-grid');
  grid.innerHTML = '';

  if (filtered.length === 0) {
    grid.innerHTML = '<div style="color:var(--muted);padding:12px">Проектов по этому фильтру пока нет. Перетащите файл .b3d выше.</div>';
    return;
  }

  const baseUrl = gh.baseUrl.replace(/\/+$/, '');
  for (const m of filtered) {
    const own = isOwnModel(m);
    const link = m.publicUrl || `${baseUrl}/m/${encodeURIComponent(m.slug)}/`;
    const clientLink = `${link}${link.includes('?') ? '&' : '?'}mode=client`;
    const cehLink = `${baseUrl}/models/${encodeURIComponent(m.slug)}/ceh.html`;
    const thumb = m.hasThumb ? `./models/${encodeURIComponent(m.slug)}/thumb.png?t=${encodeURIComponent(m.updatedAt)}` : '';
    const card = document.createElement('article');
    card.className = 'card model-card';
    card.innerHTML = `
      <div class="model-thumb">
        <span class="author-tag">${escapeHtml(m.author || 'Команда')}</span>
        ${own ? '<span class="own-tag">Мой проект</span>' : ''}
        ${thumb ? `<img src="${thumb}" alt="" onerror="this.style.display='none'">` : '<span style="color:var(--muted)">Нет превью</span>'}
      </div>
      <div class="model-body">
        <h3 class="model-title">${escapeHtml(m.title)}</h3>
        ${m.note ? `<div style="font-size:13px;color:#374151">${escapeHtml(m.note)}</div>` : ''}
        <div class="model-meta">
          <span>Деталей: ${m.meshCount || 0}</span>
          ${m.animCount ? `<span>• Анимаций: ${m.animCount}</span>` : ''}
          <span>• ${fmtDate(m.updatedAt)}</span>
          ${!own ? '<span style="color:#64748b">• только просмотр</span>' : ''}
        </div>
        <div class="model-actions">
          <button class="btn primary copy-btn" title="Цеховая ссылка с позициями, сметой и чертежами">Ссылка 24/7 (Цех)</button>
          <button class="btn copy-client-btn" style="background:#0f766e;color:#fff;border-color:#0f766e" title="Чистая ссылка для клиента (только 3D и подбор цветов)">👤 Для клиента</button>
          <a class="btn" href="${link}" target="_blank" rel="noopener">Открыть 3D</a>
          ${m.hasCeh ? `<a class="btn" href="${cehLink}" target="_blank" rel="noopener" style="background:#1e293b;color:#fff;border-color:#1e293b">🏭 Цех</a>` : ''}
          ${own ? `
            <button class="btn docs-toggle-btn" style="border-color:#2563eb;color:#1d4ed8">📄 Чертежи${m.docsCount ? ` (${m.docsCount})` : ''}</button>
            <button class="btn ceh-upload-btn" title="Прикрепить или обновить файл *_Цех.html">${m.hasCeh ? '↻ Цех' : '🏭 Прикрепить Цех'}</button>
            ${m.hasCeh ? '<button class="btn danger ceh-del-btn" title="Удалить файл KUZNECOV Цех из проекта">🗑 Цех</button>' : ''}
            <button class="btn edit-meta-btn" title="Изменить название и заметку">✏️ Заметка</button>
            <button class="btn replace-btn" title="Обновить .b3d без смены ссылки">Заменить .b3d</button>
            <button class="btn danger del-btn">Удалить</button>
          ` : ''}
        </div>
        ${own ? `
          <div class="docs-inline" style="display:none">
            <div class="docs-drop">📄 Перетащите чертежи сюда или нажмите (PDF, PNG, JPG, DXF)</div>
            <input class="docs-file-input" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.dxf" multiple style="display:none" />
            <div class="docs-inline-list"></div>
          </div>
          <div class="edit-inline" style="display:none">
            <input class="input em-title" type="text" placeholder="Название проекта" />
            <input class="input em-note" type="text" placeholder="Заметка для клиента / цеха" />
            <div style="display:flex;gap:6px">
              <button type="button" class="btn primary em-save" style="padding:6px 12px;font-size:12.5px">Сохранить</button>
              <button type="button" class="btn em-cancel" style="padding:6px 12px;font-size:12.5px">Отмена</button>
            </div>
          </div>
        ` : ''}
      </div>
    `;

    card.querySelector('.copy-btn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(link);
        toast('Цеховая ссылка скопирована!');
      } catch {
        prompt('Ссылка для цеха:', link);
      }
    });
    card.querySelector('.copy-client-btn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(clientLink);
        toast('Клиентская ссылка (с подбором цветов) скопирована!');
      } catch {
        prompt('Ссылка для клиента:', clientLink);
      }
    });

    if (own) {
      // Чертежи (загрузка / просмотр / удаление)
      const docsToggleBtn = card.querySelector('.docs-toggle-btn');
      const docsBox = card.querySelector('.docs-inline');
      const docsListBox = card.querySelector('.docs-inline-list');
      const docsDrop = card.querySelector('.docs-drop');
      const docsInput = card.querySelector('.docs-file-input');

      async function refreshCardDocs() {
        docsListBox.innerHTML = '<div style="font-size:12px;color:var(--muted)">Загрузка списка…</div>';
        const { data } = await fetchModelExtras(m.slug);
        const list = data.docs || [];
        docsToggleBtn.textContent = `📄 Чертежи${list.length ? ` (${list.length})` : ''}`;
        docsListBox.innerHTML = '';
        if (!list.length) {
          docsListBox.innerHTML = '<div style="font-size:12px;color:var(--muted)">Чертежей пока нет. Перетащите PDF или фото выше.</div>';
          return;
        }
        for (const doc of list) {
          const row = document.createElement('div');
          row.className = 'doc-mini-row';
          const kb = doc.size >= 1024 * 1024 ? `${(doc.size / 1024 / 1024).toFixed(1)} МБ` : `${Math.max(1, Math.round((doc.size || 0) / 1024))} КБ`;
          const ico = doc.kind === 'pdf' ? '📕' : (doc.kind === 'dxf' ? '📐' : '🖼');
          const docUrl = `${baseUrl}/${doc.url}`;
          row.innerHTML = `
            <span>${ico}</span>
            <span class="doc-mini-name" title=""></span>
            <span style="font-size:11px;color:var(--muted)">${kb}</span>
            <a class="btn" href="${docUrl}" target="_blank" rel="noopener" style="padding:3px 8px;font-size:11.5px">Открыть</a>
            <button type="button" class="btn danger doc-del-btn" style="padding:3px 8px;font-size:11.5px" title="Удалить чертёж">×</button>
          `;
          row.querySelector('.doc-mini-name').textContent = doc.file;
          row.querySelector('.doc-mini-name').title = doc.file;
          row.querySelector('.doc-del-btn').addEventListener('click', async () => {
            if (!confirm(`Удалить чертёж «${doc.file}» из облака?`)) return;
            toast('Удаляем чертёж…');
            try {
              await deleteDocForModel(m.slug, doc.file);
              toast('Чертёж удалён');
              await refreshCardDocs();
            } catch (err) {
              toast('Ошибка: ' + err.message);
            }
          });
          docsListBox.append(row);
        }
      }

      async function handleUploadDocs(filesList) {
        const files = Array.from(filesList || []);
        if (!files.length) return;
        toast(`Загружаем чертежей: ${files.length}…`);
        let ok = 0;
        for (const f of files) {
          try {
            await uploadDocForModel(m.slug, f);
            ok++;
          } catch (err) {
            toast(`Ошибка ${f.name}: ${err.message}`);
          }
        }
        docsInput.value = '';
        if (ok > 0) toast(`Загружено чертежей: ${ok} (появятся в 3D через ~20 сек)`);
        await refreshCardDocs();
      }

      docsToggleBtn.addEventListener('click', () => {
        const show = docsBox.style.display === 'none';
        docsBox.style.display = show ? 'grid' : 'none';
        if (show) refreshCardDocs();
      });
      docsDrop.addEventListener('click', () => docsInput.click());
      docsInput.addEventListener('change', () => handleUploadDocs(docsInput.files));
      docsDrop.addEventListener('dragover', (e) => { e.preventDefault(); docsDrop.classList.add('dragover'); });
      docsDrop.addEventListener('dragleave', () => docsDrop.classList.remove('dragover'));
      docsDrop.addEventListener('drop', (e) => {
        e.preventDefault();
        docsDrop.classList.remove('dragover');
        if (e.dataTransfer.files.length) handleUploadDocs(e.dataTransfer.files);
      });

      // Цех (загрузить/удалить *_Цех.html)
      card.querySelector('.ceh-upload-btn')?.addEventListener('click', () => {
        cehUploadSlug = m.slug;
        document.getElementById('ceh-upload-input').click();
      });
      card.querySelector('.ceh-del-btn')?.addEventListener('click', async () => {
        if (!confirm(`Удалить файл KUZNECOV Цех из проекта «${m.title}»?`)) return;
        toast('Удаляем Цех…');
        try {
          await deleteCehForModel(m.slug);
          toast('Файл Цеха удалён');
          renderModels();
        } catch (err) {
          toast('Ошибка: ' + err.message);
        }
      });

      // Редактирование названия и заметки
      const editBtn = card.querySelector('.edit-meta-btn');
      const editBox = card.querySelector('.edit-inline');
      if (editBtn && editBox) {
        const emTitle = editBox.querySelector('.em-title');
        const emNote = editBox.querySelector('.em-note');
        editBtn.addEventListener('click', () => {
          const show = editBox.style.display === 'none';
          editBox.style.display = show ? 'grid' : 'none';
          if (show) {
            emTitle.value = m.title || '';
            emNote.value = m.note || '';
          }
        });
        editBox.querySelector('.em-cancel').addEventListener('click', () => { editBox.style.display = 'none'; });
        editBox.querySelector('.em-save').addEventListener('click', async () => {
          const saveBtn = editBox.querySelector('.em-save');
          saveBtn.disabled = true;
          saveBtn.textContent = 'Сохраняем…';
          try {
            await updateOwnModelMeta(m.slug, { title: emTitle.value, note: emNote.value });
            toast('Проект обновлён!');
            renderModels();
          } catch (err) {
            toast('Ошибка: ' + err.message);
            saveBtn.disabled = false;
            saveBtn.textContent = 'Сохранить';
          }
        });
      }

      card.querySelector('.replace-btn').addEventListener('click', () => {
        replaceSlug = m.slug;
        replaceInput.click();
      });

      card.querySelector('.del-btn').addEventListener('click', async () => {
        if (!confirm(`Удалить проект «${m.title}» (включая чертежи и Цех) из облака?`)) return;
        toast('Удаляем проект…');
        try {
          const { data } = await fetchModelExtras(m.slug);
          for (const d of (data.docs || [])) {
            await deleteRepoFile(`models/${m.slug}/docs/${d.file}`, `${staffName}: remove doc ${d.file}`);
          }
          await deleteRepoFile(`models/${m.slug}/ceh.html`, `${staffName}: remove ceh`);
          await deleteRepoFile(`models/${m.slug}/extras.json`, `${staffName}: remove extras`);
          await deleteRepoFile(`m/${m.slug}/index.html`, `${staffName}: remove ${m.slug}`);
          await deleteRepoFile(`models/${m.slug}/scene.json`, `${staffName}: remove ${m.slug}`);
          await deleteRepoFile(`models/${m.slug}/thumb.png`, `${staffName}: remove ${m.slug}`);
          await saveModelsIndex((list) => list.filter((x) => x.slug !== m.slug), `${staffName}: remove ${m.slug} from index`);
          toast('Проект удалён');
          renderModels();
        } catch (err) {
          toast('Ошибка удаления: ' + err.message);
        }
      });
    }
    grid.append(card);
  }
}

document.getElementById('only-mine-btn')?.addEventListener('click', (e) => {
  onlyMineFilter = !onlyMineFilter;
  e.currentTarget.classList.toggle('primary', onlyMineFilter);
  renderModels();
});

document.getElementById('ceh-upload-input')?.addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f || !cehUploadSlug) return;
  const slugToUp = cehUploadSlug;
  cehUploadSlug = null;
  toast(`Загружаем «${f.name}» в облако…`);
  try {
    await uploadCehForModel(slugToUp, f);
    toast('KUZNECOV Цех прикреплён к проекту (появится в 3D через ~20 сек)!');
    renderModels();
  } catch (err) {
    toast('Ошибка загрузки Цеха: ' + err.message);
  }
});

searchInput.addEventListener('input', renderModels);
authorFilter.addEventListener('change', renderModels);
document.getElementById('refresh-btn').addEventListener('click', async () => {
  toast('Обновляем список…');
  const { list } = await fetchModelsIndex();
  allModels = list;
  renderModels();
  toast('Список обновлён');
});

async function enterCabinet(session) {
  gh.token = session.token;
  staffName = session.name;
  staffLogin = session.login || '';
  document.getElementById('current-user-name').textContent = staffName;
  document.getElementById('login-view').style.display = 'none';
  document.getElementById('app-view').style.display = 'block';

  const { list } = await fetchModelsIndex();
  allModels = list;
  renderModels();
}

async function tryLogin(login, password) {
  const errEl = document.getElementById('login-err');
  errEl.textContent = '';
  const normLogin = String(login || '').trim().toLowerCase();
  const pass = String(password || '').trim();
  if (!normLogin || !pass) {
    errEl.textContent = 'Введите логин и пароль';
    return false;
  }

  const teamData = await fetchTeamAccessFile();
  if (!teamData || !Array.isArray(teamData.users) || teamData.users.length === 0) {
    errEl.textContent = 'Список сотрудников ещё не настроен руководителем (добавьте участника в админке).';
    return false;
  }

  const loginHash = await sha256Hex(normLogin);
  const record = teamData.users.find((u) => u.h === loginHash);
  if (!record) {
    errEl.textContent = 'Неверный логин или пароль';
    return false;
  }

  let decrypted;
  try {
    decrypted = await decryptTeamRecord(record, normLogin, pass, teamData.iterations || 100000);
  } catch {
    errEl.textContent = 'Неверный логин или пароль';
    return false;
  }

  gh.token = decrypted.token;
  const check = await ghFetch('GET', `/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}`);
  if (!check.ok || !check.data?.permissions?.push) {
    gh.token = '';
    errEl.textContent = 'Доступ к облаку временно недоступен — сообщите руководителю.';
    return false;
  }

  const session = {
    token: decrypted.token,
    name: decrypted.name || normLogin,
    login: normLogin,
    loginHash,
  };
  localStorage.setItem(STORAGE_KEY_SESSION, JSON.stringify(session));
  await enterCabinet(session);
  return true;
}

document.getElementById('login-btn').addEventListener('click', async () => {
  const btn = document.getElementById('login-btn');
  btn.disabled = true;
  btn.textContent = 'Проверяем вход…';
  await tryLogin(document.getElementById('login-user').value, document.getElementById('login-pass').value);
  btn.disabled = false;
  btn.textContent = 'Войти в кабинет';
});

document.getElementById('login-pass').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('login-btn').click();
});

document.getElementById('logout-btn').addEventListener('click', () => {
  localStorage.removeItem(STORAGE_KEY_SESSION);
  location.reload();
});

async function boot() {
  try {
    const res = await fetch(`./public-config.json?v=${Date.now()}`);
    if (!res.ok) throw new Error('Не найден public-config.json — сначала опубликуйте настройки из локальной админки');
    publicConfig = await res.json();

    const brandName = publicConfig.brand?.name || '3D-проекты';
    if (publicConfig.brand?.accentColor) {
      document.documentElement.style.setProperty('--accent', publicConfig.brand.accentColor);
    }
    document.getElementById('login-brand').textContent = `${brandName} — Вход для команды`;
    document.getElementById('app-brand').textContent = `${brandName} — Кабинет команды`;

    const ghMeta = publicConfig.github || {};
    if (!ghMeta.owner || !ghMeta.repo) {
      throw new Error('В public-config.json не указан репозиторий GitHub');
    }
    gh = {
      owner: ghMeta.owner,
      repo: ghMeta.repo,
      branch: ghMeta.branch || 'main',
      baseUrl: ghMeta.baseUrl || `${location.origin}${location.pathname.replace(/\/[^/]*$/, '')}`,
      token: '',
    };

    const rawSession = localStorage.getItem(STORAGE_KEY_SESSION);
    if (rawSession) {
      try {
        const session = JSON.parse(rawSession);
        // Проверяем, что сотрудник всё ещё есть в актуальном team-access.json (не удалён)
        const teamData = await fetchTeamAccessFile();
        const stillActive = Boolean(teamData?.users?.some((u) => u.h === session.loginHash));
        if (stillActive && session.token) {
          await enterCabinet(session);
          return;
        }
        localStorage.removeItem(STORAGE_KEY_SESSION);
      } catch {
        localStorage.removeItem(STORAGE_KEY_SESSION);
      }
    }
    document.getElementById('login-view').style.display = 'grid';
  } catch (err) {
    document.getElementById('login-view').style.display = 'grid';
    document.getElementById('login-err').textContent = err.message;
  }
}

boot();

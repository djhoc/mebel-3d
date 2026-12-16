/**
 * Браузерный парсер файлов БАЗИС-Мебельщик (.b3d / .f3d, сигнатура BZ85).
 * Работает полностью на стороне браузера (DataView + DecompressionStream),
 * без отправки исходного .b3d на сервер.
 */

const utf8Decoder = new TextDecoder('utf-8');
const utf16Decoder = new TextDecoder('utf-16le');

async function inflateZlib(u8) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Ваш браузер устарел и не поддерживает DecompressionStream. Обновите Chrome / Edge / Safari.');
  }
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  writer.write(u8);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

function parseTreeSection(bytes, startOffset) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = startOffset;

  const keyCount = view.getUint32(p, true);
  p += 4;
  const keys = new Array(keyCount);
  for (let i = 0; i < keyCount; i++) {
    const len = view.getUint32(p, true);
    p += 4;
    keys[i] = utf8Decoder.decode(bytes.subarray(p, p + len));
    p += len;
  }

  function readNode() {
    const keyIdx = view.getUint32(p, true);
    p += 4;
    const childCount = view.getUint32(p, true);
    p += 4;
    const valType = view.getUint8(p);
    p += 1;
    const key = keyIdx < keys.length ? keys[keyIdx] : `#${keyIdx}`;
    let val;

    switch (valType) {
      case 0:
        break;
      case 1:
        val = false;
        break;
      case 2:
        val = true;
        break;
      case 3:
        val = view.getUint8(p);
        p += 1;
        break;
      case 4:
        val = view.getInt32(p, true);
        p += 4;
        break;
      case 5:
        val = view.getFloat64(p, true);
        p += 8;
        break;
      case 6: {
        const charCount = view.getUint32(p, true);
        p += 4;
        val = utf16Decoder.decode(bytes.subarray(p, p + charCount * 2));
        p += charCount * 2;
        break;
      }
      case 7: {
        const byteLen = view.getUint32(p, true);
        p += 4;
        val = bytes.subarray(p, p + byteLen);
        p += byteLen;
        break;
      }
      case 8:
        val = null;
        break;
      case 9:
        val = view.getFloat64(p, true);
        p += 8;
        break;
      default:
        throw new Error(`Неизвестный тип узла BZ85: valType=${valType} (ключ "${key}")`);
    }

    const children = new Array(childCount);
    for (let i = 0; i < childCount; i++) {
      children[i] = readNode();
    }
    return { key, valType, val, children };
  }

  const root = readNode();
  return { root, endOffset: p, keys };
}

function getChild(node, key) {
  if (!node || !node.children) return null;
  for (let i = 0; i < node.children.length; i++) {
    if (node.children[i].key === key) return node.children[i];
  }
  return null;
}

function getVal(node, key, fallback = undefined) {
  const c = getChild(node, key);
  return c && c.val !== undefined ? c.val : fallback;
}

function parseContourBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, true);
  let p = 4;
  const elems = [];

  for (let i = 0; i < count && p < bytes.length; i++) {
    const tag = bytes[p++];
    if (tag === 0x10 && p + 32 <= bytes.length) {
      elems.push({
        type: 'line',
        x1: view.getFloat64(p, true),
        y1: view.getFloat64(p + 8, true),
        x2: view.getFloat64(p + 16, true),
        y2: view.getFloat64(p + 24, true),
      });
      p += 32;
    } else if ((tag === 0x11 || tag === 0x14) && p + 24 <= bytes.length) {
      elems.push({
        type: 'circle',
        cx: view.getFloat64(p, true),
        cy: view.getFloat64(p + 8, true),
        r: Math.abs(view.getFloat64(p + 16, true)),
      });
      p += 24;
    } else if (tag === 0x12 && p + 49 <= bytes.length) {
      elems.push({
        type: 'arc',
        cx: view.getFloat64(p, true),
        cy: view.getFloat64(p + 8, true),
        x1: view.getFloat64(p + 16, true),
        y1: view.getFloat64(p + 24, true),
        x2: view.getFloat64(p + 32, true),
        y2: view.getFloat64(p + 40, true),
        dir: bytes[p + 48],
      });
      p += 49;
    } else {
      break;
    }
  }
  return elems;
}

function contourToLoops(elems) {
  const loops = [];
  const segments = [];

  for (const el of elems) {
    if (el.type === 'circle') {
      if (el.r < 0.01) continue;
      const steps = Math.max(16, Math.min(48, Math.round(el.r * 1.5)));
      const pts = [];
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        pts.push([el.cx + Math.cos(a) * el.r, el.cy + Math.sin(a) * el.r]);
      }
      loops.push(pts);
    } else if (el.type === 'line') {
      const dx = el.x2 - el.x1;
      const dy = el.y2 - el.y1;
      if (dx * dx + dy * dy < 1e-6) continue;
      segments.push({ pts: [[el.x1, el.y1], [el.x2, el.y2]] });
    } else if (el.type === 'arc') {
      const r = Math.hypot(el.x1 - el.cx, el.y1 - el.cy);
      if (r < 1e-4) continue;
      const a1 = Math.atan2(el.y1 - el.cy, el.x1 - el.cx);
      const a2 = Math.atan2(el.y2 - el.cy, el.x2 - el.cx);
      let sweep = a2 - a1;
      if (el.dir === 1) {
        while (sweep <= 1e-6) sweep += Math.PI * 2;
      } else {
        while (sweep >= -1e-6) sweep -= Math.PI * 2;
      }
      const steps = Math.max(4, Math.min(32, Math.ceil((Math.abs(sweep) * Math.max(r, 10)) / 4)));
      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const a = a1 + (sweep * i) / steps;
        pts.push([el.cx + Math.cos(a) * r, el.cy + Math.sin(a) * r]);
      }
      pts[0] = [el.x1, el.y1];
      pts[pts.length - 1] = [el.x2, el.y2];
      segments.push({ pts });
    }
  }

  const used = new Array(segments.length).fill(false);
  const eps = 0.25;
  const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const chain = segments[i].pts.slice();

    let extended = true;
    while (extended) {
      extended = false;
      const tail = chain[chain.length - 1];
      const head = chain[0];
      if (chain.length > 2 && dist2(tail, head) <= eps * eps) break;

      let bestIdx = -1;
      let bestDist = eps * eps;
      let reverse = false;

      for (let j = 0; j < segments.length; j++) {
        if (used[j]) continue;
        const sPts = segments[j].pts;
        const dStart = dist2(tail, sPts[0]);
        if (dStart <= bestDist) {
          bestDist = dStart;
          bestIdx = j;
          reverse = false;
        }
        const dEnd = dist2(tail, sPts[sPts.length - 1]);
        if (dEnd <= bestDist) {
          bestDist = dEnd;
          bestIdx = j;
          reverse = true;
        }
      }

      if (bestIdx !== -1) {
        used[bestIdx] = true;
        const add = reverse ? segments[bestIdx].pts.slice().reverse() : segments[bestIdx].pts;
        for (let k = 1; k < add.length; k++) chain.push(add[k]);
        extended = true;
      }
    }

    if (chain.length > 2 && dist2(chain[0], chain[chain.length - 1]) <= eps * eps) {
      chain.pop();
    }
    if (chain.length >= 3) loops.push(chain);
  }

  return loops.map((loop) => loop.map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]));
}

function contourToLatheProfiles(elems) {
  const segments = [];
  const profiles = [];

  for (const el of elems) {
    if (el.type === 'line') {
      const dx = el.x2 - el.x1;
      const dy = el.y2 - el.y1;
      if (dx * dx + dy * dy < 1e-6) continue;
      segments.push({ pts: [[el.x1, el.y1], [el.x2, el.y2]] });
    } else if (el.type === 'arc') {
      const r = Math.hypot(el.x1 - el.cx, el.y1 - el.cy);
      if (r < 1e-4) continue;
      const a1 = Math.atan2(el.y1 - el.cy, el.x1 - el.cx);
      const a2 = Math.atan2(el.y2 - el.cy, el.x2 - el.cx);
      let sweep = a2 - a1;
      if (el.dir === 1) {
        while (sweep <= 1e-6) sweep += Math.PI * 2;
      } else {
        while (sweep >= -1e-6) sweep -= Math.PI * 2;
      }
      const steps = Math.max(4, Math.min(28, Math.ceil((Math.abs(sweep) * Math.max(r, 8)) / 3)));
      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const a = a1 + (sweep * i) / steps;
        pts.push([el.cx + Math.cos(a) * r, el.cy + Math.sin(a) * r]);
      }
      pts[0] = [el.x1, el.y1];
      pts[pts.length - 1] = [el.x2, el.y2];
      segments.push({ pts });
    } else if (el.type === 'circle' && el.r >= 0.05) {
      const steps = 20;
      const pts = [];
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        pts.push([Math.abs(el.cx + Math.cos(a) * el.r), el.cy + Math.sin(a) * el.r]);
      }
      profiles.push({
        closed: true,
        pts: pts.map(([r, z]) => [Math.round(r * 100) / 100, Math.round(z * 100) / 100]),
      });
    }
  }

  const used = new Array(segments.length).fill(false);
  const eps2 = 0.25 * 0.25;
  const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const chain = segments[i].pts.slice();

    let extended = true;
    while (extended) {
      extended = false;
      const tail = chain[chain.length - 1];
      const head = chain[0];
      if (chain.length > 2 && dist2(tail, head) <= eps2) break;

      let bestIdx = -1;
      let bestDist = eps2;
      let attachHead = false;
      let reverse = false;

      for (let j = 0; j < segments.length; j++) {
        if (used[j]) continue;
        const sPts = segments[j].pts;
        const dTS = dist2(tail, sPts[0]);
        if (dTS <= bestDist) { bestDist = dTS; bestIdx = j; attachHead = false; reverse = false; }
        const dTE = dist2(tail, sPts[sPts.length - 1]);
        if (dTE <= bestDist) { bestDist = dTE; bestIdx = j; attachHead = false; reverse = true; }
        const dHS = dist2(head, sPts[0]);
        if (dHS <= bestDist) { bestDist = dHS; bestIdx = j; attachHead = true; reverse = true; }
        const dHE = dist2(head, sPts[sPts.length - 1]);
        if (dHE <= bestDist) { bestDist = dHE; bestIdx = j; attachHead = true; reverse = false; }
      }

      if (bestIdx !== -1) {
        used[bestIdx] = true;
        const add = reverse ? segments[bestIdx].pts.slice().reverse() : segments[bestIdx].pts;
        if (attachHead) {
          for (let k = add.length - 2; k >= 0; k--) chain.unshift(add[k]);
        } else {
          for (let k = 1; k < add.length; k++) chain.push(add[k]);
        }
        extended = true;
      }
    }

    const closed = chain.length > 2 && dist2(chain[0], chain[chain.length - 1]) <= eps2;
    if (closed) chain.pop();
    if (chain.length >= 2) {
      profiles.push({
        closed,
        pts: chain.map(([x, y]) => [Math.round(Math.abs(x) * 100) / 100, Math.round(y * 100) / 100]),
      });
    }
  }
  return profiles;
}

function trajectoryToPolyline(elems) {
  const segs = [];
  for (const el of elems) {
    if (el.type === 'line') {
      segs.push([[el.x1, el.y1], [el.x2, el.y2]]);
    } else if (el.type === 'arc') {
      const r = Math.hypot(el.x1 - el.cx, el.y1 - el.cy);
      const a1 = Math.atan2(el.y1 - el.cy, el.x1 - el.cx);
      const a2 = Math.atan2(el.y2 - el.cy, el.x2 - el.cx);
      let sweep = a2 - a1;
      if (el.dir === 1) {
        while (sweep <= 1e-6) sweep += Math.PI * 2;
      } else {
        while (sweep >= -1e-6) sweep -= Math.PI * 2;
      }
      const steps = Math.max(4, Math.min(24, Math.ceil((Math.abs(sweep) * Math.max(r, 10)) / 5)));
      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const a = a1 + (sweep * i) / steps;
        pts.push([el.cx + Math.cos(a) * r, el.cy + Math.sin(a) * r]);
      }
      pts[0] = [el.x1, el.y1];
      pts[pts.length - 1] = [el.x2, el.y2];
      segs.push(pts);
    }
  }
  if (segs.length === 0) return [];
  const used = new Array(segs.length).fill(false);
  used[0] = true;
  const line = segs[0].slice();
  const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      const s = segs[i];
      if (dist2(line[line.length - 1], s[0]) < 1.0) {
        used[i] = true; line.push(...s.slice(1)); changed = true;
      } else if (dist2(line[line.length - 1], s[s.length - 1]) < 1.0) {
        used[i] = true; line.push(...s.slice(0, -1).reverse()); changed = true;
      } else if (dist2(line[0], s[s.length - 1]) < 1.0) {
        used[i] = true; line.unshift(...s.slice(0, -1)); changed = true;
      } else if (dist2(line[0], s[0]) < 1.0) {
        used[i] = true; line.unshift(...s.slice(1).reverse()); changed = true;
      }
    }
  }
  return line.map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
}

function parseTriData(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 140) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const groups = [];
  let p = 0;
  const matCount = view.getUint32(p, true);
  p += 4;

  for (let m = 0; m < matCount && p < bytes.length; m++) {
    if (p + 4 > bytes.length) break;
    const strLen = view.getUint32(p, true);
    p += 4;
    if (p + strLen * 2 + 133 > bytes.length) break;
    const matName = utf16Decoder.decode(bytes.subarray(p, p + strLen * 2));
    p += strLen * 2;
    p += 128; // 4x4 double matrix
    p += 1; // flag
    const triCount = view.getUint32(p, true);
    p += 4;
    const needed = triCount * 112;
    if (triCount <= 0 || p + needed > bytes.length) break;

    const positions = new Array(triCount * 9);
    const normals = new Array(triCount * 9);
    for (let t = 0; t < triCount; t++) {
      const base = p + t * 112;
      const out = t * 9;
      for (let k = 0; k < 9; k++) {
        positions[out + k] = Math.round(view.getFloat32(base + k * 4, true) * 100) / 100;
        normals[out + k] = Math.round(view.getFloat32(base + 48 + k * 4, true) * 1000) / 1000;
      }
    }
    p += needed;
    groups.push({ material: matName, positions, normals });
  }
  return groups;
}

function parseTrans(node) {
  const t = getChild(node, 'Trans');
  if (!t) return null;
  return {
    pos: [getVal(t, 'X', 0), getVal(t, 'Y', 0), getVal(t, 'Z', 0)],
    quat: [getVal(t, 'Rx', 0), getVal(t, 'Ry', 0), getVal(t, 'Rz', 0), getVal(t, 'Rw', 1)],
  };
}

function parseAnim(node) {
  const a = getChild(node, 'Anim');
  if (!a) return null;
  const animType = getVal(a, 'AnimType', 0);
  const s = getChild(a, 'AxisStart');
  const e = getChild(a, 'AxisEnd');
  if (!s || !e) return null;
  return {
    type: animType,
    start: [getVal(s, 'x', 0), getVal(s, 'y', 0), getVal(s, 'z', 0)],
    end: [getVal(e, 'x', 0), getVal(e, 'y', 0), getVal(e, 'z', 0)],
    limit: getVal(a, 'Limit', null),
  };
}

function cleanName(str) {
  return str ? String(str).split('\r')[0].trim() : '';
}

function extractArticle(str) {
  if (!str) return '';
  const parts = String(str).split('\r');
  return parts.length > 1 ? parts[1].trim() : '';
}

export async function parseB3DArrayBuffer(arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  if (bytes.length < 32) throw new Error('Файл слишком маленький или повреждён');
  const magic = utf8Decoder.decode(bytes.subarray(0, 4));
  if (magic !== 'BZ85') {
    throw new Error(`Неподдерживаемая сигнатура "${magic}". Ожидается файл БАЗИС-Мебельщик (BZ85).`);
  }

  const header = parseTreeSection(bytes, 9);
  const headerName = getVal(header.root, 'Name', '') || '';
  const headerArticle = getVal(header.root, 'Article', '') || '';
  const thumbnailBytes = getVal(header.root, 'Thumbnail', null);

  let zStart = header.endOffset;
  while (
    zStart < bytes.length - 2 &&
    !(bytes[zStart] === 0x78 && (bytes[zStart + 1] === 0x9c || bytes[zStart + 1] === 0xda || bytes[zStart + 1] === 0x01))
  ) {
    zStart++;
  }
  if (zStart >= bytes.length - 2) throw new Error('Не найден сжатый блок данных в файле .b3d');

  const bodyBytes = await inflateZlib(bytes.subarray(zStart));
  const body = parseTreeSection(bodyBytes, 0);
  const modelNode = getChild(body.root, 'Model');
  if (!modelNode) throw new Error('В файле .b3d отсутствует раздел Model');

  const appVersion = getVal(body.root, 'AppVersion', '');
  const materialsMap = new Map();
  let nextNodeId = 1;
  let meshCount = 0;
  let animCount = 0;

  function registerMaterial(rawMat, fallbackColorInt) {
    const key = rawMat || '%%%DEFAULT';
    const cleanColorInt = fallbackColorInt != null && Number(fallbackColorInt) !== 65280 ? fallbackColorInt : null;
    if (!materialsMap.has(key)) {
      materialsMap.set(key, {
        id: key,
        name: cleanName(key) || 'По умолчанию',
        article: extractArticle(key),
        colorInt: cleanColorInt,
      });
    } else if (cleanColorInt != null && materialsMap.get(key).colorInt == null) {
      materialsMap.get(key).colorInt = cleanColorInt;
    }
    return key;
  }

  const furnMeshes = {};
  const furnHoles = {};
  const furnListNode = getChild(body.root, 'FurnList');
  if (furnListNode) {
    for (const fNode of furnListNode.children) {
      const fastId = getVal(fNode, 'FastID', null);
      if (fastId == null) continue;
      const fidKey = String(fastId);

      const triBytes = getVal(fNode, 'TriData', null);
      if (triBytes instanceof Uint8Array && triBytes.length >= 140) {
        const groups = parseTriData(triBytes);
        if (groups.length > 0) {
          for (const g of groups) {
            g.material = registerMaterial(g.material || getVal(fNode, 'Name', null), null);
          }
          furnMeshes[fidKey] = groups;
        }
      }

      const holesNode = getChild(fNode, 'Holes');
      if (holesNode && holesNode.children.length > 0) {
        const holes = [];
        for (const h of holesNode.children) {
          const r = Math.abs(getVal(h, 'Radius', 0));
          const depth = Math.abs(getVal(h, 'Depth', 0));
          if (r < 0.5 || depth < 1) continue;
          holes.push({
            p: [
              Math.round(getVal(h, 'X', 0) * 10) / 10,
              Math.round(getVal(h, 'Y', 0) * 10) / 10,
              Math.round(getVal(h, 'Z', 0) * 10) / 10,
            ],
            d: [
              Math.round(getVal(h, 'DirX', 0) * 1000) / 1000,
              Math.round(getVal(h, 'DirY', 0) * 1000) / 1000,
              Math.round(getVal(h, 'DirZ', 1) * 1000) / 1000,
            ],
            r: Math.round(r * 10) / 10,
            depth: Math.round(depth * 10) / 10,
          });
        }
        if (holes.length) furnHoles[fidKey] = holes;
      }
    }
  }

  const SKIP_TYPES = new Set([1001, 6000, 8002, 8100]);

  function parseClipPlanes(objNode) {
    const cpNode = getChild(objNode, 'ClipPlanes');
    if (!cpNode || !cpNode.children.length) return null;
    const planes = [];
    for (const pl of cpNode.children) {
      const x = getVal(pl, 'x', 0);
      const y = getVal(pl, 'y', 0);
      const z = getVal(pl, 'z', 0);
      const d = getVal(pl, 'd', 0);
      if (x * x + y * y + z * z > 1e-8) {
        planes.push([
          Math.round(x * 1e6) / 1e6,
          Math.round(y * 1e6) / 1e6,
          Math.round(z * 1e6) / 1e6,
          Math.round(d * 1000) / 1000,
        ]);
      }
    }
    return planes.length ? planes : null;
  }

  function parsePanelCuts(objNode, loops, panelThick) {
    const cutsNode = getChild(objNode, 'Cuts');
    if (!cutsNode || !cutsNode.children.length) return { cuts: null, edgeSteps: null };

    let pMinX = Infinity, pMaxX = -Infinity, pMinY = Infinity, pMaxY = -Infinity;
    for (const lp of loops) {
      for (const [x, y] of lp) {
        if (x < pMinX) pMinX = x;
        if (x > pMaxX) pMaxX = x;
        if (y < pMinY) pMinY = y;
        if (y > pMaxY) pMaxY = y;
      }
    }

    const cuts = [];
    const edgeSteps = [];

    for (const cut of cutsNode.children) {
      const cutName = cleanName(getVal(cut, 'Name', '')).toLowerCase();
      if (cutName.includes('скруглен') || cutName.includes('фаск') || cutName.includes('скос')) continue;
      const trajElems = parseContourBytes(getVal(cut, 'Trajectory', null));
      const contElems = parseContourBytes(getVal(cut, 'Contour', null));
      if (!trajElems.length) continue;

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const el of contElems) {
        if (el.type === 'circle') {
          minX = Math.min(minX, el.cx - el.r); maxX = Math.max(maxX, el.cx + el.r);
          minY = Math.min(minY, el.cy - el.r); maxY = Math.max(maxY, el.cy + el.r);
        } else if (el.type === 'line' || el.type === 'arc') {
          minX = Math.min(minX, el.x1, el.x2); maxX = Math.max(maxX, el.x1, el.x2);
          minY = Math.min(minY, el.y1, el.y2); maxY = Math.max(maxY, el.y1, el.y2);
        }
      }
      const rawWidth = Number.isFinite(minX) ? Math.round((maxX - minX) * 10) / 10 : 4;
      const cutMinZ = Number.isFinite(minY) ? Math.max(0, minY) : 0;
      const cutMaxZ = Number.isFinite(maxY) ? Math.min(panelThick, maxY) : 0;
      const depth = Math.max(0, Math.round((cutMaxZ - cutMinZ) * 10) / 10);
      const width = Math.max(2, Math.min(80, rawWidth));
      const front = getVal(cut, 'Front', true) !== false;
      const lines = [];
      for (const el of trajElems) {
        if (el.type === 'line') {
          lines.push([
            Math.round(el.x1 * 10) / 10,
            Math.round(el.y1 * 10) / 10,
            Math.round(el.x2 * 10) / 10,
            Math.round(el.y2 * 10) / 10,
          ]);
        }
      }
      if (!lines.length) continue;

      const edgeSides = { left: false, right: false, bottom: false, top: false };
      let allOnEdge = true;
      const edgeTol = Math.max(width + 2, 12);
      let anyRightOnBorder = false;
      for (const [x1, y1, x2, y2] of lines) {
        const isVert = Math.abs(x1 - x2) < 1.5;
        const isHoriz = Math.abs(y1 - y2) < 1.5;
        let matched = false;
        if (isVert && Math.abs(x1 - pMinX) <= edgeTol) { edgeSides.left = true; matched = true; if (Math.abs(x1 - pMinX) < 1.5) anyRightOnBorder = true; }
        if (isVert && Math.abs(x1 - pMaxX) <= edgeTol) { edgeSides.right = true; matched = true; if (Math.abs(x1 - pMaxX) < 1.5) anyRightOnBorder = true; }
        if (isHoriz && Math.abs(y1 - pMinY) <= edgeTol) { edgeSides.bottom = true; matched = true; if (Math.abs(y1 - pMinY) < 1.5) anyRightOnBorder = true; }
        if (isHoriz && Math.abs(y1 - pMaxY) <= edgeTol) { edgeSides.top = true; matched = true; if (Math.abs(y1 - pMaxY) < 1.5) anyRightOnBorder = true; }
        if (!matched) allOnEdge = false;
      }

      if (allOnEdge && depth >= 3 && panelThick >= depth + 2) {
        const inset = Math.round((anyRightOnBorder ? rawWidth * 0.5 : rawWidth) * 10) / 10;
        edgeSteps.push({ front, depth, inset: Math.max(2, inset), sides: edgeSides });
      } else if (front && !allOnEdge) {
        cuts.push({ front, width, lines });
      }
    }
    return {
      cuts: cuts.length ? cuts : null,
      edgeSteps: edgeSteps.length ? edgeSteps : null,
    };
  }

  function calcLoopsDims(loops, thick, texDir) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const lp of loops) {
      for (const [x, y] of lp) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (!Number.isFinite(minX)) return null;
    const dx = Math.round((maxX - minX) * 10) / 10;
    const dy = Math.round((maxY - minY) * 10) / 10;
    const t = Math.round(Math.abs(thick) * 10) / 10;
    if (texDir === 1) return [dx, dy, t];
    if (texDir === 2) return [dy, dx, t];
    return [Math.max(dx, dy), Math.min(dx, dy), t];
  }

  function parsePanelEdges(objNode) {
    const edgesNode = getChild(objNode, 'Butts') || getChild(objNode, 'Edges');
    if (!edgesNode || !edgesNode.children.length) return null;
    const list = [];
    for (const e of edgesNode.children) {
      const mat = cleanName(getVal(e, 'Mat', getVal(e, 'Sign', '')));
      const th = getVal(e, 'Thick', getVal(e, 'Thickness', 0));
      if (mat || th) list.push({ mat: mat || 'Кромка', thick: Math.round(Math.abs(th) * 10) / 10 });
    }
    return list.length ? list : null;
  }

  let autoPosSeq = 1;

  function convertObj(objNode, parentBlock = null) {
    const type = getVal(objNode, 'Type', 0);
    const vis = getVal(objNode, 'Vis', true);
    if (vis === false || SKIP_TYPES.has(type)) return null;

    const rawName = getVal(objNode, 'Name', '');
    const name = cleanName(rawName) || `Объект ${type}`;
    const rawPos = getVal(objNode, 'ArtPos', getVal(objNode, 'Pos', ''));
    const posStr = rawPos ? String(rawPos).trim() : '';
    const trans = parseTrans(objNode);
    const anim = parseAnim(objNode);
    if (anim) animCount++;

    const rawMat = getVal(objNode, 'Mat', null);
    const colorInt = getVal(objNode, 'Color', null);

    const out = {
      id: nextNodeId++,
      type,
      name,
      pos: posStr || null,
      block: parentBlock ? parentBlock.name : null,
      blockPos: parentBlock ? parentBlock.pos : null,
      trans,
      anim,
      geom: null,
      holesFastId: null,
      children: [],
    };

    if (type === 4002 || type === 2004) {
      const thick = type === 4002 ? getVal(objNode, 'Thick', 16) : getVal(objNode, 'Thickness', 16);
      const loops = contourToLoops(parseContourBytes(getVal(objNode, 'Contour', null)));
      if (loops.length > 0 && Math.abs(thick) > 0.01) {
        const texDir = getVal(objNode, 'TexDir', 0);
        out.geom = {
          kind: 'extrude',
          material: registerMaterial(rawMat, colorInt),
          thickness: Math.round(thick * 100) / 100,
          texDir,
          loops,
        };
        if (type === 4002) {
          out.dims = calcLoopsDims(loops, thick, texDir);
          const edges = parsePanelEdges(objNode);
          if (edges) out.edges = edges;
          const { cuts, edgeSteps } = parsePanelCuts(objNode, loops, Math.abs(thick));
          if (cuts) out.geom.cuts = cuts;
          if (edgeSteps) out.geom.edgeSteps = edgeSteps;
          if (!out.pos) out.pos = String(autoPosSeq++);
        } else if (type === 2004) {
          const sec = calcLoopsDims(loops, thick, 0);
          out.dims = sec ? [Math.round(Math.abs(thick) * 10) / 10, sec[0], sec[1]] : null;
          const clipPlanes = parseClipPlanes(objNode);
          if (clipPlanes) out.geom.clipPlanes = clipPlanes;
          if (!out.pos) out.pos = String(autoPosSeq++);
        }
        meshCount++;
      }
    } else if (type === 3001) {
      const fastId = getVal(objNode, 'FastID', null);
      if (fastId != null) {
        const fidKey = String(fastId);
        if (furnMeshes[fidKey]) {
          out.geom = { kind: 'furnRef', fastId: fidKey };
          meshCount++;
        }
        if (furnHoles[fidKey]) {
          out.holesFastId = fidKey;
        }
      }
    } else if (type === 2001) {
      const contourLoops = contourToLoops(parseContourBytes(getVal(objNode, 'Contour', null)));
      const trajPts = trajectoryToPolyline(parseContourBytes(getVal(objNode, 'Trajectory', null)));
      if (contourLoops.length > 0 && trajPts.length >= 2) {
        out.geom = {
          kind: 'sweep',
          material: registerMaterial(rawMat, colorInt),
          profile: contourLoops[0],
          path: trajPts,
        };
        if (!out.pos) out.pos = String(autoPosSeq++);
        meshCount++;
      }
    } else if (type === 2002) {
      const loops = contourToLatheProfiles(parseContourBytes(getVal(objNode, 'Contour', null)));
      if (loops.length > 0) {
        out.geom = {
          kind: 'lathe',
          material: registerMaterial(rawMat, colorInt),
          loops,
        };
        meshCount++;
      }
    } else if (type === 10000) {
      const groups = parseTriData(getVal(objNode, 'TriData', null));
      if (groups.length > 0) {
        for (const g of groups) g.material = registerMaterial(g.material || rawMat, colorInt);
        out.geom = { kind: 'trimesh', groups };
        meshCount++;
      }
    }

    const objsContainer = getChild(objNode, 'Objs');
    if (objsContainer) {
      const nextBlock =
        name && !['Анимация', 'Присадка', 'Присадки'].includes(name)
          ? { name, pos: out.pos || null }
          : parentBlock;
      const isBooleanSubtract = type === 1004 && /^вычитан/i.test(name);
      const objChildren = objsContainer.children.filter((ch) => ch.key === 'Obj');
      const iterate = isBooleanSubtract && objChildren.length >= 2 ? [objChildren[0]] : objChildren;
      for (const ch of iterate) {
        const converted = convertObj(ch, nextBlock);
        if (converted) out.children.push(converted);
      }
    }

    if (!out.geom && !out.holesFastId && out.children.length === 0) return null;
    return out;
  }

  const rootChildren = [];
  for (const ch of modelNode.children) {
    if (ch.key === 'Obj') {
      const converted = convertObj(ch, null);
      if (converted) rootChildren.push(converted);
    }
  }

  return {
    meta: {
      name: cleanName(headerName),
      article: cleanName(headerArticle),
      appVersion,
      meshCount,
      animCount,
      materialCount: materialsMap.size,
      holesTypesCount: Object.keys(furnHoles).length,
    },
    thumbnail: thumbnailBytes instanceof Uint8Array ? thumbnailBytes : null,
    materials: Array.from(materialsMap.values()),
    furnMeshes,
    furnHoles,
    nodes: rootChildren,
  };
}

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
    if (!materialsMap.has(key)) {
      materialsMap.set(key, {
        id: key,
        name: cleanName(key) || 'По умолчанию',
        article: extractArticle(key),
        colorInt: fallbackColorInt ?? null,
      });
    }
    return key;
  }

  const SKIP_TYPES = new Set([1001, 3001, 6000, 8002]);

  function convertObj(objNode) {
    const type = getVal(objNode, 'Type', 0);
    const vis = getVal(objNode, 'Vis', true);
    if (vis === false || SKIP_TYPES.has(type)) return null;

    const rawName = getVal(objNode, 'Name', '');
    const name = cleanName(rawName) || `Объект ${type}`;
    const trans = parseTrans(objNode);
    const anim = parseAnim(objNode);
    if (anim) animCount++;

    const rawMat = getVal(objNode, 'Mat', null);
    const colorInt = getVal(objNode, 'Color', null);

    const out = { id: nextNodeId++, type, name, trans, anim, geom: null, children: [] };

    if (type === 4002 || type === 2004) {
      const thick = type === 4002 ? getVal(objNode, 'Thick', 16) : getVal(objNode, 'Thickness', 16);
      const loops = contourToLoops(parseContourBytes(getVal(objNode, 'Contour', null)));
      if (loops.length > 0 && thick > 0) {
        out.geom = {
          kind: 'extrude',
          material: registerMaterial(rawMat, colorInt),
          thickness: Math.round(thick * 100) / 100,
          texDir: getVal(objNode, 'TexDir', 0),
          loops,
        };
        meshCount++;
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
        meshCount++;
      }
    } else if (type === 10000) {
      const groups = parseTriData(getVal(objNode, 'TriData', null));
      if (groups.length > 0) {
        for (const g of groups) g.material = registerMaterial(g.material || rawMat, colorInt);
        out.geom = { kind: 'trimesh', groups };
        meshCount++;
      }
    } else if (type === 8100) {
      const loops = contourToLoops(parseContourBytes(getVal(objNode, 'Contour', null)));
      if (loops.length > 0) {
        out.geom = {
          kind: 'extrude',
          material: registerMaterial(rawMat || 'Серый', colorInt),
          thickness: getVal(objNode, 'Thick', getVal(objNode, 'Thickness', 16)),
          texDir: 0,
          loops,
        };
        meshCount++;
      }
    }

    const objsContainer = getChild(objNode, 'Objs');
    if (objsContainer) {
      for (const ch of objsContainer.children) {
        if (ch.key === 'Obj') {
          const converted = convertObj(ch);
          if (converted) out.children.push(converted);
        }
      }
    }

    if (!out.geom && out.children.length === 0) return null;
    return out;
  }

  const rootChildren = [];
  for (const ch of modelNode.children) {
    if (ch.key === 'Obj') {
      const converted = convertObj(ch);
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
    },
    thumbnail: thumbnailBytes instanceof Uint8Array ? thumbnailBytes : null,
    materials: Array.from(materialsMap.values()),
    nodes: rootChildren,
  };
}

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const slug = document.body.dataset.slug;
const viewerMode = document.body.dataset.mode || 'local';
const basePath = document.body.dataset.base || '/';
const wrap = document.getElementById('canvas-wrap');
const loaderEl = document.getElementById('loader');
const loaderText = document.getElementById('loader-text');
const statusBanner = document.getElementById('status-banner');

let bannerTimer = null;
function showBanner(text, ms = 2600) {
  statusBanner.textContent = text;
  statusBanner.classList.remove('hidden');
  clearTimeout(bannerTimer);
  if (ms > 0) {
    bannerTimer = setTimeout(() => statusBanner.classList.add('hidden'), ms);
  }
}

// ===== THREE.JS SCENE SETUP =====
const renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.localClippingEnabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
wrap.appendChild(renderer.domElement);

const scene = new THREE.Scene();
let isDark = false;
const LIGHT_BG = new THREE.Color('#eef1f6');
const DARK_BG = new THREE.Color('#181c24');
scene.background = LIGHT_BG;

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.55;

const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 10, 50000);
camera.position.set(2200, 1800, 3200);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.maxDistance = 20000;
controls.minDistance = 150;

// Освещение
const hemiLight = new THREE.HemisphereLight(0xffffff, 0xcfd6e2, 0.75);
scene.add(hemiLight);

const dirLight = new THREE.DirectionalLight(0xfffaf2, 1.15);
dirLight.position.set(2500, 4200, 3200);
dirLight.castShadow = true;
dirLight.shadow.mapSize.set(2048, 2048);
dirLight.shadow.bias = -0.0005;
scene.add(dirLight);

const fillLight = new THREE.DirectionalLight(0xdce8ff, 0.45);
fillLight.position.set(-2800, 1800, -2200);
scene.add(fillLight);

// Пол для мягких теней
const shadowPlane = new THREE.Mesh(
  new THREE.PlaneGeometry(24000, 24000),
  new THREE.ShadowMaterial({ opacity: 0.14 })
);
shadowPlane.rotation.x = -Math.PI / 2;
shadowPlane.receiveShadow = true;
scene.add(shadowPlane);

// ===== ГЕОМЕТРИЯ ИЗ КОНТУРОВ БАЗИСА =====
function polygonSignedArea(pts) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area += x1 * y2 - x2 * y1;
  }
  return area * 0.5;
}

function pointInPolygon(pt, poly) {
  let inside = false;
  const [x, y] = pt;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function buildExtrudeGeometry(loops, thickness, clipPlanes) {
  if (!loops || loops.length === 0) return null;
  const absThick = Math.abs(thickness);
  if (absThick < 0.01) return null;
  const isNeg = thickness < 0;

  // Сортируем петли по убыванию абсолютной площади
  const items = loops
    .filter((l) => l.length >= 3)
    .map((pts) => ({ pts, area: Math.abs(polygonSignedArea(pts)), holes: [] }))
    .filter((it) => it.area > 1e-2)
    .sort((a, b) => b.area - a.area);

  if (items.length === 0) return null;

  const shapesData = [];
  for (const item of items) {
    let parent = null;
    for (let i = shapesData.length - 1; i >= 0; i--) {
      if (pointInPolygon(item.pts[0], shapesData[i].pts)) {
        parent = shapesData[i];
        break;
      }
    }
    if (parent) {
      parent.holes.push(item.pts);
    } else {
      shapesData.push(item);
    }
  }

  const shapes = shapesData.map((sd) => {
    const shape = new THREE.Shape();
    sd.pts.forEach(([x, y], idx) => (idx === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
    shape.closePath();
    for (const hPts of sd.holes) {
      const path = new THREE.Path();
      hPts.forEach(([x, y], idx) => (idx === 0 ? path.moveTo(x, y) : path.lineTo(x, y)));
      path.closePath();
      shape.holes.push(path);
    }
    return shape;
  });

  const geo = new THREE.ExtrudeGeometry(shapes, {
    depth: absThick,
    bevelEnabled: false,
    curveSegments: 12,
  });

  // Если толщина отрицательная (например, рассеиватель подсветки -594 мм), сдвигаем по Z в [thickness, 0]
  if (isNeg) {
    geo.translate(0, 0, thickness);
  }

  // Применяем плоскости отсечения БАЗИСа (ClipPlanes: nx*x + ny*y + nz*z + d >= 0)
  if (clipPlanes && clipPlanes.length > 0) {
    const pos = geo.attributes.position;
    const zLo = isNeg ? thickness : 0;
    const zHi = isNeg ? 0 : thickness;
    const midZ = (zLo + zHi) * 0.5;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      let zMin = zLo;
      let zMax = zHi;
      for (const [nx, ny, nz, d] of clipPlanes) {
        if (nz > 1e-5) {
          const bound = -(nx * x + ny * y + d) / nz;
          if (bound > zMin) zMin = bound;
        } else if (nz < -1e-5) {
          const bound = -(nx * x + ny * y + d) / nz;
          if (bound < zMax) zMax = bound;
        }
      }
      if (zMin > zMax) {
        const avg = (zMin + zMax) * 0.5;
        zMin = avg;
        zMax = avg;
      }
      pos.setZ(i, z < midZ ? zMin : zMax);
    }
    pos.needsUpdate = true;
  }

  // Масштабируем UV в метры (1000 мм = 1 повтор текстуры)
  const uv = geo.attributes.uv;
  if (uv) {
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) / 1000, uv.getY(i) / 1000);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Строит монолитную 3D-панель с плавной радиусной фрезеровкой (галтелью) по краям
 * (например, филёнка двери с R=7 или фигурная полка с выборкой снизу).
 */
function buildFilletedPanelGeometry(loops, thickness, edgeSteps) {
  const step = edgeSteps[0];
  const absThick = Math.abs(thickness);
  const d = Math.min(Math.max(step.depth, 2), absThick - 1.5);
  const inset = Math.min(Math.max(step.inset, 2), 45);

  // Берём внешний контур (наибольшая по площади петля)
  const sorted = loops
    .filter((l) => l.length >= 3)
    .map((pts) => ({ pts, area: polygonSignedArea(pts) }))
    .sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  if (!sorted.length) return buildExtrudeGeometry(loops, thickness);

  // Приводим обход контура к CCW (положительная площадь), чтобы нормали смотрели наружу
  const outer = sorted[0].area < 0 ? sorted[0].pts.slice().reverse() : sorted[0].pts.slice();

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of outer) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const shrinkRing = (delta, zVal) =>
    outer.map(([x, y]) => [
      step.sides.left && Math.abs(x - minX) < 1.5 ? x + delta : (step.sides.right && Math.abs(x - maxX) < 1.5 ? x - delta : x),
      step.sides.bottom && Math.abs(y - minY) < 1.5 ? y + delta : (step.sides.top && Math.abs(y - maxY) < 1.5 ? y - delta : y),
      zVal,
    ]);

  // Строим упорядоченные по Z сечения (кольца) от z=0 до z=absThick
  const segs = 6;
  const rings = [];
  if (!step.front) {
    // Радиусная выборка снизу (z = 0..d): внизу отступ = inset, на высоте d отступ = 0
    for (let i = 0; i <= segs; i++) {
      const t = (i / segs) * (Math.PI / 2); // 0 -> pi/2
      const z = d * Math.sin(t);
      const delta = inset * Math.cos(t); // плавная вогнутая/выпуклая дуга радиуса
      rings.push(shrinkRing(delta, z));
    }
    rings.push(shrinkRing(0, absThick));
  } else {
    // Вогнутая радиусная выборка спереди (z = (absThick - d)..absThick), центр дуги на ребре (0, absThick)
    rings.push(shrinkRing(0, 0));
    for (let i = 0; i <= segs; i++) {
      const t = (i / segs) * (Math.PI / 2);
      const z = absThick - d * Math.cos(t);
      const delta = inset * Math.sin(t);
      rings.push(shrinkRing(delta, z));
    }
  }

  const n = outer.length;
  const positions = [];
  const pushTri = (a, b, c) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };

  // Боковые грани между кольцами
  for (let r = 0; r < rings.length - 1; r++) {
    const r0 = rings[r];
    const r1 = rings[r + 1];
    for (let j = 0; j < n; j++) {
      const jNext = (j + 1) % n;
      pushTri(r0[j], r0[jNext], r1[jNext]);
      pushTri(r0[j], r1[jNext], r1[j]);
    }
  }

  // Нижняя и верхняя крышки
  const botRing = rings[0];
  const topRing = rings[rings.length - 1];
  const botTris = THREE.ShapeUtils.triangulateShape(botRing.map(([x, y]) => new THREE.Vector2(x, y)), []);
  const topTris = THREE.ShapeUtils.triangulateShape(topRing.map(([x, y]) => new THREE.Vector2(x, y)), []);
  for (const [i0, i1, i2] of botTris) pushTri(botRing[i0], botRing[i2], botRing[i1]);
  for (const [i0, i1, i2] of topTris) pushTri(topRing[i0], topRing[i1], topRing[i2]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

function buildSweepGeometry(profilePts, pathPts) {
  if (!profilePts || profilePts.length < 3 || !pathPts || pathPts.length < 2) return null;
  // Приводим профиль к единому обходу для корректного Stencil-среза
  const prof = polygonSignedArea(profilePts) < 0 ? profilePts.slice().reverse() : profilePts;

  // Убираем совпадающие подряд точки траектории
  const pts = [pathPts[0]];
  for (let i = 1; i < pathPts.length; i++) {
    const prev = pts[pts.length - 1];
    if (Math.hypot(pathPts[i][0] - prev[0], pathPts[i][1] - prev[1]) > 0.1) {
      pts.push(pathPts[i]);
    }
  }
  if (pts.length < 2) return null;

  // На каждом узле траектории вычисляем вектор-митер в плоскости XY:
  // ось X профиля идёт по левой нормали (-ty, tx), ось Y профиля идёт вверх по +Z
  const segDirs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    const dy = pts[i + 1][1] - pts[i][1];
    const len = Math.hypot(dx, dy) || 1;
    segDirs.push([dx / len, dy / len]);
  }

  const miterDirs = [];
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) {
      const [tx, ty] = segDirs[0];
      miterDirs.push([-ty, tx]);
    } else if (i === pts.length - 1) {
      const [tx, ty] = segDirs[segDirs.length - 1];
      miterDirs.push([-ty, tx]);
    } else {
      const [t1x, t1y] = segDirs[i - 1];
      const [t2x, t2y] = segDirs[i];
      const n1x = -t1y, n1y = t1x;
      const n2x = -t2y, n2y = t2x;
      let mx = n1x + n2x;
      let my = n1y + n2y;
      const mLen = Math.hypot(mx, my);
      if (mLen < 1e-4) {
        miterDirs.push([n1x, n1y]);
      } else {
        mx /= mLen;
        my /= mLen;
        const dot = mx * n1x + my * n1y;
        const scale = Math.min(3.0, Math.abs(dot) > 0.15 ? 1 / dot : 1);
        miterDirs.push([mx * scale, my * scale]);
      }
    }
  }

  // Вычисляем кольца 3D-вершин на каждом узле траектории
  const nProf = prof.length;
  const rings = pts.map(([px, py], idx) => {
    const [mx, my] = miterDirs[idx];
    return prof.map(([u, v]) => [px + mx * u, py + my * u, v]);
  });

  const positions = [];
  const pushTri = (a, b, c) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  };

  // Боковые грани вдоль сегментов траектории
  for (let s = 0; s < rings.length - 1; s++) {
    const r0 = rings[s];
    const r1 = rings[s + 1];
    for (let j = 0; j < nProf; j++) {
      const jNext = (j + 1) % nProf;
      pushTri(r0[j], r1[j], r1[jNext]);
      pushTri(r0[j], r1[jNext], r0[jNext]);
    }
  }

  // Торцевые крышки в начале и конце траектории
  const profVecs = prof.map(([u, v]) => new THREE.Vector2(u, v));
  const capTris = THREE.ShapeUtils.triangulateShape(profVecs, []);
  const firstRing = rings[0];
  const lastRing = rings[rings.length - 1];
  for (const [i0, i1, i2] of capTris) {
    pushTri(firstRing[i0], firstRing[i2], firstRing[i1]);
    pushTri(lastRing[i0], lastRing[i1], lastRing[i2]);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

const cutGrooveMaterial = new THREE.MeshBasicMaterial({
  color: 0x3b3630,
  transparent: true,
  opacity: 0.42,
  side: THREE.DoubleSide,
  polygonOffset: true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -2,
});

function buildCutsMesh(cuts, thickness) {
  if (!cuts || cuts.length === 0) return null;
  const positions = [];
  for (const cut of cuts) {
    const z = cut.front ? thickness + 0.25 : -0.25;
    const hw = Math.max(1.0, (cut.width || 3) * 0.5);
    for (const [x1, y1, x2, y2] of cut.lines) {
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 0.5) continue;
      const nx = (-dy / len) * hw;
      const ny = (dx / len) * hw;
      const ax = x1 + nx, ay = y1 + ny;
      const bx = x1 - nx, by = y1 - ny;
      const cx = x2 - nx, cy = y2 - ny;
      const dxp = x2 + nx, dyp = y2 + ny;
      positions.push(
        ax, ay, z, bx, by, z, cx, cy, z,
        ax, ay, z, cx, cy, z, dxp, dyp, z
      );
    }
  }
  if (!positions.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Mesh(geo, cutGrooveMaterial);
}

function buildTriMeshGeometry(group) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(group.positions, 3));
  if (group.normals && group.normals.length === group.positions.length) {
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(group.normals, 3));
  } else {
    geo.computeVertexNormals();
  }
  return geo;
}

// ===== МАТЕРИАЛЫ И ТЕКСТУРЫ =====
const textureLoader = new THREE.TextureLoader();

function intColorToHex(colorInt) {
  // В Windows / Delphi TColor хранится как 0x00BBGGRR
  const r = colorInt & 0xff;
  const g = (colorInt >> 8) & 0xff;
  const b = (colorInt >> 16) & 0xff;
  return (r << 16) | (g << 8) | b;
}

function hashColor(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hue = Math.abs(h) % 360;
  return new THREE.Color().setHSL(hue / 360, 0.22, 0.72);
}

function createMaterialLibrary(sceneMaterials, config) {
  const matMap = new Map();
  const presets = config.materialColors || {};
  const textures = config.textures || [];

  for (const m of sceneMaterials) {
    const nameLower = (m.name || '').toLowerCase();
    const artLower = (m.article || '').toLowerCase();

    // 1. Поиск подходящего пресета цвета из config.json
    let preset = null;
    for (const [key, val] of Object.entries(presets)) {
      if (key === 'DEFAULT') continue;
      if (nameLower.includes(key.toLowerCase()) || artLower.includes(key.toLowerCase())) {
        preset = val;
        break;
      }
    }

    let baseColor;
    if (preset && preset.color) {
      baseColor = new THREE.Color(preset.color);
    } else if (m.colorInt != null && m.colorInt > 0) {
      baseColor = new THREE.Color(intColorToHex(m.colorInt));
    } else if (presets.DEFAULT && presets.DEFAULT.color) {
      baseColor = new THREE.Color(presets.DEFAULT.color);
    } else {
      baseColor = hashColor(m.name || m.id);
    }

    const matOpts = {
      color: baseColor,
      roughness: preset?.roughness ?? 0.58,
      metalness: preset?.metalness ?? 0.05,
      side: THREE.DoubleSide,
      clipShadows: true,
    };

    if (preset?.opacity !== undefined && preset.opacity < 1) {
      matOpts.transparent = true;
      matOpts.opacity = preset.opacity;
    }
    if (preset?.emissive) {
      matOpts.emissive = new THREE.Color(preset.emissive);
      matOpts.emissiveIntensity = 0.25;
    }

    // 2. Автоматический подбор текстуры из папки /textures/ по артикулу или имени
    const texMatch = textures.find(
      (t) =>
        (artLower && artLower.length >= 3 && (t.stem === artLower || t.stem.includes(artLower) || artLower.includes(t.stem))) ||
        (nameLower.length >= 4 && (t.stem === nameLower || nameLower.includes(t.stem)))
    );

    if (texMatch) {
      const texUrl = viewerMode === 'static' && !/^https?:|^\//.test(texMatch.url)
        ? `${basePath}${texMatch.url}`
        : texMatch.url;
      const tex = textureLoader.load(texUrl);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.colorSpace = THREE.SRGBColorSpace;
      matOpts.map = tex;
      matOpts.color = new THREE.Color('#ffffff');
    }

    const mat = new THREE.MeshStandardMaterial(matOpts);
    mat.userData = {
      id: m.id,
      name: m.name,
      article: m.article,
      origOpacity: mat.opacity,
      origTransparent: mat.transparent,
      meshes: [],
    };
    matMap.set(m.id, mat);
  }
  return matMap;
}

// ===== СБОРКА 3D-МОДЕЛИ =====
const modelRoot = new THREE.Group();
scene.add(modelRoot);

const edgeLines = [];
const animatedItems = []; // { pivot, obj, anim, target: 0|1, progress: 0..1 }
const clickableMeshes = [];
const allMeshes = [];
let showEdges = true;
let isXray = false;
let allOpen = false;

const edgeMaterial = new THREE.LineBasicMaterial({
  color: 0x1f2937,
  transparent: true,
  opacity: 0.22,
});

function buildSceneTree(nodes, matMap, furnMeshes) {
  // Кеш геометрий фурнитуры по FastID
  const furnGeoCache = new Map();
  function getFurnPartGeos(fastId) {
    if (!furnGeoCache.has(fastId)) {
      const groups = (furnMeshes && furnMeshes[fastId]) || [];
      furnGeoCache.set(
        fastId,
        groups.map((g) => ({ geo: buildTriMeshGeometry(g), material: g.material }))
      );
    }
    return furnGeoCache.get(fastId);
  }

  function createNodeObj(node) {
    const group = new THREE.Group();
    group.name = node.name || '';
    group.userData = { nodeId: node.id, nodeType: node.type, label: node.name };

    if (node.trans) {
      const [x, y, z] = node.trans.pos;
      const [qx, qy, qz, qw] = node.trans.quat;
      group.position.set(x, y, z);
      group.quaternion.set(qx, qy, qz, qw);
    }

    // Если у узла есть анимация БАЗИСа (AnimType 1 — дверь, 2 — ящик)
    let contentParent = group;
    let animRecord = null;
    if (node.anim && (node.anim.type === 1 || node.anim.type === 2)) {
      const animGroup = new THREE.Group();
      animGroup.name = `${node.name} (anim)`;
      group.add(animGroup);
      contentParent = animGroup;

      const start = new THREE.Vector3(...node.anim.start);
      const end = new THREE.Vector3(...node.anim.end);
      const axisVec = new THREE.Vector3().subVectors(end, start);
      const length = axisVec.length();
      const axisDir = length > 1e-4 ? axisVec.clone().normalize() : new THREE.Vector3(0, 1, 0);

      animRecord = {
        group: animGroup,
        type: node.anim.type,
        start,
        end,
        axisDir,
        limitRad: ((node.anim.limit || 90) * Math.PI) / 180,
        slideVec: axisVec.clone(),
        target: 0,
        progress: 0,
      };
      animatedItems.push(animRecord);
    }

    // Построение геометрии
    if (node.geom) {
      if (node.geom.kind === 'extrude') {
        const mat = matMap.get(node.geom.material) || matMap.values().next().value;
        const geo = node.geom.edgeSteps && node.geom.edgeSteps.length > 0
          ? buildFilletedPanelGeometry(node.geom.loops, node.geom.thickness, node.geom.edgeSteps)
          : buildExtrudeGeometry(node.geom.loops, node.geom.thickness, node.geom.clipPlanes);

        if (geo) {
          const mesh = new THREE.Mesh(geo, mat);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.userData.animRecord = animRecord;
          contentParent.add(mesh);
          allMeshes.push(mesh);
          if (mat.userData?.meshes) mat.userData.meshes.push(mesh);

          const edgesGeo = new THREE.EdgesGeometry(geo, 34);
          const line = new THREE.LineSegments(edgesGeo, edgeMaterial);
          mesh.add(line);
          mesh.userData.edgesGeo = edgesGeo;
          edgeLines.push(line);

          if (node.geom.cuts && node.geom.cuts.length > 0) {
            const cutMesh = buildCutsMesh(node.geom.cuts, node.geom.thickness);
            if (cutMesh) mesh.add(cutMesh);
          }
        }
      } else if (node.geom.kind === 'furnRef') {
        const parts = getFurnPartGeos(node.geom.fastId);
        for (const p of parts) {
          const mat = matMap.get(p.material) || matMap.values().next().value;
          const mesh = new THREE.Mesh(p.geo, mat);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.userData.animRecord = animRecord;
          contentParent.add(mesh);
          allMeshes.push(mesh);
          if (mat.userData?.meshes) mat.userData.meshes.push(mesh);
        }
      } else if (node.geom.kind === 'sweep') {
        const geo = buildSweepGeometry(node.geom.profile, node.geom.path);
        if (geo) {
          const mat = matMap.get(node.geom.material) || matMap.values().next().value;
          const mesh = new THREE.Mesh(geo, mat);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          contentParent.add(mesh);
          allMeshes.push(mesh);
          if (mat.userData?.meshes) mat.userData.meshes.push(mesh);

          const edgesGeo = new THREE.EdgesGeometry(geo, 28);
          const line = new THREE.LineSegments(edgesGeo, edgeMaterial);
          mesh.add(line);
          mesh.userData.edgesGeo = edgesGeo;
          edgeLines.push(line);
        }
      } else if (node.geom.kind === 'trimesh') {
        for (const g of node.geom.groups) {
          const geo = buildTriMeshGeometry(g);
          const mat = matMap.get(g.material) || matMap.values().next().value;
          const mesh = new THREE.Mesh(geo, mat);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          contentParent.add(mesh);
          allMeshes.push(mesh);
          if (mat.userData?.meshes) mat.userData.meshes.push(mesh);
        }
      }
    }

    // Рекурсия по детям
    for (const ch of node.children || []) {
      const chObj = createNodeObj(ch);
      contentParent.add(chObj);
    }

    // Пробрасываем ссылку на animRecord всем потомкам для клика по створке
    if (animRecord) {
      contentParent.traverse((o) => {
        if (o.isMesh && !o.userData.animRecord) {
          o.userData.animRecord = animRecord;
        }
        if (o.isMesh) clickableMeshes.push(o);
      });
    }

    return group;
  }

  const topGroups = [];
  for (const n of nodes) {
    const obj = createNodeObj(n);
    modelRoot.add(obj);
    topGroups.push({ node: n, obj });
  }
  return topGroups;
}

// Центрирование модели на полу (Y = 0)
let modelBox = new THREE.Box3();
let modelCenter = new THREE.Vector3();
let modelSize = new THREE.Vector3();

function centerModelAndShadow() {
  modelRoot.position.set(0, 0, 0);
  modelRoot.updateMatrixWorld(true);
  modelBox = new THREE.Box3().setFromObject(modelRoot);
  if (modelBox.isEmpty()) return;

  modelBox.getCenter(modelCenter);
  modelBox.getSize(modelSize);

  // Ставим центр модели по X/Z в 0, а низ модели на Y = 0
  modelRoot.position.set(-modelCenter.x, -modelBox.min.y, -modelCenter.z);
  modelRoot.updateMatrixWorld(true);

  modelBox = new THREE.Box3().setFromObject(modelRoot);
  modelBox.getCenter(modelCenter);
  modelBox.getSize(modelSize);

  const maxDim = Math.max(modelSize.x, modelSize.y, modelSize.z, 500);
  const d = maxDim * 1.4;
  dirLight.shadow.camera.left = -d;
  dirLight.shadow.camera.right = d;
  dirLight.shadow.camera.top = d;
  dirLight.shadow.camera.bottom = -d;
  dirLight.shadow.camera.near = 100;
  dirLight.shadow.camera.far = maxDim * 8;
  dirLight.position.set(maxDim * 1.1, maxDim * 1.8, maxDim * 1.4);
  dirLight.shadow.camera.updateProjectionMatrix();
}

let camAnim = null; // { startPos, endPos, startTarget, endTarget, elapsed, duration }

function getFitDistance() {
  const maxDim = Math.max(modelSize.x, modelSize.y, modelSize.z, 500);
  const fovRad = (camera.fov * Math.PI) / 180;
  return (maxDim / (2 * Math.tan(fovRad / 2))) * 1.38;
}

function animateCameraToDirection(dirVec, instant = false) {
  const dir = dirVec.clone();
  if (dir.lengthSq() < 1e-6) dir.set(0.62, 0.36, 0.85);
  dir.normalize();
  // Небольшой сдвиг для чистого «Сверху»/«Снизу», чтобы OrbitControls не ловил gimbal lock
  if (Math.abs(dir.x) < 1e-4 && Math.abs(dir.z) < 1e-4) {
    dir.z = dir.y > 0 ? 0.002 : -0.002;
    dir.normalize();
  }
  const dist = getFitDistance();
  const endPos = modelCenter.clone().addScaledVector(dir, dist);
  if (instant) {
    camAnim = null;
    controls.target.copy(modelCenter);
    camera.position.copy(endPos);
    controls.update();
    return;
  }
  camAnim = {
    startPos: camera.position.clone(),
    endPos,
    startTarget: controls.target.clone(),
    endTarget: modelCenter.clone(),
    elapsed: 0,
    duration: 0.32,
  };
}

function updateCameraAnim(dt) {
  if (!camAnim) return;
  camAnim.elapsed += dt;
  const raw = Math.min(1, camAnim.elapsed / camAnim.duration);
  const t = 1 - Math.pow(1 - raw, 3); // easeOutCubic
  camera.position.lerpVectors(camAnim.startPos, camAnim.endPos, t);
  controls.target.lerpVectors(camAnim.startTarget, camAnim.endTarget, t);
  if (raw >= 1) camAnim = null;
}

controls.addEventListener('start', () => {
  camAnim = null; // если пользователь начал крутить руками — прерываем автоперелёт
});

function setCameraView(mode, instant = false) {
  if (mode === 'front') {
    animateCameraToDirection(new THREE.Vector3(0, 0, 1), instant);
  } else if (mode === 'top') {
    animateCameraToDirection(new THREE.Vector3(0, 1, 0.002), instant);
  } else {
    animateCameraToDirection(new THREE.Vector3(0.62, 0.36, 0.85), instant);
  }
}

// ===== ВИДОВОЙ 3D-КУБ (VIEWCUBE КАК В AUTOCAD) =====
let viewCubeRender = null;
let viewCubeUpdateTheme = null;

function initViewCube() {
  const canvas = document.getElementById('viewcube-canvas');
  if (!canvas) return;

  const vcRenderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  vcRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const getSize = () => (window.innerWidth <= 680 ? 88 : 108);
  let size = getSize();
  vcRenderer.setSize(size, size, false);

  const vcScene = new THREE.Scene();
  const vcCamera = new THREE.PerspectiveCamera(34, 1, 0.1, 20);
  const vcDist = 3.25;

  // Порядок граней BoxGeometry в Three.js: +X, -X, +Y, -Y, +Z, -Z
  const faceLabels = ['СПРАВА', 'СЛЕВА', 'СВЕРХУ', 'СНИЗУ', 'СПЕРЕДИ', 'СЗАДИ'];

  function makeFaceTexture(label, dark, highlight) {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d');

    ctx.fillStyle = highlight
      ? (dark ? '#2563eb' : '#3b82f6')
      : (dark ? '#262c38' : '#f8fafc');
    ctx.fillRect(0, 0, 256, 256);

    // Аккуратная рамка грани
    ctx.strokeStyle = highlight
      ? '#ffffff'
      : (dark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.22)');
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, 246, 246);

    // Подпись грани
    ctx.fillStyle = highlight ? '#ffffff' : (dark ? '#e5e7eb' : '#1f2937');
    ctx.font = '700 42px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 128, 130);

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  let hoveredFaceIdx = -1;
  const cubeMats = faceLabels.map((lbl) => new THREE.MeshBasicMaterial({ map: makeFaceTexture(lbl, false, false) }));
  const cubeGeo = new THREE.BoxGeometry(1, 1, 1);
  const cubeMesh = new THREE.Mesh(cubeGeo, cubeMats);
  vcScene.add(cubeMesh);

  // Полупрозрачный маркер наведения на угол/ребро
  const hotMarker = new THREE.Mesh(
    new THREE.SphereGeometry(0.11, 14, 14),
    new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.9 })
  );
  hotMarker.visible = false;
  vcScene.add(hotMarker);

  // Короткие цветные оси X/Y/Z у нижнего угла куба (как в CAD)
  const axesOrigin = new THREE.Vector3(-0.62, -0.62, -0.62);
  const addAxis = (dir, color) => {
    const g = new THREE.BufferGeometry().setFromPoints([axesOrigin, axesOrigin.clone().addScaledVector(dir, 0.45)]);
    vcScene.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color })));
  };
  addAxis(new THREE.Vector3(1, 0, 0), 0xef4444); // X
  addAxis(new THREE.Vector3(0, 1, 0), 0x22c55e); // Y
  addAxis(new THREE.Vector3(0, 0, 1), 0x3b82f6); // Z

  function refreshFaceTextures(dark, activeFace) {
    for (let i = 0; i < 6; i++) {
      cubeMats[i].map?.dispose();
      cubeMats[i].map = makeFaceTexture(faceLabels[i], dark, i === activeFace);
      cubeMats[i].needsUpdate = true;
    }
  }

  viewCubeUpdateTheme = (dark) => refreshFaceTextures(dark, hoveredFaceIdx);

  const vcRay = new THREE.Raycaster();
  const vcPtr = new THREE.Vector2();

  function pickCubeTarget(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    vcPtr.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    vcPtr.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    vcRay.setFromCamera(vcPtr, vcCamera);
    const hits = vcRay.intersectObject(cubeMesh, false);
    if (!hits.length) return null;
    const p = hits[0].point;
    const edgeT = 0.31;
    const dx = Math.abs(p.x) > edgeT ? Math.sign(p.x) : 0;
    const dy = Math.abs(p.y) > edgeT ? Math.sign(p.y) : 0;
    const dz = Math.abs(p.z) > edgeT ? Math.sign(p.z) : 0;
    const dir = new THREE.Vector3(dx, dy, dz);
    if (dir.lengthSq() === 0 && hits[0].face) {
      dir.copy(hits[0].face.normal);
    }
    const isCenterFace = Math.abs(dx) + Math.abs(dy) + Math.abs(dz) === 1;
    const faceIdx = hits[0].face ? Math.floor(hits[0].faceIndex / 2) : -1;
    return { dir, isCenterFace, faceIdx, snapPoint: new THREE.Vector3(dx * 0.5, dy * 0.5, dz * 0.5) };
  }

  let dragStart = null;
  let draggingCube = false;
  let prevDrag = null;

  canvas.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    canvas.setPointerCapture(e.pointerId);
    dragStart = { x: e.clientX, y: e.clientY };
    prevDrag = { x: e.clientX, y: e.clientY };
    draggingCube = false;
  });

  canvas.addEventListener('pointermove', (e) => {
    if (dragStart) {
      const moved = Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y);
      if (moved > 5) draggingCube = true;
      if (draggingCube) {
        camAnim = null;
        const dx = e.clientX - prevDrag.x;
        const dy = e.clientY - prevDrag.y;
        prevDrag = { x: e.clientX, y: e.clientY };

        const offset = camera.position.clone().sub(controls.target);
        const sph = new THREE.Spherical().setFromVector3(offset);
        sph.theta -= dx * 0.014;
        sph.phi = Math.max(0.08, Math.min(Math.PI - 0.08, sph.phi - dy * 0.014));
        offset.setFromSpherical(sph);
        camera.position.copy(controls.target).add(offset);
        controls.update();
        hotMarker.visible = false;
        return;
      }
    }

    const pick = pickCubeTarget(e.clientX, e.clientY);
    if (!pick) {
      if (hoveredFaceIdx !== -1) {
        hoveredFaceIdx = -1;
        refreshFaceTextures(isDark, -1);
      }
      hotMarker.visible = false;
      return;
    }

    if (pick.isCenterFace) {
      hotMarker.visible = false;
      if (hoveredFaceIdx !== pick.faceIdx) {
        hoveredFaceIdx = pick.faceIdx;
        refreshFaceTextures(isDark, hoveredFaceIdx);
      }
    } else {
      if (hoveredFaceIdx !== -1) {
        hoveredFaceIdx = -1;
        refreshFaceTextures(isDark, -1);
      }
      hotMarker.position.copy(pick.snapPoint);
      hotMarker.visible = true;
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!dragStart) return;
    const wasDrag = draggingCube;
    dragStart = null;
    draggingCube = false;
    prevDrag = null;
    if (!wasDrag) {
      const pick = pickCubeTarget(e.clientX, e.clientY);
      if (pick) animateCameraToDirection(pick.dir, false);
    }
  });

  canvas.addEventListener('pointerleave', () => {
    if (!dragStart) {
      if (hoveredFaceIdx !== -1) {
        hoveredFaceIdx = -1;
        refreshFaceTextures(isDark, -1);
      }
      hotMarker.visible = false;
    }
  });

  window.addEventListener('resize', () => {
    const next = getSize();
    if (next !== size) {
      size = next;
      vcRenderer.setSize(size, size, false);
    }
  });

  const tmpDir = new THREE.Vector3();
  viewCubeRender = () => {
    tmpDir.subVectors(camera.position, controls.target).normalize();
    vcCamera.position.copy(tmpDir).multiplyScalar(vcDist);
    vcCamera.up.copy(camera.up);
    vcCamera.lookAt(0, 0, 0);
    vcRenderer.render(vcScene, vcCamera);
  };
}
initViewCube();

// ===== РАЗРЕЗ МОДЕЛИ ПО ОСЯМ X / Y / Z + СПЛОШНАЯ ЗАЛИВКА СРЕЗОВ (STENCIL CAPS) =====
const clipPlanes = {
  xMin: new THREE.Plane(new THREE.Vector3(1, 0, 0), Infinity),
  xMax: new THREE.Plane(new THREE.Vector3(-1, 0, 0), Infinity),
  yMin: new THREE.Plane(new THREE.Vector3(0, 1, 0), Infinity),
  yMax: new THREE.Plane(new THREE.Vector3(0, -1, 0), Infinity),
  zMin: new THREE.Plane(new THREE.Vector3(0, 0, 1), Infinity),
  zMax: new THREE.Plane(new THREE.Vector3(0, 0, -1), Infinity),
};
const clipKeys = ['xMin', 'xMax', 'yMin', 'yMax', 'zMin', 'zMax'];
const stencilCapState = {}; // key -> { built, backMat, frontMat, stencilMeshes, capMesh }

function ensureStencilCapForPlane(key, index) {
  if (stencilCapState[key]) return stencilCapState[key];

  const plane = clipPlanes[key];
  const otherPlanes = clipKeys.filter((k) => k !== key).map((k) => clipPlanes[k]);
  const allSix = clipKeys.map((k) => clipPlanes[k]);

  const backMat = new THREE.MeshBasicMaterial({
    depthWrite: false,
    depthTest: false,
    colorWrite: false,
    side: THREE.BackSide,
    stencilWrite: true,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: THREE.IncrementWrapStencilOp,
    stencilZFail: THREE.IncrementWrapStencilOp,
    stencilZPass: THREE.IncrementWrapStencilOp,
    clippingPlanes: allSix,
  });

  const frontMat = new THREE.MeshBasicMaterial({
    depthWrite: false,
    depthTest: false,
    colorWrite: false,
    side: THREE.FrontSide,
    stencilWrite: true,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: THREE.DecrementWrapStencilOp,
    stencilZFail: THREE.DecrementWrapStencilOp,
    stencilZPass: THREE.DecrementWrapStencilOp,
    clippingPlanes: allSix,
  });

  const baseOrder = 10 + index * 3;
  const stencilMeshes = [];

  for (const srcMesh of allMeshes) {
    if (!srcMesh.parent || !srcMesh.geometry) continue;
    const mBack = new THREE.Mesh(srcMesh.geometry, backMat);
    mBack.renderOrder = baseOrder;
    mBack.visible = false;
    mBack.userData.isStencilHelper = true;
    mBack.userData.sourceMesh = srcMesh;
    srcMesh.parent.add(mBack);

    const mFront = new THREE.Mesh(srcMesh.geometry, frontMat);
    mFront.renderOrder = baseOrder;
    mFront.visible = false;
    mFront.userData.isStencilHelper = true;
    mFront.userData.sourceMesh = srcMesh;
    srcMesh.parent.add(mFront);

    stencilMeshes.push(mBack, mFront);
  }

  // Заглушка среза: плотный контрастный цвет среза плиты (как на чертеже)
  const capMat = new THREE.MeshStandardMaterial({
    color: 0xc9b99f,
    roughness: 0.72,
    metalness: 0.04,
    side: THREE.DoubleSide,
    clippingPlanes: otherPlanes,
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ZeroStencilOp,
    stencilZFail: THREE.ZeroStencilOp,
    stencilZPass: THREE.ZeroStencilOp,
  });

  const capSize = Math.max(modelSize.length() * 3, 12000);
  const capMesh = new THREE.Mesh(new THREE.PlaneGeometry(capSize, capSize), capMat);
  capMesh.renderOrder = baseOrder + 1;
  capMesh.visible = false;
  capMesh.frustumCulled = false;
  scene.add(capMesh);

  // Чёткий контур каждой срезанной панели поверх заливки (чтобы стыки деталей не сливались)
  const outlineMat = new THREE.LineBasicMaterial({
    color: 0x111827,
    clippingPlanes: otherPlanes,
    depthTest: true,
  });
  const outlineGeo = new THREE.BufferGeometry();
  const outlineMesh = new THREE.LineSegments(outlineGeo, outlineMat);
  outlineMesh.renderOrder = baseOrder + 2;
  outlineMesh.visible = false;
  outlineMesh.frustumCulled = false;
  scene.add(outlineMesh);

  const state = { backMat, frontMat, stencilMeshes, capMesh, outlineMesh, plane };
  stencilCapState[key] = state;
  return state;
}

// Вспомогательные векторы для быстрого расчёта контура среза (без лишних аллокаций)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _boxW = new THREE.Box3();
const _meshCorners = Array.from({ length: 8 }, () => new THREE.Vector3());

function updateSectionOutline(st) {
  const plane = st.plane;
  const n = plane.normal;
  const eps = 1e-3;
  const lift = 0.45; // чуть выше Stencil-заглушки (+0.08 мм), чтобы контур был кристально чётким
  const segCoords = [];

  for (const srcMesh of allMeshes) {
    if (!srcMesh.geometry) continue;
    let vis = true;
    let cur = srcMesh;
    while (cur) {
      if (!cur.visible) { vis = false; break; }
      cur = cur.parent;
    }
    if (!vis) continue;

    const geo = srcMesh.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox;
    if (!bb) continue;

    // Быстрая проверка пересечения мирового boundingBox меша с плоскостью
    srcMesh.updateWorldMatrix(true, false);
    const matW = srcMesh.matrixWorld;
    _meshCorners[0].set(bb.min.x, bb.min.y, bb.min.z).applyMatrix4(matW);
    _meshCorners[1].set(bb.min.x, bb.min.y, bb.max.z).applyMatrix4(matW);
    _meshCorners[2].set(bb.min.x, bb.max.y, bb.min.z).applyMatrix4(matW);
    _meshCorners[3].set(bb.min.x, bb.max.y, bb.max.z).applyMatrix4(matW);
    _meshCorners[4].set(bb.max.x, bb.min.y, bb.min.z).applyMatrix4(matW);
    _meshCorners[5].set(bb.max.x, bb.min.y, bb.max.z).applyMatrix4(matW);
    _meshCorners[6].set(bb.max.x, bb.max.y, bb.min.z).applyMatrix4(matW);
    _meshCorners[7].set(bb.max.x, bb.max.y, bb.max.z).applyMatrix4(matW);

    let minD = Infinity;
    let maxD = -Infinity;
    for (let c = 0; c < 8; c++) {
      const d = plane.distanceToPoint(_meshCorners[c]);
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
    if (minD > eps || maxD < -eps) continue;

    const pos = geo.attributes.position;
    const idx = geo.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;

    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      _vA.fromBufferAttribute(pos, i0).applyMatrix4(matW);
      _vB.fromBufferAttribute(pos, i1).applyMatrix4(matW);
      _vC.fromBufferAttribute(pos, i2).applyMatrix4(matW);

      const dA = plane.distanceToPoint(_vA);
      const dB = plane.distanceToPoint(_vB);
      const dC = plane.distanceToPoint(_vC);

      // Игнорируем треугольники целиком по одну сторону или лежащие в самой плоскости
      if ((dA > eps && dB > eps && dC > eps) || (dA < -eps && dB < -eps && dC < -eps)) continue;
      if (Math.abs(dA) <= eps && Math.abs(dB) <= eps && Math.abs(dC) <= eps) continue;

      let hits = 0;
      const addEdge = (u, v, du, dv) => {
        if ((du > eps && dv < -eps) || (du < -eps && dv > eps)) {
          const frac = du / (du - dv);
          const target = hits === 0 ? _p1 : _p2;
          target.lerpVectors(u, v, frac);
          hits++;
        } else if (Math.abs(du) <= eps && Math.abs(dv) > eps) {
          const target = hits === 0 ? _p1 : _p2;
          target.copy(u);
          hits++;
        }
      };

      addEdge(_vA, _vB, dA, dB);
      if (hits < 2) addEdge(_vB, _vC, dB, dC);
      if (hits < 2) addEdge(_vC, _vA, dC, dA);

      if (hits === 2 && _p1.distanceToSquared(_p2) > 0.04) {
        segCoords.push(
          _p1.x + n.x * lift, _p1.y + n.y * lift, _p1.z + n.z * lift,
          _p2.x + n.x * lift, _p2.y + n.y * lift, _p2.z + n.z * lift
        );
      }
    }
  }

  st.outlineMesh.geometry.dispose();
  const nextGeo = new THREE.BufferGeometry();
  nextGeo.setAttribute('position', new THREE.Float32BufferAttribute(segCoords, 3));
  st.outlineMesh.geometry = nextGeo;
  st.outlineMesh.visible = segCoords.length > 0;
}

function updateStencilCaps(activeMap) {
  for (let i = 0; i < clipKeys.length; i++) {
    const key = clipKeys[i];
    const isActive = Boolean(activeMap[key]);
    if (!isActive) {
      const st = stencilCapState[key];
      if (st) {
        st.capMesh.visible = false;
        st.outlineMesh.visible = false;
        for (const sm of st.stencilMeshes) sm.visible = false;
      }
      continue;
    }

    const st = ensureStencilCapForPlane(key, i);
    st.capMesh.visible = true;
    // Позиционируем заглушку на +0.08 мм внутрь видимой стороны плоскости,
    // чтобы глобальная плоскость отсечения никогда не срезала саму заглушку
    st.plane.coplanarPoint(st.capMesh.position);
    st.capMesh.position.addScaledVector(st.plane.normal, 0.08);
    const lookTarget = st.capMesh.position.clone().sub(st.plane.normal);
    st.capMesh.lookAt(lookTarget);

    for (const sm of st.stencilMeshes) {
      let vis = true;
      let cur = sm.userData.sourceMesh;
      while (cur) {
        if (!cur.visible) { vis = false; break; }
        cur = cur.parent;
      }
      sm.visible = vis;
    }

    updateSectionOutline(st);
  }
}

function setupClipSliders() {
  const panel = document.getElementById('clip-panel');
  const btnClip = document.getElementById('btn-clip');
  if (!panel || !btnClip) return;

  const axes = [
    { key: 'x', minEl: document.getElementById('clip-x-min'), maxEl: document.getElementById('clip-x-max'), fill: document.getElementById('clip-x-fill'), label: document.getElementById('clip-x-val') },
    { key: 'y', minEl: document.getElementById('clip-y-min'), maxEl: document.getElementById('clip-y-max'), fill: document.getElementById('clip-y-fill'), label: document.getElementById('clip-y-val') },
    { key: 'z', minEl: document.getElementById('clip-z-min'), maxEl: document.getElementById('clip-z-max'), fill: document.getElementById('clip-z-fill'), label: document.getElementById('clip-z-val') },
  ];

  const applyClip = () => {
    if (modelBox.isEmpty()) return;
    let anyActive = false;
    const activeMap = {};
    const pad = 6; // небольшой запас 6 мм по краям модели

    for (const ax of axes) {
      let vMin = Number(ax.minEl.value);
      let vMax = Number(ax.maxEl.value);
      if (vMin > vMax - 10) {
        vMin = Math.max(0, vMax - 10);
        ax.minEl.value = String(vMin);
      }
      const pMin = vMin / 1000;
      const pMax = vMax / 1000;
      ax.fill.style.left = `${pMin * 100}%`;
      ax.fill.style.right = `${(1 - pMax) * 100}%`;

      const bMin = modelBox.min[ax.key] - pad;
      const bMax = modelBox.max[ax.key] + pad;
      const span = Math.max(1, bMax - bMin);
      const cutLo = bMin + span * pMin;
      const cutHi = bMin + span * pMax;

      const realSpan = Math.round(modelSize[ax.key]);
      ax.label.textContent = `${Math.round(realSpan * pMin)} — ${Math.round(realSpan * pMax)} мм`;

      const loOn = vMin > 0;
      const hiOn = vMax < 1000;
      if (loOn || hiOn) anyActive = true;
      activeMap[`${ax.key}Min`] = loOn;
      activeMap[`${ax.key}Max`] = hiOn;
      clipPlanes[`${ax.key}Min`].constant = loOn ? -cutLo : Infinity;
      clipPlanes[`${ax.key}Max`].constant = hiOn ? cutHi : Infinity;
    }

    renderer.clippingPlanes = anyActive
      ? [clipPlanes.xMin, clipPlanes.xMax, clipPlanes.yMin, clipPlanes.yMax, clipPlanes.zMin, clipPlanes.zMax]
      : [];
    updateStencilCaps(activeMap);
    btnClip.classList.toggle('active', anyActive || !panel.classList.contains('hidden'));
  };

  for (const ax of axes) {
    ax.minEl.addEventListener('input', () => {
      if (Number(ax.minEl.value) > Number(ax.maxEl.value) - 10) {
        ax.minEl.value = String(Math.max(0, Number(ax.maxEl.value) - 10));
      }
      applyClip();
    });
    ax.maxEl.addEventListener('input', () => {
      if (Number(ax.maxEl.value) < Number(ax.minEl.value) + 10) {
        ax.maxEl.value = String(Math.min(1000, Number(ax.minEl.value) + 10));
      }
      applyClip();
    });
  }

  document.getElementById('btn-clip-reset').addEventListener('click', () => {
    for (const ax of axes) {
      ax.minEl.value = '0';
      ax.maxEl.value = '1000';
    }
    applyClip();
  });

  btnClip.addEventListener('click', () => {
    panel.classList.toggle('hidden');
    applyClip();
  });
  document.getElementById('btn-clip-close').addEventListener('click', () => {
    panel.classList.add('hidden');
    applyClip();
  });

  window.__updateClipBounds = applyClip;
}
setupClipSliders();

// ===== МАГНИТНАЯ 3D-ЛИНЕЙКА (ПРИЛИПАНИЕ К УГЛАМ, РЁБРАМ И СРЕЗАМ) =====
let rulerActive = false;
let rulerStartPt = null;
let lastSnap = null; // { point: Vector3, kind: 'vertex'|'mid'|'edge'|'face', screenX, screenY }
let shiftPressed = false;
let orthoLocked = false; // кнопка «По осям» для телефона, планшета и ПК
const rulerMeasurements = []; // [{ a, b, group, labelEl }]

const rulerGroup = new THREE.Group();
scene.add(rulerGroup);

// Оверлей для 2D-меток размеров, магнитного прицела и HUD-панели линейки
const rulerOverlay = document.createElement('div');
rulerOverlay.id = 'ruler-overlay';
document.body.appendChild(rulerOverlay);

const snapMarkerEl = document.createElement('div');
snapMarkerEl.className = 'snap-marker';
rulerOverlay.appendChild(snapMarkerEl);

const liveLabelEl = document.createElement('div');
liveLabelEl.className = 'ruler-label live';
liveLabelEl.style.display = 'none';
rulerOverlay.appendChild(liveLabelEl);

const rulerHud = document.createElement('div');
rulerHud.className = 'ruler-hud hidden';
rulerHud.innerHTML =
  '<span id="ruler-hud-text">Линейка: наведите на угол или ребро</span>' +
  '<button id="ruler-ortho-btn" class="ruler-hud-btn" type="button" title="Строго по осям X, Y или Z (как Shift)">По осям</button>' +
  '<button id="ruler-clear-btn" class="ruler-hud-btn" type="button">Очистить</button>';
document.body.appendChild(rulerHud);
const rulerHudText = document.getElementById('ruler-hud-text');
const rulerOrthoBtn = document.getElementById('ruler-ortho-btn');

function updateOrthoBtnUI() {
  rulerOrthoBtn.classList.toggle('active', orthoLocked || shiftPressed);
}

rulerOrthoBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  orthoLocked = !orthoLocked;
  updateOrthoBtnUI();
  if (rulerStartPt && lastSnap) {
    updateLivePreview(applyOrthoIfShift(lastSnap.point));
  }
});

// Живая 3D-линия превью (rubber band) и точка старта
const previewLineMat = new THREE.LineBasicMaterial({ color: 0x2563eb, depthTest: false });
const previewLineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
const previewLine = new THREE.Line(previewLineGeo, previewLineMat);
previewLine.renderOrder = 999;
previewLine.visible = false;
scene.add(previewLine);

const previewDotMat = new THREE.MeshBasicMaterial({ color: 0x2563eb, depthTest: false });
const previewStartDot = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 14), previewDotMat);
previewStartDot.renderOrder = 1000;
previewStartDot.visible = false;
scene.add(previewStartDot);

function dotRadiusForScene() {
  return Math.max(modelSize.length() * 0.0032, 5);
}

function projectToScreen(vec3) {
  const v = vec3.clone().project(camera);
  if (v.z > 1) return null; // позади камеры
  const rect = renderer.domElement.getBoundingClientRect();
  return {
    x: rect.left + (v.x * 0.5 + 0.5) * rect.width,
    y: rect.top + (-v.y * 0.5 + 0.5) * rect.height,
  };
}

function isPointClippedOut(pt) {
  for (const pl of renderer.clippingPlanes) {
    if (pl.distanceToPoint(pt) < -0.5) return true;
  }
  return false;
}

function updateLivePreview(endPt) {
  if (!rulerStartPt || !endPt) {
    previewLine.visible = false;
    liveLabelEl.style.display = 'none';
    return;
  }
  const pos = previewLine.geometry.attributes.position;
  pos.setXYZ(0, rulerStartPt.x, rulerStartPt.y, rulerStartPt.z);
  pos.setXYZ(1, endPt.x, endPt.y, endPt.z);
  pos.needsUpdate = true;
  previewLine.geometry.computeBoundingSphere();
  previewLine.visible = true;

  const distMm = Math.round(rulerStartPt.distanceTo(endPt));
  const mid = new THREE.Vector3().addVectors(rulerStartPt, endPt).multiplyScalar(0.5);
  const scr = projectToScreen(mid);
  if (scr) {
    liveLabelEl.textContent = `${distMm} мм`;
    liveLabelEl.style.left = `${scr.x}px`;
    liveLabelEl.style.top = `${scr.y - 16}px`;
    liveLabelEl.style.display = 'block';
  } else {
    liveLabelEl.style.display = 'none';
  }
}

function updateRulerLabelsPositions() {
  for (const m of rulerMeasurements) {
    const mid = new THREE.Vector3().addVectors(m.a, m.b).multiplyScalar(0.5);
    const scr = projectToScreen(mid);
    if (scr) {
      m.labelEl.style.left = `${scr.x}px`;
      m.labelEl.style.top = `${scr.y - 14}px`;
      m.labelEl.style.display = 'block';
    } else {
      m.labelEl.style.display = 'none';
    }
  }
  if (rulerActive && rulerStartPt && lastSnap) {
    updateLivePreview(applyOrthoIfShift(lastSnap.point));
  }
}

function clearRuler() {
  rulerStartPt = null;
  previewLine.visible = false;
  previewStartDot.visible = false;
  liveLabelEl.style.display = 'none';
  for (const m of rulerMeasurements) {
    rulerGroup.remove(m.group);
    m.group.traverse((o) => {
      o.geometry?.dispose();
      o.material?.dispose();
    });
    m.labelEl.remove();
  }
  rulerMeasurements.length = 0;
  if (rulerActive) {
    rulerHudText.textContent = 'Линейка: кликните по 1-й точке (магнит к углам и рёбрам)';
  }
}

document.getElementById('ruler-clear-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  clearRuler();
});

const _upY = new THREE.Vector3(0, 1, 0);

function createThinArrowTip(tipPoint, dirOut, headLen, colorHex, renderOrder) {
  const headRad = headLen * 0.15; // тонкая острая чертёжная стрелочка (1:6.6)
  const coneGeo = new THREE.ConeGeometry(headRad, headLen, 10);
  const coneMat = new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false });
  const cone = new THREE.Mesh(coneGeo, coneMat);
  cone.quaternion.setFromUnitVectors(_upY, dirOut);
  // Остриё конуса упирается точно в tipPoint
  cone.position.copy(tipPoint).addScaledVector(dirOut, -headLen * 0.5);
  cone.renderOrder = renderOrder;
  return cone;
}

function addFixedMeasurement(a, b) {
  const grp = new THREE.Group();
  const len = a.distanceTo(b);
  const colorHex = 0xef4444;

  const lineGeo = new THREE.BufferGeometry().setFromPoints([a, b]);
  const lineMat = new THREE.LineBasicMaterial({ color: colorHex, depthTest: false });
  const line = new THREE.Line(lineGeo, lineMat);
  line.renderOrder = 994;
  grp.add(line);

  if (len > 1) {
    const dirAtoB = new THREE.Vector3().subVectors(b, a).normalize();
    const dirBtoA = dirAtoB.clone().negate();
    const headLen = Math.min(len * 0.32, Math.max(modelSize.length() * 0.011, 20));
    grp.add(createThinArrowTip(a, dirBtoA, headLen, colorHex, 995));
    grp.add(createThinArrowTip(b, dirAtoB, headLen, colorHex, 995));
  }

  rulerGroup.add(grp);

  const distMm = Math.round(len);
  const dx = Math.round(Math.abs(b.x - a.x));
  const dy = Math.round(Math.abs(b.y - a.y));
  const dz = Math.round(Math.abs(b.z - a.z));

  const labelEl = document.createElement('div');
  labelEl.className = 'ruler-label';
  labelEl.textContent = `${distMm} мм`;
  rulerOverlay.appendChild(labelEl);

  rulerMeasurements.push({ a: a.clone(), b: b.clone(), group: grp, labelEl });
  rulerHudText.textContent = `Замер: ${distMm} мм  (ΔX: ${dx}, ΔY: ${dy}, ΔZ: ${dz})`;
  updateRulerLabelsPositions();
}

function applyOrthoIfShift(pt) {
  if ((!shiftPressed && !orthoLocked) || !rulerStartPt) return pt;
  const dx = Math.abs(pt.x - rulerStartPt.x);
  const dy = Math.abs(pt.y - rulerStartPt.y);
  const dz = Math.abs(pt.z - rulerStartPt.z);
  const out = rulerStartPt.clone();
  if (dx >= dy && dx >= dz) out.x = pt.x;
  else if (dy >= dx && dy >= dz) out.y = pt.y;
  else out.z = pt.z;
  return out;
}

const _snapA = new THREE.Vector3();
const _snapB = new THREE.Vector3();
const _snapMid = new THREE.Vector3();
const _snapSeg = new THREE.Line3();
const _snapClosest = new THREE.Vector3();

function findMagneticSnap(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);

  const visibleMeshes = allMeshes.filter((m) => {
    let cur = m;
    while (cur) {
      if (!cur.visible) return false;
      cur = cur.parent;
    }
    return true;
  });

  const hits = raycaster.intersectObjects(visibleMeshes, false).filter((h) => !isPointClippedOut(h.point));
  const topHit = hits[0] || null;

  let bestVertex = null;
  let bestVertexDist = 18; // px
  let bestMid = null;
  let bestMidDist = 13; // px
  let bestEdge = null;
  let bestEdgeDist = 11; // px

  const checkSegment = (pA, pB, matWorld) => {
    if (matWorld) {
      _snapA.copy(pA).applyMatrix4(matWorld);
      _snapB.copy(pB).applyMatrix4(matWorld);
    } else {
      _snapA.copy(pA);
      _snapB.copy(pB);
    }
    if (isPointClippedOut(_snapA) && isPointClippedOut(_snapB)) return;

    // 1. Вершины (углы)
    for (const pt of [_snapA, _snapB]) {
      if (isPointClippedOut(pt)) continue;
      const scr = projectToScreen(pt);
      if (!scr) continue;
      const d = Math.hypot(scr.x - clientX, scr.y - clientY);
      if (d < bestVertexDist) {
        bestVertexDist = d;
        bestVertex = { point: pt.clone(), kind: 'vertex', screenX: scr.x, screenY: scr.y };
      }
    }

    // 2. Середина ребра
    _snapMid.addVectors(_snapA, _snapB).multiplyScalar(0.5);
    if (!isPointClippedOut(_snapMid)) {
      const scrM = projectToScreen(_snapMid);
      if (scrM) {
        const dM = Math.hypot(scrM.x - clientX, scrM.y - clientY);
        if (dM < bestMidDist) {
          bestMidDist = dM;
          bestMid = { point: _snapMid.clone(), kind: 'mid', screenX: scrM.x, screenY: scrM.y };
        }
      }
    }

    // 3. Ближайшая точка на ребре (если есть точка пересечения с гранью)
    if (topHit) {
      _snapSeg.set(_snapA, _snapB);
      _snapSeg.closestPointToPoint(topHit.point, true, _snapClosest);
      if (!isPointClippedOut(_snapClosest)) {
        const scrE = projectToScreen(_snapClosest);
        if (scrE) {
          const dE = Math.hypot(scrE.x - clientX, scrE.y - clientY);
          if (dE < bestEdgeDist) {
            bestEdgeDist = dE;
            bestEdge = { point: _snapClosest.clone(), kind: 'edge', screenX: scrE.x, screenY: scrE.y };
          }
        }
      }
    }
  };

  // Проверяем реальные рёбра (EdgesGeometry) у 2 ближайших попавших под луч деталей
  const candidateMeshes = new Set();
  for (let i = 0; i < Math.min(hits.length, 3); i++) {
    candidateMeshes.add(hits[i].object);
  }
  for (const mesh of candidateMeshes) {
    const eGeo = mesh.userData.edgesGeo;
    if (!eGeo) continue;
    mesh.updateWorldMatrix(true, false);
    const pos = eGeo.attributes.position;
    const pA = new THREE.Vector3();
    const pB = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += 2) {
      pA.fromBufferAttribute(pos, i);
      pB.fromBufferAttribute(pos, i + 1);
      checkSegment(pA, pB, mesh.matrixWorld);
    }
  }

  // Также прилипаем к контурам активного разреза (чтобы удобно измерять прямо в разрезе!)
  for (const key of clipKeys) {
    const st = stencilCapState[key];
    if (!st || !st.outlineMesh || !st.outlineMesh.visible) continue;
    const pos = st.outlineMesh.geometry.attributes.position;
    if (!pos) continue;
    const pA = new THREE.Vector3();
    const pB = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += 2) {
      pA.fromBufferAttribute(pos, i);
      pB.fromBufferAttribute(pos, i + 1);
      checkSegment(pA, pB, null);
    }
  }

  if (bestVertex) return bestVertex;
  if (bestMid) return bestMid;
  if (bestEdge) return bestEdge;
  if (topHit) {
    const scr = projectToScreen(topHit.point);
    if (scr) return { point: topHit.point.clone(), kind: 'face', screenX: scr.x, screenY: scr.y };
  }
  return null;
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Shift') {
    shiftPressed = true;
    updateOrthoBtnUI();
  }
  if (e.key === 'Escape' && rulerActive) {
    if (rulerStartPt) {
      rulerStartPt = null;
      previewLine.visible = false;
      previewStartDot.visible = false;
      liveLabelEl.style.display = 'none';
      rulerHudText.textContent = 'Линейка: кликните по 1-й точке (магнит к углам и рёбрам)';
    } else {
      btnRuler.click();
    }
  }
});
window.addEventListener('keyup', (e) => {
  if (e.key === 'Shift') {
    shiftPressed = false;
    updateOrthoBtnUI();
  }
});

// ===== КЛИКИ И НАВЕДЕНИЕ ПО МОДЕЛИ (АНИМАЦИЯ + МАГНИТНАЯ ЛИНЕЙКА) =====
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downPos = null;

renderer.domElement.addEventListener('pointermove', (e) => {
  if (!rulerActive) {
    snapMarkerEl.style.display = 'none';
    return;
  }
  const snap = findMagneticSnap(e.clientX, e.clientY);
  lastSnap = snap;
  if (!snap) {
    snapMarkerEl.style.display = 'none';
    return;
  }
  const pt = applyOrthoIfShift(snap.point);
  const scr = pt === snap.point ? { x: snap.screenX, y: snap.screenY } : projectToScreen(pt);
  if (scr) {
    snapMarkerEl.className = `snap-marker kind-${snap.kind}`;
    snapMarkerEl.style.left = `${scr.x}px`;
    snapMarkerEl.style.top = `${scr.y}px`;
    snapMarkerEl.style.display = 'block';
  }
  if (rulerStartPt) {
    updateLivePreview(pt);
  }
});

renderer.domElement.addEventListener('pointerdown', (e) => {
  downPos = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downPos) return;
  const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  downPos = null;
  if (moved > 6) return; // это было вращение, не клик

  if (rulerActive) {
    const snap = findMagneticSnap(e.clientX, e.clientY);
    if (!snap) return;
    const pt = applyOrthoIfShift(snap.point);
    const kindNames = { vertex: 'угол', mid: 'середина ребра', edge: 'ребро', face: 'поверхность' };
    if (!rulerStartPt) {
      rulerStartPt = pt.clone();
      const r = dotRadiusForScene();
      previewStartDot.scale.set(r, r, r);
      previewStartDot.position.copy(rulerStartPt);
      previewStartDot.visible = true;
      rulerHudText.textContent = `Точка 1 (${kindNames[snap.kind]}) • Выберите 2-ю точку (Shift — строго по оси)`;
    } else {
      addFixedMeasurement(rulerStartPt, pt);
      rulerStartPt = null;
      previewLine.visible = false;
      previewStartDot.visible = false;
      liveLabelEl.style.display = 'none';
    }
    return;
  }

  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);

  const visibleMeshes = allMeshes.filter((m) => {
    let cur = m;
    while (cur) {
      if (!cur.visible) return false;
      cur = cur.parent;
    }
    return true;
  });
  const hits = raycaster.intersectObjects(visibleMeshes, false).filter((h) => !isPointClippedOut(h.point));
  if (hits.length === 0) return;

  // Клик по анимированной дверце или ящику
  const animRec = hits[0].object.userData.animRecord;
  if (animRec) {
    animRec.target = animRec.target > 0.5 ? 0 : 1;
    showBanner(animRec.target ? 'Открываем элемент…' : 'Закрываем элемент…', 1200);
  }
});

// ===== ПРИМЕНЕНИЕ АНИМАЦИИ =====
function easeInOut(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function updateAnimations(dt) {
  let anyMoved = false;
  for (const item of animatedItems) {
    if (Math.abs(item.progress - item.target) < 0.001) continue;
    anyMoved = true;
    const speed = 2.1;
    if (item.progress < item.target) {
      item.progress = Math.min(item.target, item.progress + dt * speed);
    } else {
      item.progress = Math.max(item.target, item.progress - dt * speed);
    }
    const k = easeInOut(item.progress);

    if (item.type === 1) {
      // Вращение вокруг произвольной оси (start -> end)
      const angle = item.limitRad * k;
      const q = new THREE.Quaternion().setFromAxisAngle(item.axisDir, angle);
      const offset = item.start.clone().negate().applyQuaternion(q).add(item.start);
      item.group.position.copy(offset);
      item.group.quaternion.copy(q);
    } else if (item.type === 2) {
      // Выдвижение ящика
      item.group.position.copy(item.slideVec).multiplyScalar(k);
    }
  }
  // Если во время анимации включён разрез — обновляем контуры среза синхронно с движением дверцы
  if (anyMoved && renderer.clippingPlanes.length > 0 && window.__updateClipBounds) {
    window.__updateClipBounds();
  }
}

// ===== UI-ПАНЕЛЬ СОСТАВА И МАТЕРИАЛОВ =====
function populateSidePanel(topGroups, matMap) {
  const objContainer = document.getElementById('panel-objects');
  const matContainer = document.getElementById('panel-materials');
  objContainer.innerHTML = '';
  matContainer.innerHTML = '';

  // Группируем одинаковые имена верхнего уровня, если их много (или показываем каждый)
  topGroups.forEach(({ node, obj }) => {
    const row = document.createElement('label');
    row.className = 'tree-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.addEventListener('change', () => {
      obj.visible = cb.checked;
      if (window.__updateClipBounds) window.__updateClipBounds();
    });
    const span = document.createElement('span');
    span.className = 'tree-label';
    span.textContent = node.name || `Объект #${node.id}`;
    span.title = span.textContent;
    row.append(cb, span);
    if (node.anim) {
      const badge = document.createElement('span');
      badge.className = 'tree-badge';
      badge.textContent = node.anim.type === 2 ? 'ящик' : 'дверь';
      row.append(badge);
    }
    objContainer.append(row);
  });

  for (const mat of matMap.values()) {
    const row = document.createElement('label');
    row.className = 'tree-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.addEventListener('change', () => {
      for (const m of mat.userData.meshes) m.visible = cb.checked;
      if (window.__updateClipBounds) window.__updateClipBounds();
    });
    const sw = document.createElement('span');
    sw.className = 'tree-swatch';
    sw.style.background = '#' + mat.color.getHexString();
    const span = document.createElement('span');
    span.className = 'tree-label';
    span.textContent = mat.userData.name;
    span.title = mat.userData.name;
    const cnt = document.createElement('span');
    cnt.className = 'tree-badge';
    cnt.textContent = mat.userData.meshes.length;
    row.append(cb, sw, span, cnt);
    matContainer.append(row);
  }
}

// ===== КНОПКИ УПРАВЛЕНИЯ =====
document.getElementById('btn-fit').addEventListener('click', () => setCameraView('iso'));
document.querySelectorAll('[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => setCameraView(btn.dataset.view));
});

const btnEdges = document.getElementById('btn-edges');
btnEdges.classList.add('active');
btnEdges.addEventListener('click', () => {
  showEdges = !showEdges;
  btnEdges.classList.toggle('active', showEdges);
  for (const l of edgeLines) l.visible = showEdges;
});

const btnXray = document.getElementById('btn-xray');
let currentMatMap = null;
btnXray.addEventListener('click', () => {
  isXray = !isXray;
  btnXray.classList.toggle('active', isXray);
  if (!currentMatMap) return;
  for (const mat of currentMatMap.values()) {
    if (isXray) {
      mat.transparent = true;
      mat.opacity = 0.28;
      mat.depthWrite = false;
    } else {
      mat.transparent = mat.userData.origTransparent;
      mat.opacity = mat.userData.origOpacity;
      mat.depthWrite = true;
    }
    mat.needsUpdate = true;
  }
});

const btnAnim = document.getElementById('btn-anim');
btnAnim.addEventListener('click', () => {
  allOpen = !allOpen;
  btnAnim.classList.toggle('active', allOpen);
  btnAnim.textContent = allOpen ? 'Закрыть' : 'Открыть';
  for (const item of animatedItems) item.target = allOpen ? 1 : 0;
});

const btnRuler = document.getElementById('btn-ruler');
btnRuler.addEventListener('click', () => {
  rulerActive = !rulerActive;
  btnRuler.classList.toggle('active', rulerActive);
  rulerHud.classList.toggle('hidden', !rulerActive);
  if (rulerActive) {
    statusBanner.classList.add('hidden');
    rulerHudText.textContent = 'Магнитная линейка: наведите на угол (зелёный) или ребро (жёлтый)';
  } else {
    snapMarkerEl.style.display = 'none';
    rulerStartPt = null;
    previewLine.visible = false;
    previewStartDot.visible = false;
    liveLabelEl.style.display = 'none';
  }
});

document.getElementById('btn-theme').addEventListener('click', () => {
  isDark = !isDark;
  scene.background = isDark ? DARK_BG : LIGHT_BG;
  document.body.classList.toggle('dark-theme', isDark);
  edgeMaterial.color.set(isDark ? 0xffffff : 0x1f2937);
  edgeMaterial.opacity = isDark ? 0.16 : 0.22;
  if (viewCubeUpdateTheme) viewCubeUpdateTheme(isDark);
});

document.getElementById('btn-shot').addEventListener('click', () => {
  renderer.render(scene, camera);
  const a = document.createElement('a');
  a.download = `${slug}.png`;
  a.href = renderer.domElement.toDataURL('image/png');
  a.click();
  showBanner('Скриншот сохранён', 1800);
});

const sidePanel = document.getElementById('side-panel');
const btnPanel = document.getElementById('btn-panel');
const viewCubeWrap = document.getElementById('viewcube-wrap');
btnPanel.addEventListener('click', () => {
  const isClosed = sidePanel.classList.toggle('hidden');
  btnPanel.classList.toggle('active', !isClosed);
  if (viewCubeWrap) viewCubeWrap.classList.toggle('shifted', !isClosed);
});
document.getElementById('btn-close-panel').addEventListener('click', () => {
  sidePanel.classList.add('hidden');
  btnPanel.classList.remove('active');
  if (viewCubeWrap) viewCubeWrap.classList.remove('shifted');
});

document.querySelectorAll('.panel-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.panel-tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('panel-objects').style.display = tab.dataset.tab === 'objects' ? '' : 'none';
    document.getElementById('panel-materials').style.display = tab.dataset.tab === 'materials' ? '' : 'none';
  });
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ===== ЗАГРУЗКА КОНФИГА И СЦЕНЫ =====
async function init() {
  try {
    const cfgUrl = viewerMode === 'static'
      ? `${basePath}public-config.json?v=${Date.now()}`
      : '/api/public-config';
    const sceneUrl = viewerMode === 'static'
      ? `${basePath}models/${encodeURIComponent(slug)}/scene.json?v=${Date.now()}`
      : `/api/models/${encodeURIComponent(slug)}/scene`;
    const [cfgRes, sceneRes] = await Promise.all([fetch(cfgUrl), fetch(sceneUrl)]);
    if (!sceneRes.ok) throw new Error('Не удалось загрузить 3D-модель');

    const config = await cfgRes.json();
    const sceneData = await sceneRes.json();

    // Брендирование
    const brand = config.brand || {};
    if (brand.accentColor) {
      document.documentElement.style.setProperty('--accent', brand.accentColor);
    }
    const brandName = brand.name || '3D-просмотр';
    document.getElementById('brand-name').textContent = brandName;
    document.getElementById('brand-initials').textContent = brandName.slice(0, 2).toUpperCase();
    document.getElementById('model-title').textContent = sceneData.meta.title;

    if (sceneData.meta.note) {
      const nb = document.getElementById('note-box');
      nb.textContent = sceneData.meta.note;
      nb.classList.remove('hidden');
    }

    const contactBtn = document.getElementById('btn-contact');
    if (brand.telegram) {
      contactBtn.href = brand.telegram.startsWith('http') ? brand.telegram : `https://t.me/${brand.telegram.replace(/^@/, '')}`;
      contactBtn.textContent = 'Telegram';
      contactBtn.style.display = 'inline-flex';
    } else if (brand.whatsapp) {
      contactBtn.href = `https://wa.me/${brand.whatsapp.replace(/\D/g, '')}`;
      contactBtn.textContent = 'WhatsApp';
      contactBtn.style.display = 'inline-flex';
    } else if (brand.phone) {
      contactBtn.href = `tel:${brand.phone}`;
      contactBtn.textContent = brand.phone;
      contactBtn.style.display = 'inline-flex';
    }

    loaderText.textContent = 'Построение 3D-геометрии…';
    currentMatMap = createMaterialLibrary(sceneData.materials || [], config);
    const topGroups = buildSceneTree(sceneData.nodes || [], currentMatMap, sceneData.furnMeshes || {});
    centerModelAndShadow();
    if (window.__updateClipBounds) window.__updateClipBounds();
    setCameraView('iso', true);
    populateSidePanel(topGroups, currentMatMap);

    if (animatedItems.length > 0) {
      btnAnim.style.display = 'inline-flex';
      showBanner('Подсказка: вращайте пальцем/мышью, кликайте по дверцам для открытия', 4000);
    }

    loaderEl.classList.add('hidden');
  } catch (err) {
    loaderText.textContent = `Ошибка: ${err.message}`;
    console.error(err);
  }
}

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  updateCameraAnim(dt);
  updateAnimations(dt);
  controls.update();
  renderer.render(scene, camera);
  if (viewCubeRender) viewCubeRender();
  if (rulerMeasurements.length > 0 || (rulerActive && rulerStartPt)) {
    updateRulerLabelsPositions();
  }
}

init();
animate();

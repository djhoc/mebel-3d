import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  kelvinToHex,
  createTouchLoupe,
  createDetailRController,
  createCommentsController,
  createAssemblyController,
  createQrScannerController,
} from './viewer-extras.js?v=30';
import {
  renderEstimatePanel,
  createClientShowroomController,
  initWorkshopExtrasController,
} from './viewer-estimate-client.js?v=35';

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
const BG_PRESETS = {
  white: { color: new THREE.Color('#f8fafc'), dark: false },
  gray: { color: new THREE.Color('#e3e7ee'), dark: false },
  blue: { color: new THREE.Color('#d9e8f7'), dark: false },
  dark: { color: new THREE.Color('#181c24'), dark: true },
};
scene.background = BG_PRESETS.gray.color;

// Тёмный фон с деликатным повторяющимся логотипом-водяным знаком
let darkWmImg = null;
let darkBgCanvas = null;
let darkBgTexture = null;

function rebuildDarkBgTexture() {
  if (!darkWmImg || !darkWmImg.complete || !darkWmImg.naturalWidth) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(320, Math.round(window.innerWidth * dpr));
  const h = Math.max(320, Math.round(window.innerHeight * dpr));
  if (!darkBgCanvas) darkBgCanvas = document.createElement('canvas');
  darkBgCanvas.width = w;
  darkBgCanvas.height = h;
  const ctx = darkBgCanvas.getContext('2d');

  // Глубокий графитовый фон с мягкой виньеткой
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.48, w * 0.08, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
  grad.addColorStop(0, '#1d222c');
  grad.addColorStop(1, '#14171f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Шахматная сетка из логотипов под лёгким углом (деликатно, не бросается в глаза)
  const logoW = 148 * dpr;
  const logoH = logoW * (darkWmImg.naturalHeight / darkWmImg.naturalWidth);
  const stepX = 235 * dpr;
  const stepY = 165 * dpr;
  const angle = (-15 * Math.PI) / 180;

  ctx.save();
  ctx.globalAlpha = 0.068;
  const cols = Math.ceil(w / stepX) + 3;
  const rows = Math.ceil(h / stepY) + 3;
  for (let row = -1; row < rows; row++) {
    const xShift = (row & 1) ? stepX * 0.5 : 0;
    for (let col = -1; col < cols; col++) {
      const cx = col * stepX + xShift;
      const cy = row * stepY;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      ctx.drawImage(darkWmImg, -logoW * 0.5, -logoH * 0.5, logoW, logoH);
      ctx.restore();
    }
  }
  ctx.restore();

  if (!darkBgTexture) {
    darkBgTexture = new THREE.CanvasTexture(darkBgCanvas);
    darkBgTexture.colorSpace = THREE.SRGBColorSpace;
  } else {
    darkBgTexture.needsUpdate = true;
  }
  return darkBgTexture;
}

{
  const wmImg = new Image();
  wmImg.crossOrigin = 'anonymous';
  wmImg.onload = () => {
    darkWmImg = wmImg;
    if (isDark) {
      const tex = rebuildDarkBgTexture();
      if (tex) scene.background = tex;
    }
  };
  wmImg.src = viewerMode === 'static' ? `${basePath}img/dark-watermark.png` : '/img/dark-watermark.png';
}

const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.55;

const perspCamera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 10, 50000);
perspCamera.position.set(2200, 1800, 3200);

const orthoHalfInit = 1400;
const aspectInit = window.innerWidth / window.innerHeight;
const orthoCamera = new THREE.OrthographicCamera(
  -orthoHalfInit * aspectInit,
  orthoHalfInit * aspectInit,
  orthoHalfInit,
  -orthoHalfInit,
  -20000,
  60000
);
orthoCamera.position.copy(perspCamera.position);

let camera = orthoCamera;
let isOrthoCamera = true;

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.maxDistance = 20000;
controls.minDistance = 120;

function updateOrthoFrustumFromDist(dist) {
  const aspect = window.innerWidth / window.innerHeight;
  const halfH = Math.max(120, dist * Math.tan((perspCamera.fov * Math.PI) / 360));
  orthoCamera.left = -halfH * aspect;
  orthoCamera.right = halfH * aspect;
  orthoCamera.top = halfH;
  orthoCamera.bottom = -halfH;
  orthoCamera.zoom = 1;
  orthoCamera.updateProjectionMatrix();
}

function setCameraProjection(mode) {
  const wantOrtho = mode === 'ortho';
  if (wantOrtho === isOrthoCamera) { syncProjectionUI(); return; }
  const dist = Math.max(120, camera.position.distanceTo(controls.target));
  const pos = camera.position.clone();
  const up = camera.up.clone();
  const tgt = controls.target.clone();

  isOrthoCamera = wantOrtho;
  if (wantOrtho) {
    updateOrthoFrustumFromDist(dist);
    orthoCamera.position.copy(pos);
    orthoCamera.up.copy(up);
    orthoCamera.lookAt(tgt);
    camera = orthoCamera;
  } else {
    // Пересчитываем расстояние с учётом текущего zoom ортокамеры
    const effDist = Math.max(120, dist / Math.max(0.15, orthoCamera.zoom));
    const dir = pos.clone().sub(tgt).normalize();
    perspCamera.position.copy(tgt).addScaledVector(dir, effDist);
    perspCamera.up.copy(up);
    perspCamera.lookAt(tgt);
    camera = perspCamera;
  }
  controls.object = camera;
  controls.target.copy(tgt);
  controls.update();

  syncProjectionUI();
}

function syncProjectionUI() {
  document.getElementById('btn-cam-persp')?.classList.toggle('active', !isOrthoCamera);
  document.getElementById('btn-cam-ortho')?.classList.toggle('active', isOrthoCamera);
  const fovRow = document.getElementById('fov-slider-row');
  if (fovRow) fovRow.style.opacity = isOrthoCamera ? '0.45' : '1';
}

// Освещение (3 пресета + яркость + цветовая температура)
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

function applyColorTemperature(kelvin) {
  const mainHex = kelvinToHex(kelvin);
  const mainCol = new THREE.Color(mainHex);
  dirLight.color.copy(mainCol);
  hemiLight.color.copy(mainCol).lerp(new THREE.Color(0xffffff), 0.45);
  fillLight.color.copy(mainCol).lerp(new THREE.Color(0xdce8ff), 0.6);
}

function applyLightPreset(name) {
  if (name === 'soft') {
    hemiLight.intensity = 1.1;
    dirLight.intensity = 0.65;
    fillLight.intensity = 0.6;
    scene.environmentIntensity = 0.68;
  } else if (name === 'contrast') {
    hemiLight.intensity = 0.42;
    dirLight.intensity = 1.65;
    fillLight.intensity = 0.22;
    scene.environmentIntensity = 0.38;
  } else {
    // studio
    hemiLight.intensity = 0.75;
    dirLight.intensity = 1.15;
    fillLight.intensity = 0.45;
    scene.environmentIntensity = 0.55;
  }
}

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

function applyPlanarUV(geo, texDir = 0, tileMm = 760) {
  geo.computeVertexNormals();
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const swap = texDir === 2;
  if (geo.attributes.uv) {
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i) / tileMm;
      const v = uv.getY(i) / tileMm;
      if (swap) uv.setXY(i, v, u);
      else uv.setXY(i, u, v);
    }
    uv.needsUpdate = true;
    return;
  }
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const nx = Math.abs(norm.getX(i)), ny = Math.abs(norm.getY(i)), nz = Math.abs(norm.getZ(i));
    let u, v;
    if (nz >= nx && nz >= ny) { u = x / tileMm; v = y / tileMm; }
    else if (nx >= ny) { u = z / tileMm; v = y / tileMm; }
    else { u = x / tileMm; v = z / tileMm; }
    uvs[i * 2] = swap ? v : u;
    uvs[i * 2 + 1] = swap ? u : v;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

function buildExtrudeGeometry(loops, thickness, clipPlanes, texDir = 0) {
  if (!loops || loops.length === 0) return null;
  const absThick = Math.abs(thickness);
  if (absThick < 0.01) return null;
  const isNeg = thickness < 0;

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
    if (parent) parent.holes.push(item.pts);
    else shapesData.push(item);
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

  const geo = new THREE.ExtrudeGeometry(shapes, { depth: absThick, bevelEnabled: false, curveSegments: 12 });
  if (isNeg) geo.translate(0, 0, thickness);

  if (clipPlanes && clipPlanes.length > 0) {
    const pos = geo.attributes.position;
    const zLo = isNeg ? thickness : 0;
    const zHi = isNeg ? 0 : thickness;
    const midZ = (zLo + zHi) * 0.5;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      let zMin = zLo, zMax = zHi;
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
        zMin = avg; zMax = avg;
      }
      pos.setZ(i, z < midZ ? zMin : zMax);
    }
    pos.needsUpdate = true;
  }

  applyPlanarUV(geo, texDir);
  return geo;
}

function buildFilletedPanelGeometry(loops, thickness, edgeSteps, texDir = 0) {
  const step = edgeSteps[0];
  const absThick = Math.abs(thickness);
  const d = Math.min(Math.max(step.depth, 2), absThick - 1.5);
  const inset = Math.min(Math.max(step.inset, 2), 45);

  const sorted = loops
    .filter((l) => l.length >= 3)
    .map((pts) => ({ pts, area: polygonSignedArea(pts) }))
    .sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  if (!sorted.length) return buildExtrudeGeometry(loops, thickness);

  const outer = sorted[0].area < 0 ? sorted[0].pts.slice().reverse() : sorted[0].pts.slice();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of outer) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }

  const shrinkRing = (delta, zVal) =>
    outer.map(([x, y]) => [
      step.sides.left && Math.abs(x - minX) < 1.5 ? x + delta : (step.sides.right && Math.abs(x - maxX) < 1.5 ? x - delta : x),
      step.sides.bottom && Math.abs(y - minY) < 1.5 ? y + delta : (step.sides.top && Math.abs(y - maxY) < 1.5 ? y - delta : y),
      zVal,
    ]);

  const segs = 6;
  const rings = [];
  if (!step.front) {
    for (let i = 0; i <= segs; i++) {
      const t = (i / segs) * (Math.PI / 2);
      rings.push(shrinkRing(inset * Math.cos(t), d * Math.sin(t)));
    }
    rings.push(shrinkRing(0, absThick));
  } else {
    rings.push(shrinkRing(0, 0));
    for (let i = 0; i <= segs; i++) {
      const t = (i / segs) * (Math.PI / 2);
      rings.push(shrinkRing(inset * Math.sin(t), absThick - d * Math.cos(t)));
    }
  }

  const n = outer.length;
  const positions = [];
  const pushTri = (a, b, c) => positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  for (let r = 0; r < rings.length - 1; r++) {
    for (let j = 0; j < n; j++) {
      const jn = (j + 1) % n;
      pushTri(rings[r][j], rings[r][jn], rings[r + 1][jn]);
      pushTri(rings[r][j], rings[r + 1][jn], rings[r + 1][j]);
    }
  }

  const botRing = rings[0];
  const topRing = rings[rings.length - 1];
  const botTris = THREE.ShapeUtils.triangulateShape(botRing.map(([x, y]) => new THREE.Vector2(x, y)), []);
  const topTris = THREE.ShapeUtils.triangulateShape(topRing.map(([x, y]) => new THREE.Vector2(x, y)), []);
  for (const [i0, i1, i2] of botTris) pushTri(botRing[i0], botRing[i2], botRing[i1]);
  for (const [i0, i1, i2] of topTris) pushTri(topRing[i0], topRing[i1], topRing[i2]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  applyPlanarUV(geo, texDir);
  return geo;
}

function buildSweepGeometry(profilePts, pathPts) {
  if (!profilePts || profilePts.length < 3 || !pathPts || pathPts.length < 2) return null;
  const prof = polygonSignedArea(profilePts) < 0 ? profilePts.slice().reverse() : profilePts;
  const pts = [pathPts[0]];
  for (let i = 1; i < pathPts.length; i++) {
    const prev = pts[pts.length - 1];
    if (Math.hypot(pathPts[i][0] - prev[0], pathPts[i][1] - prev[1]) > 0.1) pts.push(pathPts[i]);
  }
  if (pts.length < 2) return null;

  const segDirs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1];
    const len = Math.hypot(dx, dy) || 1;
    segDirs.push([dx / len, dy / len]);
  }
  const miterDirs = [];
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) miterDirs.push([-segDirs[0][1], segDirs[0][0]]);
    else if (i === pts.length - 1) miterDirs.push([-segDirs[segDirs.length - 1][1], segDirs[segDirs.length - 1][0]]);
    else {
      const [t1x, t1y] = segDirs[i - 1], [t2x, t2y] = segDirs[i];
      const n1x = -t1y, n1y = t1x, n2x = -t2y, n2y = t2x;
      let mx = n1x + n2x, my = n1y + n2y;
      const mLen = Math.hypot(mx, my);
      if (mLen < 1e-4) miterDirs.push([n1x, n1y]);
      else {
        mx /= mLen; my /= mLen;
        const dot = mx * n1x + my * n1y;
        const scale = Math.min(3.0, Math.abs(dot) > 0.15 ? 1 / dot : 1);
        miterDirs.push([mx * scale, my * scale]);
      }
    }
  }

  const nProf = prof.length;
  const rings = pts.map(([px, py], idx) => {
    const [mx, my] = miterDirs[idx];
    return prof.map(([u, v]) => [px + mx * u, py + my * u, v]);
  });

  const positions = [];
  const pushTri = (a, b, c) => positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  for (let s = 0; s < rings.length - 1; s++) {
    for (let j = 0; j < nProf; j++) {
      const jn = (j + 1) % nProf;
      pushTri(rings[s][j], rings[s + 1][j], rings[s + 1][jn]);
      pushTri(rings[s][j], rings[s + 1][jn], rings[s][jn]);
    }
  }
  const capTris = THREE.ShapeUtils.triangulateShape(prof.map(([u, v]) => new THREE.Vector2(u, v)), []);
  for (const [i0, i1, i2] of capTris) {
    pushTri(rings[0][i0], rings[0][i2], rings[0][i1]);
    pushTri(rings[rings.length - 1][i0], rings[rings.length - 1][i1], rings[rings.length - 1][i2]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  applyPlanarUV(geo, 0);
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
      const dx = x2 - x1, dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 0.5) continue;
      const nx = (-dy / len) * hw, ny = (dx / len) * hw;
      positions.push(
        x1 + nx, y1 + ny, z, x1 - nx, y1 - ny, z, x2 - nx, y2 - ny, z,
        x1 + nx, y1 + ny, z, x2 - nx, y2 - ny, z, x2 + nx, y2 + ny, z
      );
    }
  }
  if (!positions.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Mesh(geo, cutGrooveMaterial);
}

function buildLatheGeometry(loops) {
  if (!Array.isArray(loops) || loops.length === 0) return null;
  const parts = [];

  for (const item of loops) {
    const rawPts = Array.isArray(item) ? item : item && item.pts;
    const isClosed = Array.isArray(item) ? true : item && item.closed !== false;
    if (!rawPts || rawPts.length < 2) continue;

    const pts = rawPts.map(([r, z]) => [Math.max(0, Math.abs(Number(r) || 0)), Number(z) || 0]);
    if (isClosed && pts.length >= 3) {
      if (polygonSignedArea(pts) < 0) pts.reverse();
      pts.push(pts[0]);
    }

    const vecs = pts.map(([r, z]) => new THREE.Vector2(r, z));
    const g = new THREE.LatheGeometry(vecs, 28);
    // В БАЗИС Type=2002 ось вращения — локальная ось Z, а у Three.js LatheGeometry — ось Y
    g.rotateX(Math.PI / 2);
    g.computeVertexNormals();
    parts.push(g);
  }

  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];

  // Сливаем несколько профилей вращения в один BufferGeometry
  const nonIndexed = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  let totalVerts = 0;
  for (const g of nonIndexed) totalVerts += g.attributes.position.count;
  const posArr = new Float32Array(totalVerts * 3);
  const normArr = new Float32Array(totalVerts * 3);
  const uvArr = new Float32Array(totalVerts * 2);
  let off = 0;
  for (const g of nonIndexed) {
    const cnt = g.attributes.position.count;
    posArr.set(g.attributes.position.array, off * 3);
    if (g.attributes.normal) normArr.set(g.attributes.normal.array, off * 3);
    if (g.attributes.uv) uvArr.set(g.attributes.uv.array, off * 2);
    off += cnt;
    g.dispose();
  }
  for (const p of parts) p.dispose();
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  return merged;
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
  return new THREE.Color().setHSL((Math.abs(h) % 360) / 360, 0.22, 0.72);
}

function extractDecorCode(name, article) {
  const combined = `${name || ''} ${article || ''}`;
  // Коды Egger: U963, W980, H1714, F186, S063 и т.п.
  const eggerM = combined.match(/\b([UWHSF]\d{3,4})\b/i);
  if (eggerM) return { kind: 'egger', code: eggerM[1].toUpperCase() };
  // Коды RAL Classic: RAL 7016 / RAL7016
  const ralM = combined.match(/\bRAL\s*[-]?\s*(\d{4})\b/i);
  if (ralM) return { kind: 'ral', code: `RAL ${ralM[1]}` };
  return null;
}

function createMaterialLibrary(sceneMaterials, config, decorCatalog = null) {
  const matMap = new Map();
  const presets = config.materialColors || {};
  const textures = config.textures || [];
  const catalogColors = (decorCatalog && decorCatalog.colors) || {};
  const catalogEggerTex = (decorCatalog && decorCatalog.eggerTextures) || {};

  const sortedPresets = Object.entries(presets)
    .filter(([k]) => k !== 'DEFAULT')
    .sort((a, b) => b[0].length - a[0].length);

  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 4);

  function findBestTexture(nameLower, artLower) {
    let best = null;
    let bestScore = 0;
    for (const t of textures) {
      const tokens = [t.stem || ''];
      if (t.tags) {
        for (const part of String(t.tags).split(/[,;]+/)) {
          const clean = part.trim().toLowerCase();
          if (clean) tokens.push(clean);
        }
      }
      for (const tok of tokens) {
        if (tok.length < 2) continue;
        let score = 0;
        if (artLower && (artLower === tok || artLower.includes(tok) || (artLower.length >= 3 && tok.includes(artLower)))) {
          score = tok.length * 2 + (artLower === tok ? 50 : 10);
        } else if (nameLower && (nameLower === tok || nameLower.includes(tok))) {
          score = tok.length + (nameLower === tok ? 40 : 0);
        }
        if (score > bestScore) {
          bestScore = score;
          best = t;
        }
      }
    }
    return best;
  }

  for (const m of sceneMaterials) {
    const nameLower = (m.name || '').toLowerCase();
    const artLower = (m.article || '').toLowerCase();

    // Сначала проверяем точный код декора Egger / RAL (чтобы U963 не перебивался словом «Серый»)
    const decorInfo = extractDecorCode(m.name, m.article);
    const decorHex = decorInfo ? catalogColors[decorInfo.code] || null : null;
    const decorTexRel = decorInfo && decorInfo.kind === 'egger' ? catalogEggerTex[decorInfo.code] || null : null;

    let preset = null;
    for (const [key, val] of sortedPresets) {
      if (nameLower.includes(key.toLowerCase()) || artLower.includes(key.toLowerCase())) {
        preset = val;
        break;
      }
    }

    let baseColor;
    if (m.customColor) baseColor = new THREE.Color(m.customColor);
    else if (decorHex) baseColor = new THREE.Color(decorHex);
    else if (preset && preset.color) baseColor = new THREE.Color(preset.color);
    else if (m.colorInt != null && m.colorInt > 0 && Number(m.colorInt) !== 65280) baseColor = new THREE.Color(intColorToHex(m.colorInt));
    else if (presets.DEFAULT && presets.DEFAULT.color) baseColor = new THREE.Color(presets.DEFAULT.color);
    else baseColor = hashColor(m.name || m.id);

    const matOpts = {
      color: baseColor.clone(),
      roughness: preset?.roughness ?? (decorInfo?.kind === 'egger' ? 0.62 : 0.58),
      metalness: preset?.metalness ?? (decorInfo ? 0.02 : 0.05),
      side: THREE.DoubleSide,
      clipShadows: true,
    };

    if (preset?.opacity !== undefined && preset.opacity < 1) {
      matOpts.transparent = true;
      matOpts.opacity = preset.opacity;
    } else if (m.transparency != null && m.transparency > 0.08) {
      matOpts.transparent = true;
      matOpts.opacity = Math.max(0.16, 1 - Number(m.transparency));
    }
    if (m.reflection != null && m.reflection > 0.2) {
      matOpts.roughness = Math.min(matOpts.roughness, Math.max(0.08, 0.65 - Number(m.reflection) * 0.55));
      matOpts.metalness = Math.max(matOpts.metalness, Number(m.reflection) * 0.45);
    }
    if (preset?.emissive) {
      matOpts.emissive = new THREE.Color(preset.emissive);
      matOpts.emissiveIntensity = 0.25;
    }

    // 1. Если пользователь явно отключил текстуру (чистая эмаль/цвет) — не вешаем текстуру
    let texMatch = null;
    if (!m.noTexture) {
      if (m.texFile) {
        const exact = textures.find((t) => t.file.toLowerCase() === String(m.texFile).toLowerCase());
        texMatch = exact || {
          file: m.texFile,
          url: viewerMode === 'static' ? `textures/${encodeURIComponent(m.texFile)}` : `/textures/${encodeURIComponent(m.texFile)}`,
        };
      }
      // 2. Если нет точной — ищем по пользовательским текстурам
      if (!texMatch) {
        texMatch = findBestTexture(nameLower, artLower);
      }
      // 3. Если нет пользовательской — берём текстуру из общего каталога Egger (H/F/S декоры)
      if (!texMatch && decorTexRel) {
        texMatch = {
          file: decorTexRel.split('/').pop(),
          url: viewerMode === 'static' ? decorTexRel : `/${decorTexRel}`,
        };
      }
    }

    let loadedTex = null;
    if (texMatch) {
      const texUrl = viewerMode === 'static' && !/^https?:|^\//.test(texMatch.url) ? `${basePath}${texMatch.url}` : texMatch.url;
      loadedTex = textureLoader.load(texUrl);
      loadedTex.wrapS = THREE.RepeatWrapping;
      loadedTex.wrapT = THREE.RepeatWrapping;
      loadedTex.center.set(0.5, 0.5);
      if (m.texRotation) loadedTex.rotation = (Number(m.texRotation) * Math.PI) / 180;
      loadedTex.colorSpace = THREE.SRGBColorSpace;
      loadedTex.anisotropy = maxAniso;
      matOpts.map = loadedTex;
      matOpts.color = new THREE.Color('#ffffff');
      matOpts.roughness = Math.max(matOpts.roughness, 0.58);
    }

    const mat = new THREE.MeshStandardMaterial(matOpts);
    mat.userData = {
      id: m.id,
      name: m.name,
      article: m.article,
      baseColorHex: '#' + baseColor.getHexString(),
      baseColorObj: baseColor.clone(),
      loadedTex,
      texRotation: Number(m.texRotation) || 0,
      origOpacity: mat.opacity,
      origTransparent: mat.transparent,
      meshes: [],
    };
    matMap.set(m.id, mat);
  }
  return matMap;
}

// ===== СБОРКА 3D-МОДЕЛИ + ПРИСАДКА + ДЕРЕВО УЗЛОВ =====
const modelRoot = new THREE.Group();
scene.add(modelRoot);

const edgeLines = [];
const hiddenEdgeLines = [];
const animatedItems = [];
const allMeshes = [];
const allNodeRecords = []; // полная таблица узлов (блоки и детали)
const holeMeshes = []; // слой отверстий присадки
let showEdges = true;
let isTechEdges = false;
let isWireframe = false;
let isRoentgen = false;
let showTextures = true;
let showHoles = false;
let hideFacadesOn = false;
let hideHardwareOn = false;
let hideWallsOn = false;
let allOpen = false;
let animSpeed = 1;
let currentMatMap = null;
let currentSceneMeta = null;

const edgeMaterial = new THREE.LineBasicMaterial({
  color: 0x1f2937,
  transparent: true,
  opacity: 0.24,
});
const hiddenEdgeMaterial = new THREE.LineBasicMaterial({
  color: 0x64748b,
  transparent: true,
  opacity: 0.16,
  depthTest: false,
});

const holeMaterial = new THREE.MeshStandardMaterial({
  color: 0x2563eb,
  roughness: 0.4,
  metalness: 0.1,
  transparent: true,
  opacity: 0.78,
  clipShadows: false,
});

const _upY = new THREE.Vector3(0, 1, 0);

function buildSceneTree(nodes, matMap, furnMeshes, furnHoles) {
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

  function createNodeObj(node, parentRecord, nearestBlockRec) {
    const group = new THREE.Group();
    group.name = node.name || '';

    if (node.trans) {
      group.position.set(...node.trans.pos);
      group.quaternion.set(...node.trans.quat);
    }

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
        label: node.name || `Элемент #${animatedItems.length + 1}`,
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

    const isContainer = (node.children && node.children.length > 0 && !node.geom);
    const rec = {
      id: node.id,
      type: node.type,
      name: node.name || `Объект #${node.id}`,
      pos: node.pos || null,
      block: node.block || (nearestBlockRec ? nearestBlockRec.name : null),
      blockPos: node.blockPos || (nearestBlockRec ? nearestBlockRec.pos : null),
      dims: node.dims || null,
      edges: node.edges || null,
      isBlock: isContainer,
      isHardware: node.geom?.kind === 'furnRef' || /крючок|ручк|петл|опор|штанга|направляющ|стяжк|винт|шуруп|подпят/i.test(node.name || ''),
      obj: group,
      animRecord: animRecord || (parentRecord ? parentRecord.animRecord : null),
      parent: parentRecord,
      blockRecord: isContainer ? null : nearestBlockRec,
      meshes: [],
      children: [],
      materialName: null,
      materialColorHex: null,
      treeCheckbox: null,
      treeRowEl: null,
    };
    if (isContainer) rec.blockRecord = rec;
    allNodeRecords.push(rec);

    const registerMesh = (mesh, mat) => {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.animRecord = rec.animRecord;
      mesh.userData.nodeRecord = rec;
      contentParent.add(mesh);
      allMeshes.push(mesh);
      rec.meshes.push(mesh);
      if (mat && mat.userData) {
        mat.userData.meshes.push(mesh);
        if (!rec.materialName) {
          rec.materialName = mat.userData.name;
          rec.materialColorHex = mat.userData.baseColorHex;
        }
      }
    };

    if (node.geom) {
      if (node.geom.kind === 'extrude') {
        const mat = matMap.get(node.geom.material) || matMap.values().next().value;
        const geo =
          node.geom.edgeSteps && node.geom.edgeSteps.length > 0
            ? buildFilletedPanelGeometry(node.geom.loops, node.geom.thickness, node.geom.edgeSteps, node.geom.texDir || 0)
            : buildExtrudeGeometry(node.geom.loops, node.geom.thickness, node.geom.clipPlanes, node.geom.texDir || 0);
        if (geo) {
          const mesh = new THREE.Mesh(geo, mat);
          registerMesh(mesh, mat);
          const edgesGeo = new THREE.EdgesGeometry(geo, 34);
          const line = new THREE.LineSegments(edgesGeo, edgeMaterial);
          mesh.add(line);
          mesh.userData.edgesGeo = edgesGeo;
          edgeLines.push(line);
          const hLine = new THREE.LineSegments(edgesGeo, hiddenEdgeMaterial);
          hLine.visible = false;
          mesh.add(hLine);
          hiddenEdgeLines.push(hLine);

          if (node.geom.cuts && node.geom.cuts.length > 0) {
            const cutMesh = buildCutsMesh(node.geom.cuts, node.geom.thickness);
            if (cutMesh) mesh.add(cutMesh);
          }
        }
      } else if (node.geom.kind === 'furnRef') {
        const parts = getFurnPartGeos(node.geom.fastId);
        for (const p of parts) {
          const mat = matMap.get(p.material) || matMap.values().next().value;
          registerMesh(new THREE.Mesh(p.geo, mat), mat);
        }
      } else if (node.geom.kind === 'sweep') {
        const geo = buildSweepGeometry(node.geom.profile, node.geom.path);
        if (geo) {
          const mat = matMap.get(node.geom.material) || matMap.values().next().value;
          const mesh = new THREE.Mesh(geo, mat);
          registerMesh(mesh, mat);
          const edgesGeo = new THREE.EdgesGeometry(geo, 28);
          const line = new THREE.LineSegments(edgesGeo, edgeMaterial);
          mesh.add(line);
          mesh.userData.edgesGeo = edgesGeo;
          edgeLines.push(line);
        }
      } else if (node.geom.kind === 'lathe') {
        const geo = buildLatheGeometry(node.geom.loops);
        if (geo) {
          const mat = matMap.get(node.geom.material) || matMap.values().next().value;
          const mesh = new THREE.Mesh(geo, mat);
          registerMesh(mesh, mat);
          const edgesGeo = new THREE.EdgesGeometry(geo, 30);
          const line = new THREE.LineSegments(edgesGeo, edgeMaterial);
          mesh.add(line);
          mesh.userData.edgesGeo = edgesGeo;
          edgeLines.push(line);
        }
      } else if (node.geom.kind === 'trimesh') {
        for (const g of node.geom.groups) {
          const geo = buildTriMeshGeometry(g);
          const mat = matMap.get(g.material) || matMap.values().next().value;
          registerMesh(new THREE.Mesh(geo, mat), mat);
        }
      }
    }

    // Отверстия присадки (отдельный переключаемый слой)
    if (node.holesFastId && furnHoles && furnHoles[node.holesFastId]) {
      for (const h of furnHoles[node.holesFastId]) {
        const cylGeo = new THREE.CylinderGeometry(h.r, h.r, h.depth, 10);
        const hMesh = new THREE.Mesh(cylGeo, holeMaterial);
        const dir = new THREE.Vector3(...h.d);
        if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
        dir.normalize();
        hMesh.quaternion.setFromUnitVectors(_upY, dir);
        hMesh.position.set(h.p[0], h.p[1], h.p[2]).addScaledVector(dir, h.depth * 0.5);
        hMesh.userData.holeInfo = { r: h.r, depth: h.depth };
        hMesh.visible = showHoles;
        contentParent.add(hMesh);
        holeMeshes.push(hMesh);
      }
    }

    const nextBlock =
      isContainer && !['Анимация', 'Присадка', 'Присадки'].includes(rec.name)
        ? rec
        : nearestBlockRec;

    for (const ch of node.children || []) {
      const chRec = createNodeObj(ch, rec, nextBlock);
      contentParent.add(chRec.obj);
      rec.children.push(chRec);
    }

    return rec;
  }

  const rootRecords = [];
  for (const n of nodes) {
    const rec = createNodeObj(n, null, null);
    modelRoot.add(rec.obj);
    rootRecords.push(rec);
  }
  return rootRecords;
}

// ===== ЦЕНТРИРОВАНИЕ И ПЛАВНАЯ КАМЕРА =====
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

let camAnim = null;

function getFitDistanceForBox(box, direction) {
  const sz = new THREE.Vector3();
  box.getSize(sz);
  if (isOrthoCamera) {
    const dir = (direction || camera.position.clone().sub(controls.target)).clone().normalize();
    const right = new THREE.Vector3().crossVectors(camera.up, dir);
    if (right.lengthSq()<1e-10) right.set(1,0,0);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(dir,right);
    const span = v => Math.abs(v.x)*sz.x+Math.abs(v.y)*sz.y+Math.abs(v.z)*sz.z;
    const visible = Math.max(span(right)/(window.innerWidth/window.innerHeight),span(up),180);
    return visible*0.64 / Math.tan(perspCamera.fov*Math.PI/360);
  }
  const maxDim = Math.max(sz.x, sz.y, sz.z, 180);
  const fovRad = (perspCamera.fov * Math.PI) / 180;
  return (maxDim / (2 * Math.tan(fovRad / 2))) * 1.42;
}

function animateCameraToTarget(targetCenter, dirVec, dist, instant = false) {
  const dir = dirVec.clone();
  if (dir.lengthSq() < 1e-6) dir.set(0.62, 0.36, 0.85);
  dir.normalize();
  if (Math.abs(dir.x) < 1e-4 && Math.abs(dir.z) < 1e-4) {
    dir.z = dir.y > 0 ? 1e-6 : -1e-6;
    dir.normalize();
  }
  const endPos = targetCenter.clone().addScaledVector(dir, dist);
  if (isOrthoCamera) {
    updateOrthoFrustumFromDist(dist);
  }
  if (instant) {
    camAnim = null;
    controls.target.copy(targetCenter);
    camera.position.copy(endPos);
    controls.update();
    return;
  }
  camAnim = {
    startPos: camera.position.clone(),
    endPos,
    startTarget: controls.target.clone(),
    endTarget: targetCenter.clone(),
    elapsed: 0,
    duration: 0.34,
  };
}

function animateCameraToDirection(dirVec, instant = false) {
  const d = dirVec.clone().normalize();
  const flat = Math.max(Math.abs(d.x),Math.abs(d.y),Math.abs(d.z)) > 0.99999;
  if (flat) setCameraProjection('ortho');
  setPanMode(flat && navigator.maxTouchPoints > 0);
  animateCameraToTarget(modelCenter, dirVec, getFitDistanceForBox(modelBox, dirVec), instant);
}

// Rotate around the current focus. Only Home fits the entire model.
function turnCube(direction) {
  const offset = camera.position.clone().sub(controls.target);
  const target = controls.target.clone();
  const from = new THREE.Spherical().setFromVector3(offset);
  const to = new THREE.Spherical().setFromVector3(direction.clone().normalize()).makeSafe();
  const pole = Math.hypot(direction.x, direction.z) < 1e-8;
  const flat = pole || (direction.y === 0 && direction.x * direction.z === 0);
  setPanMode(flat && navigator.maxTouchPoints > 0);
  // Flush pending orbit inertia without letting it alter the pivot.
  const damping = controls.enableDamping;
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = damping;
  controls.target.copy(target);
  camera.position.copy(target).add(offset);
  controls.update();
  const delta = to.theta - from.theta;
  const arc = Math.atan2(Math.sin(delta),Math.cos(delta));
  const endPos = target.clone().add(new THREE.Vector3().setFromSphericalCoords(from.radius,to.phi,to.theta));
  camAnim = { from, to, arc, endPos, endTarget: target, duration: 0.28, elapsed: 0 };
}

function focusCameraOnRecord(rec) {
  if (!rec) return;
  const box = computeRecordWorldBox(rec);
  if (box.isEmpty()) return;
  const center = new THREE.Vector3();
  box.getCenter(center);
  const curDir = camera.position.clone().sub(controls.target);
  if (curDir.lengthSq() < 1e-4) curDir.set(0.62, 0.36, 0.85);
  const dist = Math.max(320, getFitDistanceForBox(box) * 1.08);
  animateCameraToTarget(center, curDir, dist, false);
}

function updateCameraAnim(dt) {
  if (!camAnim) return;
  camAnim.elapsed += dt;
  const raw = Math.min(1, camAnim.elapsed / camAnim.duration);
  const t = 1 - Math.pow(1 - raw, 3);
  if (camAnim.from) {
    const {from,to,arc,endTarget} = camAnim;
    camera.position.setFromSphericalCoords(from.radius,
      THREE.MathUtils.lerp(from.phi,to.phi,t),from.theta + arc*t).add(endTarget);
    if (raw >= 1) camAnim = null;
    return;
  }
  camera.position.lerpVectors(camAnim.startPos, camAnim.endPos, t);
  controls.target.lerpVectors(camAnim.startTarget, camAnim.endTarget, t);
  if (raw >= 1) camAnim = null;
}

controls.addEventListener('start', () => { camAnim = null; });

function setCameraView(mode, instant = false) {
  if (mode === 'front') animateCameraToDirection(new THREE.Vector3(0, 0, 1), instant);
  else if (mode === 'top') animateCameraToDirection(new THREE.Vector3(0, 1, 0), instant);
  else animateCameraToDirection(new THREE.Vector3(0.62, 0.36, 0.85), instant);
}

// ===== ВИДОВОЙ 3D-КУБ (VIEWCUBE) =====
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
  const faceLabels = ['СПРАВА', 'СЛЕВА', 'СВЕРХУ', 'СНИЗУ', 'СПЕРЕДИ', 'СЗАДИ'];

  function makeFaceTexture(label, dark, highlight) {
    const c = document.createElement('canvas');
    c.width = 256; c.height = 256;
    const ctx = c.getContext('2d');
    ctx.fillStyle = highlight ? (dark ? '#2563eb' : '#3b82f6') : (dark ? '#262c38' : '#f8fafc');
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = highlight ? '#ffffff' : (dark ? 'rgba(255,255,255,0.22)' : 'rgba(15,23,42,0.22)');
    ctx.lineWidth = 10;
    ctx.strokeRect(5, 5, 246, 246);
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
  const cubeMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), cubeMats);
  vcScene.add(cubeMesh);

  const hotMarker = new THREE.Mesh(
    new THREE.SphereGeometry(0.11, 14, 14),
    new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.9 })
  );
  hotMarker.visible = false;
  vcScene.add(hotMarker);

  const axesOrigin = new THREE.Vector3(-0.62, -0.62, -0.62);
  const addAxis = (dir, color) => {
    const g = new THREE.BufferGeometry().setFromPoints([axesOrigin, axesOrigin.clone().addScaledVector(dir, 0.45)]);
    vcScene.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color })));
  };
  addAxis(new THREE.Vector3(1, 0, 0), 0xef4444);
  addAxis(new THREE.Vector3(0, 1, 0), 0x22c55e);
  addAxis(new THREE.Vector3(0, 0, 1), 0x3b82f6);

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
    if (dir.lengthSq() === 0 && hits[0].face) dir.copy(hits[0].face.normal);
    const isCenterFace = Math.abs(dx) + Math.abs(dy) + Math.abs(dz) === 1;
    const faceIdx = hits[0].face ? Math.floor(hits[0].faceIndex / 2) : -1;
    return { dir, isCenterFace, faceIdx, snapPoint: new THREE.Vector3(dx * 0.5, dy * 0.5, dz * 0.5) };
  }

  let dragStart = null, draggingCube = false, prevDrag = null;
  canvas.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    canvas.setPointerCapture(e.pointerId);
    dragStart = { x: e.clientX, y: e.clientY };
    prevDrag = { x: e.clientX, y: e.clientY };
    draggingCube = false;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (dragStart) {
      if (Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) > 5) draggingCube = true;
      if (draggingCube) {
        if (panMode) setPanMode(false);
        camAnim = null;
        const dx = e.clientX - prevDrag.x, dy = e.clientY - prevDrag.y;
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
      if (hoveredFaceIdx !== -1) { hoveredFaceIdx = -1; refreshFaceTextures(isDark, -1); }
      hotMarker.visible = false;
      return;
    }
    if (pick.isCenterFace) {
      hotMarker.visible = false;
      if (hoveredFaceIdx !== pick.faceIdx) { hoveredFaceIdx = pick.faceIdx; refreshFaceTextures(isDark, hoveredFaceIdx); }
    } else {
      if (hoveredFaceIdx !== -1) { hoveredFaceIdx = -1; refreshFaceTextures(isDark, -1); }
      hotMarker.position.copy(pick.snapPoint);
      hotMarker.visible = true;
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!dragStart) return;
    const wasDrag = draggingCube;
    dragStart = null; draggingCube = false; prevDrag = null;
    if (!wasDrag) {
      const pick = pickCubeTarget(e.clientX, e.clientY);
      if (pick) turnCube(pick.dir);
    }
  });
  canvas.addEventListener('pointerleave', () => {
    if (!dragStart) {
      if (hoveredFaceIdx !== -1) { hoveredFaceIdx = -1; refreshFaceTextures(isDark, -1); }
      hotMarker.visible = false;
    }
  });
  window.addEventListener('resize', () => {
    const next = getSize();
    if (next !== size) { size = next; vcRenderer.setSize(size, size, false); }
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

// ===== РАЗРЕЗ МОДЕЛИ (X / Y / Z + STENCIL CAPS + КОНТУРЫ) =====
const clipPlanes = {
  xMin: new THREE.Plane(new THREE.Vector3(1, 0, 0), Infinity),
  xMax: new THREE.Plane(new THREE.Vector3(-1, 0, 0), Infinity),
  yMin: new THREE.Plane(new THREE.Vector3(0, 1, 0), Infinity),
  yMax: new THREE.Plane(new THREE.Vector3(0, -1, 0), Infinity),
  zMin: new THREE.Plane(new THREE.Vector3(0, 0, 1), Infinity),
  zMax: new THREE.Plane(new THREE.Vector3(0, 0, -1), Infinity),
};
const clipKeys = ['xMin', 'xMax', 'yMin', 'yMax', 'zMin', 'zMax'];
const stencilCapState = {};

function ensureStencilCapForPlane(key, index) {
  if (stencilCapState[key]) return stencilCapState[key];
  const plane = clipPlanes[key];
  const otherPlanes = clipKeys.filter((k) => k !== key).map((k) => clipPlanes[k]);
  const allSix = clipKeys.map((k) => clipPlanes[k]);

  const backMat = new THREE.MeshBasicMaterial({
    depthWrite: false, depthTest: false, colorWrite: false, side: THREE.BackSide,
    stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: THREE.IncrementWrapStencilOp, stencilZFail: THREE.IncrementWrapStencilOp, stencilZPass: THREE.IncrementWrapStencilOp,
    clippingPlanes: allSix,
  });
  const frontMat = new THREE.MeshBasicMaterial({
    depthWrite: false, depthTest: false, colorWrite: false, side: THREE.FrontSide,
    stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc,
    stencilFail: THREE.DecrementWrapStencilOp, stencilZFail: THREE.DecrementWrapStencilOp, stencilZPass: THREE.DecrementWrapStencilOp,
    clippingPlanes: allSix,
  });

  const baseOrder = 10 + index * 3;
  const stencilMeshes = [];
  for (const srcMesh of allMeshes) {
    if (!srcMesh.parent || !srcMesh.geometry) continue;
    const mBack = new THREE.Mesh(srcMesh.geometry, backMat);
    mBack.renderOrder = baseOrder; mBack.visible = false; mBack.userData.sourceMesh = srcMesh;
    srcMesh.parent.add(mBack);
    const mFront = new THREE.Mesh(srcMesh.geometry, frontMat);
    mFront.renderOrder = baseOrder; mFront.visible = false; mFront.userData.sourceMesh = srcMesh;
    srcMesh.parent.add(mFront);
    stencilMeshes.push(mBack, mFront);
  }

  const capMat = new THREE.MeshStandardMaterial({
    color: 0xc9b99f, roughness: 0.72, metalness: 0.04, side: THREE.DoubleSide,
    clippingPlanes: otherPlanes,
    stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
    stencilFail: THREE.ZeroStencilOp, stencilZFail: THREE.ZeroStencilOp, stencilZPass: THREE.ZeroStencilOp,
  });
  const capSize = Math.max(modelSize.length() * 3, 12000);
  const capMesh = new THREE.Mesh(new THREE.PlaneGeometry(capSize, capSize), capMat);
  capMesh.renderOrder = baseOrder + 1; capMesh.visible = false; capMesh.frustumCulled = false;
  scene.add(capMesh);

  const outlineMat = new THREE.LineBasicMaterial({ color: 0x111827, clippingPlanes: otherPlanes, depthTest: true });
  const outlineMesh = new THREE.LineSegments(new THREE.BufferGeometry(), outlineMat);
  outlineMesh.renderOrder = baseOrder + 2; outlineMesh.visible = false; outlineMesh.frustumCulled = false;
  scene.add(outlineMesh);

  const state = { backMat, frontMat, stencilMeshes, capMesh, outlineMesh, plane };
  stencilCapState[key] = state;
  return state;
}

const _vA = new THREE.Vector3(), _vB = new THREE.Vector3(), _vC = new THREE.Vector3();
const _p1 = new THREE.Vector3(), _p2 = new THREE.Vector3();
const _meshCorners = Array.from({ length: 8 }, () => new THREE.Vector3());

function isObjectVisibleWorld(obj) {
  let cur = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}

function updateSectionOutline(st) {
  const plane = st.plane, n = plane.normal, eps = 1e-3, lift = 0.45;
  const segCoords = [];

  for (const srcMesh of allMeshes) {
    if (!srcMesh.geometry || !isObjectVisibleWorld(srcMesh)) continue;
    const geo = srcMesh.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const bb = geo.boundingBox;
    if (!bb) continue;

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

    let minD = Infinity, maxD = -Infinity;
    for (let c = 0; c < 8; c++) {
      const d = plane.distanceToPoint(_meshCorners[c]);
      if (d < minD) minD = d; if (d > maxD) maxD = d;
    }
    if (minD > eps || maxD < -eps) continue;

    const pos = geo.attributes.position, idx = geo.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    for (let t = 0; t < triCount; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      _vA.fromBufferAttribute(pos, i0).applyMatrix4(matW);
      _vB.fromBufferAttribute(pos, i1).applyMatrix4(matW);
      _vC.fromBufferAttribute(pos, i2).applyMatrix4(matW);
      const dA = plane.distanceToPoint(_vA), dB = plane.distanceToPoint(_vB), dC = plane.distanceToPoint(_vC);
      if ((dA > eps && dB > eps && dC > eps) || (dA < -eps && dB < -eps && dC < -eps)) continue;
      if (Math.abs(dA) <= eps && Math.abs(dB) <= eps && Math.abs(dC) <= eps) continue;

      let hits = 0;
      const addEdge = (u, v, du, dv) => {
        if ((du > eps && dv < -eps) || (du < -eps && dv > eps)) {
          (hits === 0 ? _p1 : _p2).lerpVectors(u, v, du / (du - dv)); hits++;
        } else if (Math.abs(du) <= eps && Math.abs(dv) > eps) {
          (hits === 0 ? _p1 : _p2).copy(u); hits++;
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
    if (!activeMap[key]) {
      const st = stencilCapState[key];
      if (st) {
        st.capMesh.visible = false;
        st.outlineMesh.visible = false;
        for (const sm of st.stencilMeshes) sm.visible = false;
      }
      continue;
    }
    const st = ensureStencilCapForPlane(key, i);
    st.capMesh.visible = !isWireframe;
    st.plane.coplanarPoint(st.capMesh.position);
    st.capMesh.position.addScaledVector(st.plane.normal, 0.08);
    st.capMesh.lookAt(st.capMesh.position.clone().sub(st.plane.normal));
    for (const sm of st.stencilMeshes) {
      sm.visible = !isWireframe && sm.userData.sourceMesh ? isObjectVisibleWorld(sm.userData.sourceMesh) : false;
    }
    updateSectionOutline(st);
  }
}

// ===== УПРАВЛЕНИЕ ВСПЛЫВАЮЩИМИ ПАНЕЛЯМИ НАД ДОКОМ =====
const clipPanelEl = document.getElementById('clip-panel');
const viewPopoverEl = document.getElementById('view-popover');
const bgPopoverEl = document.getElementById('bg-popover');
const animPopoverEl = document.getElementById('anim-popover');
const assemblyPopoverEl = document.getElementById('assembly-popover');
const shotPopoverEl = document.getElementById('shot-popover');
const btnClipDock = document.getElementById('btn-clip');
const btnViewPopDock = document.getElementById('btn-view-pop');
const btnBgPopDock = document.getElementById('btn-bg-pop');
const btnAssemblyDock = document.getElementById('btn-assembly');
const btnShotDock = document.getElementById('btn-shot');

function closeAllDockPopovers(exceptEl = null) {
  for (const el of [clipPanelEl, viewPopoverEl, bgPopoverEl, animPopoverEl, assemblyPopoverEl, shotPopoverEl]) {
    if (el && el !== exceptEl) el.classList.add('hidden');
  }
  btnViewPopDock.classList.toggle('active', !viewPopoverEl.classList.contains('hidden'));
  btnBgPopDock.classList.toggle('active', !bgPopoverEl.classList.contains('hidden'));
  if (btnAssemblyDock && assemblyPopoverEl) {
    btnAssemblyDock.classList.toggle('active', !assemblyPopoverEl.classList.contains('hidden') || Boolean(assemblyCtrl && assemblyCtrl.isActive()));
  }
  if (btnShotDock && shotPopoverEl) btnShotDock.classList.toggle('active', !shotPopoverEl.classList.contains('hidden'));
  if (window.__syncClipBtnState) window.__syncClipBtnState();
}

function setupClipSliders() {
  const axes = [
    { key: 'x', minEl: document.getElementById('clip-x-min'), maxEl: document.getElementById('clip-x-max'), fill: document.getElementById('clip-x-fill'), label: document.getElementById('clip-x-val') },
    { key: 'y', minEl: document.getElementById('clip-y-min'), maxEl: document.getElementById('clip-y-max'), fill: document.getElementById('clip-y-fill'), label: document.getElementById('clip-y-val') },
    { key: 'z', minEl: document.getElementById('clip-z-min'), maxEl: document.getElementById('clip-z-max'), fill: document.getElementById('clip-z-fill'), label: document.getElementById('clip-z-val') },
  ];
  let anyClipActive = false;

  const syncBtn = () => btnClipDock.classList.toggle('active', anyClipActive || !clipPanelEl.classList.contains('hidden'));
  window.__syncClipBtnState = syncBtn;

  const applyClip = () => {
    if (modelBox.isEmpty()) return;
    anyClipActive = false;
    const activeMap = {};
    const pad = 6;
    for (const ax of axes) {
      let vMin = Number(ax.minEl.value), vMax = Number(ax.maxEl.value);
      if (vMin > vMax - 10) { vMin = Math.max(0, vMax - 10); ax.minEl.value = String(vMin); }
      const pMin = vMin / 1000, pMax = vMax / 1000;
      ax.fill.style.left = `${pMin * 100}%`;
      ax.fill.style.right = `${(1 - pMax) * 100}%`;
      const bMin = modelBox.min[ax.key] - pad, bMax = modelBox.max[ax.key] + pad;
      const span = Math.max(1, bMax - bMin);
      const cutLo = bMin + span * pMin, cutHi = bMin + span * pMax;
      const realSpan = Math.round(modelSize[ax.key]);
      ax.label.textContent = `${Math.round(realSpan * pMin)} — ${Math.round(realSpan * pMax)} мм`;
      const loOn = vMin > 0, hiOn = vMax < 1000;
      if (loOn || hiOn) anyClipActive = true;
      activeMap[`${ax.key}Min`] = loOn;
      activeMap[`${ax.key}Max`] = hiOn;
      clipPlanes[`${ax.key}Min`].constant = loOn ? -cutLo : Infinity;
      clipPlanes[`${ax.key}Max`].constant = hiOn ? cutHi : Infinity;
    }
    renderer.clippingPlanes = anyClipActive
      ? [clipPlanes.xMin, clipPlanes.xMax, clipPlanes.yMin, clipPlanes.yMax, clipPlanes.zMin, clipPlanes.zMax]
      : [];
    updateStencilCaps(activeMap);
    syncBtn();
  };

  for (const ax of axes) {
    ax.minEl.addEventListener('input', () => {
      if (Number(ax.minEl.value) > Number(ax.maxEl.value) - 10) ax.minEl.value = String(Math.max(0, Number(ax.maxEl.value) - 10));
      applyClip();
    });
    ax.maxEl.addEventListener('input', () => {
      if (Number(ax.maxEl.value) < Number(ax.minEl.value) + 10) ax.maxEl.value = String(Math.min(1000, Number(ax.minEl.value) + 10));
      applyClip();
    });
  }
  document.getElementById('btn-clip-reset').addEventListener('click', () => {
    for (const ax of axes) { ax.minEl.value = '0'; ax.maxEl.value = '1000'; }
    applyClip();
  });
  btnClipDock.addEventListener('click', () => {
    const willOpen = clipPanelEl.classList.contains('hidden');
    closeAllDockPopovers(willOpen ? clipPanelEl : null);
    clipPanelEl.classList.toggle('hidden', !willOpen);
    applyClip();
  });
  document.getElementById('btn-clip-close').addEventListener('click', () => {
    clipPanelEl.classList.add('hidden');
    syncBtn();
  });
  window.__updateClipBounds = applyClip;
}
setupClipSliders();

// ===== ВЫДЕЛЕНИЕ ДЕТАЛИ / БЛОКА + КАРТОЧКА СВОЙСТВ + ПОКАЗАТЬ ВСЕ =====
let selectMode = 'part'; // 'part' | 'block'
let selectedRecord = null;
const activeHighlights = []; // [{ parent, overlay, outline }]

const highlightFillMat = new THREE.MeshBasicMaterial({
  color: 0x2563eb,
  transparent: true,
  opacity: 0.24,
  depthWrite: false,
  side: THREE.DoubleSide,
  polygonOffset: true,
  polygonOffsetFactor: -3,
  polygonOffsetUnits: -3,
});
const highlightEdgeMat = new THREE.LineBasicMaterial({ color: 0x1d4ed8, depthTest: false });

const partCardEl = document.getElementById('part-card');
const showAllFab = document.getElementById('btn-show-all');

function collectRecordMeshes(rec, out = []) {
  for (const m of rec.meshes) out.push(m);
  for (const ch of rec.children) collectRecordMeshes(ch, out);
  return out;
}

function computeRecordWorldBox(rec) {
  const box = new THREE.Box3();
  const meshes = collectRecordMeshes(rec);
  for (const m of meshes) {
    if (!m.geometry) continue;
    m.updateWorldMatrix(true, false);
    if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
    const b = m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld);
    box.union(b);
  }
  return box;
}

function clearSelectionHighlight() {
  for (const h of activeHighlights) {
    h.overlay.parent?.remove(h.overlay);
    if (h.outline) {
      h.outline.parent?.remove(h.outline);
      h.outline.geometry?.dispose();
    }
  }
  activeHighlights.length = 0;
  if (selectedRecord?.treeRowEl) selectedRecord.treeRowEl.classList.remove('selected');
}

function applySelectionHighlight(rec) {
  clearSelectionHighlight();
  if (!rec) return;
  const meshes = collectRecordMeshes(rec);
  for (const m of meshes) {
    if (!m.geometry || !m.parent) continue;
    const overlay = new THREE.Mesh(m.geometry, highlightFillMat);
    overlay.renderOrder = 800;
    m.add(overlay);
    let outline = null;
    if (m.userData.edgesGeo) {
      outline = new THREE.LineSegments(m.userData.edgesGeo.clone(), highlightEdgeMat);
      outline.renderOrder = 801;
      m.add(outline);
    }
    activeHighlights.push({ overlay, outline });
  }
  if (rec.treeRowEl) {
    rec.treeRowEl.classList.add('selected');
    rec.treeRowEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

function selectRecord(rec) {
  if (!rec) {
    clearSelectionHighlight();
    selectedRecord = null;
    partCardEl.classList.add('hidden');
    if (bboxDimsVisible) rebuildBBoxDims();
    return;
  }
  selectedRecord = rec;
  applySelectionHighlight(rec);

  const pcPos = document.getElementById('pc-pos');
  const pcName = document.getElementById('pc-name');
  const pcBlock = document.getElementById('pc-block');
  const pcMat = document.getElementById('pc-mat');
  const pcSwatch = document.getElementById('pc-swatch');
  const pcDims = document.getElementById('pc-dims');
  const pcEdgesRow = document.getElementById('pc-edges-row');
  const pcEdges = document.getElementById('pc-edges');
  const pcAnim = document.getElementById('pc-anim');

  if (rec.pos) {
    pcPos.textContent = `Поз. ${rec.pos}`;
    pcPos.style.display = 'inline-block';
  } else {
    pcPos.style.display = 'none';
  }
  pcName.textContent = rec.name;

  const meshes = collectRecordMeshes(rec);
  if (rec.isBlock) {
    pcBlock.textContent = `Блок / модуль • элементов: ${meshes.length}`;
    pcBlock.style.display = 'block';
  } else if (rec.block) {
    pcBlock.textContent = `Блок: ${rec.blockPos ? `[${rec.blockPos}] ` : ''}${rec.block}`;
    pcBlock.style.display = 'block';
  } else {
    pcBlock.style.display = 'none';
  }

  // Материал
  if (rec.materialName) {
    pcMat.textContent = rec.materialName;
    pcSwatch.style.background = rec.materialColorHex || '#cbd5e1';
    pcSwatch.style.display = 'inline-block';
  } else if (rec.isBlock) {
    pcMat.textContent = `Сборка (${meshes.length} дет.)`;
    pcSwatch.style.display = 'none';
  } else {
    pcMat.textContent = '—';
    pcSwatch.style.display = 'none';
  }

  // Габариты Д × Ш × Т
  if (rec.dims && rec.dims.length === 3) {
    pcDims.textContent = `${rec.dims[0]} × ${rec.dims[1]} × ${rec.dims[2]} мм`;
  } else {
    const box = computeRecordWorldBox(rec);
    const sz = new THREE.Vector3();
    box.getSize(sz);
    const arr = [Math.round(sz.x), Math.round(sz.y), Math.round(sz.z)];
    pcDims.textContent = `${arr[0]} × ${arr[1]} × ${arr[2]} мм`;
  }

  // Кромки
  if (rec.edges && rec.edges.length > 0) {
    pcEdges.textContent = rec.edges.map((e) => (e.thick ? `${e.mat} ${e.thick}мм` : e.mat)).join(', ');
    pcEdgesRow.style.display = 'flex';
  } else {
    pcEdgesRow.style.display = 'none';
  }

  // Анимация (если деталь/блок открывается)
  if (rec.animRecord) {
    pcAnim.style.display = 'inline-block';
    pcAnim.textContent = rec.animRecord.target > 0.5 ? 'Закрыть' : 'Открыть';
  } else {
    pcAnim.style.display = 'none';
  }

  partCardEl.classList.remove('hidden');
  if (bboxDimsVisible) rebuildBBoxDims();
}

function checkAnyHidden() {
  const anyHidden = allMeshes.some((m) => !isObjectVisibleWorld(m));
  showAllFab.classList.toggle('hidden', !anyHidden);
}

function showAllObjects() {
  hideFacadesOn = false;
  hideHardwareOn = false;
  hideWallsOn = false;
  document.getElementById('btn-hide-facades')?.classList.remove('active');
  document.getElementById('btn-hide-hardware')?.classList.remove('active');
  document.getElementById('btn-hide-walls')?.classList.remove('active');
  for (const rec of allNodeRecords) {
    rec.obj.visible = true;
    if (rec.treeCheckbox) rec.treeCheckbox.checked = true;
  }
  for (const m of allMeshes) m.visible = true;
  if (currentMatMap) {
    for (const mat of currentMatMap.values()) {
      if (mat.userData.matCheckbox) mat.userData.matCheckbox.checked = true;
    }
  }
  checkAnyHidden();
  if (window.__updateClipBounds) window.__updateClipBounds();
  if (bboxDimsVisible) rebuildBBoxDims();
  showBanner('Показаны все элементы', 1500);
}

function hideRecord(rec) {
  if (!rec) return;
  rec.obj.visible = false;
  if (rec.treeCheckbox) rec.treeCheckbox.checked = false;
  selectRecord(null);
  checkAnyHidden();
  if (window.__updateClipBounds) window.__updateClipBounds();
  if (bboxDimsVisible) rebuildBBoxDims();
}

function isolateRecord(rec) {
  if (!rec) return;
  const keepMeshes = new Set(collectRecordMeshes(rec));
  for (const recItem of allNodeRecords) recItem.obj.visible = true;
  for (const m of allMeshes) m.visible = keepMeshes.has(m);
  // Синхронизируем чекбоксы дерева
  for (const recItem of allNodeRecords) {
    if (recItem.treeCheckbox) {
      const ms = collectRecordMeshes(recItem);
      recItem.treeCheckbox.checked = ms.some((m) => m.visible);
    }
  }
  checkAnyHidden();
  focusCameraOnRecord(rec);
  if (window.__updateClipBounds) window.__updateClipBounds();
  if (bboxDimsVisible) rebuildBBoxDims();
  showBanner(`Изолировано: ${rec.name}`, 2000);
}

// ===== ДОП. КОНТРОЛЛЕРЫ: ЛУПА, ПРИСАДКА -R, КОММЕНТАРИИ 💬, СБОРКА, QR =====
const touchLoupe = createTouchLoupe(renderer);
const detailRCtrl = createDetailRController({ collectRecordMeshes, holeMeshes, showBanner });
let commentsCtrl = null;
let assemblyCtrl = null;
let qrScannerCtrl = null;
let clientShowroomCtrl = null;

function copyLinkToRecord(rec) {
  if (!rec) return;
  const u = new URL(location.href);
  u.searchParams.set('part', String(rec.id));
  const link = u.toString();
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(link).then(
      () => showBanner(`Ссылка на «${rec.name}» скопирована!`, 2000),
      () => prompt('Ссылка на деталь:', link)
    );
  } else {
    prompt('Ссылка на деталь:', link);
  }
}

document.getElementById('pc-close').addEventListener('click', () => selectRecord(null));
document.getElementById('pc-hide').addEventListener('click', () => hideRecord(selectedRecord));
document.getElementById('pc-isolate').addEventListener('click', () => isolateRecord(selectedRecord));
document.getElementById('pc-zoom').addEventListener('click', () => focusCameraOnRecord(selectedRecord));
document.getElementById('pc-detail-r')?.addEventListener('click', () => detailRCtrl.open(selectedRecord));
document.getElementById('pc-link')?.addEventListener('click', () => copyLinkToRecord(selectedRecord));
document.getElementById('pc-anim').addEventListener('click', () => {
  if (!selectedRecord?.animRecord) return;
  const a = selectedRecord.animRecord;
  a.target = a.target > 0.5 ? 0 : 1;
  document.getElementById('pc-anim').textContent = a.target > 0.5 ? 'Закрыть' : 'Открыть';
});
showAllFab.addEventListener('click', showAllObjects);
document.getElementById('panel-show-all-btn').addEventListener('click', showAllObjects);

const modePartBtn = document.getElementById('mode-part-btn');
const modeBlockBtn = document.getElementById('mode-block-btn');
function setSelectMode(mode) {
  selectMode = mode;
  modePartBtn.classList.toggle('active', mode === 'part');
  modeBlockBtn.classList.toggle('active', mode === 'block');
  showBanner(mode === 'block' ? 'Режим клика: выделяется весь блок/модуль' : 'Режим клика: выделяется отдельная деталь', 1800);
}
modePartBtn.addEventListener('click', () => setSelectMode('part'));
modeBlockBtn.addEventListener('click', () => setSelectMode('block'));

// ===== МАГНИТНАЯ 3D-ЛИНЕЙКА + «МЕЖДУ» + «ГАБАРИТЫ» =====
let rulerActive = false;
let rulerTool = 'points'; // points | between | overhang
let rulerStartPt = null;
let betweenFirstRec = null;
let lastSnap = null;
let shiftPressed = false;
let orthoLocked = false;
let bboxDimsVisible = false;
const rulerMeasurements = [];

const rulerGroup = new THREE.Group();
scene.add(rulerGroup);

const bboxGroup = new THREE.Group();
scene.add(bboxGroup);
const cadDimLabels = []; // 3D-надписи размеров прямо на размерных линиях (как в БАЗИС/CAD)

const DIM_THEMES = {
  teal: { light: '#0f766e', dark: '#2dd4bf', lightHex: 0x0f766e, darkHex: 0x2dd4bf },
  blue: { light: '#0284c7', dark: '#38bdf8', lightHex: 0x0284c7, darkHex: 0x38bdf8 },
  red:  { light: '#dc2626', dark: '#f87171', lightHex: 0xdc2626, darkHex: 0xf87171 },
};

function getDimColorHex(themeKey) {
  const th = DIM_THEMES[themeKey] || DIM_THEMES.teal;
  return isDark ? th.darkHex : th.lightHex;
}

function getDimColorCss(themeKey) {
  const th = DIM_THEMES[themeKey] || DIM_THEMES.teal;
  return isDark ? th.dark : th.light;
}

function drawCadLabelCanvas(canvas, text, themeKey) {
  const ctx = canvas.getContext('2d');
  const fontPx = 84;
  const padX = 28;
  const h = 124;
  const fontSpec = `600 ${fontPx}px "Bahnschrift", "Roboto Condensed", "Arial Narrow", "Segoe UI", sans-serif`;
  ctx.font = fontSpec;
  const w = Math.max(96, Math.ceil(ctx.measureText(text).width * 0.88) + padX * 2);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w * 0.5, h * 0.54);
  ctx.scale(0.88, 1);
  ctx.font = fontSpec;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 7;
  ctx.strokeStyle = isDark ? 'rgba(18, 22, 30, 0.82)' : 'rgba(255, 255, 255, 0.88)';
  ctx.strokeText(text, 0, 0);
  ctx.fillStyle = getDimColorCss(themeKey);
  ctx.fillText(text, 0, 0);
  ctx.restore();
  return w / h;
}

function createCadDimLabel(parentGroup, a, b, text, themeKey = 'teal', renderOrder = 996) {
  const canvas = document.createElement('canvas');
  const aspect = drawCadLabelCanvas(canvas, text, themeKey);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;

  const geo = new THREE.PlaneGeometry(aspect, 1);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = renderOrder;
  mesh.frustumCulled = false;
  parentGroup.add(mesh);

  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  if (len > 1e-5) dir.divideScalar(len);
  else dir.set(1, 0, 0);

  const item = { mesh, a: a.clone(), b: b.clone(), mid, axis: dir, len, text, themeKey, canvas, tex, parentGroup };
  cadDimLabels.push(item);
  return item;
}

function disposeCadDimLabelsInGroup(targetGroup) {
  for (let i = cadDimLabels.length - 1; i >= 0; i--) {
    if (cadDimLabels[i].parentGroup === targetGroup) {
      cadDimLabels[i].tex.dispose();
      cadDimLabels.splice(i, 1);
    }
  }
}

const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _viewDir = new THREE.Vector3();
const _xAxis = new THREE.Vector3();
const _yAxis = new THREE.Vector3();
const _zAxis = new THREE.Vector3();
const _basisMat = new THREE.Matrix4();

function updateCadDimLabels() {
  if (cadDimLabels.length === 0) return;
  camera.updateMatrixWorld();
  camera.matrixWorld.extractBasis(_camRight, _camUp, _camFwd);

  for (const item of cadDimLabels) {
    _viewDir.subVectors(camera.position, item.mid);
    const dist = _viewDir.length();
    if (dist < 1e-3) continue;
    _viewDir.divideScalar(dist);

    // Ориентируем ось текста вдоль размерной линии: всегда слева направо,
    // а для почти вертикальных линий — снизу вверх (как в БАЗИС и по ГОСТ)
    _xAxis.copy(item.axis);
    const sx = _xAxis.dot(_camRight);
    const sy = _xAxis.dot(_camUp);
    if (sx < -0.18 || (Math.abs(sx) <= 0.18 && sy < 0)) {
      _xAxis.negate();
    }

    // Лицевая нормаль текста — перпендикулярно линии, развёрнута строго к камере
    const proj = _viewDir.dot(_xAxis);
    _zAxis.copy(_viewDir).addScaledVector(_xAxis, -proj);
    if (_zAxis.lengthSq() < 1e-4) {
      _zAxis.copy(_camUp).addScaledVector(_xAxis, -_camUp.dot(_xAxis));
      if (_zAxis.lengthSq() < 1e-4) _zAxis.copy(_camRight);
    }
    _zAxis.normalize();

    // «Вверх» текста (правый базис: xAxis × yAxis = zAxis → без зеркальности и переворота)
    _yAxis.crossVectors(_zAxis, _xAxis).normalize();

    _basisMat.makeBasis(_xAxis, _yAxis, _zAxis);
    item.mesh.quaternion.setFromRotationMatrix(_basisMat);

    // Адаптивный чертёжный размер шрифта (комфортно читается с любого зума)
    let h = Math.max(20, Math.min(185, dist * 0.036));
    if (item.len > 1 && item.len < h * 1.35) {
      h = Math.max(14, Math.min(h, Math.max(item.len * 0.72, dist * 0.02)));
    }
    item.mesh.scale.set(h, h, 1);

    // Цифры сидят прямо НА размерной линии, чуть выше неё
    item.mesh.position.copy(item.mid).addScaledVector(_yAxis, h * 0.54);
  }
}

function refreshCadDimTheme() {
  for (const item of cadDimLabels) {
    drawCadLabelCanvas(item.canvas, item.text, item.themeKey);
    item.tex.needsUpdate = true;
    // Перекрашиваем также линии и стрелочки в родительской группе
    const colHex = getDimColorHex(item.themeKey);
    item.parentGroup.traverse((o) => {
      if ((o.isLine || o.isLineSegments) && o.material && o.material.color) {
        o.material.color.setHex(colHex);
      }
    });
  }
}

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
  '<span id="ruler-hud-text">Линейка: угол (зелёный) или ребро (жёлтый)</span>' +
  '<button id="ruler-points-btn" class="ruler-hud-btn active" type="button">По точкам</button>' +
  '<button id="ruler-ortho-btn" class="ruler-hud-btn" type="button" title="Строго по осям X/Y/Z (Shift)">По осям</button>' +
  '<button id="ruler-overhang" class="ruler-hud-btn" type="button" title="По наружным плоскостям прямоугольных деталей">Свес</button>' +
  '<button id="ruler-between-btn" class="ruler-hud-btn" type="button" title="Чистое расстояние между 2 деталями">Зазор</button>' +
  '<button id="ruler-bbox-btn" class="ruler-hud-btn" type="button" title="Общие размеры Ш × В × Г">Габариты</button>' +
  '<button id="ruler-clear-btn" class="ruler-hud-btn" type="button">Очистить</button>';
document.body.appendChild(rulerHud);

const rulerHudText = document.getElementById('ruler-hud-text');
const rulerPointsBtn = document.getElementById('ruler-points-btn');
const rulerOrthoBtn = document.getElementById('ruler-ortho-btn');
const rulerBetweenBtn = document.getElementById('ruler-between-btn');
const rulerBBoxBtn = document.getElementById('ruler-bbox-btn');

function updateOrthoBtnUI() {
  rulerOrthoBtn.classList.toggle('active', orthoLocked || shiftPressed);
}

const overhangBtn = document.getElementById('ruler-overhang');
overhangBtn.onclick = () => setRulerTool('overhang');
function setRulerTool(tool) {
  if (betweenFirstRec) clearSelectionHighlight();
  clearTouchPreview();
  overhangBtn.classList.toggle('active', tool === 'overhang');
  rulerOrthoBtn.hidden = tool !== 'points';
  rulerTool = tool;
  rulerStartPt = null;
  betweenFirstRec = null;
  previewLine.visible = false;
  previewStartDot.visible = false;
  liveLabelEl.style.display = 'none';
  snapMarkerEl.style.display = 'none';
  rulerPointsBtn.classList.toggle('active', tool === 'points');
  rulerBetweenBtn.classList.toggle('active', tool === 'between');
  rulerHudText.textContent =
    tool === 'overhang' ? 'Свес по габаритам · коснитесь края столешницы' : tool === 'between'
      ? 'Зазор · выберите первую деталь'
      : 'Ведите по ребру и отпустите · масштаб двумя пальцами';
}

rulerPointsBtn.addEventListener('click', (e) => { e.stopPropagation(); setRulerTool('points'); });
rulerBetweenBtn.addEventListener('click', (e) => { e.stopPropagation(); setRulerTool('between'); });
rulerOrthoBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  orthoLocked = !orthoLocked;
  updateOrthoBtnUI();
  if (rulerStartPt && lastSnap) updateLivePreview(applyOrthoIfShift(lastSnap.point));
});

const previewLine = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
  new THREE.LineBasicMaterial({ color: 0x2563eb, depthTest: false })
);
previewLine.renderOrder = 999;
previewLine.visible = false;
scene.add(previewLine);

const previewStartDot = new THREE.Mesh(
  new THREE.SphereGeometry(1, 14, 14),
  new THREE.MeshBasicMaterial({ color: 0x2563eb, depthTest: false })
);
previewStartDot.renderOrder = 1000;
previewStartDot.visible = false;
scene.add(previewStartDot);

function dotRadiusForScene() {
  return Math.max(modelSize.length() * 0.0032, 5);
}

function projectToScreen(vec3) {
  const v = vec3.clone().project(camera);
  if (v.z > 1) return null;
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

function createThinArrowTip(tipPoint, dirOut, headLen, colorHex, renderOrder) {
  // Тонкие открытые V-образные чертёжные стрелочки (в двух перпендикулярных плоскостях,
  // чтобы с любого ракурса камеры выглядели острой галочкой как в БАЗИСе)
  const u = dirOut.clone().normalize();
  const ref = Math.abs(u.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const p1 = new THREE.Vector3().crossVectors(u, ref).normalize();
  const p2 = new THREE.Vector3().crossVectors(u, p1).normalize();
  const halfW = headLen * 0.24;
  const base = tipPoint.clone().addScaledVector(u, -headLen);

  const w1a = base.clone().addScaledVector(p1, halfW);
  const w1b = base.clone().addScaledVector(p1, -halfW);
  const w2a = base.clone().addScaledVector(p2, halfW);
  const w2b = base.clone().addScaledVector(p2, -halfW);

  const geo = new THREE.BufferGeometry().setFromPoints([
    tipPoint, w1a, tipPoint, w1b,
    tipPoint, w2a, tipPoint, w2b,
  ]);
  const lines = new THREE.LineSegments(
    geo,
    new THREE.LineBasicMaterial({ color: colorHex, depthTest: false })
  );
  lines.renderOrder = renderOrder;
  return lines;
}

function addDimensionLine(parentGroup, a, b, colorHex, renderOrderBase) {
  const len = a.distanceTo(b);
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([a, b]),
    new THREE.LineBasicMaterial({ color: colorHex, depthTest: false })
  );
  line.renderOrder = renderOrderBase;
  parentGroup.add(line);
  if (len > 1) {
    const dirAB = new THREE.Vector3().subVectors(b, a).normalize();
    const headLen = Math.min(len * 0.28, Math.max(modelSize.length() * 0.011, 22));
    parentGroup.add(createThinArrowTip(a, dirAB.clone().negate(), headLen, colorHex, renderOrderBase + 1));
    parentGroup.add(createThinArrowTip(b, dirAB, headLen, colorHex, renderOrderBase + 1));
  }
  return len;
}

// 3D-габариты (Ш × В × Г) всего видимого изделия или выделенного объекта
function clearBBoxDims() {
  while (bboxGroup.children.length) {
    const ch = bboxGroup.children.pop();
    disposeCadDimLabelsInGroup(ch);
    ch.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  }
}

function rebuildBBoxDims() {
  clearBBoxDims();
  if (!bboxDimsVisible) return;

  let box;
  if (selectedRecord) {
    box = computeRecordWorldBox(selectedRecord);
  } else {
    box = new THREE.Box3();
    for (const m of allMeshes) {
      if (!m.geometry || !isObjectVisibleWorld(m)) continue;
      m.updateWorldMatrix(true, false);
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      box.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
    }
  }
  if (box.isEmpty()) return;

  const sz = new THREE.Vector3();
  box.getSize(sz);
  const off = Math.max(Math.min(sz.length() * 0.045, 120), 32);
  const tail = Math.min(off * 0.2, 16);
  const themeKey = 'teal';
  const col = getDimColorHex(themeKey);
  const grp = new THREE.Group();
  const extMat = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.55, depthTest: false });

  const addDimWithExt = (pA, pB, eA, eB) => {
    const len = addDimensionLine(grp, pA, pB, col, 980);
    const dirA = new THREE.Vector3().subVectors(pA, eA).normalize();
    const dirB = new THREE.Vector3().subVectors(pB, eB).normalize();
    const tA = pA.clone().addScaledVector(dirA, tail);
    const tB = pB.clone().addScaledVector(dirB, tail);
    const l1 = new THREE.Line(new THREE.BufferGeometry().setFromPoints([eA, tA]), extMat);
    const l2 = new THREE.Line(new THREE.BufferGeometry().setFromPoints([eB, tB]), extMat);
    l1.renderOrder = 979;
    l2.renderOrder = 979;
    grp.add(l1, l2);
    createCadDimLabel(grp, pA, pB, `${Math.round(len)}`, themeKey, 986);
  };

  // Ширина (X) — спереди снизу
  addDimWithExt(
    new THREE.Vector3(box.min.x, box.min.y, box.max.z + off),
    new THREE.Vector3(box.max.x, box.min.y, box.max.z + off),
    new THREE.Vector3(box.min.x, box.min.y, box.max.z),
    new THREE.Vector3(box.max.x, box.min.y, box.max.z)
  );
  // Высота (Y) — слева спереди
  addDimWithExt(
    new THREE.Vector3(box.min.x - off, box.min.y, box.max.z),
    new THREE.Vector3(box.min.x - off, box.max.y, box.max.z),
    new THREE.Vector3(box.min.x, box.min.y, box.max.z),
    new THREE.Vector3(box.min.x, box.max.y, box.max.z)
  );
  // Глубина (Z) — справа снизу
  addDimWithExt(
    new THREE.Vector3(box.max.x + off, box.min.y, box.min.z),
    new THREE.Vector3(box.max.x + off, box.min.y, box.max.z),
    new THREE.Vector3(box.max.x, box.min.y, box.min.z),
    new THREE.Vector3(box.max.x, box.min.y, box.max.z)
  );

  bboxGroup.add(grp);
  updateCadDimLabels();
}

rulerBBoxBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  bboxDimsVisible = !bboxDimsVisible;
  rulerBBoxBtn.classList.toggle('active', bboxDimsVisible);
  rebuildBBoxDims();
});

// Расстояние «Между» двумя деталями (чистый просвет между их 3D-габаритами)
// Signed offset between corresponding outer faces, not minimum clearance.
let overhangHit = null;
function measureOverhang(top, front) {
  const a = computeRecordWorldBox(top), b = computeRecordWorldBox(front);
  if (a.isEmpty() || b.isEmpty()) return;
  const size = b.getSize(new THREE.Vector3());
  const axis = size.x < size.z ? 'x' : 'z';
  if (Math.min(size.x,size.z) >= Math.min(size.y,Math.max(size.x,size.z))*0.5) {
    rulerHudText.textContent = 'Нужен плоский вертикальный фасад. Повторите замер';
    return;
  }
  if (a.max.y-a.min.y >= Math.min(a.max.x-a.min.x,a.max.z-a.min.z)) {
    rulerHudText.textContent = 'Выберите горизонтальную столешницу, затем фасад';
    return;
  }
  const side = overhangHit[axis] >= a.getCenter(new THREE.Vector3())[axis] ? 'max' : 'min';
  const start = a.clampPoint(overhangHit,new THREE.Vector3());
  start[axis] = a[side][axis];
  const end = start.clone();
  end[axis] = b[side][axis];
  const mm = (start[axis]-end[axis]) * (side === 'max' ? 1 : -1);
  if (Math.abs(mm) >= 0.5) addFixedMeasurement(start,end);
  rulerHudText.textContent = Math.abs(mm)<0.5 ? 'Заподлицо · 0 мм' :
    (mm>0 ? 'Свес столешницы' : 'Выступ фасада')+' · '+Math.round(Math.abs(mm))+' мм · '+axis.toUpperCase();
}


function measureBetweenRecords(recA, recB) {
  const bA = computeRecordWorldBox(recA);
  const bB = computeRecordWorldBox(recB);
  if (bA.isEmpty() || bB.isEmpty()) return;

  // Ищем чистый зазор по каждой из 3 осей
  const gapAxis = (minA, maxA, minB, maxB) => {
    if (maxA <= minB) return { gap: minB - maxA, pA: maxA, pB: minB, overlap: false };
    if (maxB <= minA) return { gap: minA - maxB, pA: minA, pB: maxB, overlap: false };
    const mid = (Math.max(minA, minB) + Math.min(maxA, maxB)) * 0.5;
    return { gap: 0, pA: mid, pB: mid, overlap: true };
  };

  const gx = gapAxis(bA.min.x, bA.max.x, bB.min.x, bB.max.x);
  const gy = gapAxis(bA.min.y, bA.max.y, bB.min.y, bB.max.y);
  const gz = gapAxis(bA.min.z, bA.max.z, bB.min.z, bB.max.z);

  const ptA = new THREE.Vector3(gx.pA, gy.pA, gz.pA);
  const ptB = new THREE.Vector3(gx.pB, gy.pB, gz.pB);
  const dist = ptA.distanceTo(ptB);
  if (dist < 0.5) {
    rulerHudText.textContent = 'Детали соприкасаются (расстояние 0 мм)';
    return;
  }
  addFixedMeasurement(ptA, ptB, 'blue');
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
  if (rulerActive && rulerTool === 'points' && rulerStartPt && lastSnap) {
    updateLivePreview(applyOrthoIfShift(lastSnap.point));
  }
}

function clearRuler() {
  const hadMeasurements = rulerMeasurements.length > 0 || !!rulerStartPt || !!betweenFirstRec;
  rulerStartPt = null;
  betweenFirstRec = null;
  previewLine.visible = false;
  previewStartDot.visible = false;
  liveLabelEl.style.display = 'none';
  for (const m of rulerMeasurements) {
    disposeCadDimLabelsInGroup(m.group);
    rulerGroup.remove(m.group);
    m.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  }
  rulerMeasurements.length = 0;
  if (!hadMeasurements && bboxDimsVisible) {
    bboxDimsVisible = false;
    rulerBBoxBtn.classList.remove('active');
    clearBBoxDims();
  }
  if (rulerActive) setRulerTool(rulerTool);
}

document.getElementById('ruler-clear-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  clearRuler();
});

function addFixedMeasurement(a, b, themeKey = 'teal') {
  const grp = new THREE.Group();
  const colHex = getDimColorHex(themeKey);
  const len = addDimensionLine(grp, a, b, colHex, 994);
  const distMm = Math.round(len);
  createCadDimLabel(grp, a, b, `${distMm}`, themeKey, 996);
  rulerGroup.add(grp);

  const dx = Math.round(Math.abs(b.x - a.x));
  const dy = Math.round(Math.abs(b.y - a.y));
  const dz = Math.round(Math.abs(b.z - a.z));

  rulerMeasurements.push({ a: a.clone(), b: b.clone(), group: grp });
  rulerHudText.textContent = `Замер: ${distMm} мм (ΔX:${dx}, ΔY:${dy}, ΔZ:${dz})`;
  updateCadDimLabels();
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

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const _snapA = new THREE.Vector3(), _snapB = new THREE.Vector3(), _snapMid = new THREE.Vector3();
const _snapClosest = new THREE.Vector3();

function raycastVisibleMeshes(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const visibleMeshes = allMeshes.filter(isObjectVisibleWorld);
  return raycaster.intersectObjects(visibleMeshes, false).filter((h) => !isPointClippedOut(h.point));
}

function findMagneticSnap(clientX, clientY, touchAiming = false) {
  const hits = raycastVisibleMeshes(clientX, clientY);
  const aimRay = raycaster.ray.clone();
  const topHit = hits[0] || null;
  // A fingertip just outside a silhouette should still catch its edge.
  if (!topHit && (fingers.size === 1 || touchAiming)) {
    for (const [dx,dy] of [[-8,0],[8,0],[0,-8],[0,8]]) {
      const near = raycastVisibleMeshes(clientX+dx, clientY+dy)[0];
      if (near) { hits.push(near); break; }
    }
  }
  let bestVertex = null, bestVertexDist = 18;
  let bestMid = null, bestMidDist = 13;
  let bestEdge = null, bestEdgeDist = 11;

  const checkSegment = (pA, pB, matWorld) => {
    if (matWorld) { _snapA.copy(pA).applyMatrix4(matWorld); _snapB.copy(pB).applyMatrix4(matWorld); }
    else { _snapA.copy(pA); _snapB.copy(pB); }
    if (isPointClippedOut(_snapA) && isPointClippedOut(_snapB)) return;

    for (const pt of [_snapA, _snapB]) {
      if (isPointClippedOut(pt)) continue;
      const scr = projectToScreen(pt);
      if (!scr) continue;
      const d = Math.hypot(scr.x - clientX, scr.y - clientY);
      if (d < bestVertexDist - 0.01 || (bestVertex && Math.abs(d-bestVertexDist)<0.01 && pt.clone().sub(bestVertex.point).dot(aimRay.direction)<0)) { bestVertexDist = d; bestVertex = { point: pt.clone(), kind: 'vertex', screenX: scr.x, screenY: scr.y }; }
    }

    _snapMid.addVectors(_snapA, _snapB).multiplyScalar(0.5);
    if (!isPointClippedOut(_snapMid)) {
      const scrM = projectToScreen(_snapMid);
      if (scrM) {
        const dM = Math.hypot(scrM.x - clientX, scrM.y - clientY);
        if (dM < bestMidDist) { bestMidDist = dM; bestMid = { point: _snapMid.clone(), kind: 'mid', screenX: scrM.x, screenY: scrM.y }; }
      }
    }

    if (hits.length) {
      // In an axial view an edge can point straight at the camera.
      // Prefer the visible endpoint instead of the centre of that edge.
      const along = _snapClosest.subVectors(_snapA, _snapB);
      if (Math.abs(along.normalize().dot(aimRay.direction)) > 0.99999999) {
        _snapClosest.copy(along.dot(aimRay.direction) < 0 ? _snapA : _snapB);
      } else {
        aimRay.distanceSqToSegment(_snapA, _snapB, undefined, _snapClosest);
      }
      if (!isPointClippedOut(_snapClosest)) {
        const scrE = projectToScreen(_snapClosest);
        if (scrE) {
          const dE = Math.hypot(scrE.x - clientX, scrE.y - clientY);
          if (dE < bestEdgeDist) { bestEdgeDist = dE; bestEdge = { point: _snapClosest.clone(), kind: 'edge', screenX: scrE.x, screenY: scrE.y }; }
        }
      }
    }
  };

  const candidateMeshes = new Set();
  if (hits.length) {
    candidateMeshes.add(hits[0].object);
    raycaster.ray.copy(aimRay);
  }
  const pA = new THREE.Vector3(), pB = new THREE.Vector3();
  for (const mesh of candidateMeshes) {
    const eGeo = mesh.userData.edgesGeo;
    if (!eGeo) continue;
    mesh.updateWorldMatrix(true, false);
    const pos = eGeo.attributes.position;
    for (let i = 0; i < pos.count; i += 2) {
      pA.fromBufferAttribute(pos, i); pB.fromBufferAttribute(pos, i + 1);
      checkSegment(pA, pB, mesh.matrixWorld);
    }
  }
  for (const key of clipKeys) {
    const st = stencilCapState[key];
    if (!st || !st.outlineMesh || !st.outlineMesh.visible) continue;
    const pos = st.outlineMesh.geometry.attributes.position;
    if (!pos) continue;
    for (let i = 0; i < pos.count; i += 2) {
      pA.fromBufferAttribute(pos, i); pB.fromBufferAttribute(pos, i + 1);
      checkSegment(pA, pB, null);
    }
  }

  if (bestVertex && bestVertexDist <= 7) return bestVertex;
  if (bestMid && bestMidDist <= 6) return bestMid;
  if (bestEdge && bestEdgeDist < bestVertexDist && bestEdgeDist < bestMidDist) return bestEdge;
  if (bestVertex) return bestVertex;
  if (bestMid) return bestMid;
  if (bestEdge) return bestEdge;
  if (topHit) {
    const scr = projectToScreen(topHit.point);
    if (scr) return { point: topHit.point.clone(), kind: 'face', screenX: scr.x, screenY: scr.y };
  }
  return null;
}

// ===== КЛИКИ, ДВОЙНОЙ КЛИК, ПКМ-МЕНЮ, ЛУПА И КЛАВИАТУРА =====
let downPos = null;
let rmbDownPos = null;
const ctxMenuEl = document.getElementById('ctx-menu');
let ctxState = null;

function hideCtxMenu() {
  if (ctxMenuEl) ctxMenuEl.classList.add('hidden');
  ctxState = null;
}
document.addEventListener('pointerdown', (e) => {
  if (ctxMenuEl && !ctxMenuEl.classList.contains('hidden') && !ctxMenuEl.contains(e.target)) {
    hideCtxMenu();
  }
});
if (ctxMenuEl) {
  ctxMenuEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || !ctxState) return;
    const act = btn.dataset.act;
    const { rec, point } = ctxState;
    hideCtxMenu();
    if (act === 'zoom') focusCameraOnRecord(rec);
    else if (act === 'detail-r') detailRCtrl.open(rec);
    else if (act === 'anim' && rec.animRecord) {
      rec.animRecord.target = rec.animRecord.target > 0.5 ? 0 : 1;
    } else if (act === 'explode-block' && assemblyCtrl) {
      assemblyCtrl.explodeBlock(rec);
    } else if (act === 'toggle-facades') {
      toggleHideFacades();
    } else if (act === 'hide') hideRecord(rec);
    else if (act === 'isolate') isolateRecord(rec);
    else if (act === 'show-all') showAllObjects();
    else if (act === 'comment' && commentsCtrl) commentsCtrl.startComposeAt(point, rec);
    else if (act === 'copy-link') copyLinkToRecord(rec);
  });
}

renderer.domElement.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (clientShowroomCtrl && clientShowroomCtrl.isClientMode) return;
  if (rulerActive && (fingers.size || e.pointerType === 'touch')) return;
  if (rmbDownPos && Math.hypot(e.clientX - rmbDownPos.x, e.clientY - rmbDownPos.y) > 6) return;
  const hits = raycastVisibleMeshes(e.clientX, e.clientY);
  if (!hits.length) { hideCtxMenu(); return; }
  const rec = hits[0].object.userData.nodeRecord;
  if (!rec) return;
  selectRecord(rec);
  ctxState = { rec, point: hits[0].point.clone() };
  const titleEl = document.getElementById('ctx-title');
  if (titleEl) titleEl.textContent = `${rec.pos ? `[${rec.pos}] ` : ''}${rec.name}`;
  const animBtn = document.getElementById('ctx-anim');
  if (animBtn) {
    animBtn.style.display = rec.animRecord ? 'block' : 'none';
    if (rec.animRecord) animBtn.textContent = rec.animRecord.target > 0.5 ? '🚪 Закрыть' : '🚪 Открыть';
  }
  const mx = Math.min(window.innerWidth - 245, Math.max(8, e.clientX));
  const my = Math.min(window.innerHeight - 290, Math.max(8, e.clientY));
  ctxMenuEl.style.left = `${mx}px`;
  ctxMenuEl.style.top = `${my}px`;
  ctxMenuEl.classList.remove('hidden');
});

// Touch owns the entire sequence, including the last finger after a pinch.
const fingers = new Map();
let multiTouch = false, touchStart = null, pinch = null;
const surface = renderer.domElement;
function pinchState() {
  const [a,b] = fingers.values();
  return { center: a.clone().lerp(b, 0.5), span: Math.max(12, a.distanceTo(b)) };
}
function translateView(delta) {
  const height = isOrthoCamera ? (camera.top-camera.bottom)/camera.zoom :
    2 * camera.position.distanceTo(controls.target) * Math.tan(camera.fov*Math.PI/360);
  const shift = new THREE.Vector3(-delta.x, delta.y, 0)
    .multiplyScalar(height/surface.clientHeight).applyQuaternion(camera.quaternion);
  camera.position.add(shift);
  controls.target.add(shift);
}
function clearTouchPreview() {
  touchLoupe.hide();
  lastSnap = null;
  snapMarkerEl.style.display = 'none';
  liveLabelEl.style.display = 'none';
  previewLine.visible = false;
}
surface.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'touch') {
    if (rulerActive && e.button === 0) {
      e.stopImmediatePropagation();
      downPos = { x: e.clientX, y: e.clientY };
      surface.setPointerCapture(e.pointerId);
    }
    return;
  }
  e.stopImmediatePropagation();
  surface.setPointerCapture(e.pointerId);
  hideCtxMenu();
  const p = new THREE.Vector2(e.clientX,e.clientY);
  fingers.set(e.pointerId,p);
  if (fingers.size === 1) {
    multiTouch = false;
    if (camAnim && panMode) {
      camera.position.copy(camAnim.endPos);
      controls.target.copy(camAnim.endTarget);
      controls.update();
    }
    camAnim = null;
    touchStart = p;
    downPos = {x:p.x,y:p.y};
    if (rulerActive && rulerTool === 'points') showPointPreview(e);
  } else {
    multiTouch = true;
    downPos = null;
    clearTouchPreview();
    pinch = pinchState();
  }
}, true);
surface.addEventListener('pointermove', e => {
  if (e.pointerType !== 'touch') return;
  const prev = fingers.get(e.pointerId);
  if (!prev) { e.stopImmediatePropagation(); return; }
  const p = new THREE.Vector2(e.clientX,e.clientY);
  fingers.set(e.pointerId,p);
  if (multiTouch) {
    e.stopImmediatePropagation();
    if (fingers.size !== 2) return;
    const next = pinchState();
    const rect = surface.getBoundingClientRect();
    const center = new THREE.Vector2(rect.left+rect.width/2,rect.top+rect.height/2);
    const ratio = next.span/pinch.span;
    let scale;
    if (isOrthoCamera) {
      const old = camera.zoom;
      camera.zoom = THREE.MathUtils.clamp(old*ratio,0.12,80);
      camera.updateProjectionMatrix();
      scale = camera.zoom/old;
    } else {
      const offset = camera.position.clone().sub(controls.target);
      const dist = offset.length();
      const d = THREE.MathUtils.clamp(dist/ratio,controls.minDistance,controls.maxDistance);
      camera.position.copy(controls.target).add(offset.setLength(d));
      scale = dist/d;
    }
    // Keep the point under the pinch centre stationary while zooming.
    translateView(next.center.clone().sub(center).addScaledVector(pinch.center.clone().sub(center),-scale));
    pinch = next;
    controls.update();
    return;
  }
  if (rulerActive) return;
  if (downPos && p.distanceTo(touchStart)<7) return;
  const delta = p.clone().sub(downPos ? touchStart : prev);
  downPos = null;
  if (panMode) translateView(delta);
  else {
    const s = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    const k = 2*Math.PI/surface.clientHeight;
    s.theta -= delta.x*k;
    s.phi = THREE.MathUtils.clamp(s.phi-delta.y*k,0.000001,Math.PI-0.000001);
    camera.position.setFromSpherical(s).add(controls.target);
  }
  controls.update();
},true);
function endTouch(e) {
  if (!fingers.delete(e.pointerId)) return;
  if (fingers.size === 2) pinch = pinchState();
  if (multiTouch || e.type !== 'pointerup') {
    downPos = null;
    clearTouchPreview();
    e.stopImmediatePropagation();
  }
}
for (const name of ['pointerup','pointercancel','lostpointercapture']) surface.addEventListener(name,endTouch,true);



renderer.domElement.addEventListener('pointermove', showPointPreview);
function showPointPreview(e) {
  if (!rulerActive || rulerTool !== 'points') {
    snapMarkerEl.style.display = 'none';
    touchLoupe.hide();
    return;
  }
  const snap = findMagneticSnap(e.clientX, e.clientY, e.pointerType === 'touch');
  lastSnap = snap;
  if (e.pointerType === 'touch') {
    touchLoupe.show(e.clientX, e.clientY, snap);
  }
  if (!snap) { snapMarkerEl.style.display = 'none'; previewLine.visible = false; liveLabelEl.style.display = 'none'; return; }
  const pt = applyOrthoIfShift(snap.point);
  const scr = pt === snap.point ? { x: snap.screenX, y: snap.screenY } : projectToScreen(pt);
  if (scr) {
    snapMarkerEl.className = `snap-marker kind-${snap.kind}`;
    snapMarkerEl.style.left = `${scr.x}px`;
    snapMarkerEl.style.top = `${scr.y}px`;
    snapMarkerEl.style.display = 'block';
  }
  if (rulerStartPt) updateLivePreview(pt);
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button === 2) {
    rmbDownPos = { x: e.clientX, y: e.clientY };
    return;
  }
  downPos = { x: e.clientX, y: e.clientY };
  if (rulerActive && rulerTool === 'points' && e.pointerType === 'touch') {
    const snap = findMagneticSnap(e.clientX, e.clientY, e.pointerType === 'touch');
    touchLoupe.show(e.clientX, e.clientY, snap);
  }
});

renderer.domElement.addEventListener('pointercancel', () => touchLoupe.hide());

renderer.domElement.addEventListener('dblclick', (e) => {
  if (rulerActive) return;
  const hits = raycastVisibleMeshes(e.clientX, e.clientY);
  if (!hits.length) return;
  const animRec = hits[0].object.userData.animRecord;
  if (animRec) {
    animRec.target = animRec.target > 0.5 ? 0 : 1;
    showBanner(animRec.target ? 'Открываем элемент…' : 'Закрываем элемент…', 1200);
    if (selectedRecord?.animRecord === animRec) {
      document.getElementById('pc-anim').textContent = animRec.target > 0.5 ? 'Закрыть' : 'Открыть';
    }
  }
});

renderer.domElement.addEventListener('pointerup', (e) => {
  touchLoupe.hide();
  if (e.button === 2) return;
  if (!downPos) return;
  const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  downPos = null;
  const aiming = rulerActive && rulerTool === 'points';
  if (aiming && e.pointerType === 'touch') clearTouchPreview();
  if (moved > 6 && !aiming) return;

  // Режим постановки комментария 💬 кликом по модели
  if (commentsCtrl && commentsCtrl.isPlacing()) {
    const hits = raycastVisibleMeshes(e.clientX, e.clientY);
    if (!hits.length) return;
    const rec = hits[0].object.userData.nodeRecord || null;
    commentsCtrl.startComposeAt(hits[0].point.clone(), rec);
    return;
  }

  if (rulerActive) {
    if (rulerTool !== 'points') {
      const hits = raycastVisibleMeshes(e.clientX, e.clientY);
      if (!hits.length) return;
      const rec = hits[0].object.userData.nodeRecord;
      if (!rec) return;
      if (!betweenFirstRec) {
        overhangHit = hits[0].point.clone();
        betweenFirstRec = rec;
        applySelectionHighlight(rec);
        rulerHudText.textContent = rulerTool === 'overhang' ? 'Теперь коснитесь фасада' : `1-я: «${rec.name}» • Кликните по 2-й детали`;
      } else {
        if (rec === betweenFirstRec) { rulerHudText.textContent = 'Выберите другую деталь'; return; }
        if (rulerTool === 'overhang') measureOverhang(betweenFirstRec, rec);
        else measureBetweenRecords(betweenFirstRec, rec);
        betweenFirstRec = null;
        clearSelectionHighlight();
      }
      return;
    }

    const snap = findMagneticSnap(e.clientX, e.clientY, e.pointerType === 'touch');
    if (!snap) return;
    const pt = applyOrthoIfShift(snap.point);
    const kindNames = { vertex: 'угол', mid: 'середина', edge: 'ребро', face: 'грань' };
    if (!rulerStartPt) {
      rulerStartPt = pt.clone();
      const r = dotRadiusForScene();
      previewStartDot.scale.set(r, r, r);
      previewStartDot.position.copy(rulerStartPt);
      previewStartDot.visible = true;
      rulerHudText.textContent = `Точка 1 (${kindNames[snap.kind]}) • Выберите 2-ю точку`;
    } else {
      addFixedMeasurement(rulerStartPt, pt);
      rulerStartPt = null;
      previewLine.visible = false;
      previewStartDot.visible = false;
      liveLabelEl.style.display = 'none';
    }
    return;
  }

  // В клиентском режиме клик по дверце/ящику сразу её открывает/закрывает, без цеховой карточки детали
  if (clientShowroomCtrl && clientShowroomCtrl.isClientMode) {
    const hits = raycastVisibleMeshes(e.clientX, e.clientY);
    if (hits.length) {
      const animRec = hits[0].object.userData.animRecord;
      if (animRec) {
        animRec.target = animRec.target > 0.5 ? 0 : 1;
        showBanner(animRec.target ? 'Открываем элемент…' : 'Закрываем элемент…', 1200);
      }
    }
    return;
  }

  // Выбор детали или блока кликом
  const hits = raycastVisibleMeshes(e.clientX, e.clientY);
  if (!hits.length) {
    selectRecord(null);
    return;
  }
  const partRec = hits[0].object.userData.nodeRecord;
  if (!partRec) return;
  const targetRec = selectMode === 'block' && partRec.blockRecord ? partRec.blockRecord : partRec;
  selectRecord(targetRec);
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Shift') { shiftPressed = true; updateOrthoBtnUI(); }
  if (e.key === 'Escape') {
    hideCtxMenu();
    if (qrScannerCtrl && qrScannerCtrl.isOpen()) { qrScannerCtrl.close(); return; }
    if (detailRCtrl.isOpen()) { detailRCtrl.close(); return; }
    const helpBg = document.getElementById('help-modal-bg');
    if (!helpBg.classList.contains('hidden')) { helpBg.classList.add('hidden'); return; }
    if (rulerActive) {
      if (rulerStartPt || betweenFirstRec) {
        setRulerTool(rulerTool);
      } else {
        btnRuler.click();
      }
      return;
    }
    if (selectedRecord) { selectRecord(null); return; }
    closeAllDockPopovers(null);
  }
});
window.addEventListener('keyup', (e) => {
  if (e.key === 'Shift') { shiftPressed = false; updateOrthoBtnUI(); }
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
    const speed = 2.1 * animSpeed;
    item.progress = item.progress < item.target
      ? Math.min(item.target, item.progress + dt * speed)
      : Math.max(item.target, item.progress - dt * speed);
    const k = easeInOut(item.progress);

    if (item.type === 1) {
      const q = new THREE.Quaternion().setFromAxisAngle(item.axisDir, item.limitRad * k);
      const offset = item.start.clone().negate().applyQuaternion(q).add(item.start);
      item.group.position.copy(offset);
      item.group.quaternion.copy(q);
    } else if (item.type === 2) {
      item.group.position.copy(item.slideVec).multiplyScalar(k);
    }
  }
  if (anyMoved && renderer.clippingPlanes.length > 0 && window.__updateClipBounds) {
    window.__updateClipBounds();
  }
}

// ===== ПРОКАЧАННАЯ ПАНЕЛЬ «СОСТАВ» (ДЕРЕВО БЛОКОВ + ПОИСК + ФОКУС) =====
let rootTreeRecords = [];

function populateSidePanel(rootRecs, matMap) {
  rootTreeRecords = rootRecs;
  const objContainer = document.getElementById('panel-objects');
  const matContainer = document.getElementById('panel-materials');
  objContainer.innerHTML = '';
  matContainer.innerHTML = '';

  function buildTreeDom(rec, container, depth = 0) {
    // Пропускаем чисто служебные узлы, в которых только присадка без видимых деталей
    const hasMeshes = collectRecordMeshes(rec).length > 0;
    if (!hasMeshes) return null;

    const itemWrap = document.createElement('div');
    itemWrap.className = 'tree-item';

    const row = document.createElement('div');
    row.className = 'tree-row';
    rec.treeRowEl = row;

    const visibleChildRecs = rec.children.filter((c) => collectRecordMeshes(c).length > 0);
    let branchEl = null;
    let expBtn = null;

    if (visibleChildRecs.length > 0) {
      expBtn = document.createElement('button');
      expBtn.type = 'button';
      expBtn.className = 'tree-expander';
      expBtn.textContent = depth === 0 ? '▸' : '▾';
      row.append(expBtn);
    } else {
      const spacer = document.createElement('span');
      spacer.style.width = '18px';
      spacer.style.flexShrink = '0';
      row.append(spacer);
    }

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    rec.treeCheckbox = cb;
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      rec.obj.visible = cb.checked;
      // Синхронизируем дочерние чекбоксы и меши
      const syncKids = (r, v) => {
        for (const m of r.meshes) m.visible = v;
        for (const ch of r.children) {
          ch.obj.visible = v;
          if (ch.treeCheckbox) ch.treeCheckbox.checked = v;
          syncKids(ch, v);
        }
      };
      syncKids(rec, cb.checked);
      checkAnyHidden();
      if (window.__updateClipBounds) window.__updateClipBounds();
      if (bboxDimsVisible) rebuildBBoxDims();
    });
    row.append(cb);

    if (rec.pos) {
      const posSpan = document.createElement('span');
      posSpan.className = 'tree-pos';
      posSpan.textContent = `#${rec.pos}`;
      row.append(posSpan);
    }

    const lbl = document.createElement('span');
    lbl.className = 'tree-label';
    lbl.textContent = rec.name;
    lbl.title = rec.name;
    row.append(lbl);

    if (visibleChildRecs.length > 0) {
      const cnt = document.createElement('span');
      cnt.className = 'tree-badge';
      cnt.textContent = visibleChildRecs.length;
      row.append(cnt);
    } else if (rec.animRecord && rec.obj.children.some((c) => c === rec.animRecord.group)) {
      const badge = document.createElement('span');
      badge.className = 'tree-badge';
      badge.textContent = rec.animRecord.type === 2 ? 'ящик' : 'дверь';
      row.append(badge);
    }

    // Клик по строке: выделяем на сцене и плавно подводим камеру
    row.addEventListener('click', () => {
      selectRecord(rec);
      focusCameraOnRecord(rec);
    });

    itemWrap.append(row);

    if (visibleChildRecs.length > 0) {
      branchEl = document.createElement('div');
      branchEl.className = depth === 0 ? 'tree-branch collapsed' : 'tree-branch';
      for (const ch of visibleChildRecs) buildTreeDom(ch, branchEl, depth + 1);
      itemWrap.append(branchEl);

      expBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const collapsed = branchEl.classList.toggle('collapsed');
        expBtn.textContent = collapsed ? '▸' : '▾';
      });
    }

    itemWrap.dataset.searchText = `${rec.pos || ''} ${rec.name || ''} ${rec.block || ''} ${rec.materialName || ''}`.toLowerCase();
    rec.treeItemEl = itemWrap;
    rec.treeBranchEl = branchEl;
    rec.treeExpBtn = expBtn;
    container.append(itemWrap);
    return itemWrap;
  }

  for (const r of rootRecs) buildTreeDom(r, objContainer, 0);

  // Вкладка «Материалы» (+ слой Присадка)
  if (holeMeshes.length > 0) {
    const hRow = document.createElement('label');
    hRow.className = 'tree-row';
    const hCb = document.createElement('input');
    hCb.type = 'checkbox';
    hCb.checked = showHoles;
    hCb.id = 'mat-holes-cb';
    hCb.addEventListener('change', () => setHolesVisible(hCb.checked));
    const sw = document.createElement('span');
    sw.className = 'tree-swatch';
    sw.style.background = '#2563eb';
    const sp = document.createElement('span');
    sp.className = 'tree-label';
    sp.textContent = 'Отверстия присадки';
    const cnt = document.createElement('span');
    cnt.className = 'tree-badge';
    cnt.textContent = holeMeshes.length;
    hRow.append(hCb, sw, sp, cnt);
    matContainer.append(hRow);
  }

  const QUICK_ENAMELS = [
    { name: 'Белый RAL 9003', hex: '#f4f4f2' },
    { name: 'Тёплый RAL 9010', hex: '#f1ece2' },
    { name: 'Кремовый RAL 1013', hex: '#eae3d2' },
    { name: 'Кашемир', hex: '#cfc5b8' },
    { name: 'Светло-серый RAL 7035', hex: '#cfd4d8' },
    { name: 'Серый шёлк', hex: '#9ea4ac' },
    { name: 'Графит RAL 7016', hex: '#383e46' },
    { name: 'Чёрный матовый', hex: '#23262b' },
  ];

  const maxAnisoMat = Math.min(8, renderer.capabilities.getMaxAnisotropy() || 4);

  function applyLiveColorToMat(mat, hex, swEl) {
    const col = new THREE.Color(hex);
    mat.userData.baseColorObj = col.clone();
    mat.userData.baseColorHex = '#' + col.getHexString();
    mat.userData.loadedTex = null;
    mat.map = null;
    mat.color.copy(col);
    mat.needsUpdate = true;
    if (swEl) swEl.style.background = mat.userData.baseColorHex;
    refreshMaterialModes();
  }

  function applyLiveTextureToMat(mat, texUrl, swEl) {
    const tex = textureLoader.load(texUrl);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAnisoMat;
    mat.userData.loadedTex = tex;
    mat.map = showTextures ? tex : null;
    mat.color.copy(showTextures ? new THREE.Color('#ffffff') : mat.userData.baseColorObj);
    mat.needsUpdate = true;
    if (swEl) {
      swEl.style.backgroundImage = `url("${texUrl}")`;
      swEl.style.backgroundSize = 'cover';
    }
    refreshMaterialModes();
  }

  for (const mat of matMap.values()) {
    const itemWrap = document.createElement('div');
    const row = document.createElement('div');
    row.className = 'tree-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    mat.userData.matCheckbox = cb;
    cb.addEventListener('change', () => {
      for (const m of mat.userData.meshes) m.visible = cb.checked;
      checkAnyHidden();
      if (window.__updateClipBounds) window.__updateClipBounds();
      if (bboxDimsVisible) rebuildBBoxDims();
    });
    const sw = document.createElement('span');
    sw.className = 'tree-swatch';
    sw.style.background = mat.userData.baseColorHex;
    const span = document.createElement('span');
    span.className = 'tree-label';
    span.textContent = mat.userData.name;
    span.title = mat.userData.name;
    const cnt = document.createElement('span');
    cnt.className = 'tree-badge';
    cnt.textContent = mat.userData.meshes.length;
    row.append(cb, sw, span, cnt);

    // Кнопка 🎨 — смена цвета/текстуры материала (локально — с сохранением и базой БАЗИСа; в облаке — живая примерка)
    const isLocalMode = viewerMode === 'local';
    const cloudTextures = (window.__viewerConfig && window.__viewerConfig.textures) || [];
    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'mat-pick-btn';
    pickBtn.title = isLocalMode
      ? 'Выбрать цвет эмали или текстуру из БАЗИСа (сохраняется в проект)'
      : 'Примерить другой цвет эмали или текстуру';
    pickBtn.textContent = '🎨';
    row.append(pickBtn);

    const pickerBox = document.createElement('div');
    pickerBox.className = 'mat-picker-box hidden';
    pickerBox.innerHTML = `
      <div class="mat-enamels"></div>
      <div style="display:flex;gap:6px;align-items:center">
        <input type="color" class="mp-color" value="${mat.userData.baseColorHex}" title="Свой цвет эмали" />
        <button type="button" class="mini-btn mp-rotate-tex" title="Повернуть направление волокон текстуры на 90°">↻ 90°</button>
        <button type="button" class="mini-btn mp-clear-tex" style="flex:1">Без текстуры</button>
      </div>
      ${isLocalMode ? `
      <div style="display:flex;gap:5px">
        <input type="search" class="panel-search mp-q" placeholder="Текстура БАЗИСа: Egger, H1714, U899, RAL, дуб…" style="padding:5px 8px;font-size:11.5px" />
        <button type="button" class="mini-btn primary mp-find">Найти</button>
      </div>` : ''}
      <div class="mp-results"></div>
    `;

    const enamelsWrap = pickerBox.querySelector('.mat-enamels');
    for (const en of QUICK_ENAMELS) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'mp-enamel-dot';
      dot.title = en.name;
      dot.style.background = en.hex;
      dot.addEventListener('click', async () => {
        sw.style.backgroundImage = '';
        applyLiveColorToMat(mat, en.hex, sw);
        pickerBox.querySelector('.mp-color').value = en.hex;
        if (isLocalMode) {
          await fetch(`/api/models/${encodeURIComponent(slug)}/material`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ materialId: mat.userData.id, customColor: en.hex, texFile: '' }),
          });
          showBanner(`${mat.userData.name}: ${en.name} (сохранено!)`, 1800);
        } else {
          showBanner(`Примерка: ${en.name}`, 1500);
        }
      });
      enamelsWrap.append(dot);
    }

    const colorInput = pickerBox.querySelector('.mp-color');
    colorInput.addEventListener('input', () => {
      sw.style.backgroundImage = '';
      applyLiveColorToMat(mat, colorInput.value, sw);
    });
    colorInput.addEventListener('change', async () => {
      if (!isLocalMode) return;
      await fetch(`/api/models/${encodeURIComponent(slug)}/material`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ materialId: mat.userData.id, customColor: colorInput.value, texFile: '' }),
      });
      showBanner(`Цвет сохранён для «${mat.userData.name}»`, 1800);
    });

    pickerBox.querySelector('.mp-rotate-tex')?.addEventListener('click', async () => {
      if (!mat.userData.loadedTex) {
        showBanner('Сначала выберите текстуру для этого материала', 1800);
        return;
      }
      mat.userData.texRotation = ((mat.userData.texRotation || 0) + 90) % 360;
      mat.userData.loadedTex.center.set(0.5, 0.5);
      mat.userData.loadedTex.rotation = (mat.userData.texRotation * Math.PI) / 180;
      mat.userData.loadedTex.needsUpdate = true;
      if (isLocalMode) {
        await fetch(`/api/models/${encodeURIComponent(slug)}/material`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ materialId: mat.userData.id, texRotation: mat.userData.texRotation }),
        });
      }
      showBanner(`Текстура повёрнута: ${mat.userData.texRotation}°`, 1500);
    });

    pickerBox.querySelector('.mp-clear-tex').addEventListener('click', async () => {
      sw.style.backgroundImage = '';
      applyLiveColorToMat(mat, colorInput.value, sw);
      if (isLocalMode) {
        await fetch(`/api/models/${encodeURIComponent(slug)}/material`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ materialId: mat.userData.id, customColor: colorInput.value, texFile: '' }),
        });
      }
      showBanner('Текстура убрана — оставлен чистый цвет', 1800);
    });

    const resBox = pickerBox.querySelector('.mp-results');
    async function runMatTexSearch() {
      if (!isLocalMode) {
        resBox.innerHTML = '';
        if (!cloudTextures.length) return;
        for (const t of cloudTextures) {
          const texUrl = !/^https?:|^\//.test(t.url) ? `${basePath}${t.url}` : t.url;
          const tile = document.createElement('button');
          tile.type = 'button';
          tile.className = 'mp-tex-tile';
          tile.title = t.file;
          tile.innerHTML = `<img src="${texUrl}" alt=""><span></span>`;
          tile.querySelector('span').textContent = t.stem || t.file;
          tile.addEventListener('click', () => {
            applyLiveTextureToMat(mat, texUrl, sw);
            showBanner(`Примерка: ${t.stem || t.file}`, 1600);
          });
          resBox.append(tile);
        }
        return;
      }

      const qInput = pickerBox.querySelector('.mp-q');
      resBox.innerHTML = '<div style="font-size:11px;color:var(--muted);padding:4px">Поиск в БАЗИСе…</div>';
      try {
        const r = await fetch(`/api/bazis-textures/search?q=${encodeURIComponent(qInput.value.trim())}&limit=18`);
        const d = await r.json();
        resBox.innerHTML = '';
        if (!d.items || !d.items.length) {
          resBox.innerHTML = '<div style="font-size:11px;color:var(--muted);padding:4px">Ничего не найдено</div>';
          return;
        }
        for (const it of d.items) {
          const tile = document.createElement('button');
          tile.type = 'button';
          tile.className = 'mp-tex-tile';
          tile.title = `${it.category} / ${it.stem}`;
          tile.innerHTML = `<img src="/api/bazis-textures/preview?rel=${encodeURIComponent(it.relPath)}" alt=""><span></span>`;
          tile.querySelector('span').textContent = it.stem;
          tile.addEventListener('click', async () => {
            const prevUrl = `/api/bazis-textures/preview?rel=${encodeURIComponent(it.relPath)}`;
            applyLiveTextureToMat(mat, prevUrl, sw);
            const resp = await fetch(`/api/models/${encodeURIComponent(slug)}/material`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ materialId: mat.userData.id, bazisRelPath: it.relPath }),
            });
            if (resp.ok) {
              showBanner(`Назначено: ${it.category} / ${it.stem} (сохранено!)`, 2200);
            }
          });
          resBox.append(tile);
        }
      } catch {
        resBox.innerHTML = '<div style="font-size:11px;color:#dc2626;padding:4px">Ошибка поиска</div>';
      }
    }

    if (isLocalMode) {
      const qInput = pickerBox.querySelector('.mp-q');
      pickerBox.querySelector('.mp-find').addEventListener('click', runMatTexSearch);
      qInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') runMatTexSearch(); });
    }

    pickBtn.addEventListener('click', () => {
      const opening = pickerBox.classList.toggle('hidden') === false;
      if (opening && !resBox.childElementCount) runMatTexSearch();
    });

    itemWrap.append(row, pickerBox);
    matContainer.append(itemWrap);
  }
}

// Поиск по дереву «Состав»
document.getElementById('tree-search').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  function filterRec(rec) {
    if (!rec.treeItemEl) return false;
    const selfMatch = !q || (rec.treeItemEl.dataset.searchText || '').includes(q);
    let childMatch = false;
    for (const ch of rec.children) {
      if (filterRec(ch)) childMatch = true;
    }
    const visible = selfMatch || childMatch;
    rec.treeItemEl.style.display = visible ? '' : 'none';
    if (q && childMatch && rec.treeBranchEl) {
      rec.treeBranchEl.classList.remove('collapsed');
      if (rec.treeExpBtn) rec.treeExpBtn.textContent = '▾';
    }
    return visible;
  }
  for (const r of rootTreeRecords) filterRec(r);
});

// ===== КНОПКИ «ВИД», «ФОН», «СПРАВКА», «ЛИНЕЙКА», «СОСТАВ», «РУКА / ЗУМ» =====
document.getElementById('btn-fit').addEventListener('click', () => { setCameraProjection('ortho'); setCameraView('iso'); });

// Режим перемещения одним пальцем (Рука) + плавный зум кнопками +/-
let panMode = false;
const btnPanMode = document.getElementById('btn-pan-mode');
function setPanMode(enabled) {
  panMode = Boolean(enabled);
  if (btnPanMode) btnPanMode.classList.toggle('active', panMode);
  document.body.classList.toggle('pan-mode', panMode);
  controls.mouseButtons.LEFT = panMode ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  controls.mouseButtons.RIGHT = panMode ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
  controls.touches.ONE = panMode ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
}
if (btnPanMode) {
  btnPanMode.addEventListener('click', (e) => {
    e.stopPropagation();
    setPanMode(!panMode);
    showBanner(
      panMode
        ? 'Режим перемещения: двигайте модель одним пальцем (вверх/вниз/влево/вправо)'
        : 'Режим вращения: крутите модель одним пальцем',
      2400
    );
  });
}

let zoomHoldDir = 0; // -1 приблизить, +1 отдалить, 0 стоп
function stepCameraZoom(factor) {
  camAnim = null;
  if (isOrthoCamera) {
    orthoCamera.zoom = Math.max(0.12, Math.min(80, orthoCamera.zoom / factor));
    orthoCamera.updateProjectionMatrix();
    controls.update();
    return;
  }
  const offset = camera.position.clone().sub(controls.target);
  const nextLen = Math.max(controls.minDistance, Math.min(controls.maxDistance, offset.length() * factor));
  offset.setLength(nextLen);
  camera.position.copy(controls.target).add(offset);
  controls.update();
}
function bindZoomButton(el, dir) {
  if (!el) return;
  el.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    stepCameraZoom(dir < 0 ? 0.84 : 1.19);
    zoomHoldDir = dir;
  });
  const stop = () => { zoomHoldDir = 0; };
  el.addEventListener('pointerup', stop);
  el.addEventListener('pointerleave', stop);
  el.addEventListener('pointercancel', stop);
}
bindZoomButton(document.getElementById('btn-zoom-in'), -1);
bindZoomButton(document.getElementById('btn-zoom-out'), 1);

btnViewPopDock.addEventListener('click', () => {
  const willOpen = viewPopoverEl.classList.contains('hidden');
  closeAllDockPopovers(willOpen ? viewPopoverEl : null);
  viewPopoverEl.classList.toggle('hidden', !willOpen);
  btnViewPopDock.classList.toggle('active', willOpen);
});
document.getElementById('btn-view-close').addEventListener('click', () => closeAllDockPopovers(null));

btnBgPopDock.addEventListener('click', () => {
  const willOpen = bgPopoverEl.classList.contains('hidden');
  closeAllDockPopovers(willOpen ? bgPopoverEl : null);
  bgPopoverEl.classList.toggle('hidden', !willOpen);
  btnBgPopDock.classList.toggle('active', willOpen);
});
document.getElementById('btn-bg-close').addEventListener('click', () => closeAllDockPopovers(null));

// Режимы внутри «Вид»
const btnEdges = document.getElementById('btn-edges');
const btnTechEdges = document.getElementById('btn-tech-edges');
const btnWireframe = document.getElementById('btn-wireframe');
const btnRoentgen = document.getElementById('btn-roentgen');
const btnTextures = document.getElementById('btn-textures');
const btnHoles = document.getElementById('btn-holes');

function updateEdgeStyle() {
  if (isTechEdges) {
    edgeMaterial.color.set(isDark ? 0xe2e8f0 : 0x0f172a);
    edgeMaterial.opacity = 0.88;
    hiddenEdgeMaterial.color.set(isDark ? 0x64748b : 0x94a3b8);
    hiddenEdgeMaterial.opacity = 0.22;
    hiddenEdgeMaterial.needsUpdate = true;
  } else if (isWireframe) {
    edgeMaterial.color.set(isDark ? 0x94a3b8 : 0x1f2937);
    edgeMaterial.opacity = 0.72;
  } else if (isRoentgen) {
    edgeMaterial.color.set(0x111827);
    edgeMaterial.opacity = isDark ? 0.56 : 0.44;
  } else {
    edgeMaterial.color.set(0x1f2937);
    edgeMaterial.opacity = isDark ? 0.46 : 0.28;
  }
  edgeMaterial.needsUpdate = true;
}

function refreshMaterialModes() {
  if (!currentMatMap) return;
  for (const mat of currentMatMap.values()) {
    const hasEdgeLines = (mat.userData.meshes || []).some((m) => Boolean(m.userData.edgesGeo));
    mat.wireframe = false;
    if (isWireframe) {
      if (hasEdgeLines) {
        mat.colorWrite = false;
        mat.depthWrite = false;
        mat.transparent = true;
        mat.opacity = 0;
      } else {
        mat.colorWrite = true;
        mat.depthWrite = false;
        mat.transparent = true;
        mat.opacity = 0.35;
      }
    } else if (isTechEdges) {
      mat.colorWrite = true;
      mat.transparent = true;
      mat.opacity = 0.86;
      mat.depthWrite = true;
      mat.map = null;
      mat.color.set(isDark ? '#1e293b' : '#f8fafc');
    } else if (isRoentgen) {
      mat.colorWrite = true;
      mat.transparent = true;
      mat.opacity = 0.34;
      mat.depthWrite = false;
    } else {
      mat.colorWrite = true;
      mat.transparent = mat.userData.origTransparent;
      mat.opacity = mat.userData.origOpacity;
      mat.depthWrite = true;
    }
    if (!isTechEdges) {
      if (mat.userData.loadedTex) {
        mat.map = showTextures ? mat.userData.loadedTex : null;
        mat.color.copy(showTextures ? new THREE.Color('#ffffff') : mat.userData.baseColorObj);
      } else {
        mat.color.copy(mat.userData.baseColorObj);
      }
    }
    mat.needsUpdate = true;
  }
  for (const m of allMeshes) {
    m.castShadow = !isWireframe && !isTechEdges;
  }
  const effectiveEdges = showEdges || isWireframe || isTechEdges;
  for (const l of edgeLines) l.visible = effectiveEdges;
  for (const hl of hiddenEdgeLines) hl.visible = isTechEdges;
  updateEdgeStyle();
  if (window.__updateClipBounds) window.__updateClipBounds();
}

btnEdges.addEventListener('click', () => {
  showEdges = !showEdges;
  btnEdges.classList.toggle('active', showEdges);
  refreshMaterialModes();
});
btnTechEdges?.addEventListener('click', () => {
  isTechEdges = !isTechEdges;
  if (isTechEdges) {
    isWireframe = false; isRoentgen = false;
    btnWireframe.classList.remove('active');
    btnRoentgen?.classList.remove('active');
  }
  btnTechEdges.classList.toggle('active', isTechEdges);
  refreshMaterialModes();
});
btnWireframe.addEventListener('click', () => {
  isWireframe = !isWireframe;
  if (isWireframe) { isTechEdges = false; btnTechEdges?.classList.remove('active'); }
  btnWireframe.classList.toggle('active', isWireframe);
  refreshMaterialModes();
});
btnRoentgen?.addEventListener('click', () => {
  isRoentgen = !isRoentgen;
  if (isRoentgen) { isTechEdges = false; btnTechEdges?.classList.remove('active'); }
  btnRoentgen.classList.toggle('active', isRoentgen);
  refreshMaterialModes();
});

// Быстрое скрытие в 1 клик: Фасады / Фурнитура / Стены
function isFacadeNode(rec) {
  if (!rec.meshes || !rec.meshes.length) return false;
  if (/фасад|двер|створк|фронт/i.test(rec.name || '')) return true;
  if (rec.animRecord && !/корпус|каркас|бок|дно|крыш|ящик.*дно|задн/i.test(rec.name || '')) return true;
  return false;
}
function isWallNode(rec) {
  if (!rec.meshes || !rec.meshes.length) return false;
  const nm = rec.name || '';
  if (/задн.*стен|стенк|столешн|бортик|фасад|полк|царг|боковин|дно|крыш|цокол/i.test(nm)) return false;
  if (/(?:^|[^а-яё])стен[аыуе](?![а-яё]*к)|сена|перегород|^пол$|пол\s|потолок|колонн/i.test(nm)) return true;
  if (Array.isArray(rec.dims) && rec.dims.length === 3) {
    const t = Math.min(...rec.dims.map(Number));
    if (t >= 60 && /^(фронтальн|вертикальн|горизонтальн|панель|стена|пол)/i.test(nm)) return true;
  }
  return false;
}
function applyQuickFilters() {
  for (const rec of allNodeRecords) {
    if (!rec.meshes || !rec.meshes.length) continue;
    const hide =
      (hideFacadesOn && isFacadeNode(rec)) ||
      (hideHardwareOn && rec.isHardware) ||
      (hideWallsOn && isWallNode(rec));
    for (const m of rec.meshes) m.visible = !hide;
    if (rec.treeCheckbox) rec.treeCheckbox.checked = !hide;
  }
  checkAnyHidden();
  if (window.__updateClipBounds) window.__updateClipBounds();
  if (bboxDimsVisible) rebuildBBoxDims();
}
function toggleHideFacades() {
  hideFacadesOn = !hideFacadesOn;
  document.getElementById('btn-hide-facades')?.classList.toggle('active', hideFacadesOn);
  applyQuickFilters();
  showBanner(hideFacadesOn ? 'Фасады скрыты — видно внутреннее наполнение' : 'Фасады показаны', 2000);
}
document.getElementById('btn-hide-facades')?.addEventListener('click', toggleHideFacades);
document.getElementById('btn-hide-hardware')?.addEventListener('click', () => {
  hideHardwareOn = !hideHardwareOn;
  document.getElementById('btn-hide-hardware')?.classList.toggle('active', hideHardwareOn);
  applyQuickFilters();
  showBanner(hideHardwareOn ? 'Фурнитура скрыта — чистый корпус' : 'Фурнитура показана', 1800);
});
document.getElementById('btn-hide-walls')?.addEventListener('click', () => {
  hideWallsOn = !hideWallsOn;
  document.getElementById('btn-hide-walls')?.classList.toggle('active', hideWallsOn);
  applyQuickFilters();
  showBanner(hideWallsOn ? 'Стены и пол скрыты' : 'Стены и пол показаны', 1800);
});

// Поповер «Сборка»
btnAssemblyDock?.addEventListener('click', () => {
  const willOpen = assemblyPopoverEl.classList.contains('hidden');
  closeAllDockPopovers(willOpen ? assemblyPopoverEl : null);
  assemblyPopoverEl.classList.toggle('hidden', !willOpen);
  btnAssemblyDock.classList.toggle('active', willOpen || Boolean(assemblyCtrl && assemblyCtrl.isActive()));
});
document.getElementById('btn-assembly-close')?.addEventListener('click', () => closeAllDockPopovers(null));
btnTextures.addEventListener('click', () => {
  showTextures = !showTextures;
  btnTextures.classList.toggle('active', showTextures);
  refreshMaterialModes();
});

// Камера (Перспектива ↔ Аксонометрия + FOV)
document.getElementById('btn-cam-persp')?.addEventListener('click', () => setCameraProjection('persp'));
document.getElementById('btn-cam-ortho')?.addEventListener('click', () => setCameraProjection('ortho'));
const slFov = document.getElementById('sl-fov');
const valFov = document.getElementById('val-fov');
slFov?.addEventListener('input', () => {
  const deg = Number(slFov.value);
  if (valFov) valFov.textContent = `${deg}°`;
  perspCamera.fov = deg;
  perspCamera.updateProjectionMatrix();
});

// Цветовая температура света (3000K..6800K)
const slTemp = document.getElementById('sl-temp');
const valTemp = document.getElementById('val-temp');
slTemp?.addEventListener('input', () => {
  const k = Number(slTemp.value);
  if (valTemp) valTemp.textContent = `${k}K`;
  applyColorTemperature(k);
});

function setHolesVisible(val) {
  showHoles = val;
  btnHoles.classList.toggle('active', showHoles);
  const cb = document.getElementById('mat-holes-cb');
  if (cb) cb.checked = showHoles;
  for (const hm of holeMeshes) hm.visible = showHoles;
}
btnHoles.addEventListener('click', () => setHolesVisible(!showHoles));

// Свет и яркость
document.querySelectorAll('[data-light]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-light]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    applyLightPreset(btn.dataset.light);
  });
});
const slBrightness = document.getElementById('sl-brightness');
const valBrightness = document.getElementById('val-brightness');
slBrightness.addEventListener('input', () => {
  const pct = Number(slBrightness.value);
  valBrightness.textContent = `${pct}%`;
  renderer.toneMappingExposure = pct / 100;
});

// 4 цвета фона
document.querySelectorAll('[data-bg]').forEach((dot) => {
  dot.addEventListener('click', () => {
    const preset = BG_PRESETS[dot.dataset.bg];
    if (!preset) return;
    document.querySelectorAll('[data-bg]').forEach((d) => d.classList.remove('active'));
    dot.classList.add('active');
    isDark = preset.dark;
    if (isDark) {
      const tex = rebuildDarkBgTexture();
      scene.background = tex || preset.color;
    } else {
      scene.background = preset.color;
    }
    document.body.classList.toggle('dark-theme', isDark);
    updateEdgeStyle();
    refreshCadDimTheme();
    if (viewCubeUpdateTheme) viewCubeUpdateTheme(isDark);
  });
});

// Прокачанная анимация (поповер с ползунком %, скоростью и отдельными фасадами/ящиками)
const btnAnim = document.getElementById('btn-anim');
const slAnimAll = document.getElementById('sl-anim-all');
const valAnimAll = document.getElementById('val-anim-all');
const animItemsList = document.getElementById('anim-items-list');

function syncAnimControlsUI() {
  const avg = animatedItems.length
    ? Math.round((animatedItems.reduce((s, x) => s + x.target, 0) / animatedItems.length) * 100)
    : 0;
  allOpen = avg > 50;
  btnAnim.classList.toggle('active', avg > 0 || !animPopoverEl.classList.contains('hidden'));
  btnAnim.textContent = allOpen ? 'Закрыть' : 'Открыть';
  if (slAnimAll) slAnimAll.value = String(avg);
  if (valAnimAll) valAnimAll.textContent = `${avg}%`;
}

function populateAnimPopover() {
  if (!animItemsList) return;
  animItemsList.innerHTML = '';
  animatedItems.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'anim-item-row';
    const kindIcon = item.type === 2 ? '🗄' : '🚪';
    row.innerHTML = `<span>${kindIcon} </span><input type="range" min="0" max="100" value="${Math.round(item.target * 100)}" />`;
    row.querySelector('span').append(document.createTextNode(`${item.label || `Элемент ${idx + 1}`}`));
    const rng = row.querySelector('input');
    item._sliderEl = rng;
    rng.addEventListener('input', () => {
      item.target = Number(rng.value) / 100;
      syncAnimControlsUI();
    });
    animItemsList.append(row);
  });
}

btnAnim.addEventListener('click', () => {
  const willOpen = animPopoverEl.classList.contains('hidden');
  closeAllDockPopovers(willOpen ? animPopoverEl : null);
  animPopoverEl.classList.toggle('hidden', !willOpen);
  syncAnimControlsUI();
});
document.getElementById('btn-anim-close')?.addEventListener('click', () => {
  closeAllDockPopovers(null);
  syncAnimControlsUI();
});
document.getElementById('btn-anim-open-all')?.addEventListener('click', () => {
  for (const it of animatedItems) { it.target = 1; if (it._sliderEl) it._sliderEl.value = '100'; }
  syncAnimControlsUI();
});
document.getElementById('btn-anim-close-all')?.addEventListener('click', () => {
  for (const it of animatedItems) { it.target = 0; if (it._sliderEl) it._sliderEl.value = '0'; }
  syncAnimControlsUI();
});
slAnimAll?.addEventListener('input', () => {
  const v = Number(slAnimAll.value) / 100;
  for (const it of animatedItems) { it.target = v; if (it._sliderEl) it._sliderEl.value = slAnimAll.value; }
  if (valAnimAll) valAnimAll.textContent = `${slAnimAll.value}%`;
  allOpen = v > 0.5;
  btnAnim.textContent = allOpen ? 'Закрыть' : 'Открыть';
});
document.querySelectorAll('[data-anim-speed]').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('[data-anim-speed]').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    animSpeed = Number(b.dataset.animSpeed) || 1;
  });
});

// Линейка
const btnRuler = document.getElementById('btn-ruler');
btnRuler.addEventListener('click', () => {
  rulerActive = !rulerActive;
  btnRuler.classList.toggle('active', rulerActive);
  rulerHud.classList.toggle('hidden', !rulerActive);
  clearTouchPreview();
  if (betweenFirstRec) clearSelectionHighlight();
  if (rulerActive) {
    camAnim = null;
    statusBanner.classList.add('hidden');
    closeAllDockPopovers(null);
    setRulerTool(rulerTool);
  } else {
    snapMarkerEl.style.display = 'none';
    rulerStartPt = null;
    betweenFirstRec = null;
    previewLine.visible = false;
    previewStartDot.visible = false;
    liveLabelEl.style.display = 'none';
  }
});

// Скриншот (чистый PNG + в локальном режиме — сохранить как превью в админку)
function downloadCleanPng() {
  renderer.render(scene, camera);
  const a = document.createElement('a');
  a.download = `${slug}.png`;
  a.href = renderer.domElement.toDataURL('image/png');
  a.click();
  showBanner('Чистый PNG-скриншот сохранён', 1800);
}

btnShotDock.addEventListener('click', () => {
  if (viewerMode === 'local' && shotPopoverEl) {
    const willOpen = shotPopoverEl.classList.contains('hidden');
    closeAllDockPopovers(willOpen ? shotPopoverEl : null);
    shotPopoverEl.classList.toggle('hidden', !willOpen);
    btnShotDock.classList.toggle('active', willOpen);
  } else {
    downloadCleanPng();
  }
});
document.getElementById('btn-shot-close')?.addEventListener('click', () => closeAllDockPopovers(null));
document.getElementById('btn-shot-png')?.addEventListener('click', () => {
  closeAllDockPopovers(null);
  downloadCleanPng();
});
const btnShotThumb = document.getElementById('btn-shot-thumb');
if (btnShotThumb && viewerMode === 'local') {
  btnShotThumb.style.display = 'inline-flex';
  btnShotThumb.addEventListener('click', async () => {
    closeAllDockPopovers(null);
    renderer.render(scene, camera);
    renderer.domElement.toBlob(async (blob) => {
      if (!blob) return;
      try {
        const res = await fetch(`/api/models/${encodeURIComponent(slug)}/thumb`, {
          method: 'POST',
          headers: { 'Content-Type': 'image/png' },
          body: blob,
        });
        if (res.ok) showBanner('Мини-превью модели обновлено в админке!', 2200);
      } catch {}
    }, 'image/png');
  });
}

// Панель «Состав»
const sidePanel = document.getElementById('side-panel');
const btnPanel = document.getElementById('btn-panel');
const viewCubeWrap = document.getElementById('viewcube-wrap');
btnPanel.addEventListener('click', () => {
  const isClosed = sidePanel.classList.toggle('hidden');
  btnPanel.classList.toggle('active', !isClosed);
  if (!isClosed && commentsCtrl) commentsCtrl.closePanel();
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
    const mode = tab.dataset.tab;
    document.getElementById('panel-objects').style.display = mode === 'objects' ? '' : 'none';
    document.getElementById('panel-objects-tools').style.display = mode === 'objects' ? '' : 'none';
    document.getElementById('panel-materials').style.display = mode === 'materials' ? '' : 'none';
    const estEl = document.getElementById('panel-estimate');
    if (estEl) estEl.style.display = mode === 'estimate' ? '' : 'none';
  });
});

// Справка ?
const helpModalBg = document.getElementById('help-modal-bg');
document.getElementById('btn-help').addEventListener('click', () => helpModalBg.classList.remove('hidden'));
document.getElementById('btn-help-close').addEventListener('click', () => helpModalBg.classList.add('hidden'));
helpModalBg.addEventListener('click', (e) => {
  if (e.target === helpModalBg) helpModalBg.classList.add('hidden');
});

window.addEventListener('resize', () => {
  const aspect = window.innerWidth / window.innerHeight;
  perspCamera.aspect = aspect;
  perspCamera.updateProjectionMatrix();
  if (isOrthoCamera) {
    const halfH = (orthoCamera.top - orthoCamera.bottom) / 2;
    orthoCamera.left = -halfH * aspect;
    orthoCamera.right = halfH * aspect;
    orthoCamera.updateProjectionMatrix();
  }
  renderer.setSize(window.innerWidth, window.innerHeight);
  if (isDark) {
    const tex = rebuildDarkBgTexture();
    if (tex) scene.background = tex;
  }
});

// ===== ИНИЦИАЛИЗАЦИЯ СЦЕНЫ =====
async function init() {
  try {
    const cfgUrl = viewerMode === 'static' ? `${basePath}public-config.json?v=${Date.now()}` : '/api/public-config';
    const sceneUrl = viewerMode === 'static' ? `${basePath}models/${encodeURIComponent(slug)}/scene.json?v=${Date.now()}` : `/api/models/${encodeURIComponent(slug)}/scene`;
    const catalogUrl = viewerMode === 'static' ? `${basePath}js/decor-catalog.json?v=1` : '/js/decor-catalog.json';
    const [cfgRes, sceneRes, catRes] = await Promise.all([
      fetch(cfgUrl),
      fetch(sceneUrl),
      fetch(catalogUrl).catch(() => null),
    ]);
    if (!sceneRes.ok) throw new Error('Не удалось загрузить 3D-модель');

    const config = await cfgRes.json();
    window.__viewerConfig = config;
    const decorCatalog = catRes && catRes.ok ? await catRes.json().catch(() => null) : null;
    window.__decorCatalog = decorCatalog;
    const sceneData = await sceneRes.json();
    currentSceneMeta = sceneData.meta;

    const brand = config.brand || {};
    if (brand.accentColor) document.documentElement.style.setProperty('--accent', brand.accentColor);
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
    currentMatMap = createMaterialLibrary(sceneData.materials || [], config, decorCatalog);
    const rootRecs = buildSceneTree(
      sceneData.nodes || [],
      currentMatMap,
      sceneData.furnMeshes || {},
      sceneData.furnHoles || {}
    );
    centerModelAndShadow();
    if (window.__updateClipBounds) window.__updateClipBounds();
    setCameraProjection('ortho');
    setCameraView('iso', true);
    populateSidePanel(rootRecs, currentMatMap);
    renderEstimatePanel(document.getElementById('panel-estimate'), sceneData, { showBanner });

    // Клиентский режим (?mode=client) + смена цветов корпуса, фасадов и столешницы
    clientShowroomCtrl = createClientShowroomController({
      allNodeRecords,
      isFacadeNode,
      isWallNode,
      renderer,
      textureLoader,
      decorCatalog,
      basePath,
      viewerMode,
      refreshMaterialModes,
      getShowTextures: () => showTextures,
      showBanner,
      onPanelToggle: (open) => {
        if (open) {
          if (commentsCtrl) commentsCtrl.closePanel();
          sidePanel.classList.add('hidden');
          btnPanel.classList.remove('active');
        }
        if (viewCubeWrap) viewCubeWrap.classList.toggle('shifted', open || !sidePanel.classList.contains('hidden'));
      },
    });

    if (animatedItems.length > 0) {
      btnAnim.style.display = 'inline-flex';
      populateAnimPopover();
    }
    if (holeMeshes.length > 0) btnHoles.style.display = 'inline-flex';

    // Инициализируем Сборку (Взрыв-схема + Бирки 3D) и QR-сканер
    assemblyCtrl = createAssemblyController({
      allNodeRecords,
      computeRecordWorldBox,
      isObjectVisibleWorld,
      projectToScreen,
      getModelCenter: () => modelCenter,
      getModelSize: () => modelSize,
      getSelectedRecord: () => selectedRecord,
      selectRecord,
      focusCameraOnRecord,
      showBanner,
      onExplodeChange: () => {
        if (btnAssemblyDock && assemblyPopoverEl) {
          btnAssemblyDock.classList.toggle('active', !assemblyPopoverEl.classList.contains('hidden') || assemblyCtrl.isActive());
        }
        if (window.__updateClipBounds) window.__updateClipBounds();
      },
    });

    qrScannerCtrl = createQrScannerController({
      allNodeRecords,
      selectRecord,
      focusCameraOnRecord,
      showBanner,
    });
    document.getElementById('btn-qr-scan')?.addEventListener('click', () => {
      closeAllDockPopovers(null);
      qrScannerCtrl.open();
    });
    document.getElementById('tree-qr-btn')?.addEventListener('click', () => qrScannerCtrl.open());

    // Инициализируем комментарии 💬 на 3D-модели
    commentsCtrl = createCommentsController({
      slug,
      viewerMode,
      basePath,
      projectToScreen,
      focusCameraOnPoint: (pt) => {
        const curDir = camera.position.clone().sub(controls.target);
        if (curDir.lengthSq() < 1e-4) curDir.set(0.62, 0.36, 0.85);
        animateCameraToTarget(pt, curDir, Math.min(950, Math.max(420, curDir.length() * 0.65)), false);
      },
      showBanner,
      onPanelToggle: (open) => {
        if (open) {
          sidePanel.classList.add('hidden');
          btnPanel.classList.remove('active');
          if (clientShowroomCtrl) clientShowroomCtrl.closeColorsPanel();
        }
        if (viewCubeWrap) viewCubeWrap.classList.toggle('shifted', open || !sidePanel.classList.contains('hidden') || Boolean(clientShowroomCtrl && clientShowroomCtrl.isColorsOpen()));
      },
    });
    await commentsCtrl.load();

    // Подключаем кнопки «📄 Чертежи» (с загрузкой и удалением файлов для админа и автора проекта!) и «🏭 Цех»
    initWorkshopExtrasController({
      slug,
      viewerMode,
      basePath,
      config,
      sceneMeta: sceneData.meta || {},
      showBanner,
      isClientMode: Boolean(clientShowroomCtrl && clientShowroomCtrl.isClientMode),
    });

    // Прямая ссылка на конкретную деталь (?part=<id> или ?pos=00.01 с QR-кода бирки!)
    const qsParams = new URLSearchParams(location.search);
    const urlPartId = qsParams.get('part');
    const urlPos = qsParams.get('pos');
    if (urlPartId) {
      const foundRec = allNodeRecords.find((r) => String(r.id) === urlPartId);
      if (foundRec) {
        selectRecord(foundRec);
        focusCameraOnRecord(foundRec);
      }
    } else if (urlPos) {
      const normPos = (v) => String(v || '').trim().replace(/^0+(\d)/, '$1').toLowerCase();
      const targetNorm = normPos(urlPos);
      const foundRec =
        allNodeRecords.find((r) => r.pos && String(r.pos).trim().toLowerCase() === urlPos.trim().toLowerCase()) ||
        allNodeRecords.find((r) => r.pos && normPos(r.pos) === targetNorm);
      if (foundRec) {
        selectRecord(foundRec);
        focusCameraOnRecord(foundRec);
        showBanner(`Деталь по QR-бирке: #${foundRec.pos} — ${foundRec.name}`, 3500);
      }
    }

    showBanner(
      clientShowroomCtrl && clientShowroomCtrl.isClientMode
        ? 'Нажмите «🎨 Цвета» чтобы примерить цвета корпуса и фасадов • Клик по дверце — открыть'
        : navigator.maxTouchPoints ? 'Два пальца — масштаб и сдвиг · куб — выбор вида' : 'Клик по детали — свойства и Присадка -R • ПКМ — быстрое меню',
      4200
    );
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
  if (zoomHoldDir !== 0) {
    stepCameraZoom(Math.pow(zoomHoldDir < 0 ? 0.42 : 2.38, dt));
  }
  updateAnimations(dt);
  controls.update();
  if (cadDimLabels.length > 0) updateCadDimLabels();
  if (commentsCtrl) commentsCtrl.updatePinPositions();
  if (assemblyCtrl) assemblyCtrl.updateBadgePositions();
  renderer.render(scene, camera);
  if (viewCubeRender) viewCubeRender();
  if (rulerActive && rulerStartPt) {
    updateRulerLabelsPositions();
  }
}

init();
animate();

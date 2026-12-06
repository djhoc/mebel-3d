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
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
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

function buildExtrudeGeometry(loops, thickness) {
  if (!loops || loops.length === 0) return null;

  // Сортируем петли по убыванию абсолютной площади
  const items = loops
    .filter((l) => l.length >= 3)
    .map((pts) => ({ pts, area: Math.abs(polygonSignedArea(pts)), holes: [] }))
    .filter((it) => it.area > 1e-2)
    .sort((a, b) => b.area - a.area);

  if (items.length === 0) return null;

  const shapesData = [];
  for (const item of items) {
    // Проверяем, не лежит ли эта петля внутри уже найденной большей петли (отверстие/вырез)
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
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 12,
  });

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

function buildSweepGeometry(profilePts, pathPts) {
  if (!profilePts || profilePts.length < 3 || !pathPts || pathPts.length < 2) return null;
  // Упрощённая протяжка 2D-профиля вдоль 2D-траектории в плоскости XY (с высотой профиля)
  const shape = new THREE.Shape();
  profilePts.forEach(([x, y], i) => (i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
  shape.closePath();

  const curvePath = new THREE.CurvePath();
  for (let i = 0; i < pathPts.length - 1; i++) {
    const [x1, y1] = pathPts[i];
    const [x2, y2] = pathPts[i + 1];
    curvePath.add(new THREE.LineCurve3(new THREE.Vector3(x1, y1, 0), new THREE.Vector3(x2, y2, 0)));
  }

  const geo = new THREE.ExtrudeGeometry(shape, {
    steps: Math.max(8, pathPts.length * 4),
    bevelEnabled: false,
    extrudePath: curvePath,
  });
  geo.computeVertexNormals();
  return geo;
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

function buildSceneTree(nodes, matMap) {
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
        const geo = buildExtrudeGeometry(node.geom.loops, node.geom.thickness);
        if (geo) {
          const mat = matMap.get(node.geom.material) || matMap.values().next().value;
          const mesh = new THREE.Mesh(geo, mat);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.userData.animRecord = animRecord;
          contentParent.add(mesh);
          allMeshes.push(mesh);
          if (mat.userData?.meshes) mat.userData.meshes.push(mesh);

          const edgesGeo = new THREE.EdgesGeometry(geo, 28);
          const line = new THREE.LineSegments(edgesGeo, edgeMaterial);
          mesh.add(line);
          edgeLines.push(line);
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

function setCameraView(mode) {
  const maxDim = Math.max(modelSize.x, modelSize.y, modelSize.z, 500);
  const fovRad = (camera.fov * Math.PI) / 180;
  const dist = (maxDim / (2 * Math.tan(fovRad / 2))) * 1.38;

  controls.target.copy(modelCenter);
  if (mode === 'front') {
    camera.position.set(modelCenter.x, modelCenter.y, modelCenter.z + dist);
  } else if (mode === 'top') {
    camera.position.set(modelCenter.x, modelCenter.y + dist * 1.25, modelCenter.z + 10);
  } else {
    // iso
    camera.position.set(
      modelCenter.x + dist * 0.62,
      modelCenter.y + dist * 0.36,
      modelCenter.z + dist * 0.85
    );
  }
  controls.update();
}

// ===== 3D-ЛИНЕЙКА =====
let rulerActive = false;
let rulerPts = [];
const rulerGroup = new THREE.Group();
scene.add(rulerGroup);

function clearRuler() {
  rulerPts = [];
  while (rulerGroup.children.length) {
    const ch = rulerGroup.children.pop();
    ch.geometry?.dispose();
    ch.material?.dispose();
  }
}

function addRulerPoint(pt) {
  const dot = new THREE.Mesh(
    new THREE.SphereGeometry(Math.max(modelSize.length() * 0.0045, 8), 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xef4444 })
  );
  dot.position.copy(pt);
  rulerGroup.add(dot);
  rulerPts.push(pt.clone());

  if (rulerPts.length === 2) {
    const [a, b] = rulerPts;
    const lineGeo = new THREE.BufferGeometry().setFromPoints([a, b]);
    const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xef4444 }));
    rulerGroup.add(line);

    const distMm = Math.round(a.distanceTo(b));
    const dx = Math.round(Math.abs(b.x - a.x));
    const dy = Math.round(Math.abs(b.y - a.y));
    const dz = Math.round(Math.abs(b.z - a.z));
    showBanner(`Расстояние: ${distMm} мм  (ΔX: ${dx}, ΔY: ${dy}, ΔZ: ${dz})`, 8000);
  } else {
    showBanner('Выберите вторую точку на модели…', 0);
  }
}

// ===== КЛИКИ ПО МОДЕЛИ (АНИМАЦИЯ + ЛИНЕЙКА) =====
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let downPos = null;

renderer.domElement.addEventListener('pointerdown', (e) => {
  downPos = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downPos) return;
  const moved = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
  downPos = null;
  if (moved > 6) return; // это было вращение, не клик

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
  const hits = raycaster.intersectObjects(visibleMeshes, false);
  if (hits.length === 0) return;

  if (rulerActive) {
    if (rulerPts.length >= 2) clearRuler();
    addRulerPoint(hits[0].point);
    return;
  }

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
  for (const item of animatedItems) {
    if (Math.abs(item.progress - item.target) < 0.001) continue;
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
  clearRuler();
  if (rulerActive) {
    showBanner('Режим линейки: кликните по двум точкам на модели', 0);
  } else {
    statusBanner.classList.add('hidden');
  }
});

document.getElementById('btn-theme').addEventListener('click', () => {
  isDark = !isDark;
  scene.background = isDark ? DARK_BG : LIGHT_BG;
  document.body.classList.toggle('dark-theme', isDark);
  edgeMaterial.color.set(isDark ? 0xffffff : 0x1f2937);
  edgeMaterial.opacity = isDark ? 0.16 : 0.22;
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
btnPanel.addEventListener('click', () => {
  const open = sidePanel.classList.toggle('hidden');
  btnPanel.classList.toggle('active', !open);
});
document.getElementById('btn-close-panel').addEventListener('click', () => {
  sidePanel.classList.add('hidden');
  btnPanel.classList.remove('active');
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
    const topGroups = buildSceneTree(sceneData.nodes || [], currentMatMap);
    centerModelAndShadow();
    setCameraView('iso');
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
  updateAnimations(dt);
  controls.update();
  renderer.render(scene, camera);
}

init();
animate();

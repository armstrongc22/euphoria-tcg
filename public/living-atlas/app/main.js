// Living Atlas browser test. Same world conventions as apps/site/src/map (coords.ts, flight-math.ts):
// WORLD_WIDTH = 10 units across the map, depth from the image aspect, x = (u - 0.5) * W, z = (v - 0.5) * D, y up.
// The GLBs are in km with true elevation; the node Y scale carries the vertical exaggeration.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { makeWater } from "./water.js";
import { prepareFaces, patchFacade, uNight } from "./facade.js";
import { lightAt, phaseOf, makeStars } from "./daylight.js";
import { makeRoads } from "./roads.js";
import { makeParty } from "./party.js";

const T0 = performance.now();
const ms = () => `${Math.round(performance.now() - T0)} ms`;
const $ = (id) => document.getElementById(id);
const stats = { timings: {}, loads: [] };
window.__atlasStats = stats;

const ASSETS = "../assets/";
if (/[?&]stats/.test(location.search)) $("hud").hidden = false;   // the stats panel, for checks only
const manifest = await (await fetch(ASSETS + "manifest.json")).json();
stats.timings.manifest = performance.now() - T0; $("t-manifest").textContent = ms();

const WORLD_WIDTH = 10;
const W = WORLD_WIDTH, D = (manifest.map.height_px / manifest.map.width_px) * WORLD_WIDTH;
const S = manifest.site_units_per_km;                    // km -> site units
const VEX = manifest.vertical_exaggeration;
const toWorld = (px, py) => ({ x: (px / manifest.map.width_px - 0.5) * W, z: (py / manifest.map.height_px - 0.5) * D });

// On the website the atlas runs in a frame of the /atlas page; `toPage` tells that page what happened (same origin only).
const toPage = (msg) => { try { if (parent !== window) parent.postMessage({ atlas: msg }, location.origin); } catch {} };
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", reversedDepthBuffer: true });   // reversed depth: the near plane can follow the camera in to street level
} catch (e) {                                              // no WebGL 2 (an old device, or graphics turned off in the browser)
  $("status").textContent = "This device can't draw the 3D atlas.";
  toPage("unsupported");
  throw e;
}
// a phone or tablet (the mobile round, 2026-12-04): touch controls, a lighter pixel ratio (fill rate is a phone's limit)
const COARSE = matchMedia("(hover: none) and (pointer: coarse)").matches;
// The memory safety net (the iPhone round, 2026-12-04): Safari reloads a tab it had to close for memory. A visit that
// ended without "pagehide" is taken for such a close, and the reload runs lighter (LITE: a lower resolution, a smaller
// shadow map, the cities' near models dropped at once when left).
let LITE = false;
try {
  LITE = sessionStorage.getItem("atlas-open") === "1" || sessionStorage.getItem("atlas-lite") === "1";
  if (LITE) sessionStorage.setItem("atlas-lite", "1");    // the rest of the visit stays light
  sessionStorage.setItem("atlas-open", "1");
  addEventListener("pagehide", () => { try { sessionStorage.removeItem("atlas-open"); } catch {} });
} catch {}
// The GPU can also let the map's context go without closing the tab: then offer a lighter restart.
renderer.domElement.addEventListener("webglcontextlost", (e) => {
  e.preventDefault();
  try { sessionStorage.setItem("atlas-lite", "1"); } catch {}
  if (document.getElementById("lost")) return;
  const d = document.createElement("div");
  d.id = "lost"; d.setAttribute("role", "alert");
  d.innerHTML = "<p>The map ran out of graphics memory on this device.</p><button type=\"button\">Reload a lighter map</button>";
  d.querySelector("button").onclick = () => location.reload();
  document.body.append(d);
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, LITE ? 1 : COARSE ? 1.5 : 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;   // the sun's shadow (polish pass; see updateSun)
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const sky = new THREE.Color(0x9fb3c6);
scene.background = sky;
scene.fog = new THREE.Fog(sky, 8, 40);
// A tall screen (a phone held upright) sees little across through a 50 degree lens: it widens the lens (up to 1.5 x the
// tangent) and the views step back (acrossFit) until it sees about 80 % as much across as a 16:10 screen does.
const fovFor = (a) => (a >= 1.2 ? 50 : 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(25)) * Math.min(1.2 / a, 1.5))));
const camera = new THREE.PerspectiveCamera(fovFor(innerWidth / innerHeight), innerWidth / innerHeight, 0.002, 200);
const WIDE_HALF = Math.tan(THREE.MathUtils.degToRad(25)) * 1.6;
const acrossFit = () => Math.max(1, 0.8 * WIDE_HALF / (Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect));
camera.position.set(0, D * 0.72, D * 0.62);              // flight-math initialPose
if (acrossFit() > 1) {                                     // a tall screen: from higher up, far enough back to show the map's width
  const halfX = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect;
  camera.position.set(0, 0.9, 0.44).normalize().multiplyScalar(Math.min(1.08 * (W / 2) / halfX, D * 1.45));
}
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI / 2 - 0.05; controls.minDistance = 0.0015; controls.maxDistance = D * 1.5;   // in to about 170 m (polish pass; was 2.2 km)
const hemi = new THREE.HemisphereLight(0xdfe8f2, 0x3a3226, 1.1);
scene.add(hemi);
// The sun (by night, the moon): its direction, colour and strength follow the visitor's clock (daylight.js, applyDaylight).
// These are the approved afternoon values, from the west-north-west like the review renders.
const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
sun.position.set(-6, 5, -2.5);
scene.add(sun);
// The sun's shadow (polish pass, 2026-12-03): the cities cast it, the ground, the terrain and the water receive it. Its box
// follows the camera's target and scales with the view, so a street shows crisp shadows (about 0.8 m a texel) and a
// distant view costs little (the terrain itself does not cast).
const SUN_DIR = sun.position.clone().normalize();
const SHADOW_PX = LITE ? 1024 : 2048;
sun.castShadow = true; sun.shadow.mapSize.set(SHADOW_PX, SHADOW_PX); sun.shadow.bias = 0;
scene.add(sun.target);
// The map is redrawn only when the view moves, a city arrives, or every half second (the lifts).
renderer.shadowMap.autoUpdate = false;
let shadowDirty = true, shadowT = 0;
const shadowAt = new THREE.Vector4(1e9, 0, 0, 0);
function updateSun(d, now) {
  const half = THREE.MathUtils.clamp(d * 1.3, 0.003, 0.4), sc = sun.shadow.camera, tg = controls.target;
  const moved = Math.hypot(tg.x - shadowAt.x, tg.y - shadowAt.y, tg.z - shadowAt.z) > half / 1024 || Math.abs(half - shadowAt.w) > half * 0.01;
  if (moved || shadowDirty || now - shadowT > 500) {
    renderer.shadowMap.needsUpdate = true; shadowDirty = false; shadowT = now; shadowAt.set(tg.x, tg.y, tg.z, half);
  }
  sun.target.position.copy(controls.target);
  sun.position.copy(controls.target).addScaledVector(SUN_DIR, 1.0);
  if (Math.abs(sc.right - half) > half * 0.04) {
    sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.near = 0.3; sc.far = 1.7; sc.updateProjectionMatrix();
    sun.shadow.normalBias = 2 * half / SHADOW_PX * 1.5;
  }
}

// Draco (the iPhone round): a decoder worker's WebAssembly memory grows to the largest model it has decoded and never
// shrinks, so a phone gets one worker, and the decoder is replaced (its workers ended) once loading has been idle 4 s.
const loader = new GLTFLoader();
let draco = null, loadsInFlight = 0, dracoIdle = 0;
const freshDraco = () => {
  draco?.dispose();
  draco = new DRACOLoader().setDecoderPath("./vendor/three/examples/jsm/libs/draco/gltf/").setWorkerLimit(COARSE ? 1 : 2);
  loader.setDRACOLoader(draco);
};
freshDraco();
const load = (file) => new Promise((res, rej) => {
  const t = performance.now();
  loadsInFlight++; clearTimeout(dracoIdle);
  const recycle = () => { if (!loadsInFlight) { freshDraco(); stats.dracoRecycled = (stats.dracoRecycled || 0) + 1; } };
  const big = (manifest.files[file]?.bytes || 0) > 2e6;    // on a phone a large model's decoder memory goes at once
  const done = () => { if (--loadsInFlight === 0) { if (COARSE && big) recycle(); else dracoIdle = setTimeout(recycle, 4000); } };
  loader.load(ASSETS + file, (g) => { done(); g.scene.traverse((o) => { if (o.isMesh) o.receiveShadow = true; }); stats.loads.push({ file, ms: Math.round(performance.now() - t), bytes: manifest.files[file]?.bytes }); res(g); }, undefined, (e) => { done(); rej(e); });
});

// Relief (owner, 2026-11-30: "True scale up close"). Everything is authored with heights x VEX; the world group's
// vertical scale eases that stretch away as the camera closes on its target: x VEX from afar, true scale up close.
// Things that must keep their shape (pins, the orb, the uniformly scaled cities) are counter-scaled ("upright").
const RELIEF_NEAR = 0.15, RELIEF_FAR = 1.5;                 // camera-to-target distance (site units): true .. x VEX
const reliefAt = (d) => {
  const t = THREE.MathUtils.clamp(Math.log(d / RELIEF_NEAR) / Math.log(RELIEF_FAR / RELIEF_NEAR), 0, 1);
  return (1 + (VEX - 1) * t * t * (3 - 2 * t)) / VEX;     // the world's y scale
};
const world = new THREE.Group();
scene.add(world);
const uprights = [];                                       // [object, its own y scale]
const upright = (o, sy = o.scale.y) => { uprights.push([o, sy]); return o; };
const tmpV = new THREE.Vector3();

// atlas root: km -> site units
const atlas = new THREE.Group();
atlas.scale.setScalar(S);
world.add(atlas);

// ---------------------------------------------------------------- terrain: overview first, detail regions on demand
const overview = await load("terrain_overview.glb");
const overviewByRegion = new Map();
let terrainMaterial = null;
overview.scene.traverse((o) => {
  if (o.isMesh && o.userData.region) { overviewByRegion.set(o.userData.region, o); terrainMaterial ??= o.material; }
  if (o.isMesh && o.material?.transparent) { o.material.depthWrite = false; o.renderOrder = 2; }
});
atlas.add(overview.scene);
stats.timings.overview = performance.now() - T0; $("t-overview").textContent = ms();
$("status").style.display = "none";

const regions = manifest.regions.map((r) => {
  const [x0, y0, x1, y1] = r.bounds_px;
  const c = toWorld((x0 + x1) / 2, (y0 + y1) / 2);
  return { ...r, cx: c.x, cz: c.z, state: "none", scene: null };
});
let loading = 0;
function updateRegions() {
  const p = controls.target;
  const height = camera.position.y;
  for (const r of regions) {
    const d = Math.hypot(r.cx - p.x, r.cz - p.z);
    const want = height < 2.4 && d < 1.9;
    if (want && r.state === "none" && loading < 2) {
      r.state = "loading"; loading++;
      load(r.file).then((g) => {
        loading--; r.scene = g.scene; r.state = "ready";
        g.scene.traverse((o) => { if (o.isMesh) { o.material.dispose(); o.material = terrainMaterial; } });   // detail files ship no textures
        atlas.add(g.scene); warmGrids(g.scene);
        const ov = overviewByRegion.get(r.region); if (ov) ov.visible = false;
      }).catch(() => { loading--; r.state = "none"; });
    } else if (!want && r.state === "ready" && (d > 2.6 || height > 3.2)) {
      atlas.remove(r.scene);
      r.scene.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); unqueueGrid(o.geometry); } });   // materials/textures are shared with the overview
      r.scene = null; r.state = "none";
      const ov = overviewByRegion.get(r.region); if (ov) ov.visible = true;
    }
  }
  $("s-regions").textContent = regions.filter((r) => r.state === "ready").length;
}

// ---------------------------------------------------------------- the road network (round 34): draped on the terrain shown
const roads = await makeRoads({ ASSETS, atlas, VEX, regions, camera });

// ground height (site units) by raycasting whatever terrain is loaded
const ray = new THREE.Raycaster();
const DOWN = new THREE.Vector3(0, -1, 0), rayO = new THREE.Vector3();
ray.camera = camera;                                       // sprites (the falls' mist) need it, whatever cast the ray
function groundAt(x, z) {
  ray.set(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0));
  const hit = ray.intersectObject(atlas, true).find((h) => !h.object.material?.transparent);
  return hit ? hit.point.y : 0;
}

// ---------------------------------------------------------------- the ground and what the view meets, fast (2026-12-04)
// A three.js ray tests every triangle of every mesh it passes near (it keeps no index, and it ignores visibility): one ray
// down onto the terrain cost 25-90 ms here, the roads' 129k triangles 15 of them and Tall Castle's close model 67. The
// free camera asks several times a second. So each mesh gets, once, a grid of its triangles over its own ground plan (its
// x and z: every model here stands upright, and the relief only stretches heights). A height query reads the triangles of
// one cell; a ray walks the cells under its path and tests their triangles exactly, as three.js would, but only those.
// Grids are built a few ms at a time, about 2.5 ms of each frame plus any idle moments (the page draws continuously, so
// idle time alone can starve): the terrain at once, a detail region as it arrives, a city's close model (LOD 0) as it
// arrives. A query never waits for a city's grid (that model is skipped and its grid is built next); the terrain's is
// finished on the spot. The ground is the terrain and the cities' solid surfaces as drawn: not the
// roads, water, mist, instanced props or a hidden LOD.
const grids = new WeakMap();                               // geometry -> its grid (null: none)
const building = new Map();                                // geometry -> its build in progress
stats.groundGrids = { built: 0, ms: 0, longest_slice_ms: 0, on_demand: 0 };
function* gridBuild(geo) {                                 // yields now and then, so idle moments can share a large model
  const pos = geo.attributes.position;
  if (!pos || pos.count < 3) return null;
  const flat = !pos.isInterleavedBufferAttribute && !pos.normalized && pos.itemSize === 3 && pos.array instanceof Float32Array;
  const P = flat ? pos.array : new Float32Array(pos.count * 3);
  if (!flat) for (let i = 0; i < pos.count; i++) { P[i * 3] = pos.getX(i); P[i * 3 + 1] = pos.getY(i); P[i * 3 + 2] = pos.getZ(i); if (!(i & 65535)) yield; }
  const I = geo.index ? geo.index.array : null, nt = Math.floor((I ? I.length : pos.count) / 3);
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = P[i * 3], z = P[i * 3 + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
    if (!(i & 131071)) yield;
  }
  const n = Math.max(1, Math.min(1024, Math.round(Math.sqrt(nt / 2))));   // about two triangles a cell
  const sx = (x1 - x0) / n || 1, sz = (z1 - z0) / n || 1;
  const start = new Uint32Array(n * n + 1), cl = (k) => (k < 0 ? 0 : k >= n ? n - 1 : k);
  let list = null, fill = null;
  for (let pass = 0; pass < 2; pass++) {                   // count each cell's triangles, then list them
    for (let t = 0; t < nt; t++) {
      const a = (I ? I[t * 3] : t * 3) * 3, b = (I ? I[t * 3 + 1] : t * 3 + 1) * 3, c = (I ? I[t * 3 + 2] : t * 3 + 2) * 3;
      // each end clamped both ways: a pane lying on the grid's far edge (x or z at its maximum) goes in the last cells
      const i0 = cl(Math.floor((Math.min(P[a], P[b], P[c]) - x0) / sx)), i1 = cl(Math.floor((Math.max(P[a], P[b], P[c]) - x0) / sx));
      const j0 = cl(Math.floor((Math.min(P[a + 2], P[b + 2], P[c + 2]) - z0) / sz)), j1 = cl(Math.floor((Math.max(P[a + 2], P[b + 2], P[c + 2]) - z0) / sz));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { if (pass) list[fill[j * n + i]++] = t; else start[j * n + i + 1]++; }
      if (!(t & 16383)) yield;
    }
    if (!pass) {
      for (let k = 0; k < n * n; k++) start[k + 1] += start[k];
      list = new Uint32Array(start[n * n]); fill = start.slice(0, n * n);
      yield;
    }
  }
  return { P, I, n, x0, z0, sx, sz, start, list };
}
function gridStep(geo, until) {                            // run a build until it is done (true) or the time is up
  let job = building.get(geo);
  if (!job) { job = gridBuild(geo); building.set(geo, job); }
  const t0 = performance.now();
  let r;
  do { r = job.next(); } while (!r.done && performance.now() < until);
  const ms = performance.now() - t0, gs = stats.groundGrids;
  gs.ms = +(gs.ms + ms).toFixed(1); gs.longest_slice_ms = +Math.max(gs.longest_slice_ms, ms).toFixed(1);
  if (!r.done) return false;
  building.delete(geo); grids.set(geo, r.value); gs.built++;
  return true;
}
const warmQ = [], queued = new Set();
const whenIdle = (f) => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 1500 }) : setTimeout(() => f({ timeRemaining: () => 8 }), 60));
let warming = false;
function queueGrid(geo, first = false) {
  if (grids.has(geo)) return;
  if (queued.has(geo)) { if (!first) return; warmQ.splice(warmQ.indexOf(geo), 1); }
  queued.add(geo); first ? warmQ.unshift(geo) : warmQ.push(geo);
  if (!warming) { warming = true; whenIdle(warmStep); }
}
function unqueueGrid(geo) {                                // a model dropped: its queued or half-built grid goes too
  queued.delete(geo); building.delete(geo);
  const k = warmQ.indexOf(geo); if (k >= 0) warmQ.splice(k, 1);
}
function warmFor(ms) {                                    // build queued grids for about `ms`
  const end = performance.now() + ms;
  while (warmQ.length && performance.now() < end) {
    const geo = warmQ[0];
    if (grids.has(geo) || gridStep(geo, end)) { warmQ.shift(); queued.delete(geo); }
  }
}
function warmStep(dl) {                                    // an idle moment (or its timeout: then a short slice anyway)
  warmFor(Math.max(3, Math.min(10, dl.timeRemaining() - 2)));
  if (warmQ.length) whenIdle(warmStep); else warming = false;
}
function warmGrids(root) {                                 // build a model's grids in idle moments, a few ms at a time
  root.traverse((o) => { if (o.isMesh && !o.isInstancedMesh) queueGrid(o.geometry); });
}
let gridsNow = false;                                      // build a city's grids on the spot too (clearBack, at a click)
function gridFor(it) {                                     // the terrain's grid now; a city's if it is ready (else soon)
  const geo = it.m.geometry, g = grids.get(geo);
  if (g !== undefined) return g;
  if (!it.terrain && !gridsNow) { queueGrid(geo, true); return null; }
  stats.groundGrids.on_demand++;
  gridStep(geo, Infinity);
  queued.delete(geo); const k = warmQ.indexOf(geo); if (k >= 0) warmQ.splice(k, 1);
  return grids.get(geo);
}
warmGrids(overview.scene);
// solid ground: not see-through, and not a city's water, falls or vapour (the camera may go into water, as at sea)
const NOT_GROUND = /water|falls?|spray|steam|foam|cloud|mist|portal|laser|brine/i;
const groundMat = (m) => !m.transparent && !NOT_GROUND.test(m.name ?? "");
const solidMat = (m) => !m || (Array.isArray(m) ? m.some(groundMat) : groundMat(m));
const isTilted = (e) => Math.abs(e[1]) + Math.abs(e[9]) + Math.abs(e[4]) + Math.abs(e[6]) > 1e-6 * (Math.abs(e[0]) + Math.abs(e[5]) + Math.abs(e[10]));
function planBox(o) {                                      // a mesh's box on the ground (world x0, z0, x1, z1)
  const geo = o.geometry;
  if (!geo.boundingBox) geo.computeBoundingBox();
  const bb = geo.boundingBox, e = o.matrixWorld.elements;
  if (bb.isEmpty()) return null;
  const lo = [bb.min.x, bb.min.y, bb.min.z], hi = [bb.max.x, bb.max.y, bb.max.z];
  let x0 = e[12], x1 = e[12], z0 = e[14], z1 = e[14];
  for (let k = 0; k < 3; k++) {
    const ax = e[k * 4] * lo[k], bx = e[k * 4] * hi[k], az = e[k * 4 + 2] * lo[k], bz = e[k * 4 + 2] * hi[k];
    x0 += Math.min(ax, bx); x1 += Math.max(ax, bx); z0 += Math.min(az, bz); z1 += Math.max(az, bz);
  }
  return [x0, z0, x1, z1];
}
function groundMeshes(x0, z0, x1, z1) {                    // the ground's meshes over a box (world x, z)
  const out = [];
  const visit = (o, terrain) => {
    if (!o.visible || o === roads.group) return;
    if (o.isMesh && !o.isInstancedMesh && !o.isSkinnedMesh && solidMat(o.material)) {
      const b = planBox(o);
      if (b && b[0] <= x1 && b[2] >= x0 && b[1] <= z1 && b[3] >= z0) out.push({ m: o, b, terrain, tilted: isTilted(o.matrixWorld.elements) });
    }
    for (const ch of o.children) visit(ch, terrain);
  };
  visit(atlas, true);
  for (const c of cities) {
    if (!c.root.children.length) continue;
    const px = c.root.position.x, pz = c.root.position.z, r = c.reach + 0.6;
    if (px + r >= x0 && px - r <= x1 && pz + r >= z0 && pz - r <= z1) visit(c.root, false);
  }
  return out;
}
const hitsT = [];
function meshTop(it, x, z, below) {                        // a mesh's highest surface at world (x, z), no higher than `below`
  const m = it.m, e = m.matrixWorld.elements;
  let best = -Infinity;
  if (it.tilted) {                                         // not upright (none so far): an ordinary ray
    ray.set(rayO.set(x, 50, z), DOWN); hitsT.length = 0; m.raycast(ray, hitsT);
    for (const h of hitsT) if (h.point.y <= below && h.point.y > best) best = h.point.y;
    return best;
  }
  const g = gridFor(it), det = e[0] * e[10] - e[8] * e[2];
  if (!g || !det) return best;
  const dx = x - e[12], dz = z - e[14], lx = (e[10] * dx - e[8] * dz) / det, lz = (e[0] * dz - e[2] * dx) / det;
  const fi = (lx - g.x0) / g.sx, fj = (lz - g.z0) / g.sz;   // a point on the far edge reads the last cell
  if (!(fi >= 0 && fj >= 0 && fi <= g.n && fj <= g.n)) return best;
  const i = Math.min(g.n - 1, Math.floor(fi)), j = Math.min(g.n - 1, Math.floor(fj));
  const P = g.P, I = g.I;
  for (let k = g.start[j * g.n + i], k1 = g.start[j * g.n + i + 1]; k < k1; k++) {
    const t = g.list[k];
    const a = (I ? I[t * 3] : t * 3) * 3, b = (I ? I[t * 3 + 1] : t * 3 + 1) * 3, c = (I ? I[t * 3 + 2] : t * 3 + 2) * 3;
    const ax = P[a], az = P[a + 2], bx = P[b], bz = P[b + 2], cx = P[c], cz = P[c + 2];
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (d === 0) continue;                                 // a wall seen from above: its roof answers
    const w1 = ((bz - cz) * (lx - cx) + (cx - bx) * (lz - cz)) / d, w2 = ((cz - az) * (lx - cx) + (ax - cx) * (lz - cz)) / d;
    if (w1 < -1e-7 || w2 < -1e-7 || w1 + w2 > 1 + 1e-7) continue;
    const y = e[5] * (w1 * P[a + 1] + w2 * P[b + 1] + (1 - w1 - w2) * P[c + 1]) + e[13];
    if (y <= below && y > best) best = y;
  }
  return best;
}
// the highest surface at (x, z) over a list of the ground's meshes: the terrain's always (it has no overhangs), a city's
// no higher than `below` (so the camera can pass under an arch or a cavern's roof); -Infinity where there is none
function topAt(list, x, z, below = Infinity) {
  let best = -Infinity;
  for (const it of list) {
    const b = it.b;
    if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) continue;
    const y = meshTop(it, x, z, it.terrain ? Infinity : below);
    if (y > best) best = y;
  }
  return best;
}
// where a ray (world o + t d, d a unit vector) first meets a mesh, t in 0..tmax (Infinity: it doesn't): the ray, taken
// into the mesh's own frame (t unchanged), walks the grid's cells under its path in order and tests their triangles,
// both faces; it stops once a hit lies within the cell it has reached
const inv4 = new THREE.Matrix4(), inv3 = new THREE.Matrix3(), lo3 = new THREE.Vector3(), ld3 = new THREE.Vector3();
function meshRay(it, o, d, tmax) {
  const m = it.m;
  if (it.tilted) {
    ray.set(o, d); ray.far = tmax; hitsT.length = 0; m.raycast(ray, hitsT); ray.far = Infinity;
    let best = Infinity;
    for (const h of hitsT) if (h.distance < best) best = h.distance;
    return best;
  }
  const g = gridFor(it);
  if (!g) return Infinity;
  inv4.copy(m.matrixWorld).invert(); inv3.setFromMatrix4(inv4);
  lo3.copy(o).applyMatrix4(inv4); ld3.copy(d).applyMatrix3(inv3);
  const ox = lo3.x, oy = lo3.y, oz = lo3.z, dx = ld3.x, dy = ld3.y, dz = ld3.z;
  const { n, x0, z0, sx, sz, start, list, P, I } = g, gx1 = x0 + n * sx, gz1 = z0 + n * sz;
  let t0 = 0, t1 = tmax;                                   // the part of the ray over the grid
  if (dx) { let a = (x0 - ox) / dx, b = (gx1 - ox) / dx; if (a > b) [a, b] = [b, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, b); }
  else if (ox < x0 || ox > gx1) return Infinity;
  if (dz) { let a = (z0 - oz) / dz, b = (gz1 - oz) / dz; if (a > b) [a, b] = [b, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, b); }
  else if (oz < z0 || oz > gz1) return Infinity;
  if (t0 > t1) return Infinity;
  let i = Math.min(n - 1, Math.max(0, Math.floor((ox + dx * t0 - x0) / sx)));
  let j = Math.min(n - 1, Math.max(0, Math.floor((oz + dz * t0 - z0) / sz)));
  const si = Math.sign(dx), sj = Math.sign(dz), ti = si ? sx / Math.abs(dx) : Infinity, tj = sj ? sz / Math.abs(dz) : Infinity;
  let ni = si > 0 ? (x0 + (i + 1) * sx - ox) / dx : si < 0 ? (x0 + i * sx - ox) / dx : Infinity;
  let nj = sj > 0 ? (z0 + (j + 1) * sz - oz) / dz : sj < 0 ? (z0 + j * sz - oz) / dz : Infinity;
  let best = Infinity;
  for (let guard = 0; guard <= 2 * n + 2; guard++) {
    const c = j * n + i;
    for (let k = start[c], k1 = start[c + 1]; k < k1; k++) {   // Moller-Trumbore
      const tr = list[k];
      const a = (I ? I[tr * 3] : tr * 3) * 3, b = (I ? I[tr * 3 + 1] : tr * 3 + 1) * 3, cc = (I ? I[tr * 3 + 2] : tr * 3 + 2) * 3;
      const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2];
      const e2x = P[cc] - P[a], e2y = P[cc + 1] - P[a + 1], e2z = P[cc + 2] - P[a + 2];
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (det === 0) continue;
      const f = 1 / det, qx0 = ox - P[a], qy0 = oy - P[a + 1], qz0 = oz - P[a + 2];
      const u = (qx0 * px + qy0 * py + qz0 * pz) * f;
      if (u < 0 || u > 1) continue;
      const qx = qy0 * e1z - qz0 * e1y, qy = qz0 * e1x - qx0 * e1z, qz = qx0 * e1y - qy0 * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * f;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * f;
      if (t > 0 && t < best) best = t;
    }
    const exit = Math.min(ni, nj);
    if (best <= exit || exit > t1) break;
    if (ni < nj) { i += si; ni += ti; if (i < 0 || i >= n) break; } else { j += sj; nj += tj; if (j < 0 || j >= n) break; }
  }
  return best <= tmax ? best : Infinity;
}
// how far along a ray (world origin o, unit direction dir) it first meets the ground, within reach; null if it doesn't
function firstHit(o, dir, reach) {
  const ex = o.x + dir.x * reach, ez = o.z + dir.z * reach;
  let best = reach;
  for (const it of groundMeshes(Math.min(o.x, ex), Math.min(o.z, ez), Math.max(o.x, ex), Math.max(o.z, ez))) {
    const t = meshRay(it, o, dir, best);
    if (t < best) best = t;
  }
  return best < reach ? best : null;
}

// ---------------------------------------------------------------- cities at their markers, LOD by distance
// Ground cities stand on their marker's terrain; floating cities (Zion) put their keel at float_base_km_asl.
// Terrain-mode cities (Terrastinople's canyon) are drawn like the terrain: true footprint, heights x VEX, origin at
// origin_km_asl; the terrain export leaves a hole where they lie.
// A long city (Hellsmouth, both coasts of a 72 km strait) comes in pieces (manifest "chunks"): each is placed like the city and picks its own LOD
// by the camera's distance to the piece's centre (city metres, +x east, +y north), less its reach.
// The criminal party cities (party.js, owner 2026-12-04): Tortuga, Porta Carnage and Terraville lit in their art's colours
// round the clock, with glow, Tortuga's fireworks, Porta Carnage's turning Ferris wheels and Terraville's searchlights.
const party = makeParty({ world, camera, renderer, lite: LITE, coarse: COARSE, off: /[?&]party=0/.test(location.search) });   // ?party=0: without it, for checks
window.__atlasParty = () => ({ ...party.stats, wheels: party.wheels() });
window.__atlasPartyGlow = (on) => party.glow(on);
const cities = manifest.cities.flatMap((c) => {
  const p = toWorld(c.map_px[0], c.map_px[1]);
  const terrain = c.display_mode === "terrain";
  const baseKm = terrain ? c.origin_km_asl : (c.float_base_km_asl ?? Math.max(c.ground_km, 0));
  const place = () => {
    const root = new THREE.Group();
    root.position.set(p.x, baseKm * VEX * S, p.z);
    if (terrain) root.scale.set(0.001 * S, 0.001 * VEX * S, 0.001 * S);   // metres -> km -> site units, heights x VEX
    else root.scale.setScalar(0.001 * c.display_scale * S);                // metres -> km -> site units, x display scale
    world.add(root);
    if (!terrain) upright(root);                         // a uniformly scaled model keeps its proportions
    return root;
  };
  if (c.chunks) return c.chunks.map((ch) => ({ ...c, id: `${c.id}:${ch.id}`, files: ch.files, root: place(),
    centre: new THREE.Vector3(ch.centre_m[0], 0, -ch.centre_m[1]), reach: 0.0005 * ch.extent_m * S, lods: [null, null, null], lod: -1 }));
  // LOD distance is measured to the city's footprint, not its origin (a 48 km canyon is mostly far from its marker)
  const reach = terrain && c.extent_m ? 0.0005 * c.extent_m * S : 0;
  return [{ ...c, root: place(), reach, lods: [null, null, null], lod: -1 }];
});
// A city drawn with its own, lower height stretch about its level plain (Tarta, owner 2026-12-04: "closer to what it looks
// like in the Blender"): true close in like the terrain, easing to relief_far far out where the terrain's eases to VEX. Its
// edge loop is level at relief_about_km, so it still meets the terrain there at any stretch.
const reliefCities = cities.filter((c) => c.display_mode === "terrain" && c.relief_about_km != null && c.relief_far != null);
function cityRelief() {
  const w = world.scale.y, R = VEX * w;
  for (const c of reliefCities) {
    const sy = 0.001 * S * (1 + (c.relief_far - 1) * (R - 1) / (VEX - 1)) / w;
    c.root.scale.y = sy;
    c.root.position.y = c.relief_about_km * VEX * S - (c.relief_about_km - c.origin_km_asl) * 1000 * sy;
  }
}
cityRelief();
// The water (water.js, polish pass 2026-12-03): the sea coloured by depth with coastal foam, waves, glitter and the sky by
// Fresnel; city water rippling; falls pouring, with mist at their feet. Over the underwater cities (Alta, Marina: city.json
// atlas_display.underwater) the sea also clears as the camera closes in, so the city shows through it. With the camera under
// the surface, deep water (its colour and a short fog) replaces the sky (see the loop).
const DEEP = new THREE.Color(0x0a2b3a), deepNow = DEEP.clone();   // deepNow: dimmed by night (applyDaylight)
const seaClear = { value: 0 };
const water = makeWater({ W, D, S, VEX, sky, sunDir: sun.position.clone().normalize(),
  upright: (o, sy) => { upright(o, sy); o.scale.y = sy / world.scale.y; } });
{
  const deep = cities.filter((c) => c.underwater && c.extent_m);
  let seaMat = null;
  overview.scene.traverse((o) => { if (o.isMesh && /^M_Web_Sea/.test(o.material?.name ?? "")) seaMat = o.material; });
  water.patchSea(seaMat, deep.map((c) => new THREE.Vector3(c.root.position.x, c.root.position.z, 0.001 * c.extent_m * S)), seaClear);
}
// Metals (the gold and metal materials, metallic 0.6-1) reflect only an environment, and the scene has none, so they drew
// near black. They alone get a soft sky-to-ground gradient to reflect, as Blender's world lights them (Meshy batch 1,
// 2026-12-03: the guardians' gilt collars); nothing else changes.
let metalEnvTex = null;
const metalMats = new Set();                               // their reflection dims by night (applyDaylight)
let lightNow = null;                                       // the time of day's light (applyDaylight), once set
function metalEnv() {
  if (metalEnvTex) return metalEnvTex;
  const es = new THREE.Scene(), g = new THREE.SphereGeometry(10, 32, 16), pa = g.attributes.position, col = [];
  for (let i = 0; i < pa.count; i++) { const t = pa.getY(i) / 10, v = t > 0 ? 0.75 + 0.35 * t : 0.75 + 0.5 * t; col.push(v, v * 0.98, v * 0.94); }
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  es.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.BackSide, vertexColors: true })));
  const pm = new THREE.PMREMGenerator(renderer);
  metalEnvTex = pm.fromScene(es, 0).texture;
  pm.dispose(); g.dispose();
  return metalEnvTex;
}
// The Atlas Land Bridge's underside faces the sea: the hemisphere light gives a downward face only its dark ground
// colour, so the arch read black from below (owner 2026-12-04: "lighten the underside"). Its downward faces get the
// light the sea throws up instead: a sea-tinted share of their own colour, by how far they face down.
function seaBounce(mat) {
  if (!mat || mat.userData.seaBounce) return;
  mat.userData.seaBounce = true;
  const prev = mat.onBeforeCompile, prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
  totalEmissiveRadiance += diffuseColor.rgb * vec3(0.42, 0.5, 0.5) * clamp(-(vec4(normal, 0.0) * viewMatrix).y, 0.0, 1.0);`);
  };
  mat.customProgramCacheKey = () => (prevKey ? prevKey() : "") + "|seaBounce";
  mat.needsUpdate = true;
}
function waterOf(c, g) {                                   // a city's water, falls and building facades, as each LOD arrives
  const bounce = /^landbridge(:|$)/.test(c.id);
  g.traverse((o) => {
    if (!o.isMesh) return;
    const nm = o.material?.name ?? "";
    if (bounce && !/water/i.test(nm)) seaBounce(o.material);
    if (o.material?.metalness > 0.5 && !o.material.envMap) {
      o.material.envMap = metalEnv(); o.material.envMapIntensity = lightNow?.level ?? 1; metalMats.add(o.material); o.material.needsUpdate = true;
    }
    if (/^M_City_water(\.\d+)?$/.test(nm)) water.patchCityWater(o.material);
    else if (/^M_City_falls?(\.\d+)?$/.test(nm)) { water.patchFalls(o.material); water.addMist(o, c.display_mode === "terrain"); }
    else if (/^M_City_(paint|stone)(\.\d+)?$/.test(nm)) { prepareFaces(o.geometry); patchFacade(o.material, /stone/.test(nm), party.has(c.id)); }
    shadowDirty = true;
    o.castShadow = !/water|falls?|glow|neon|laser|spray|steam|foam|cloud|portal|fire|lava|brine|shoal|ground|sand|turf|yard|road|pave/i.test(nm);
  });
}
// A terrain-mode city's own ground (material M_City_ground) is drawn with the terrain's material: the same albedo at
// the same map position, so the city and the terrain read as one surface. Its uv is each vertex's map position
// (glTF city space: metres, +x east, +z south, origin at the marker).
function groundAsTerrain(c, cityScene) {
  const kpx = manifest.map.km_per_px, mw = manifest.map.width_px, mh = manifest.map.height_px;
  cityScene.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  cityScene.traverse((o) => {
    if (!o.isMesh || !/ground/i.test(o.material?.name ?? "")) return;
    const pos = o.geometry.attributes.position, uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      uv[2 * i] = (c.map_px[0] + v.x / 1000 / kpx) / mw;
      uv[2 * i + 1] = (c.map_px[1] + v.z / 1000 / kpx) / mh;
    }
    o.geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    o.material.dispose(); o.material = terrainMaterial;
  });
}
// Lifts (the Atheneum's ring lift): an upright part tagged lift_m rides that many true metres up and back each
// lift_period_s, resting at both docks. Its own y scale is the parent-space length of one true metre at any relief.
const lifts = [];                                          // [object, its rest y, travel m, period s]
const liftAt = (u) => {                                    // 0..1 height over one period: rest, rise, rest, descend
  const ease = (x) => x * x * (3 - 2 * x);
  return u < 0.15 ? 0 : u < 0.5 ? ease((u - 0.15) / 0.35) : u < 0.65 ? 1 : 1 - ease((u - 0.65) / 0.35);
};
let liftHold = null;                                       // a fixed 0..1 height (review shots), or null to run
function updateLifts(now) {
  for (const [o, y0, m, p] of lifts) o.position.y = y0 + m * (liftHold ?? liftAt((now / 1000 / p) % 1)) * o.scale.y;
}
window.__atlasLift = (u) => { liftHold = u == null || u < 0 ? null : u; return lifts.length; };
async function setCityLod(c, l) {
  if (l === c.lod) return;
  c.lod = l;
  if (!c.files[l]) {                                     // a piece with nothing at this LOD
    if (c.shown != null) (c.hiddenAt ??= [])[c.shown] = performance.now();
    c.root.clear(); c.shown = null; return;
  }
  if (!c.lods[l]) {
    const g = (await load(c.files[l])).scene;
    if (c.ground_as_terrain && terrainMaterial) groundAsTerrain(c, g);   // opt-in per city (Musa), from city.json
    waterOf(c, g);
    party.dress(c, g, l);
    (c.bytes ??= [])[l] = slim(g);
    if (c.uprights) g.traverse((o) => {                  // a landmark whose origin is its foot: true height on the stretched terrain
      if (o.userData?.upright) { upright(o, 1 / VEX); o.scale.y = 1 / VEX / world.scale.y; }
      if (o.userData?.lift_m) lifts.push([o, o.position.y, o.userData.lift_m, o.userData.lift_period_s || 60]);
    });
    c.lods[l] = g;
  }
  if (c.lod !== l || !c.lods[l]) return;                // a newer request won while this one loaded (or it was dropped)
  if (!c.compiled?.[l]) {                                // its shaders, compiled in the background before it is shown
    try { await renderer.compileAsync(c.lods[l], camera, scene); } catch (err) { console.warn("compileAsync", err); }
    (c.compiled ??= [])[l] = true;
    if (c.lod !== l || !c.lods[l]) return;
  }
  if (c.shown != null && c.shown !== l) (c.hiddenAt ??= [])[c.shown] = performance.now();
  c.root.clear(); c.root.add(c.lods[l]); c.shown = l;
  if (l === 0) warmGrids(c.lods[l]);
  $("s-city").textContent = cities.map((x) => `${x.id} ${x.lod}`).join(" · ");
}
await Promise.all(cities.map((c) => setCityLod(c, 2)));
// Memory (the iPhone round, 2026-12-04): every LOD a visit loaded used to stay, so a tour of a dozen cities held about
// 1.75 GB and an iPhone's Safari closed the tab. Now LOD2 (every city's far model) stays; a nearer LOD that is not shown
// is dropped after LOD_KEEP_MS, or at once, the longest hidden first, while those kept exceed LOD_KEEP_BYTES. A dropped
// LOD is fetched again when wanted (the browser's cache). slim() keeps the rest lean.
const LOD_KEEP_MS = LITE ? 0 : COARSE ? 15000 : 90000, LOD_KEEP_BYTES = (LITE ? 0 : COARSE ? 120 : 700) * 1e6;
// A phone draws the near models over a shorter reach (a small screen cannot tell LOD0 from LOD1 at 15-40 km), so only the
// city it is at holds its LOD0, not its neighbours too.
const LOD_REACH = LITE ? 0.25 : COARSE ? 0.4 : 1;
function dropLod(c, k) {
  const g = c.lods[k]; if (!g) return;
  c.lods[k] = null; if (c.compiled) c.compiled[k] = false; if (c.bytes) c.bytes[k] = 0;
  const gone = new Set(), mats = new Set();
  g.traverse((o) => {
    gone.add(o);
    if (o.geometry) { o.geometry.dispose(); unqueueGrid(o.geometry); }
    for (const m of [o.material].flat()) if (m && m !== terrainMaterial) mats.add(m);
  });
  for (const m of mats) { for (const v of Object.values(m)) if (v?.isTexture && v.userData?.mimeType) v.dispose(); m.dispose(); }
  for (const list of [uprights, lifts]) for (let i = list.length - 1; i >= 0; i--) if (gone.has(list[i][0])) list.splice(i, 1);
  water.forget(gone);
  party.forget(gone);
  stats.lodsDropped = (stats.lodsDropped || 0) + 1;
}
function evictLods(now) {
  const idle = [];
  for (const c of cities) c.lods.forEach((g, k) => { if (g && k < 2 && k !== c.shown && k !== c.lod) idle.push([c.hiddenAt?.[k] ?? 0, c, k]); });
  idle.sort((a, b) => a[0] - b[0]);
  let held = idle.reduce((n, [, c, k]) => n + (c.bytes?.[k] || 0), 0);
  for (const [t, c, k] of idle) if (now - t >= LOD_KEEP_MS || held > LOD_KEEP_BYTES) { held -= c.bytes?.[k] || 0; dropLod(c, k); }
}
// Leaner vertex data: normals and colours in small integer formats (4-byte aligned: Metal pads anything else), and what
// only the GPU reads (colours, the facades' aFace and aRoof) let go from JS memory once uploaded. Positions, uv, normals
// and the index stay in JS: the raycasts and ground grids read them. Returns the LOD's bytes (as uploaded).
function freeAfterUpload() { this.gpuBytes = this.array.byteLength; this.array = null; }
function slim(root) {
  let bytes = 0;
  root.traverse((o) => {
    const g = o.geometry;
    if (!g || g.userData.slim || !o.isMesh) return;
    g.userData.slim = true;
    const facade = !!g.attributes.aFace;                 // faceted boxes: their normals are exact in 8 bits
    const n = g.attributes.normal;
    if (n && !n.isInterleavedBufferAttribute && n.array instanceof Float32Array && n.itemSize === 3) {
      const k = facade ? 127 : 32767, A = facade ? new Int8Array(n.count * 4) : new Int16Array(n.count * 4), F = n.array;
      for (let i = 0; i < n.count; i++) { A[4 * i] = Math.round(F[3 * i] * k); A[4 * i + 1] = Math.round(F[3 * i + 1] * k); A[4 * i + 2] = Math.round(F[3 * i + 2] * k); }
      g.setAttribute("normal", new THREE.BufferAttribute(A, 4, true));
    }
    const col = g.attributes.color;
    if (col && !col.isInterleavedBufferAttribute && col.array instanceof Float32Array) {
      const m = col.itemSize, k = facade ? 255 : 65535, A = facade ? new Uint8Array(col.count * 4) : new Uint16Array(col.count * 4), F = col.array;
      for (let i = 0; i < col.count; i++) for (let j = 0; j < 4; j++) A[4 * i + j] = j < m ? Math.round(Math.min(Math.max(F[m * i + j], 0), 1) * k) : k;
      g.setAttribute("color", new THREE.BufferAttribute(A, 4, true));
    }
    for (const a of [...Object.values(g.attributes), g.index]) bytes += a?.array?.byteLength || 0;
    for (const nm of ["color", "aFace", "aRoof"]) g.attributes[nm]?.onUpload(freeAfterUpload);
  });
  return bytes;
}
function updateCity() {
  for (const c of cities) {
    const at = c.centre ? c.root.localToWorld(tmpV.copy(c.centre)) : c.root.getWorldPosition(tmpV);
    const d = Math.max(camera.position.distanceTo(at) - c.reach, 0);
    const [l0, l1] = c.lod_su ?? [0.35, 1.2];             // a city may set its own (Hellsmouth's pieces: 17 and 67 km)
    setCityLod(c, d < l0 * LOD_REACH ? 0 : d < l1 * LOD_REACH ? 1 : 2);
  }
}

// ---------------------------------------------------------------- the urban fabric (Metallstadt): buildings near the camera
// A 250 m cell raster (district, height, density, ground) and a hash per cell give every ordinary building: the same
// generator as scripts/blender/city_metallstadt.py fabric_buildings(). Boxes in one InstancedMesh, rebuilt as the view
// moves; their bases ride the terrain (x relief like it) and a uniform keeps their heights true.
const fabricK = { value: 1 / (VEX * world.scale.y) };
const FABRIC_MAX = 60000;
function hsh(i, j, k) {
  let x = (Math.imul(i, 0x27d4eb2d) ^ Math.imul(j, 0x165667b1) ^ Math.imul(k + 1, 0x61c88647)) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0; x = Math.imul(x, 0x2c1b3c6d) >>> 0;
  x = (x ^ (x >>> 12)) >>> 0; x = Math.imul(x, 0x297a2d39) >>> 0;
  x = (x ^ (x >>> 15)) >>> 0;
  return x / 4294967296;
}
const fabrics = cities.filter((c) => c.fabric).map((c) => ({ c, state: "none", mesh: null, key: "" }));
async function loadFabric(f) {
  f.state = "loading";
  const fb = f.c.fabric, n = fb.nx * fb.ny;
  const res = await fetch(ASSETS + fb.file);
  const buf = await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  f.did = new Uint8Array(buf, 0, n); f.h4 = new Uint8Array(buf, n, n); f.den = new Uint8Array(buf, 2 * n, n);
  f.ground = new Uint16Array(buf.slice(3 * n, 5 * n));   // little-endian, as every browser
  f.dist = new Map(fb.districts.map((d) => [d.id, { ...d, pal: d.palette.map((h) => new THREE.Color(h)), jit: d.jitter_deg * Math.PI / 180 }]));
  f.stack = new THREE.Color(fb.stack_colour);
  const geo = new THREE.BoxGeometry(1, 1, 1); geo.translate(0, 0.5, 0);
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 });
  mat.color.setScalar(1.6);        // the browser's light is softer than the review renders' sun: lift the district palettes
  // By night (the visitor's time of day, applyDaylight) the walls show lit windows: 4 m bays and 3.6 m storeys in each
  // box's own metres, about 40 % of them lit; too far off to draw, a wall glows with their average.
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uK: fabricK, uNight, uS: { value: S }, uVex: { value: VEX } });
    sh.vertexShader = "uniform float uK; uniform float uS; uniform float uVex; varying vec3 vFw; varying float vFs;\n" + sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
  vec3 fsc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz) / uVex, length(instanceMatrix[2].xyz)) * 1000.0 / uS;
  vFw = vec3(abs(normal.x) > 0.5 ? (position.z + 0.5) * fsc.z : (position.x + 0.5) * fsc.x, position.y * fsc.y, abs(normal.y) < 0.5 ? 1.0 : 0.0);
  vFs = fract(instanceMatrix[3].x * 7310.0 + instanceMatrix[3].z * 3170.0);
  transformed.y *= uK;`);
    sh.fragmentShader = "uniform float uNight; varying vec3 vFw; varying float vFs;\n" + sh.fragmentShader.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
  if (vFw.z > 0.5 && uNight > 0.0) {
    vec2 cell = vec2(vFw.x / 4.0, (vFw.y - 4.0) / 3.6);
    vec2 ci = floor(cell), cf = fract(cell);
    float above = step(0.0, cell.y);
    float win = step(0.3, cf.x) * step(cf.x, 0.7) * step(0.3, cf.y) * step(cf.y, 0.75) * above;
    float h = fract(sin(dot(ci + vFs * 91.7, vec2(41.3, 289.1))) * 15731.743);
    vec3 lamp = mix(vec3(1.0, 0.62, 0.3), vec3(1.0, 0.8, 0.5), fract(h * 37.0)) * win * step(h, 0.4);
    float px = max(fwidth(cell.x), fwidth(cell.y));
    // windows too small to draw light up in blocks (3 bays by 2 storeys), so a far wall reads as scattered lights
    float bh = fract(sin(dot(floor(cell / vec2(3.0, 2.0)) + vFs * 57.0, vec2(12.9898, 78.233))) * 43758.5453);
    vec3 block = mix(vec3(1.0, 0.62, 0.3), vec3(1.0, 0.8, 0.5), fract(bh * 23.0)) * 0.3 * step(bh, 0.4) * above;
    vec3 e = mix(lamp * 2.2, block, smoothstep(0.15, 0.5, px));
    totalEmissiveRadiance += mix(e, vec3(1.0, 0.7, 0.4) * 0.12 * above, smoothstep(0.25, 0.8, px / 3.0)) * uNight;
  }`);
  };
  f.mesh = new THREE.InstancedMesh(geo, mat, FABRIC_MAX);
  f.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  f.mesh.setColorAt(0, f.stack); f.mesh.count = 0; f.mesh.frustumCulled = false;
  world.add(f.mesh);
  f.state = "ready";
}
const fM = new THREE.Matrix4(), fQ = new THREE.Quaternion(), fP = new THREE.Vector3(), fS = new THREE.Vector3(), fY = new THREE.Vector3(0, 1, 0);
function buildFabric(f, tpx, tpy, rKm) {
  const fb = f.c.fabric, kpx = manifest.map.km_per_px, cpx = fb.cell_m / 1000 / kpx;
  const ci = (tpx - fb.origin_px[0]) / cpx, cj = (tpy - fb.origin_px[1]) / cpx, rc = rKm / (fb.cell_m / 1000);
  let n = 0;
  const put = (i, j, ox, oy, w, d, h, rot, col, gm) => {
    if (n >= FABRIC_MAX) return;
    const p = toWorld(fb.origin_px[0] + (i + 0.5) * cpx + ox / 1000 / kpx, fb.origin_px[1] + (j + 0.5) * cpx - oy / 1000 / kpx);
    fP.set(p.x, (gm - 4) / 1000 * VEX * S, p.z);
    fQ.setFromAxisAngle(fY, rot);
    fS.set(w / 1000 * S, (h + 4) / 1000 * VEX * S, d / 1000 * S);
    f.mesh.setMatrixAt(n, fM.compose(fP, fQ, fS)); f.mesh.setColorAt(n, col); n++;
  };
  for (let j = Math.max(0, Math.floor(cj - rc)); j <= Math.min(fb.ny - 1, Math.ceil(cj + rc)); j++) {
    for (let i = Math.max(0, Math.floor(ci - rc)); i <= Math.min(fb.nx - 1, Math.ceil(ci + rc)); i++) {
      const r = Math.hypot(i + 0.5 - ci, j + 0.5 - cj) / rc;
      if (r > 1) continue;
      const keep = r < 0.6 ? 1 : 1 - (r - 0.6) / 0.4;           // the outer 40 % thins out, so the edge dissolves
      const c = j * fb.nx + i, Dq = f.den[c] / 255;
      if (!Dq) continue;
      const dd = f.dist.get(f.did[c]), K = dd.kind, Hq = f.h4[c] * 4, gm = f.ground[c] + (fb.ground_offset_m || 0), tb = K === 1 || K === 2;
      for (let q = 0; q < 4; q++) {
        if (!(tb || (K === 4 && q < 2) || ((K === 3 || K === 5) && q === 0))) continue;
        if (!(hsh(i, j, 8 * q) < Dq)) continue;
        if (keep < 1 && hsh(i, j, 48 + q) > keep) continue;
        const u1 = hsh(i, j, 8 * q + 1), u2 = hsh(i, j, 8 * q + 2), u3 = hsh(i, j, 8 * q + 3), u4 = hsh(i, j, 8 * q + 4);
        const u5 = hsh(i, j, 8 * q + 5), u6 = hsh(i, j, 8 * q + 6), u7 = hsh(i, j, 8 * q + 7);
        const sx = q & 1 ? 1 : -1, sy = q & 2 ? 1 : -1;
        let w, d, ox, oy, h;
        if (tb) { w = 125 * (0.5 + 0.38 * u1); d = 125 * (0.5 + 0.38 * u2); ox = sx * 62.5 + (u3 - 0.5) * (125 - w) * 0.8; oy = sy * 62.5 + (u4 - 0.5) * (125 - d) * 0.8; h = Hq * (0.35 + 0.65 * u5 * u5); }
        else if (K === 3) { w = 250 * (0.55 + 0.3 * u1); d = 250 * (0.35 + 0.3 * u2); ox = (u3 - 0.5) * (250 - w) * 0.6; oy = (u4 - 0.5) * (250 - d) * 0.6; h = Hq * (0.55 + 0.45 * u5); }
        else if (K === 4) { w = 105; d = 250 * (0.55 + 0.3 * u2); ox = sx * 62.5; oy = (u4 - 0.5) * (250 - d) * 0.6; h = Hq * (0.4 + 0.6 * u5); }
        else { w = 40 + 50 * u1; d = 30 + 40 * u2; ox = (u3 - 0.5) * 150; oy = (u4 - 0.5) * 150; h = Hq * (0.5 + u5); }
        if (K === 1 && u6 < 0.18) { h = Hq * (1.0 + 0.45 * u5); w *= 0.72; d *= 0.72; }
        put(i, j, ox, oy, w, d, h, (u6 - 0.5) * 2 * dd.jit, dd.pal[Math.floor(u7 * dd.pal.length)], gm);
      }
      if (K === 3 && hsh(i, j, 32) < dd.stack_p && (keep >= 1 || hsh(i, j, 52) < keep))   // the foundries' stacks
        put(i, j, (hsh(i, j, 34) - 0.5) * 180, (hsh(i, j, 35) - 0.5) * 180, 10, 10, 90 + 70 * hsh(i, j, 33), 0, f.stack, gm);
    }
  }
  f.mesh.count = n;
  f.mesh.instanceMatrix.needsUpdate = true;
  if (f.mesh.instanceColor) f.mesh.instanceColor.needsUpdate = true;
  return n;
}
function updateFabric() {
  const dist = camera.position.distanceTo(controls.target);       // site units
  const tpx = (controls.target.x / W + 0.5) * manifest.map.width_px, tpy = (controls.target.z / D + 0.5) * manifest.map.height_px;
  for (const f of fabrics) {
    const fb = f.c.fabric, span = fb.cell_m / 1000 / manifest.map.km_per_px;
    const near = dist < 0.4 && tpx > fb.origin_px[0] - 20 && tpx < fb.origin_px[0] + fb.nx * span + 20
      && tpy > fb.origin_px[1] - 20 && tpy < fb.origin_px[1] + fb.ny * span + 20;
    if (!near) { if (f.mesh) f.mesh.visible = false; continue; }
    if (f.state === "none") { loadFabric(f); continue; }
    if (f.state !== "ready") continue;
    const rKm = THREE.MathUtils.clamp(dist / S * 0.9, 3, 20);
    const key = `${Math.round(tpx * 2)},${Math.round(tpy * 2)},${Math.round(rKm)}`;   // rebuild every 0.5 km of travel or 1 km of radius
    if (key !== f.key) { f.key = key; f.count = buildFabric(f, tpx, tpy, rKm); $("s-fabric").textContent = f.count.toLocaleString(); }
    f.mesh.visible = true;
  }
}

// ---------------------------------------------------------------- floating landmarks (the Little Lake orb)
const orbOf = {};                                          // by marker id, for the place list's view of it
const orbMats = [];                                        // unlit: dimmed by night (applyDaylight)
for (const lm of manifest.landmarks ?? []) {
  const p = toWorld(lm.map_px[0], lm.map_px[1]);
  const r = lm.radius_km * lm.display_scale * S;
  // floating water: Fresnel edges, sun-side shading and a specular glint (no environment map needed)
  const orb = new THREE.Mesh(new THREE.SphereGeometry(r, 64, 32), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { water: { value: new THREE.Color(lm.colour) }, skyc: { value: sky.clone() }, sunDir: { value: sun.position.clone().normalize() } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vS; uniform vec3 sunDir;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        vS = normalize((viewMatrix * vec4(sunDir, 0.0)).xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec3 vN; varying vec3 vV; varying vec3 vS; uniform vec3 water; uniform vec3 skyc;
      void main() { vec3 n = normalize(vN), v = normalize(vV), l = normalize(vS);
        float f = pow(1.0 - max(dot(n, v), 0.0), 2.2);
        vec3 col = water * (0.35 + 0.65 * max(dot(n, l), 0.0));
        col = mix(col, skyc, f * 0.55) + vec3(1.0) * pow(max(dot(reflect(-l, n), v), 0.0), 90.0) * 1.4;
        gl_FragColor = vec4(col, mix(0.5, 0.95, f));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }` }));
  const anchor = new THREE.Group();                      // at the orb's underside; the orb itself stays round
  anchor.position.set(p.x, (Math.max(lm.ground_km, 0) + lm.clearance_km) * VEX * S, p.z);
  orb.position.y = r;
  orb.renderOrder = 3; orb.userData.landmark = lm.id; orbOf[lm.marker_id] = orb;
  orb.material.userData.base = orb.material.uniforms.water.value.clone(); orbMats.push(orb.material);
  anchor.add(orb); world.add(upright(anchor));
}

// ---------------------------------------------------------------- weather: Aldebaran's constant purple lightning
// Strikes come from data/geo/atmosphere.json (the same places as the Blender scene). Each bolt is a jagged
// additive tube regenerated on every strike, with a ground flash; the flicker schedule is random per bolt.
const weather = new THREE.Group(); world.add(weather);
const bolts = [];
for (const a of manifest.atmosphere ?? []) {
  if (a.kind !== "lightning") continue;
  const col = new THREE.Color(a.colour);
  for (const b of a.bolts) {
    const p = toWorld(b.map_px[0], b.map_px[1]);
    const g = new THREE.Group(); g.position.set(p.x, Math.max(b.ground_km, 0) * VEX * S, p.z); weather.add(g);
    const core = new THREE.MeshBasicMaterial({ color: col.clone().lerp(new THREE.Color(1, 1, 1), 0.55), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const halo = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    const flash = new THREE.Mesh(new THREE.CircleGeometry(0.35 * VEX * S, 24).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    flash.position.y = 0.002; g.add(flash);
    bolts.push({ g, core, halo, flash, h: (b.top_km - Math.max(b.ground_km, 0)) * VEX * S, next: performance.now() + Math.random() * 3000, until: 0, mesh: null });
  }
}
// ---------------------------------------------------------------- weather: the fog ring round the Sonic island
// Owner 2026-12-04: "the entire Sonic island should be encircled with a thick fog." web_fog.py places the banks over
// the sea off the island's coast: mostly flat sheets lying at their height (they read as a ring from above), with
// billows on top that face the camera (they read from low views). Both drift slowly and fade as the camera comes
// inside them. It is drawn in a pass of its own after the scene (`fogScene`, on the scene's depth: the land still hides
// it), so the sea, drawn translucent over its own depth, never covers it. Its root copies the world group's matrix
// each frame, so its heights follow the relief; a billow's own height does too.
const fogScene = new THREE.Scene();
const fogRoot = new THREE.Group(); fogRoot.matrixAutoUpdate = false; fogScene.add(fogRoot);
const fogGroup = new THREE.Group(); fogRoot.add(fogGroup);
const fogMats = [];
for (const a of manifest.atmosphere ?? []) {
  if (a.kind !== "fog ring") continue;
  const buf = new Float32Array(await (await fetch(ASSETS + a.file)).arrayBuffer());
  const F = a.floats_per_bank ?? 5, n = buf.length / F, quad = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = quad.index; g.setAttribute("position", quad.attributes.position); g.setAttribute("uv", quad.attributes.uv);
  const off = new Float32Array(n * 3), size = new Float32Array(n), ph = new Float32Array(n), kind = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = toWorld(buf[i * F], buf[i * F + 1]);
    off[i * 3] = p.x; off[i * 3 + 1] = buf[i * F + 2] * VEX * S; off[i * 3 + 2] = p.z;
    size[i] = buf[i * F + 3] * S; ph[i] = buf[i * F + 4]; kind[i] = F > 5 ? buf[i * F + 5] : 1;
  }
  g.setAttribute("offset", new THREE.InstancedBufferAttribute(off, 3));
  g.setAttribute("bank", new THREE.InstancedBufferAttribute(size, 1));
  g.setAttribute("phase", new THREE.InstancedBufferAttribute(ph, 1));
  g.setAttribute("kind", new THREE.InstancedBufferAttribute(kind, 1));
  g.instanceCount = n;
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,               // a sheet's quad lies face down
    uniforms: { uTime: { value: 0 }, uColour: { value: new THREE.Color(a.colour) }, uShade: { value: new THREE.Color(0xa7b2bd) },
                uSheet: { value: 0.42 }, uBillow: { value: 0.55 }, uDrift: { value: 0.8 * S } },
    vertexShader: `attribute vec3 offset; attribute float bank; attribute float phase; attribute float kind;
      uniform float uTime; uniform float uDrift; varying vec2 vUv; varying float vFade; varying float vPh; varying float vKind;
      void main() { vUv = uv; vPh = phase; vKind = kind;
        vec3 c = offset + vec3(sin(uTime * 0.021 + phase * 3.1), 0.0, cos(uTime * 0.017 + phase * 2.3)) * uDrift;
        float sy = length(modelMatrix[1].xyz);                 // the world's y scale: x VEX far off, true scale up close
        vec4 mv;
        if (kind < 0.5) {                                      // a sheet lying at its height
          vec4 wp = modelMatrix * vec4(c, 1.0);
          wp.xz += position.xy * bank;
          mv = viewMatrix * wp;
        } else {                                               // a billow facing the camera, as tall as the relief allows
          mv = modelViewMatrix * vec4(c, 1.0);
          mv.xy += position.xy * bank * vec2(1.0, 0.5 * clamp(sy * 1.6, 0.25, 1.0));
        }
        vFade = smoothstep(0.25 * bank, 1.2 * bank, -mv.z);
        gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColour; uniform vec3 uShade; uniform float uSheet; uniform float uBillow; uniform float uTime;
      varying vec2 vUv; varying float vFade; varying float vPh; varying float vKind;
      float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + 1.0), f.x), f.y); }
      void main() { vec2 q = vUv * 2.0 - 1.0; float r = length(q);
        vec2 np = q * 2.3 + vec2(vPh * 7.0, vPh * 3.0) + uTime * 0.01;
        float nz = 0.6 * vn(np) + 0.4 * vn(np * 2.1 + 5.0);
        float a = 1.0 - smoothstep(0.25 + 0.35 * nz, 1.0, r);
        a *= 0.55 + 0.45 * nz;
        float al = mix(uSheet, uBillow, vKind) * a * vFade;
        if (al < 0.004) discard;
        float lit = vKind < 0.5 ? 0.7 + 0.3 * nz : clamp(0.45 + 0.5 * vUv.y + 0.25 * nz, 0.0, 1.0);
        gl_FragColor = vec4(mix(uShade, uColour, lit), al);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }` });
  const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false; mesh.renderOrder = 4;
  fogGroup.add(mesh); fogMats.push(mat);
  mat.userData.base = [mat.uniforms.uColour.value.clone(), mat.uniforms.uShade.value.clone()];   // dimmed by night
}
function strike(b) {
  if (b.mesh) { b.g.remove(b.mesh); b.mesh.traverse((o) => o.geometry?.dispose()); }
  const n = 18, pts = [], jit = 0.3 * S;
  let x = 0, z = 0;
  for (let i = 0; i < n; i++) { pts.push(new THREE.Vector3(x, b.h * (1 - i / (n - 1)), z)); x += (Math.random() - 0.5) * 2 * jit; z += (Math.random() - 0.5) * 2 * jit; }
  for (let i = 0; i < n; i++) { pts[i].x -= x * i / (n - 1); pts[i].z -= z * i / (n - 1); }   // land on the strike point
  const m = new THREE.Group();
  const curve = new THREE.CatmullRomCurve3(pts, false, "catmullrom", 0);
  m.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.22 * S, 4), b.core));
  m.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 1.0 * S, 5), b.halo));
  for (let k = 0; k < 2 + (Math.random() * 3 | 0); k++) {                                      // forks
    const j = 2 + (Math.random() * (n - 8) | 0), fp = [pts[j].clone()];
    const dx = (Math.random() - 0.5) * 2, dz = (Math.random() - 0.5) * 2;
    for (let i = 1; i < 6; i++) { const q = fp[i - 1]; fp.push(new THREE.Vector3(q.x + (dx + Math.random() - 0.5) * jit, q.y - b.h / n * 0.8, q.z + (dz + Math.random() - 0.5) * jit)); }
    m.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(fp), 12, 0.12 * S, 3), b.core));
  }
  b.mesh = m; b.g.add(m);
}
function updateWeather(now) {
  if (!weather.visible) return;
  for (const b of bolts) {
    if (now >= b.next) { strike(b); b.until = now + 120 + Math.random() * 200; b.next = now + 400 + Math.random() * 2200; }
    const on = now < b.until && Math.sin(now * 0.09 + b.next) > -0.4;                      // a strike flickers 2-3 times
    if (b.mesh) b.mesh.visible = on;
    b.flash.material.opacity = on ? 0.4 : Math.max(0, b.flash.material.opacity - 0.04);
  }
}

// ---------------------------------------------------------------- markers (published records only), faction toggles
const [markers, geo] = await Promise.all([fetch("./data/markers.public.json").then((r) => r.json()), fetch("./data/marker_geo.json").then((r) => r.json())]);
const zOf = Object.fromEntries(geo.markers.map((m) => [m.id, m.elevation_km]));
// Faction colours as the site's old map drew them (FACTION_COLORS in the site's src/map/markers.ts). The owner, 2026-12-04:
// "Green: Dwarves, Red: Monk, Yellow: Sonic, Blue: Surfer, Black: Criminal, Brown: Human, and then rest whatever". A pin
// takes its first faction's colour; a place with none is Unaffiliated. Black pins get a pale rim to read against the night.
const FACTION_COLOURS = { Dwarf: "#29d17a", Monk: "#ff2e4d", Sonic: "#f2c11d", Surfer: "#2e8bff", Criminal: "#000000",
  Human: "#a9744f", Shaman: "#9b5cff", Neutral: "#c3c8d2", Unaffiliated: "#e8dcc0" };
const RIM = "#d9d3c4";
const factionsOf = (m) => m.factionAffinity.length ? m.factionAffinity : ["Unaffiliated"];
const factions = [...new Set(markers.flatMap(factionsOf))].sort();
const fColor = Object.fromEntries(factions.map((f) => [f, FACTION_COLOURS[f] ?? FACTION_COLOURS.Neutral]));
const isDark = (hex) => { const c = new THREE.Color(hex); return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.02; };
const swatch = (f) => { const sw = document.createElement("span"); sw.className = isDark(fColor[f]) ? "sw dark" : "sw"; sw.style.background = fColor[f]; return sw; };
const pins = new THREE.Group(); world.add(pins);
const headGeo = new THREE.SphereGeometry(0.018, 16, 12), poleGeo = new THREE.CylinderGeometry(0.003, 0.003, 1, 6);
const rimGeo = new THREE.SphereGeometry(0.018 * 1.38, 16, 12), rimMat = new THREE.MeshBasicMaterial({ color: RIM, side: THREE.BackSide });
const pinMeshes = [];
for (const m of markers) {
  const hex = fColor[factionsOf(m)[0]], dark = isDark(hex);
  const col = new THREE.Color(hex);
  const p = toWorld(m.x, m.y);
  const base = (zOf[m.id] ?? 0) * VEX * S;
  const top = Math.max(base, 0) + 0.12;
  const g = new THREE.Group(); g.position.set(p.x, base, p.z); g.userData = { marker: m, factions: factionsOf(m) };
  const pole = new THREE.Mesh(poleGeo, new THREE.MeshBasicMaterial({ color: dark ? RIM : col, transparent: true, opacity: 0.6 }));
  pole.scale.y = top - base; pole.position.y = (top - base) / 2;
  const head = new THREE.Mesh(headGeo, dark ? new THREE.MeshBasicMaterial({ color: col })
    : new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.8 }));
  if (dark) head.add(new THREE.Mesh(rimGeo, rimMat));
  head.position.y = top - base; head.userData.marker = m;
  g.add(pole, head); pins.add(g); pinMeshes.push(head);
}
const hidden = new Set();
for (const f of factions) {
  const l = document.createElement("label");
  l.innerHTML = `<input type="checkbox" checked> `;
  l.append(swatch(f), document.createTextNode(` ${f}`));
  l.querySelector("input").addEventListener("change", (e) => {
    e.target.checked ? hidden.delete(f) : hidden.add(f);
    for (const g of pins.children) g.visible = g.userData.factions.some((x) => !hidden.has(x));
  });
  $("factions").append(l);
}

// ---------------------------------------------------------------- territories and journeys: editable data layers
const territories = await fetch("./data/territories.json").then((r) => r.json());
// The public map (owner 2026-12-04: "remove all testing notations and options"): a layer section with nothing in it is
// left out, test journeys are not drawn, the stats panel shows only with ?stats in the address.
const hideSection = (id) => { $(id).hidden = true; $(id).previousElementSibling.hidden = true; };
if (territories.features.length) $("territories").textContent = `${territories.features.length} territories`; else hideSection("territories");
const journeys = await fetch("./data/journeys.json").then((r) => r.json());
const byId = Object.fromEntries(markers.map((m) => [m.id, m]));
const journeyGroup = new THREE.Group(); world.add(journeyGroup);
for (const j of journeys.routes) {
  if (j.status === "test") continue;
  const pts = j.stops.filter((id) => byId[id]).map((id) => { const p = toWorld(byId[id].x, byId[id].y); return new THREE.Vector3(p.x, Math.max(zOf[id] ?? 0, 0) * VEX * S + 0.05, p.z); });
  if (pts.length < 2) continue;
  const curve = new THREE.CatmullRomCurve3(pts.flatMap((p, i) => i ? [p.clone().lerp(pts[i - 1], 0.5).setY(Math.max(p.y, pts[i - 1].y) + 0.25), p] : [p]));
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(120)),
    new THREE.LineDashedMaterial({ color: j.color || "#f2e6c8", dashSize: 0.04, gapSize: 0.025 }));
  line.computeLineDistances(); line.visible = false; journeyGroup.add(line);
  const l = document.createElement("label");
  l.innerHTML = `<input type="checkbox"> ${j.title}`;
  l.querySelector("input").addEventListener("change", (e) => { line.visible = e.target.checked; });
  $("journeys").append(l);
}
if (!$("journeys").children.length) hideSection("journeys");

{
  const l = document.createElement("label");
  l.innerHTML = `<input type="checkbox" checked> Roads <span class='note'>(${Math.round(roads.meta.km).toLocaleString()} km)</span>`;
  l.querySelector("input").addEventListener("change", (e) => { roads.group.visible = e.target.checked; });
  $("roads").append(l);
}

// ---------------------------------------------------------------- flying: to a place's front, to a pin, to a point
// Owner (2026-12-04): "clicking on a point should bringing you to the point. And there should be a legend that allows you
// select a city, and selecting a city should bring you to the front of the place." A city's front is its hero view
// (views.json, scripts/web/web_05_views.py: the camera its review led with), from that camera's place, never from below
// its aim; a place with no model of its own is seen from the south. A long trip rises over the map and comes back down, the
// target easing across. Any drag, wheel turn or key hands the camera back.
const views = await fetch(ASSETS + "views.json").then((r) => (r.ok ? r.json() : { views: [] })).catch(() => ({ views: [] }));
const viewOf = Object.fromEntries(views.views.map((v) => [v.marker_id, v]));
const cityOf = (id) => cities.find((c) => c.id === id || c.id.startsWith(id + ":"));
const MIN_PITCH = THREE.MathUtils.degToRad(5);
const kmY = () => VEX * S * world.scale.y;                // true km -> world y, at the relief shown
function frameOf(m) {
  const v = viewOf[m.id], c = v && cityOf(v.city);
  if (c) {
    const k = 0.001 * S * (c.display_mode === "terrain" ? 1 : c.display_scale);
    const local = new THREE.Vector3(v.target_m[0], v.target_m[2], -v.target_m[1]);
    // from where the review camera stood: this wider lens shows all of its frame (a foreground subject too: the MDA's
    // building) and a margin; a wider review lens steps back to keep its frame whole, and a long one (50 mm and up, a
    // distant subject at the centre: the Senate, the World Bank) comes in to frame it as the review did
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const ratio = (v.sensor_mm * 9 / 32 / v.lens_mm) / half;
    const across = 0.8 * (v.sensor_mm / 2 / v.lens_mm) / (half * camera.aspect);   // a tall screen: 80 % of the frame's width
    const lens = Math.max(v.lens_mm >= 50 ? ratio : Math.max(ratio, 1), across);
    const base = Math.max(v.distance_m * k * (v.lens_mm >= 50 ? ratio : Math.max(ratio, 1)), controls.minDistance * 1.05);
    return clearBack({ at: () => { c.root.updateWorldMatrix(true, false); return c.root.localToWorld(local.clone()); },
             heading: THREE.MathUtils.degToRad(v.heading_deg), pitch: Math.max(THREE.MathUtils.degToRad(v.pitch_deg), MIN_PITCH),
             dist: Math.max(v.distance_m * k * lens, controls.minDistance * 1.05) }, base);
  }
  const orb = orbOf[m.id];
  if (orb) return { at: () => orb.getWorldPosition(new THREE.Vector3()), heading: 0, pitch: THREE.MathUtils.degToRad(12),
                    dist: orb.geometry.parameters.radius * 3.4 * acrossFit() };   // the Little Lake orb, whole, from outside it
  const p = toWorld(m.x, m.y), hKm = Math.max(zOf[m.id] ?? 0, 0), region = m.type === "territory" || m.type === "faction zone";
  const pv = PLACE_VIEW[m.id] ?? (region ? [160, 55] : [18, 28]);      // [km, degrees down]: from the south
  return clearBack({ at: () => new THREE.Vector3(p.x, hKm * kmY(), p.z), heading: 0, pitch: THREE.MathUtils.degToRad(pv[1]), dist: pv[0] * S * acrossFit() }, pv[0] * S);
}
// a view stepped back for a tall screen (dist beyond base, where the review camera stood) stops at 90 % of the way to the
// first ground between: Gloria's front, 1.9 x back, stood inside the gorge's wall
function clearBack(fr, base) {
  if (fr.dist <= base * 1.01) return fr;
  const T = fr.at(), dir = new THREE.Vector3(-Math.sin(fr.heading) * Math.cos(fr.pitch), Math.sin(fr.pitch), Math.cos(fr.heading) * Math.cos(fr.pitch));
  let t = null;
  gridsNow = true;                                         // the city's own rock counts (Gloria's gorge wall is its model)
  try { t = firstHit(T.addScaledVector(dir, base), dir, fr.dist - base); } catch (err) { console.warn("clearBack", err); }
  gridsNow = false;
  if (t != null) fr.dist = base + t * 0.9;
  return fr;
}
// places with no model whose plain view shows little (round 36): a peak from its side, a forest from above its canopy
const PLACE_VIEW = { "mt-k-rm-n": [90, 4], "oko-forest": [30, 35] };
const look = (o) => { const d = o.length(); return [Math.atan2(-o.x, o.z), Math.asin(THREE.MathUtils.clamp(o.y / d, -1, 1)), d]; };   // heading (0 north), pitch, distance
const ease = (x) => x * x * (3 - 2 * x);
let flight = null;
function flyTo(fr) {
  aimWant = null;
  const T0 = controls.target.clone(), [h0, p0, d0] = look(camera.position.clone().sub(T0));
  const T1 = fr.at(), travel = Math.hypot(T1.x - T0.x, T1.z - T0.z);
  const l0 = Math.log(d0), l1 = Math.log(fr.dist), lh = Math.log(Math.min(Math.max(d0, fr.dist, travel * 0.75), controls.maxDistance * 0.9));
  const hop = lh > Math.max(l0, l1) + 0.15;
  const dur = hop ? THREE.MathUtils.clamp(1.2 + 0.45 * (2 * lh - l0 - l1), 1.6, 5.5)
    : THREE.MathUtils.clamp(1.0 + 0.35 * Math.abs(l1 - l0) + 0.5 * travel / Math.max(d0, fr.dist), 1.0, 3.5);
  const dh = (((fr.heading - h0) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;   // the short way round
  flight = { T0, at: fr.at, h0, dh, p0, p1: fr.pitch, ph: Math.max(p0, fr.pitch, THREE.MathUtils.degToRad(48)), l0, l1, lh, hop,
             t0: performance.now(), dur: dur * 1000 };
  return dur;
}
function stepFlight(now) {
  const f = flight, t = Math.min((now - f.t0) / f.dur, 1), e = ease(t), tg = controls.target;
  tg.lerpVectors(f.T0, f.at(), f.hop ? THREE.MathUtils.smoothstep(t, 0.12, 0.88) : e);
  let lr, p;
  if (f.hop) {                                             // up over the map, then down onto the place
    const u = ease(t < 0.5 ? t * 2 : t * 2 - 1);
    lr = t < 0.5 ? f.l0 + (f.lh - f.l0) * u : f.lh + (f.l1 - f.lh) * u;
    p = t < 0.5 ? f.p0 + (f.ph - f.p0) * u : f.ph + (f.p1 - f.ph) * u;
  } else { lr = f.l0 + (f.l1 - f.l0) * e; p = f.p0 + (f.p1 - f.p0) * e; }
  const d = Math.exp(lr), h = f.h0 + f.dh * e;
  camera.position.set(tg.x - Math.sin(h) * Math.cos(p) * d, tg.y + Math.sin(p) * d, tg.z + Math.cos(h) * Math.cos(p) * d);
  if (t >= 1) flight = null;
}
controls.addEventListener("start", () => { flight = null; aimWant = null; });

// the ground under a point (world y): the terrain or a city's surface, a city's no higher than `below`; null where none
const solid = (h) => !h.object.isSprite && !h.object.material?.transparent;
function surfaceAt(x, z, below = Infinity) {
  try {                                                    // never stop the frame loop
    const y = topAt(groundMeshes(x, z, x, z), x, z, below);
    return y === -Infinity ? null : y;
  } catch (err) { console.warn("surfaceAt", err); return null; }
}

// ---------------------------------------------------------------- the place list, the lore popup, pins
const placeBtns = new Map();
const COMPACT = matchMedia("(max-width: 640px), (max-height: 500px)");   // the phone layout (index.html)
for (const [a, b] of [["places", "layers"], ["layers", "places"]])      // ... where one panel is open at a time
  $(a).addEventListener("toggle", () => { if ($(a).open && COMPACT.matches) $(b).open = false; });
let chosenId = null;                                       // the place last flown to: its pin steps aside while it is in view
function showPopup(m) {
  $("p-name").textContent = m.name;
  $("p-meta").textContent = [m.type, m.territory, factionsOf(m).join(", ")].filter(Boolean).join(" · ");
  $("p-desc").textContent = m.description || "No published description yet.";
  $("popup").style.display = "block";
}
function goTo(m) {
  const dur = flyTo(frameOf(m));
  showPopup(m); chosenId = m.id;
  for (const [id, b] of placeBtns) b.setAttribute("aria-current", id === m.id ? "true" : "false");
  placeBtns.get(m.id)?.scrollIntoView({ block: "nearest" });
  return dur;
}
{
  const byName = (a, b) => a.name.localeCompare(b.name);
  const groups = [["Cities and sites", markers.filter((m) => viewOf[m.id])], ["Regions and landmarks", markers.filter((m) => !viewOf[m.id])]];
  const heads = [];
  for (const [title, list] of groups) {
    const h = document.createElement("h2"); h.textContent = title; $("place-list").append(h);
    const items = [];
    for (const m of list.sort(byName)) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "place"; b.setAttribute("aria-current", "false");
      const sw = swatch(factionsOf(m)[0]);
      b.append(sw, document.createTextNode(m.name));
      b.addEventListener("click", () => { goTo(m); if (COMPACT.matches) { $("places").open = false; $("place-find").blur(); } });
      $("place-list").append(b); placeBtns.set(m.id, b); items.push([b, m]);
    }
    heads.push([h, items]);
  }
  const find = $("place-find");
  find.addEventListener("input", () => {
    const q = find.value.trim().toLowerCase();
    for (const [h, items] of heads) {
      let any = false;
      for (const [b, m] of items) { const on = !q || m.name.toLowerCase().includes(q); b.hidden = !on; any ||= on; }
      h.hidden = !any;
    }
  });
  find.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const first = [...placeBtns.values()].find((b) => !b.hidden);
    if (first) { e.preventDefault(); first.click(); }
  });
}
// a click on a pin (the nearest within 14 px on screen) flies to its place; the end of a drag is not a click
const pointer = new THREE.Vector2();
let downAt = null, downType = "mouse";
renderer.domElement.addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; downType = e.pointerType; });
function pinAt(e) {
  let best = null, bd = downType === "touch" ? 26 : 14;
  for (const head of pinMeshes) {
    if (!head.visible || !head.parent.visible) continue;
    const v = head.getWorldPosition(tmpV).project(camera);
    if (v.z > 1 || v.z < -1) continue;
    const d = Math.hypot((v.x + 1) / 2 * innerWidth - e.clientX, (1 - v.y) / 2 * innerHeight - e.clientY);
    if (d < bd) { bd = d; best = head.userData.marker; }
  }
  return best;
}
renderer.domElement.addEventListener("click", (e) => {
  if (downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 6) return;
  const m = pinAt(e);
  if (m) goTo(m);
});
// a double-click flies there, closer in, keeping the heading: onto a model as it stands (an underwater city too), onto
// the terrain at the sea's surface while the camera is above it (a click on open sea is not a dive to the seabed)
let lastTouchT = -1e9, tapPrev = null;
renderer.domElement.addEventListener("dblclick", (e) => {
  if (performance.now() - lastTouchT < 800 || pinAt(e)) return;   // a finger's double tap is handled below
  flyToSpot(e.clientX, e.clientY);
});
renderer.domElement.addEventListener("pointerup", (e) => {   // a double tap (one finger, still, twice within 350 ms and 30 px)
  if (e.pointerType !== "touch") return;
  const now = performance.now();
  lastTouchT = now;
  if (touchMulti || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 10) { tapPrev = null; return; }
  if (tapPrev && now - tapPrev.t < 350 && Math.hypot(e.clientX - tapPrev.x, e.clientY - tapPrev.y) < 30) {
    tapPrev = null;
    if (!pinAt(e)) flyToSpot(e.clientX, e.clientY);
  } else tapPrev = { t: now, x: e.clientX, y: e.clientY };
});
function flyToSpot(cx, cy) {
  pointer.set((cx / innerWidth) * 2 - 1, -(cy / innerHeight) * 2 + 1);
  ray.setFromCamera(pointer, camera);
  const roots = cities.filter((c) => c.root.children.length).map((c) => c.root);
  const hit = ray.intersectObjects([atlas, ...roots], true).find((h) => !h.object.material?.transparent);
  if (!hit) return;
  let onModel = false;
  for (let o = hit.object; o && !onModel; o = o.parent) onModel = roots.includes(o);
  const [h, p, d] = look(camera.position.clone().sub(controls.target));
  const { x, z } = hit.point, yKm = (!onModel && hit.point.y < 0 && camera.position.y >= 0 ? 0 : hit.point.y) / kmY();
  flyTo({ at: () => new THREE.Vector3(x, yKm * kmY(), z), heading: h, pitch: p, dist: Math.max(d * 0.45, controls.minDistance * 2) });
}

// ---------------------------------------------------------------- looking round (owner, 2026-12-04)
// "I just need the free range motion with the mouse pad back so I can have full control of the camera. Like in deep
// water if I move forward from the hero shot it places me above the temple. So I need to be able to redirect the camera
// back down so i can navigate." A drag turns the view where the camera stands: round, down to straight down and up to
// 45 degrees (the view follows the pointer). Shift+drag or a right-drag orbits round what it looks at, as a plain drag
// did before; Ctrl+drag pans; the wheel closes in on what it looks at. After a look, and while the keys fly, the view's
// aim (the controls' target) settles onto whatever lies under the screen's centre, so the wheel and an orbit work on that.
const LOOK = THREE.MathUtils.degToRad(0.22), LOOK_UP = THREE.MathUtils.degToRad(45), LOOK_DOWN = THREE.MathUtils.degToRad(88);
controls.maxPolarAngle = Math.PI / 2 + LOOK_UP + 0.02;    // the camera may sit below its aim: looking up at a tower
controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;          // a right-drag (a two-finger click-drag on a pad) orbits
const tmpD = new THREE.Vector3();
function viewAngles() {                                    // the view's heading (0 north, 90 east), pitch (up +) and aim distance
  const o = tmpD.copy(controls.target).sub(camera.position), d = o.length();
  return [Math.atan2(o.x, -o.z), Math.asin(THREE.MathUtils.clamp(o.y / d, -1, 1)), d];
}
function setView(h, p, d) {                                // the aim from the camera: the camera stays where it is
  const c = camera.position;
  controls.target.set(c.x + Math.sin(h) * Math.cos(p) * d, c.y + Math.sin(p) * d, c.z - Math.cos(h) * Math.cos(p) * d);
}
let looking = null, aimWant = null;
// Touch (the mobile round, 2026-12-04): one finger looks round from the camera, the scene following the finger as a
// phone's panoramas do; two fingers pinch to zoom on what the view meets and drag to orbit round it (the controls); the
// fly pad's ▲ ▼ fly the way the view looks. A second finger ends the look until every finger is up.
controls.touches.ONE = -1;                                 // ours
controls.touches.TWO = THREE.TOUCH.DOLLY_ROTATE;
const touchIds = new Set();
let touchMulti = false;
addEventListener("pointerdown", (e) => {                   // before the controls see it (capture, on the window)
  if (e.target !== renderer.domElement) return;
  if (e.pointerType === "touch") {
    touchIds.add(e.pointerId);
    if (touchIds.size === 1) {
      touchMulti = false; flight = null; aimWant = null;
      looking = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, grab: true };
    } else {
      touchMulti = true;
      if (looking) { const moved = looking.moved; looking = null; if (moved) aimAtView(); }
    }
    return;
  }
  if (e.button !== 0) return;
  if (e.shiftKey) { controls.mouseButtons.LEFT = THREE.MOUSE.PAN; return; }        // the controls orbit on PAN + Shift
  if (e.ctrlKey || e.metaKey) { controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE; return; }   // ... and pan on ROTATE + Ctrl
  controls.mouseButtons.LEFT = -1;                         // a plain drag is ours
  flight = null; aimWant = null;
  looking = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
}, true);
addEventListener("pointermove", (e) => {
  if (!looking || e.pointerId !== looking.id) return;
  const dx = e.clientX - looking.x, dy = e.clientY - looking.y;
  looking.x = e.clientX; looking.y = e.clientY;
  if (!dx && !dy) return;
  looking.moved = true;
  const [h, p, d] = viewAngles();
  // a finger drags the scene: the point under it stays under it (the lens's degrees per pixel), so the view turns the other way
  const k = looking.grab ? -THREE.MathUtils.degToRad(camera.fov / innerHeight) : LOOK;
  setView(h + dx * k, THREE.MathUtils.clamp(p - dy * k, -LOOK_DOWN, LOOK_UP), d);
});
const endLook = (e) => {
  if (!looking || e.pointerId !== looking.id) return;
  const moved = looking.moved;
  looking = null;
  if (moved) aimAtView();
};
const endPointer = (e) => { if (e.pointerType === "touch") touchIds.delete(e.pointerId); endLook(e); };
addEventListener("pointerup", endPointer);
addEventListener("pointercancel", endPointer);
// what the view meets within reach (half as far again as the view would travel to reach the level of the ground below
// the camera, looking at least 4 degrees down; the sea floor included): the aim eases to it (or to that reach), so the
// pace, the relief and the LODs follow what is being looked at, and the aim never runs off to the horizon
let above = null;                                          // the camera's height over the ground below it (site units)
const MIN_DOWN = Math.sin(THREE.MathUtils.degToRad(4));
const aimDir = new THREE.Vector3();
function aimAtView() {
  const cam = camera.position, g = surfaceAt(cam.x, cam.z, cam.y);
  above = Math.max(cam.y - (g ?? 0), controls.minDistance);
  const down = Math.max(-Math.sin(viewAngles()[1]), MIN_DOWN);
  const reach = THREE.MathUtils.clamp(1.5 * above / down, controls.minDistance * 2, controls.maxDistance * 0.9);
  let hit = null;
  try { hit = firstHit(cam, aimDir.copy(controls.target).sub(cam).normalize(), reach); } catch (err) { console.warn("aimAtView", err); }
  aimWant = Math.max(hit ?? reach, controls.minDistance * 1.05);
}
function stepAim(dt) {
  if (aimWant == null || looking) return;
  const [h, p, d] = viewAngles(), r = Math.log(aimWant / d);
  if (Math.abs(r) < 0.01) { setView(h, p, aimWant); aimWant = null; return; }
  setView(h, p, d * Math.exp(r * Math.min(1, dt / 0.18)));
}
// the camera stays clear of the ground whatever moved it (the keys, a look, an orbit, the wheel), on each frame it moved:
// above the terrain, and above a city's surface just under it (or one it has dipped into), not one far overhead
const lastCam = new THREE.Vector3(Infinity, 0, 0);
function keepClear() {
  const cam = camera.position;
  if (flight || cam.equals(lastCam)) return;
  const clear = Math.max(cam.distanceTo(controls.target) * 0.03, 0.00005), g = surfaceAt(cam.x, cam.z, cam.y + clear);
  if (g != null && cam.y < g + clear) cam.y = g + clear;
  above = Math.max(cam.y - (g ?? 0), controls.minDistance);
  lastCam.copy(cam);
}

// ---------------------------------------------------------------- the keys: turn and fly (owner, 2026-12-04)
// "If I push left arrow it should turn the camera left, right should turn the camera right. Forward and back should move
// the camera forward and back." Left and right turn the view where the camera stands; up and down fly the camera the
// way it looks (down to the temple when it looks down), at a pace set by the distance to what it looks at, so it slows
// as it closes in, and by its height (no faster than about twice its height a second). It stays over the map.
// W A S D do the same; Shift is faster.
const KEYS = { ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right", ArrowUp: "fwd", KeyW: "fwd", ArrowDown: "back", KeyS: "back" };
const held = new Set();
let fast = false, groundT = 0;
addEventListener("keydown", (e) => {
  fast = e.shiftKey;
  if (e.ctrlKey || e.metaKey || e.altKey || e.target?.closest?.("input, textarea, select, [contenteditable]")) return;
  const k = KEYS[e.code];
  if (!k) return;
  e.preventDefault(); held.add(k); flight = null;
});
addEventListener("keyup", (e) => { fast = e.shiftKey; const k = KEYS[e.code]; if (k) held.delete(k); });
addEventListener("blur", () => held.clear());
const TURN = THREE.MathUtils.degToRad(55), PACE = 0.55;   // a second: 55 degrees; 0.55 x the distance to what it looks at
// the fly pad (touch screens, index.html): hold ▲ or ▼ to fly as ↑ ↓ do; held for more than 1.5 s it goes faster
let padSince = null;
for (const b of document.querySelectorAll("#flypad button")) {
  const k = b.dataset.k;
  const up = () => { held.delete(k); if (!held.has("fwd") && !held.has("back")) padSince = null; };
  b.addEventListener("pointerdown", (e) => { e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch {} held.add(k); flight = null; padSince ??= performance.now(); });
  for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(t, up);
  b.addEventListener("contextmenu", (e) => e.preventDefault());
}
function stepKeys(dt, now) {
  if (!held.size) return;
  const turn = ((held.has("right") ? 1 : 0) - (held.has("left") ? 1 : 0)) * TURN * dt * (fast ? 1.8 : 1);
  if (turn) { const [h, p, d] = viewAngles(); setView(h + turn, p, d); }
  const mv = (held.has("fwd") ? 1 : 0) - (held.has("back") ? 1 : 0);
  if (mv) {
    const cam = camera.position, tg = controls.target, dir = tmpD.copy(tg).sub(cam), d = dir.length();
    dir.divideScalar(d);
    const quick = fast || (padSince != null && now - padSince > 1500);
    const step = mv * PACE * (quick ? 3 : 1) * dt * Math.min(d, 4 * (above ?? d));
    cam.addScaledVector(dir, step); tg.addScaledVector(dir, step);
    const ox = THREE.MathUtils.clamp(cam.x, -0.55 * W, 0.55 * W) - cam.x, oz = THREE.MathUtils.clamp(cam.z, -0.55 * D, 0.55 * D) - cam.z;
    if (ox || oz) { cam.x += ox; cam.z += oz; tg.x += ox; tg.z += oz; }
    if (now - groundT > 90) { groundT = now; aimAtView(); }
  }
}
if (bolts.length) {
  const lab = document.createElement("label"); lab.style.display = "block";
  lab.innerHTML = '<input type="checkbox" checked> Aldebaran lightning';
  lab.querySelector("input").addEventListener("change", (e) => { weather.visible = e.target.checked; });
  $("weather").append(lab);
}
if (fogMats.length) {
  const lab = document.createElement("label"); lab.style.display = "block";
  lab.innerHTML = '<input type="checkbox" checked> Fog round the Sonic island';
  lab.querySelector("input").addEventListener("change", (e) => { fogGroup.visible = e.target.checked; });
  $("weather").append(lab);
}
if (!bolts.length && !fogMats.length) $("weather").textContent = "None.";
$("popup-close").addEventListener("click", () => {
  $("popup").style.display = "none"; chosenId = null;
  for (const b of placeBtns.values()) b.setAttribute("aria-current", "false");
});

// ---------------------------------------------------------------- the visitor's time of day (owner, 2026-12-04: "add a
// feature that maps the time of day to the users time"). daylight.js turns the visitor's clock into the sun (or moon), the
// sky and fog, the ambient light and the night's lamps and stars; it is re-read every 30 s and whenever the page is shown
// again. ?time=21:30 in the address sets the clock (for checks); window.__atlasTime("21:30") does the same.
const stars = makeStars(); scene.add(stars);
let timeOverride = /^\d{1,2}:\d{2}$/.test(new URLSearchParams(location.search).get("time") ?? "") ? new URLSearchParams(location.search).get("time") : null;
function applyDaylight() {
  const date = new Date();
  if (timeOverride) { const [h, m] = timeOverride.split(":").map(Number); date.setHours(h, m, 0, 0); }
  const L = lightAt(date);
  lightNow = L;
  SUN_DIR.copy(L.dir);
  sun.color.copy(L.lightColour); sun.intensity = L.lightIntensity;
  hemi.color.copy(L.hemiSky); hemi.groundColor.copy(L.hemiGround); hemi.intensity = L.hemiIntensity;
  sky.copy(L.sky); deepNow.copy(DEEP).multiplyScalar(L.level);
  water.setLight(sky, L.level); roads.setLight(L.level);
  uNight.value = L.night;
  for (const m of orbMats) {
    m.uniforms.water.value.copy(m.userData.base).multiplyScalar(L.level); m.uniforms.skyc.value.copy(sky); m.uniforms.sunDir.value.copy(L.dir);
  }
  for (const m of fogMats) {
    m.uniforms.uColour.value.copy(m.userData.base[0]).multiplyScalar(L.level); m.uniforms.uShade.value.copy(m.userData.base[1]).multiplyScalar(L.level);
  }
  for (const m of metalMats) m.envMapIntensity = L.level;
  stars.material.opacity = L.stars; stars.visible = L.stars > 0.01;
  party.setNight(L.night);
  shadowDirty = true;
  $("light").textContent = `Lit for your local time: ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, ${phaseOf(date, L.elevation)}.`;
}
applyDaylight();
setInterval(applyDaylight, 30000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) applyDaylight(); });
window.__atlasTime = (hhmm) => { timeOverride = hhmm || null; applyDaylight(); return { elevation: lightNow.elevation, night: lightNow.night }; };

// ---------------------------------------------------------------- loop + stats
addEventListener("resize", () => { camera.aspect = innerWidth / innerHeight; camera.fov = fovFor(camera.aspect); camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); });
let frames = 0, fpsT = performance.now(), slowT = 0, first = true;
function updateRelief() {
  const vs = reliefAt(camera.position.distanceTo(controls.target)), ratio = vs / world.scale.y;
  if (Math.abs(ratio - 1) < 1e-4) return;
  const dy = controls.target.y * (ratio - 1);             // the target rides the ground as it settles; the view keeps its offset
  controls.target.y += dy; camera.position.y += dy;
  world.scale.y = vs;
  cityRelief();
  for (const [o, sy] of uprights) o.scale.y = sy / vs;
  fabricK.value = 1 / (VEX * vs);
  $("s-relief").textContent = `x${(vs * VEX).toFixed(1)}`;
}
let lastT = performance.now();
try { await renderer.compileAsync(scene, camera); } catch (err) { console.warn("compileAsync", err); }   // the rest of the start
renderer.setAnimationLoop(() => {
  const t0 = performance.now(), dt = Math.min((t0 - lastT) / 1000, 0.1);
  lastT = t0;
  updateRelief();
  if (flight) stepFlight(t0); else { stepKeys(dt, t0); stepAim(dt); keepClear(); }
  if (warmQ.length) warmFor(2.5);                          // the ground grids, a slice a frame
  controls.update();
  roads.update();
  updateSun(camera.position.distanceTo(controls.target), performance.now());
  {                                                        // the near plane follows the camera in (reversed depth keeps the far terrain steady)
    const nearW = THREE.MathUtils.clamp(camera.position.distanceTo(controls.target) * 0.05, 0.00002, 0.002);
    if (Math.abs(camera.near - nearW) > nearW * 0.1) { camera.near = nearW; camera.updateProjectionMatrix(); }
  }
  const now = performance.now();
  if (now - slowT > 250) { slowT = now; updateRegions(); updateCity(); updateFabric(); evictLods(now); }
  updateWeather(now);
  for (const m of fogMats) m.uniforms.uTime.value = now / 1000;
  updateLifts(now);
  water.update(now);
  party.update(now);
  for (const g of pins.children) {                         // near-constant screen size, upright whatever the relief
    const d = camera.position.distanceTo(g.getWorldPosition(tmpV)), k = THREE.MathUtils.clamp(d * 0.11, 0.0005, 1);
    g.scale.set(k, k / world.scale.y, k);
    // out of the way up close: a pin within ~3 km of the camera, and the chosen place's own pin while it is in view (round 36)
    const away = d < 0.03 || (g.userData.marker.id === chosenId && d < 0.6);
    for (const ch of g.children) ch.visible = !away;
  }
  seaClear.value = 1 - THREE.MathUtils.smoothstep(camera.position.distanceTo(controls.target), 0.8, 2.5);
  if (stars.visible) stars.position.copy(camera.position);
  if (camera.position.y < 0) {                              // under the sea: deep water instead of the sky
    scene.background = deepNow; scene.fog.color.copy(deepNow); scene.fog.near = 0; scene.fog.far = 0.3;
  } else {
    scene.background = sky; scene.fog.color.copy(sky);
    scene.fog.near = camera.position.y * 2.5; scene.fog.far = camera.position.y * 14 + 6;
  }
  renderer.render(scene, camera);
  if (fogGroup.visible && fogGroup.children.length && camera.position.y >= 0) {   // the fog ring, over the sea
    fogRoot.matrix.copy(world.matrixWorld); fogRoot.matrixWorldNeedsUpdate = true;
    renderer.autoClear = false; renderer.render(fogScene, camera); renderer.autoClear = true;
  }
  if (first) { first = false; stats.timings.firstFrame = now - T0; $("t-first").textContent = ms(); }
  frames++;
  if (now - fpsT > 1000) {
    const info = renderer.info;
    stats.fps = Math.round(frames * 1000 / (now - fpsT)); frames = 0; fpsT = now;
    stats.triangles = info.render.triangles; stats.calls = info.render.calls;
    stats.textures = info.memory.textures; stats.geometries = info.memory.geometries;
    stats.heapMB = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null;
    $("s-fps").textContent = stats.fps; $("s-tris").textContent = stats.triangles.toLocaleString();
    $("s-calls").textContent = stats.calls; $("s-mem").textContent = `${stats.textures} / ${stats.geometries}`;
  }
});
// test hook: fly the camera (used by the headless measurement script)
window.__atlasFly = (px, py, height, dist, liftKm = 0) => {   // liftKm: aim above the ground (sea level at sea)
  const p = toWorld(px, py);
  controls.target.set(p.x, (liftKm ? Math.max(groundAt(p.x, p.z), 0) : groundAt(p.x, p.z)) + liftKm * VEX * S * world.scale.y, p.z);
  camera.position.set(p.x, controls.target.y + height, p.z + dist);
};
window.__atlasGo = (id) => { const m = byId[id]; return m ? goTo(m) : null; };   // fly to a place's front; the flight's seconds
window.__atlasFlying = () => !!flight;
window.__atlasGridsPending = () => warmQ.length;                // ground grids still to build (the tests wait on it)
window.__atlasPinAt = (id) => {                            // a pin's head on screen (CSS px), for the tests
  const head = pinMeshes.find((h) => h.userData.marker.id === id);
  if (!head) return null;
  const v = head.getWorldPosition(new THREE.Vector3()).project(camera);
  return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight];
};
window.__atlasLook = () => {                               // the view: target (map px, true km), heading and pitch (deg), distance (km)
  const tg = controls.target, [h, p, d] = look(camera.position.clone().sub(tg));
  return { px: +((tg.x / W + 0.5) * manifest.map.width_px).toFixed(2), py: +((tg.z / D + 0.5) * manifest.map.height_px).toFixed(2),
           km: +(tg.y / kmY()).toFixed(3), heading: +((THREE.MathUtils.radToDeg(h) + 360) % 360).toFixed(1),
           pitch: +THREE.MathUtils.radToDeg(p).toFixed(1), dist_km: +(d / S).toFixed(3), cam_km: +(camera.position.y / kmY()).toFixed(3),
           above_km: above == null ? null : +(above / kmY()).toFixed(3), aim_want_km: aimWant == null ? null : +(aimWant / S).toFixed(3) };
};
// A place in the address (#port-troy): fly to it, at load and whenever the address changes (the website's links to
// "see it in 3D" set it).
function goToHash() {
  const m = byId[decodeURIComponent(location.hash.slice(1))];
  if (m) goTo(m);
}
addEventListener("hashchange", goToHash);
goToHash();
toPage("ready");
window.__atlasYaw = (deg) => {   // turn the camera about its target: 0 looks north (from the south), 90 looks east
  const a = -deg * Math.PI / 180, o = camera.position.clone().sub(controls.target);
  camera.position.set(controls.target.x + o.x * Math.cos(a) + o.z * Math.sin(a), camera.position.y,
                      controls.target.z - o.x * Math.sin(a) + o.z * Math.cos(a));
  return 1;
};

// ---------------------------------------------------------------- measurement hooks (used by scripts/web/web_03_measure.mjs)
window.__atlasGpuEstimate = () => {
  const geos = new Set(), texs = new Set();
  scene.traverse((o) => {
    if (!o.isMesh || !o.visible) return;
    geos.add(o.geometry);
    for (const k of ["map", "emissiveMap"]) if (o.material?.[k]) texs.add(o.material[k]);
  });
  let g = 0, t = 0;
  for (const geo of geos) { for (const a of Object.values(geo.attributes)) g += a.array.byteLength; if (geo.index) g += geo.index.array.byteLength; }
  for (const tx of texs) { const im = tx.image; if (im) t += im.width * im.height * 4 * 1.33; }
  return { geometryMB: +(g / 1e6).toFixed(1), textureMB: +(t / 1e6).toFixed(1), geometries: geos.size, textures: texs.size };
};
window.__atlasMemAll = () => {                             // everything held, shown or not (cached LODs too): the memory tests
  const geos = new Set(), texs = new Set(), arrs = new Set();
  const walk = (root) => root?.traverse((o) => {
    if (o.geometry) geos.add(o.geometry);
    for (const m of [o.material].flat()) if (m) for (const v of Object.values(m)) if (v?.isTexture) texs.add(v);
  });
  walk(scene); for (const c of cities) for (const g of c.lods) walk(g);
  let g = 0, t = 0;
  let gpu = 0;
  for (const geo of geos) for (const a of [...Object.values(geo.attributes), geo.index]) {
    const arr = a?.isInterleavedBufferAttribute ? a.data.array : a?.array;
    if (arr && !arrs.has(arr)) { arrs.add(arr); g += arr.byteLength; }
    gpu += arr?.byteLength ?? a?.gpuBytes ?? 0;
  }
  for (const tx of texs) { const im = tx.image; if (im?.width) t += im.width * im.height * 4 * (tx.generateMipmaps !== false ? 1.33 : 1); }
  return { geometryMB: +(g / 1e6).toFixed(1), uploadedMB: +(gpu / 1e6).toFixed(1), textureMB: +(t / 1e6).toFixed(1), geometries: geos.size, textures: texs.size,
    gpu: { ...renderer.info.memory }, lite: LITE, dropped: stats.lodsDropped || 0, dracoRecycled: stats.dracoRecycled || 0, lod0: cities.filter((c) => c.lods[0]).length, lod1: cities.filter((c) => c.lods[1]).length,
    regions: regions.filter((r) => r.state === "ready").length };
};
window.__atlasMemDetail = () => {                          // where it goes: by attribute, by city LOD, by top-level group
  const mb = (n) => +(n / 1e6).toFixed(1);
  const geoBytes = (root, seen) => { let n = 0; root?.traverse((o) => { const g = o.geometry; if (!g || seen.has(g)) return; seen.add(g);
    for (const a of [...Object.values(g.attributes), g.index]) if (a) n += (a.isInterleavedBufferAttribute ? a.data.array : a.array)?.byteLength || 0; }); return n; };
  const attrs = {}, seen = new Set(), seenA = new Set();
  const all = [scene, ...cities.flatMap((c) => c.lods)];
  for (const r of all) r?.traverse((o) => { const g = o.geometry; if (!g || seen.has(g)) return; seen.add(g);
    for (const [k, a] of Object.entries(g.attributes)) { const arr = a.isInterleavedBufferAttribute ? a.data.array : a.array; if (!arr || seenA.has(arr)) continue; seenA.add(arr);
      const key = `${k} ${arr.constructor.name.replace("Array", "")}x${a.itemSize}`; attrs[key] = (attrs[key] || 0) + arr.byteLength; }
    if (g.index && !seenA.has(g.index.array)) { seenA.add(g.index.array); const key = `index ${g.index.array.constructor.name.replace("Array", "")}`; attrs[key] = (attrs[key] || 0) + g.index.array.byteLength; }
    if (!g.index) attrs["(non-indexed geometries)"] = (attrs["(non-indexed geometries)"] || 0) + 1; });
  for (const k in attrs) if (!k.startsWith("(")) attrs[k] = mb(attrs[k]);
  const byCity = cities.map((c) => [c.id, c.lods.map((g) => g ? mb(geoBytes(g, new Set())) : 0)]).filter(([, l]) => l.some(Boolean));
  const groups = scene.children.map((o) => [o.name || o.type, mb(geoBytes(o, new Set()))]);
  const atl = atlas.children.map((o) => [o.name || o.type, mb(geoBytes(o, new Set()))]).sort((x, y) => y[1] - x[1]).slice(0, 12);
  return { attrs, byCity, groups, atlas: atl };
};
window.__atlasPinScreen = (id) => {
  const head = pinMeshes.find((m) => m.userData.marker.id === id);
  if (!head) return null;
  const v = head.getWorldPosition(new THREE.Vector3()).project(camera);
  return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight, visible: head.parent.visible };
};
window.__atlasVisiblePins = () => pins.children.filter((g) => g.visible).length;
window.__atlasRenderer = () => {
  const gl = renderer.getContext(); const ext = gl.getExtension("WEBGL_debug_renderer_info");
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
};
window.__atlasFabric = () => fabrics.map((f) => ({ id: f.c.id, state: f.state, count: f.mesh?.visible ? f.mesh.count : 0 }));
window.__atlasRelief = () => +(world.scale.y * VEX).toFixed(2);   // the current height stretch (VEX far, 1 close)
window.__atlasCity = (id = "tarkana") => {                 // a city in pieces gives each piece's LOD
  const m = cities.filter((c) => c.id === id || c.id.startsWith(id + ":"));
  return m.length === 0 ? null : m.length === 1 ? m[0].lod : m.map((c) => c.lod);
};
window.__atlasBolts = () => bolts.filter((b) => b.mesh?.visible).length;
window.__atlasRoads = (on) => { if (on !== undefined) roads.group.visible = !!on; return { km: roads.meta.km, visible: roads.group.visible }; };

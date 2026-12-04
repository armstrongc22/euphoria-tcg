// The road network (round 34). Ribbons draped on the terrain the browser shows (scripts/web/web_02_roads.py raycast
// every point onto both the overview and the detail meshes; a point takes the detail height while its region's detail
// file is loaded). Up close a road is its true width (14 m main, 10 m other) in dusty earth with darker verges; from
// afar it never thins below about two pixels and reads as a pale line, like a map's. Points are 0.1 km apart.
import * as THREE from "three";

const HALF_KM = { main: 0.007, road: 0.005 };      // true half-widths
const HALF_PX = { main: 1.3, road: 0.9 };          // the least half-width on screen (CSS px)

const VERT = /* glsl */ `
attribute vec2 aDir;
attribute float aSide;
attribute vec2 aHalf;
attribute float aDeck;
uniform float uPxWorld;
uniform float uPull;
varying float vSide;
varying float vDeck;
varying float vPx;
#include <fog_pars_vertex>
void main() {
  vec4 wc = modelMatrix * vec4(position, 1.0);
  vec3 dW = (modelMatrix * vec4(aDir.x, 0.0, aDir.y, 0.0)).xyz;
  vec2 t = normalize(dW.xz);
  vec2 n = vec2(-t.y, t.x);
  float dist = length(cameraPosition - wc.xyz);
  float kmW = length(modelMatrix[0].xyz);
  float pxW = uPxWorld * dist;
  float h = max(aHalf.x * kmW, aHalf.y * pxW);
  wc.xz += n * aSide * h;
  vec4 mvPosition = viewMatrix * wc;
  mvPosition.xyz *= (1.0 - uPull);                 // a hair towards the camera: no fighting with the terrain
  gl_Position = projectionMatrix * mvPosition;
  vSide = aSide; vDeck = aDeck; vPx = h / pxW;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */ `
uniform vec3 uFar;
uniform vec3 uNear;
uniform vec3 uVerge;
uniform vec3 uDeck;
uniform float uLevel;
varying float vSide;
varying float vDeck;
varying float vPx;
#include <fog_pars_fragment>
void main() {
  float near = smoothstep(2.5, 7.0, vPx);
  vec3 c = mix(uNear, uVerge, smoothstep(0.6, 0.95, abs(vSide)));
  c = mix(uFar, c, near);
  c = mix(c, uDeck, vDeck);
  gl_FragColor = vec4(c * uLevel, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

export async function makeRoads({ ASSETS, atlas, VEX, regions, camera }) {
  const meta = await (await fetch(ASSETS + "roads.json")).json();
  const buf = new Float32Array(await (await fetch(ASSETS + "roads.bin")).arrayBuffer());
  const F = meta.floats_per_point, N = meta.points;
  const pos = new Float32Array(N * 6), dir = new Float32Array(N * 4), side = new Float32Array(N * 2);
  const half = new Float32Array(N * 4), deck = new Float32Array(N * 2);
  const idx = [];
  const byRegion = new Map();                      // region index -> point indices
  let p0 = 0;
  for (const r of meta.roads) {
    const water = new Set(r.water || []);
    for (let i = 0; i < r.n; i++) {
      const k = p0 + i, b = k * F;
      const a = Math.max(i - 1, 0), c = Math.min(i + 1, r.n - 1);
      let dx = buf[(p0 + c) * F] - buf[(p0 + a) * F], dz = buf[(p0 + c) * F + 1] - buf[(p0 + a) * F + 1];
      const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
      for (let s = 0; s < 2; s++) {
        const v = 2 * k + s;
        pos[3 * v] = buf[b]; pos[3 * v + 1] = buf[b + 2]; pos[3 * v + 2] = buf[b + 1];
        dir[2 * v] = dx; dir[2 * v + 1] = dz; side[v] = s ? 1 : -1;
        half[2 * v] = HALF_KM[r.class] ?? HALF_KM.road; half[2 * v + 1] = HALF_PX[r.class] ?? HALF_PX.road;
        deck[v] = water.has(i) ? 1 : 0;
      }
      const reg = buf[b + 4];
      if (reg >= 0) { if (!byRegion.has(reg)) byRegion.set(reg, []); byRegion.get(reg).push(k); }
      if (i < r.n - 1) { const v = 2 * k; idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2); }
    }
    p0 += r.n;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aDir", new THREE.BufferAttribute(dir, 2));
  geo.setAttribute("aSide", new THREE.BufferAttribute(side, 1));
  geo.setAttribute("aHalf", new THREE.BufferAttribute(half, 2));
  geo.setAttribute("aDeck", new THREE.BufferAttribute(deck, 1));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
    uPxWorld: { value: 0.001 }, uPull: { value: 0.004 },
    uFar: { value: new THREE.Color("#f1e7cc") }, uNear: { value: new THREE.Color("#9a8866") },   // unlit: darker than its look
    uVerge: { value: new THREE.Color("#5f5240") }, uDeck: { value: new THREE.Color("#7d7a74") }, uLevel: { value: 1 },
  }]);
  const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms, fog: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.renderOrder = 1;
  const group = new THREE.Group();
  group.scale.set(1, VEX, 1);                      // like the terrain's nodes: true km, the stretch on the node
  group.add(mesh);
  atlas.add(group);

  const shown = regions.map(() => false);          // which regions show their detail mesh
  const setRegion = (ri, detail) => {
    const pts = byRegion.get(ri); if (!pts) return;
    for (const k of pts) { const h = buf[k * F + (detail ? 3 : 2)]; pos[6 * k + 1] = h; pos[6 * k + 4] = h; }
    geo.attributes.position.needsUpdate = true;
  };
  return {
    group, meta,
    setLight(lvl) { uniforms.uLevel.value = lvl; },   // the visitor's time of day (daylight.js)
    update() {
      uniforms.uPxWorld.value = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / innerHeight;
      regions.forEach((r, i) => {
        const d = r.state === "ready";
        if (d !== shown[i]) { shown[i] = d; setRegion(i, d); }
      });
    },
  };
}

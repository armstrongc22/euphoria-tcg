// Living Atlas: the criminal party cities, by night and by day. The owner, 2026-12-04: "give Tortuga, Porta Carnage, and
// Terraville the criminal nightlife/persistent party atmosphere. Tortuga and Porta Carnage's lights should match their
// reference and Tortuga should have some fireworks popping and if you could have Porta Carnage's ferris wheels spinning".
//
// Everything here is drawn in the browser over the cities' own models; no city's shape changes.
//   - Their lights take their true colours. The models' emissive materials (neon_*, glow_*, laser) carry glTF strengths of
//     6-10, which tone mapping turned to plain white (Porta Carnage's neon was all white); here they are lit at strengths
//     that keep their hue, on a dark tube, a little brighter by night, the neon breathing gently.
//   - A soft glow round every light (additive sprites scattered over the lit surfaces, by area), strong by night and faint
//     by day: the haze of light in the art, which the renderer has no bloom for.
//   - Their windows stay lit round the clock, with magenta, violet and cyan among the warm lamps (facade.js, party).
//   - Tortuga: fireworks over the town, a shell rising and bursting every second or so (peonies, rings, gold willows).
//   - Porta Carnage: the two Ferris wheels turn (the model's ferris_<i> objects turn about their hub; the gondolas,
//     ferris_<i>_car_<j>, ride round with them and hang level). Built by city_portacarnage.py.
//   - Terraville: searchlights sweep the sky from Sweet Brooklyn's eight light towers and from the theme park, by night,
//     and festoon bulbs chase round its Ferris wheel's rims and spokes (city_terraville.py ferris(): the park's middle,
//     R 45 m, hub 54 m up, in the plane of the compound's v axis). Its 20 turrets' red lasers scan, day and night
//     (2026-12-05: the model's fixed beams, and Sweet Brooklyn's fixed light-tower beams, were "stale" and are gone).
import * as THREE from "three";

export const PARTY = {
  tortuga: { fireworks: { floor: 793, centre: [0, 40], half: [560, 520], height: [110, 230] } },
  portacarnage: {},
  terraville: { searchlights: true, lasers: { col: 0xff2a1e, len: 650 }, festoon: { centre: [631.5, -1241.5], r: 45, hubUp: 54, rimOff: 2.6 } },
};
const EMIT = /^M_City_(neon_[a-z]+|glow_warm|glow_white|laser)(\.\d+)?$/;
//            emissive strength (by night), glow sprite size m, sprite alpha, spacing m (one sprite per spacing^2 of surface)
const KIND = { neon: [1.15, 16, 0.17, 5.5], glow_warm: [1.35, 9, 0.22, 6.5], glow_white: [1.1, 12, 0.17, 7.5], laser: [1.9, 14, 0.18, 10.0] };
const kindOf = (nm) => { const m = EMIT.exec(nm); return m ? (m[1].startsWith("neon") ? "neon" : m[1]) : null; };

export function makeParty({ world, camera, renderer, lite = false, coarse = false, off = false }) {
  const uI = { value: 0.4 }, uTime = { value: 0 }, uPx = { value: 800 };
  let night = 0;
  const T0 = performance.now();
  const mats = new Set();                                  // the party cities' lit materials
  const wheels = [];                                       // turning Ferris wheels
  const extras = [];                                       // fireworks and searchlights: { c, group, update }
  const cap = lite ? 400 : coarse ? 700 : 2000;            // glow sprites per lit mesh
  const maxPx = coarse ? 30 : 44;                          // a glow sprite's largest size on screen (overdraw)
  const fogU = () => THREE.UniformsUtils.clone(THREE.UniformsLib.fog);

  // ------------------------------------------------------------------ the lit materials: true colour
  function light(m, kind) {
    if (m.userData.party) return;
    m.userData.party = { kind, base: KIND[kind][0], ph: Math.random() * 6.283 };
    m.color.setRGB(0.03, 0.03, 0.03);                      // a dark tube under its light (the vertex colour was white)
    mats.add(m);
  }
  function setLevels(t) {
    for (const m of mats) {
      const p = m.userData.party;
      const breathe = p.kind === "neon" ? 0.9 + 0.1 * Math.sin(t * 1.7 + p.ph) : 1;
      m.emissiveIntensity = p.base * (0.8 + 0.35 * night) * breathe;
    }
  }

  // ------------------------------------------------------------------ glow sprites over a lit mesh
  const glowMat = () => new THREE.ShaderMaterial({
    uniforms: { ...fogU(), uI, uPx },
    vertexShader: `attribute vec3 aCol; attribute vec2 aSz; uniform float uPx; uniform float uI; const float MAXPX = ${maxPx.toFixed(1)};
varying vec3 vCol; varying float vA; varying float vFogDepth;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float upm = length((modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
  float size = aSz.x * upm;
  mv.z += size * 0.45;                                       // in front of the light it sits on
  gl_Position = projectionMatrix * mv;
  float px = size * uPx / max(-mv.z, 1e-7);
  gl_PointSize = clamp(px, 1.5, MAXPX);
  vA = aSz.y * uI * min(1.0, px * px / 2.25) * smoothstep(0.4, 1.5, px) * min(1.0, MAXPX / px);   // past its cap it dims, as it would spread
  vCol = aCol; vFogDepth = -mv.z;
}`,
    fragmentShader: `#include <fog_pars_fragment>
varying vec3 vCol; varying float vA;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0; float d2 = dot(q, q);
  if (d2 > 1.0 || vA <= 0.002) discard;
  float a = pow(1.0 - d2, 2.2) * vA;                       // a soft haze, no bright core
#ifdef USE_FOG
  a *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
#endif
  gl_FragColor = vec4(vCol * a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true,
  });
  function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function glow(mesh, kind, mat, seed) {
    const g = mesh.geometry, pos = g.attributes.position, idx = g.index;
    if (!pos) return;
    const tc = idx ? idx.count / 3 : pos.count / 3, A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
    const vi = (t, k) => (idx ? idx.getX(3 * t + k) : 3 * t + k);
    const cum = new Float64Array(tc);
    let tot = 0;
    for (let t = 0; t < tc; t++) {
      A.fromBufferAttribute(pos, vi(t, 0)); B.fromBufferAttribute(pos, vi(t, 1)); C.fromBufferAttribute(pos, vi(t, 2));
      tot += B.sub(A).cross(C.sub(A)).length() / 2 + 0.6;    // + a little a triangle: a small lamp still gets its share
      cum[t] = tot;
    }
    const [, size, alpha, spacing] = KIND[kind];
    const n = Math.min(cap, Math.round(tot / (spacing * spacing)));
    if (n < 1) return;
    const r = rng(seed), P = new Float32Array(n * 3), Cc = new Float32Array(n * 3), Z = new Float32Array(n * 2);
    const col = mesh.material.emissive.clone();
    const mx = Math.max(col.r, col.g, col.b, 1e-6); col.multiplyScalar(1 / mx);
    for (let i = 0; i < n; i++) {
      const w = r() * tot; let lo = 0, hi = tc - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < w) lo = mid + 1; else hi = mid; }
      let u = r(), v = r(); if (u + v > 1) { u = 1 - u; v = 1 - v; }
      A.fromBufferAttribute(pos, vi(lo, 0)); B.fromBufferAttribute(pos, vi(lo, 1)); C.fromBufferAttribute(pos, vi(lo, 2));
      B.sub(A).multiplyScalar(u); C.sub(A).multiplyScalar(v); A.add(B).add(C);
      P[3 * i] = A.x; P[3 * i + 1] = A.y; P[3 * i + 2] = A.z;
      Cc[3 * i] = col.r; Cc[3 * i + 1] = col.g; Cc[3 * i + 2] = col.b;
      Z[2 * i] = size * (0.75 + 0.5 * r()); Z[2 * i + 1] = alpha;
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute("position", new THREE.BufferAttribute(P, 3));
    pg.setAttribute("aCol", new THREE.BufferAttribute(Cc, 3));
    pg.setAttribute("aSz", new THREE.BufferAttribute(Z, 2));
    const pts = new THREE.Points(pg, mat);
    pts.name = "party_glow"; pts.renderOrder = 2; pts.userData.partyGlow = true;
    pts.raycast = noRay;                                   // never in the way of a click or the ground checks
    mesh.add(pts);
    return n;
  }

  // ------------------------------------------------------------------ the Ferris wheels
  function findWheels(c, g) {
    const byGroup = new Map(), cars = [];
    g.traverse((o) => {
      const u = o.userData;
      if (u?.spin_period_s) {
        let w = byGroup.get(u.group);
        if (!w) byGroup.set(u.group, (w = { c, objs: [], cars: [], period: u.spin_period_s, axis: new THREE.Vector3(...u.spin_axis).normalize(), hub: o.position.clone(), parent: o.parent }));
        w.objs.push([o, o.quaternion.clone()]);
      } else if (u?.spin_of) cars.push(o);
    });
    for (const o of cars) {
      const w = byGroup.get(o.userData.spin_of);
      if (w && o.parent === w.parent) w.cars.push([o, o.position.clone().sub(w.hub)]);
    }
    for (const w of byGroup.values()) wheels.push(w);
    return byGroup.size;
  }
  const qT = new THREE.Quaternion(), vT = new THREE.Vector3();
  function turnWheels(t) {
    for (const w of wheels) {
      qT.setFromAxisAngle(w.axis, -2 * Math.PI * ((t / w.period) % 1));
      for (const [o, q0] of w.objs) o.quaternion.copy(q0).premultiply(qT);
      for (const [o, off] of w.cars) o.position.copy(vT.copy(off).applyQuaternion(qT).add(w.hub));
    }
  }

  // ------------------------------------------------------------------ extras that follow a city's root
  function follow(c) {
    const group = new THREE.Group();
    group.position.copy(c.root.position); group.scale.copy(c.root.scale);
    world.add(group);
    return group;
  }
  const near = (c, km) => camera.position.distanceTo(c.root.getWorldPosition(vT)) < km * c.root.scale.x * 1000;

  // Tortuga's fireworks: SLOTS shells, each rising RISE s from the town and bursting; a slot relaunches after a short gap.
  function fireworks(c, f) {
    const SLOTS = 10, STARS = lite ? 60 : 120, TAIL = 3, TRAIL = 12, P = 1 + TRAIL + STARS * TAIL, RISE = 1.3;
    const n = SLOTS * P, dir = new Float32Array(n * 3), rnd = new Float32Array(n * 3), slot = new Float32Array(n);
    const r = rng(8931760);
    for (let s = 0; s < SLOTS; s++) for (let i = 0; i < P; i++) {
      const k = s * P + i;
      let x, y, z, l;
      do { x = 2 * r() - 1; y = 2 * r() - 1; z = 2 * r() - 1; l = x * x + y * y + z * z; } while (l > 1 || l < 1e-3);
      l = Math.sqrt(l); dir[3 * k] = x / l; dir[3 * k + 1] = y / l; dir[3 * k + 2] = z / l;
      const j = i - 1 - TRAIL, tail = j >= 0 ? j % TAIL : 0;   // a star and its tail share a direction and its randoms
      if (j >= 0 && tail > 0) { const k0 = k - tail; dir[3 * k] = dir[3 * k0]; dir[3 * k + 1] = dir[3 * k0 + 1]; dir[3 * k + 2] = dir[3 * k0 + 2]; rnd[3 * k] = rnd[3 * k0]; rnd[3 * k + 1] = rnd[3 * k0 + 1]; }
      else { rnd[3 * k] = r(); rnd[3 * k + 1] = i === 0 ? 0 : i <= TRAIL ? (i - 1) / TRAIL : r(); }
      rnd[3 * k + 2] = i === 0 ? 0 : i <= TRAIL ? 1 : 2 + tail;
      slot[k] = s;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute("aDir", new THREE.BufferAttribute(dir, 3));
    geo.setAttribute("aR", new THREE.BufferAttribute(rnd, 3));
    geo.setAttribute("aSlot", new THREE.BufferAttribute(slot, 1));
    const org = [...Array(SLOTS)].map(() => new THREE.Vector3()), ca = org.map(() => new THREE.Color()), cb = org.map(() => new THREE.Color());
    const par = org.map(() => new THREE.Vector4(-1e6, 90, 2.4, 0));
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...fogU(), uI: { value: 1 }, uPx, uTime, uFloor: { value: f.floor }, uOrg: { value: org }, uCa: { value: ca }, uCb: { value: cb }, uP: { value: par } },
      vertexShader: `uniform float uTime, uPx, uI, uFloor; uniform vec3 uOrg[${SLOTS}]; uniform vec3 uCa[${SLOTS}]; uniform vec3 uCb[${SLOTS}]; uniform vec4 uP[${SLOTS}];
attribute vec3 aDir; attribute vec3 aR; attribute float aSlot;
varying vec3 vCol; varying float vA; varying float vFogDepth;
const float RISE = ${RISE.toFixed(2)};
void main() {
  int s = int(aSlot + 0.5);
  vec4 P = uP[s]; vec3 org = uOrg[s];
  float tau = uTime - P.x, size = 0.0, a = 0.0;
  vec3 p = org, col = uCa[s];
  if (aR.z < 0.5) {                                          // the burst's flash
    float st = tau - RISE;
    if (st > 0.0 && st < 0.5) { size = 70.0; a = 0.22 * exp(-st * 10.0); col = mix(vec3(1.0, 0.92, 0.8), uCa[s], 0.5); }
  } else if (aR.z < 1.5) {                                   // the shell rising, its sparks trailing
    float lag = aR.y * 0.35, u = clamp((tau - lag) / RISE, 0.0, 1.0);
    if (tau > lag && tau < RISE + lag * 0.5) {
      float e = 1.0 - (1.0 - u) * (1.0 - u);
      p = vec3(org.x + (aR.x - 0.5) * 3.0, mix(uFloor + 10.0, org.y, e), org.z);
      size = 3.5; a = 0.9 * (1.0 - aR.y); col = vec3(1.0, 0.7, 0.35);
    }
  } else {                                                   // the stars
    float lagT = (aR.z - 2.0) * 0.07, st = tau - RISE - lagT;   // a tail sample is the star a moment ago
    if (st > 0.0 && st < P.z) {
      vec3 d = aDir;
      if (P.w > 0.5 && P.w < 1.5) d = normalize(vec3(d.x, d.y * 0.1, d.z));            // a ring
      float k = 1.7, v = P.y * (0.8 + 0.4 * aR.x), g = P.w > 1.5 ? 1.25 : 0.5;          // a willow droops
      p = org + d * v * (1.0 - exp(-k * st)) / k;
      p.y -= 0.5 * 9.8 * g * st * st;
      float fl = 1.0 - st / P.z;
      a = pow(fl, 1.2) * (1.0 - 0.3 * (aR.z - 2.0));
      if (aR.y > 0.72 && st > P.z * 0.45) a *= step(0.45, fract(sin(st * 37.0 + aR.x * 91.7) * 437.58));   // crackle
      col = mix(uCa[s], uCb[s], step(0.55, aR.y));
      col = mix(vec3(1.0, 0.95, 0.9), col, smoothstep(0.0, 0.3, st));
      size = (3.2 - 0.6 * (aR.z - 2.0)) * (1.0 + 1.0 * (1.0 - smoothstep(0.0, 0.3, st)));
    }
  }
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float upm = length((modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
  float px = size * upm * uPx / max(-mv.z, 1e-7);
  gl_PointSize = a > 0.0 ? clamp(px, 1.5, 64.0) : 0.0;
  vA = a * uI * min(1.0, px * px / 2.25) * smoothstep(60.0, 220.0, -mv.z / upm);   // a burst right at the camera fades out
  vCol = col; vFogDepth = -mv.z;
}`,
      fragmentShader: `#include <fog_pars_fragment>
varying vec3 vCol; varying float vA;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0; float d2 = dot(q, q);
  if (d2 > 1.0 || vA <= 0.002) discard;
  float a = (exp(-d2 * 4.0) - 0.02) * vA;
#ifdef USE_FOG
  a *= 1.0 - 0.7 * smoothstep(fogNear, fogFar, vFogDepth);
#endif
  gl_FragColor = vec4(vCol * a * 1.6, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false; pts.renderOrder = 3; pts.raycast = noRay;
    const group = follow(c); group.add(pts);
    // the art's party colours: magenta, gold, violet, cyan, white, red, green
    const PAL = [0xff3ab8, 0xffb43c, 0xa45cff, 0x48f0e8, 0xfff4e6, 0xff4a3a, 0x58ff7a, 0xff3ab8, 0xffb43c];
    const lin = (hex) => new THREE.Color(hex);
    const launch = (s, t) => {
      const kind = r() < 0.6 ? 0 : r() < 0.55 ? 1 : 2;
      group.updateMatrixWorld(); const cam = group.worldToLocal(vCam.copy(camera.position));   // never burst in the viewer's face
      for (let k = 0; k < 8; k++) {
        org[s].set(f.centre[0] + (2 * r() - 1) * f.half[0], f.floor + f.height[0] + r() * (f.height[1] - f.height[0]), f.centre[1] + (2 * r() - 1) * f.half[1]);
        if (org[s].distanceTo(cam) > 320) break;
      }
      ca[s].copy(lin(kind === 2 ? 0xffb43c : PAL[Math.floor(r() * PAL.length)]));
      cb[s].copy(r() < 0.5 ? ca[s] : lin(PAL[Math.floor(r() * PAL.length)]));
      par[s].set(t + r() * 0.9, kind === 2 ? 62 : 95 + 35 * r(), kind === 2 ? 3.6 : 2.3 + 0.6 * r(), kind);
    };
    let started = false;
    extras.push({
      c, group, update(t) {
        group.visible = near(c, 90);
        if (!group.visible) { started = false; return; }
        if (!started) { started = true; for (let s = 0; s < SLOTS; s++) { launch(s, t); par[s].x += s * 0.45 - 1.5; } }
        for (let s = 0; s < SLOTS; s++) if (t > par[s].x + RISE + par[s].z + 0.3) launch(s, t + 0.2 + r() * 1.6);
        mat.uniforms.uI.value = 0.55 + 0.6 * night;
      },
    });
  }

  // Terraville's searchlights: cones of light from Sweet Brooklyn's light towers and round the theme park, sweeping.
  function searchlights(c, g) {
    const U = new THREE.Vector2(Math.sin(132 * Math.PI / 180), Math.cos(132 * Math.PI / 180));    // the compound's axis (Blender x, y)
    const V = new THREE.Vector2(-U.y, U.x);
    const P = (u, v) => [U.x * u + V.x * v, U.y * u + V.y * v];                                     // city.json compound frame
    const SBC = [7717.3, -6249.0], F = [-U.x, -U.y], Lf = [-F[1], F[0]];                            // Sweet Brooklyn, facing the compound
    const sbw = (x, y) => [SBC[0] + F[0] * x + Lf[0] * y, SBC[1] + F[1] * x + Lf[1] * y];
    const ray = new THREE.Raycaster(); g.updateMatrixWorld(true);
    const groundY = (bx, by) => {                                                                   // Blender (x, y) -> the model's height there (m)
      ray.set(new THREE.Vector3(bx, 6000, -by), new THREE.Vector3(0, -1, 0));
      const h = ray.intersectObject(g, true).find((x) => x.object.isMesh);
      return h ? h.point.y : null;
    };
    const src = [];
    const XF = 137.2, HW = 91.4 - 7.0, COLS = [0xff3ab8, 0x48c8ff, 0x58ff7a, 0xfff2e0];
    const beside = sbw(0, HW + 60), sbz = groundY(...beside);
    if (sbz != null) [XF - 25, XF + 35, XF + 95, XF + 150].forEach((lx, i) => [-1, 1].forEach((sd, j) => {
      const [x, y] = sbw(lx, sd * HW);
      src.push({ at: [x, sbz + 108, -y], col: COLS[(i + j) % 4], aim: Math.atan2(F[0], -F[1]) + sd * 0.35, len: 2200, r: 46 });
    }));
    const [pk, pky] = P(1300, -500);
    for (let k = 0; k < 4; k++) {
      const a = k * Math.PI / 2 + 0.4, x = pk + 380 * Math.cos(a), y = pky + 380 * Math.sin(a), z = groundY(x, y);
      if (z != null) src.push({ at: [x, z + 40, -y], col: 0xeaf2ff, aim: a, len: 1800, r: 38 });
    }
    if (!src.length) return 0;
    const group = follow(c);
    const mat = (hex) => new THREE.ShaderMaterial({
      uniforms: { ...fogU(), uI: { value: 0 }, uCol: { value: new THREE.Color(hex) } },
      vertexShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vV; varying float vFogDepth;
void main() { vUv = uv; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = -mv.xyz; vFogDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `#include <fog_pars_fragment>
uniform float uI; uniform vec3 uCol; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main() {
  float e = abs(dot(normalize(vN), normalize(vV)));
  float a = pow(1.0 - vUv.y, 1.5) * smoothstep(0.0, 0.12, vUv.y) * pow(e, 3.0) * uI * 0.16;   // no hot line at the lamp
#ifdef USE_FOG
  a *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
#endif
  gl_FragColor = vec4(uCol * a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: true,
    });
    const UP = new THREE.Vector3(0, 1, 0), d = new THREE.Vector3(), beams = [];
    src.forEach((s, i) => {
      const geo = new THREE.CylinderGeometry(s.r, 1.4, s.len, 20, 1, true).translate(0, s.len / 2, 0);
      const m = new THREE.Mesh(geo, mat(s.col));
      m.position.set(...s.at); m.renderOrder = 2; m.frustumCulled = false; m.raycast = noRay;
      group.add(m); beams.push({ m, s, ph: i * 1.7, w: 0.21 + 0.07 * (i % 3) });
    });
    extras.push({
      c, group, update(t) {
        const k = THREE.MathUtils.smoothstep(night, 0.15, 0.8);
        group.visible = k > 0.01 && near(c, 70);
        if (!group.visible) return;
        for (const b of beams) {
          const az = b.s.aim + 0.75 * Math.sin(t * b.w + b.ph), el = 1.0 + 0.32 * Math.sin(t * b.w * 0.63 + b.ph * 1.3);
          d.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
          b.m.quaternion.setFromUnitVectors(UP, d);
          b.m.material.uniforms.uI.value = k;
        }
      },
    });
    return src.length;
  }

  // Terraville's lasers (owner 2026-12-05: "replace the stale red beams with moving red ones"): a red beam from each turret
  // the model tags (userData.lasers: [x, y, z, dx, dy, dz] per turret, glTF axes, metres; city_terraville.py LASER_TAG),
  // scanning round its first aim. Each beam is a ribbon facing the camera, at least ~1.5 px wide so it reads from afar.
  function lasers(c, g, f) {
    let L = null;
    g.traverse((o) => { if (!L && Array.isArray(o.userData?.lasers)) L = o.userData.lasers; });
    if (!L || L.length < 6) return 0;
    const n = Math.floor(L.length / 6), SEG = 12, r = rng(52981);
    const vpb = (SEG + 1) * 2, O = new Float32Array(n * vpb * 3), D = new Float32Array(n * vpb * 3), Pp = new Float32Array(n * vpb * 2), Vv = new Float32Array(n * vpb * 2), idx = [];
    for (let b = 0; b < n; b++) {
      const w = 0.3 + 0.25 * r(), ph = r() * 2 * Math.PI;
      for (let s = 0; s <= SEG; s++) for (let side = 0; side < 2; side++) {
        const v = b * vpb + s * 2 + side;
        for (let k = 0; k < 3; k++) { O[3 * v + k] = L[6 * b + k]; D[3 * v + k] = L[6 * b + 3 + k]; }
        Pp[2 * v] = w; Pp[2 * v + 1] = ph; Vv[2 * v] = s / SEG; Vv[2 * v + 1] = side ? 1 : -1;
      }
      for (let s = 0; s < SEG; s++) { const a = b * vpb + s * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(O, 3));          // the muzzle (bounds only; the shader places it)
    geo.setAttribute("aD", new THREE.BufferAttribute(D, 3));
    geo.setAttribute("aP", new THREE.BufferAttribute(Pp, 2));
    geo.setAttribute("aV", new THREE.BufferAttribute(Vv, 2));
    geo.setIndex(idx);
    const uRes = { value: new THREE.Vector2(1, 1) };
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...fogU(), uI: { value: 0 }, uNight: { value: 0 }, uPx, uTime, uRes, uLen: { value: f.len }, uCol: { value: new THREE.Color(f.col) } },
      vertexShader: `attribute vec3 aD; attribute vec2 aP; attribute vec2 aV; uniform float uTime, uPx, uI, uLen; uniform vec2 uRes;
varying float vS, vT, vCore, vA; varying float vFogDepth;
void main() {
  float az0 = atan(aD.z, aD.x), el0 = asin(clamp(aD.y, -1.0, 1.0)), w = aP.x, ph = aP.y;
  float az = az0 + 0.7 * sin(uTime * w + ph) + 0.25 * sin(uTime * w * 2.3 + ph * 1.7);     // scanning, not a metronome
  float el = clamp(el0 + 0.16 * sin(uTime * w * 0.71 + ph * 1.9), 0.1, 1.25);
  vec3 d = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
  vec3 p = position + d * (uLen * aV.x);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec4 c0 = projectionMatrix * mv;
  vec4 c1 = projectionMatrix * modelViewMatrix * vec4(p + d * 25.0, 1.0);
  float upm = length((modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
  float real = 1.0 * upm * uPx / max(-mv.z, 1e-7);                     // the beam's 1 m width, in px
  float core = max(0.5 * real, 0.8), half_ = min(core * 5.0 + 3.0, 30.0);
  vS = aV.y; vT = aV.x; vCore = core / half_;
  vA = sqrt(min(1.0, real / 1.2) * 0.85 + 0.15);                         // thinner than a pixel: dimmer, never gone
  vFogDepth = -mv.z;
  gl_Position = c0;
  if (c0.w > 1e-4 && c1.w > 1e-4) {
    vec2 sd = (c1.xy / c1.w - c0.xy / c0.w) * uRes;
    vec2 nrm = length(sd) > 1e-6 ? normalize(vec2(-sd.y, sd.x)) : vec2(0.0, 1.0);
    gl_Position.xy += nrm * aV.y * half_ * 2.0 / uRes * c0.w;
  }
}`,
      fragmentShader: `#include <fog_pars_fragment>
uniform float uI, uNight; uniform vec3 uCol; varying float vS, vT, vCore, vA;
void main() {
  float d = abs(vS);
  float core = 1.0 - smoothstep(vCore * 0.5, vCore, d);
  float halo = exp(-d * d * 7.0) * 0.4;
  float along = pow(1.0 - vT, 0.8) * smoothstep(0.0, 0.02, vT);
  float a = along * vA * uI;
#ifdef USE_FOG
  a *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
#endif
  float gl = (core * 1.3 + halo) * a;
  vec3 c = mix(uCol, vec3(1.0, 0.62, 0.55), core * uNight * 0.45);    // a hot core by night
  // premultiplied: by day it covers the sky (red against blue, not pink); by night it adds light, a glowing beam
  gl_FragColor = vec4(c * gl, clamp(gl, 0.0, 1.0) * (1.0 - 0.85 * uNight));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const beams = new THREE.Mesh(geo, mat);
    beams.frustumCulled = false; beams.raycast = noRay; beams.renderOrder = 2;
    const group = follow(c); group.add(beams);
    extras.push({ c, group, update() {
      group.visible = near(c, 40);
      if (!group.visible) return;
      renderer.getDrawingBufferSize(uRes.value);
      mat.uniforms.uI.value = 0.75 + 0.35 * night; mat.uniforms.uNight.value = night;
    } });
    return n;
  }

  // Terraville's Ferris wheel: festoon bulbs on both rims and along the spokes, chasing round by night.
  function festoon(c, g, f) {
    const U = [Math.sin(132 * Math.PI / 180), Math.cos(132 * Math.PI / 180)], E = [-U[1], U[0]];   // the wheel's axle, its plane
    const ray = new THREE.Raycaster(); g.updateMatrixWorld(true);
    ray.set(new THREE.Vector3(f.centre[0] - U[0] * 40, 6000, -(f.centre[1] - U[1] * 40)), new THREE.Vector3(0, -1, 0));
    const hit = ray.intersectObject(g, true).find((x) => x.object.isMesh);
    if (!hit) return 0;
    const hz = hit.point.y + f.hubUp, pts = [], ord = [];
    const at = (side, rr, t) => [f.centre[0] + U[0] * side + E[0] * rr * Math.cos(t), hz + rr * Math.sin(t), -(f.centre[1] + U[1] * side + E[1] * rr * Math.cos(t))];
    for (const side of [-f.rimOff, f.rimOff]) {
      for (let i = 0; i < 120; i++) { pts.push(at(side, f.r + 0.8, i / 120 * 2 * Math.PI)); ord.push(i / 120); }
      for (let k = 0; k < 24; k++) for (let j = 1; j <= 9; j++) { pts.push(at(side, f.r * j / 10, k / 24 * 2 * Math.PI)); ord.push(k / 24 + j * 0.013); }
    }
    const n = pts.length, P = new Float32Array(n * 3), O = new Float32Array(n);
    pts.forEach((q, i) => { P[3 * i] = q[0]; P[3 * i + 1] = q[1]; P[3 * i + 2] = q[2]; O[i] = ord[i]; });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(P, 3));
    geo.setAttribute("aO", new THREE.BufferAttribute(O, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...fogU(), uI: { value: 0 }, uPx, uTime },
      vertexShader: `attribute float aO; uniform float uPx, uI, uTime; varying vec3 vCol; varying float vA; varying float vFogDepth;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float upm = length((modelViewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
  float px = 3.2 * upm * uPx / max(-mv.z, 1e-7);
  gl_PointSize = clamp(px, 1.5, 24.0);
  float k = floor(fract(aO * 7.0) * 4.0);                    // warm white, red, gold, blue in turn
  vCol = k < 1.0 ? vec3(1.0, 0.86, 0.62) : k < 2.0 ? vec3(1.0, 0.25, 0.2) : k < 3.0 ? vec3(1.0, 0.7, 0.2) : vec3(0.35, 0.6, 1.0);
  float chase = 0.45 + 0.55 * step(0.5, fract(aO * 12.0 - uTime * 0.9));
  vA = uI * chase * min(1.0, px * px / 2.25);
  vFogDepth = -mv.z;
}`,
      fragmentShader: `#include <fog_pars_fragment>
varying vec3 vCol; varying float vA;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0; float d2 = dot(q, q);
  if (d2 > 1.0 || vA <= 0.002) discard;
  float a = (exp(-d2 * 5.0) - 0.007) * vA;
#ifdef USE_FOG
  a *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
#endif
  gl_FragColor = vec4(vCol * a * 1.8, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: true,
    });
    const bulbs = new THREE.Points(geo, mat);
    bulbs.raycast = noRay; bulbs.renderOrder = 2;
    const group = follow(c); group.add(bulbs);
    extras.push({ c, group, update() { group.visible = near(c, 40); mat.uniforms.uI.value = 0.3 + 0.9 * night; } });
    return n;
  }

  // ------------------------------------------------------------------ the API
  const dressed = new Set(), glowMats = new Set();
  let glowOn = true;
  return {
    has: (id) => !off && id in PARTY,
    // a party city's LOD as it arrives: true colours, glow (near LODs), the wheels; the city's extras once
    dress(c, g, lod) {
      const cfg = PARTY[c.id]; if (!cfg || off) return;
      const gm = lod < 2 ? glowMat() : null;
      if (gm) { glowMats.add(gm); gm.visible = glowOn; }
      let seed = 1, sprites = 0;
      g.traverse((o) => {
        if (!o.isMesh || o.userData.partyGlow) return;
        const kind = kindOf(o.material?.name ?? "");
        if (!kind) return;
        light(o.material, kind);
        if (gm) sprites += glow(o, kind, gm, 7919 * seed++ + lod) || 0;
      });
      const nWheels = lod < 2 ? findWheels(c, g) : 0;
      if (!dressed.has(c.id)) {
        dressed.add(c.id);
        if (cfg.fireworks) fireworks(c, cfg.fireworks);
        if (cfg.searchlights) searchlights(c, g);
        if (cfg.lasers) (stats[c.id] ??= {}).lasers = lasers(c, g, cfg.lasers);
        if (cfg.festoon) festoon(c, g, cfg.festoon);
      }
      setLevels((performance.now() - T0) / 1000);
      (stats[c.id] ??= {})[`lod${lod}`] = { sprites, wheels: nWheels };
    },
    forget(gone) {
      for (let i = wheels.length - 1; i >= 0; i--) if (wheels[i].objs.some(([o]) => gone.has(o))) wheels.splice(i, 1);
      for (const o of gone) if (o.material?.userData?.party) mats.delete(o.material);
    },
    setNight(n) { night = n; uI.value = 0.14 + 0.96 * n; setLevels((performance.now() - T0) / 1000); },
    update(now) {
      const t = (now - T0) / 1000;
      uTime.value = t;
      uPx.value = camera.projectionMatrix.elements[5] * renderer.getDrawingBufferSize(vT2).y / 2;
      setLevels(t);
      turnWheels(t);
      for (const e of extras) e.update(t);
    },
    stats,
    // for checks: each wheel's turn and where its first gondola is (in the wheel's parent space, metres)
    glow(on) { glowOn = !!on; for (const m of glowMats) m.visible = glowOn; return glowMats.size; },   // for checks
    wheels: () => wheels.map((w) => ({ id: w.c.id, parts: w.objs.length, cars: w.cars.length, car0: w.cars[0]?.[0].position.toArray().map((v) => +v.toFixed(1)) })),
  };
}
const stats = {}, vCam = new THREE.Vector3();
const vT2 = new THREE.Vector2();
function noRay() {}

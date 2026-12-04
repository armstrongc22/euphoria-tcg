// Living Atlas: facades and roofs on the cities' buildings (polish pass, 2026-12-03). The cities' buildings are boxes in the
// shared materials M_City_paint and M_City_stone; this dresses them in the browser, with no new geometry.
// On load, prepareFaces() gives each mesh two per-vertex attributes, from the flat face each vertex belongs to (glTF splits a
// faceted mesh's vertices per face), in the mesh's own metres:
//   walls  aFace = (z0, z1, u0, u1)  the face's vertical extent and its extent along the wall;
//   roofs  aFace = (u0, u1, v0, v1)  a rectangular roof's extents along its own edges, aRoof = (theta, height of the walls
//          under it); roofs are only the rectangles (box tops) whose corners stand on a wall at least 3 m high.
// The shader then draws:
//   walls at least 5 m high and wide: storeys (a taller ground floor), window bays inset from the corners, glass catching the
//     sky toward its top, a few shuttered or lit, a slab line at each floor, a parapet band, darker corners and foot. The
//     window style varies by building (punched, ribbon, paired, tall); stone walls get fewer, narrower, taller windows;
//   roofs: a light coping at the edge with a soft inner shadow, gravel, and on roofs over 10 m a few plant boxes and a stair
//     hut, each with a shadow;
//   both fade to their average as they shrink under a few pixels, so distant cities do not shimmer.
import * as THREE from "three";

const done = new WeakSet();
// The visitor's time of day (daylight.js): 0 by day, 1 by night. By night more windows have a lamp on and they glow; a city
// too far off to draw its windows glows with their average.
export const uNight = { value: 0 };
// wall tops' corners -> the wall's height, keyed by x, y, z rounded to 2 cm: (x, z) as one exact number (48 bits while both
// are within 167 km of the mesh's origin) to a map by y; farther out, the first version's string
const Q = 8388608;                                         // 2^23
function topsMap() {
  const xz = new Map(), str = new Map();
  const at = (x, y, z, put) => {
    const ix = Math.round(x * 50), iy = Math.round(y * 50), iz = Math.round(z * 50);
    if (ix > -Q && ix < Q && iz > -Q && iz < Q) {
      const k = (ix + Q) * 16777216 + (iz + Q);
      let m = xz.get(k);
      if (put === undefined) return m ? m.get(iy) : undefined;
      if (!m) xz.set(k, (m = new Map()));
      m.set(iy, Math.max(m.get(iy) ?? 0, put));
    } else {
      const k = `${ix},${iy},${iz}`;
      if (put === undefined) return str.get(k);
      str.set(k, Math.max(str.get(k) ?? 0, put));
    }
  };
  return { get: (x, y, z) => at(x, y, z), raise: (x, y, z, h) => at(x, y, z, h) };
}

// Same result as the first version (2026-12-03), about 3x faster (the mobile round, 2026-12-04): positions are read from a
// flat array, no array per triangle, numeric corner keys. Checked equal on every city LOD's facade meshes.
export function prepareFaces(geo) {
  if (!geo || geo.attributes.aFace) return;
  const pos = geo.attributes.position, n = pos.count;
  let A = pos.array;
  if (pos.isInterleavedBufferAttribute || pos.normalized || pos.itemSize !== 3 || !(A instanceof Float32Array)) {
    A = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { A[3 * i] = pos.getX(i); A[3 * i + 1] = pos.getY(i); A[3 * i + 2] = pos.getZ(i); }
  }
  const face = new Float32Array(n * 4), roof = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { face[4 * i] = 1e9; face[4 * i + 1] = -1e9; face[4 * i + 2] = 1e9; face[4 * i + 3] = -1e9; }
  const idx = geo.index ? geo.index.array : null, tc = idx ? idx.length / 3 : n / 3;
  const kind = new Uint8Array(n);                          // 0 none, 1 wall, 2 roof
  const tops = topsMap();                                  // a wall's top corners -> the wall's height
  const I = [0, 0, 0], X = [0, 0, 0], Y = [0, 0, 0], Z = [0, 0, 0];
  const load = (t) => {
    for (let k = 0; k < 3; k++) {
      const i = idx ? idx[3 * t + k] : 3 * t + k;
      I[k] = i; X[k] = A[3 * i]; Y[k] = A[3 * i + 1]; Z[k] = A[3 * i + 2];
    }
  };
  const grow = (i, a, b, c, d) => {
    if (a < face[4 * i]) face[4 * i] = a; if (b > face[4 * i + 1]) face[4 * i + 1] = b;
    if (c < face[4 * i + 2]) face[4 * i + 2] = c; if (d > face[4 * i + 3]) face[4 * i + 3] = d;
  };
  const roofs = [];
  for (let t = 0; t < tc; t++) {
    load(t);
    // the normal: (P1 - P0) x (P2 - P0), in float64 like Vector3
    const ax = X[1] - X[0], ay = Y[1] - Y[0], az = Z[1] - Z[0], bx = X[2] - X[0], by = Y[2] - Y[0], bz = Z[2] - Z[0];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const L = Math.sqrt(nx * nx + ny * ny + nz * nz); if (L < 1e-9) continue;
    const r = 1 / L; nx *= r; ny *= r; nz *= r;            // as Vector3.divideScalar
    if (Math.abs(ny) <= 0.3) {                             // a wall
      const hl = Math.hypot(nx, nz), tx = -nz / hl, tz = nx / hl;
      let z0 = 1e9, z1 = -1e9, u0 = 1e9, u1 = -1e9;
      for (let k = 0; k < 3; k++) { const u = X[k] * tx + Z[k] * tz; z0 = Math.min(z0, Y[k]); z1 = Math.max(z1, Y[k]); u0 = Math.min(u0, u); u1 = Math.max(u1, u); }
      for (let k = 0; k < 3; k++) { kind[I[k]] = 1; grow(I[k], z0, z1, u0, u1); }
      for (let k = 0; k < 3; k++) if (Y[k] > z1 - 0.01) tops.raise(X[k], Y[k], Z[k], z1 - z0);
    } else if (ny > 0.95) roofs.push(t);
  }
  for (const t of roofs) {                                 // rectangles only: a right angle at one corner
    load(t);
    let ok = false, th = 0;
    for (let k = 0; k < 3; k++) {
      const k1 = (k + 1) % 3, k2 = (k + 2) % 3;
      const ax = X[k1] - X[k], az = Z[k1] - Z[k], bx = X[k2] - X[k], bz = Z[k2] - Z[k];
      const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
      if (la > 1e-6 && lb > 1e-6 && Math.abs((ax * bx + az * bz) / (la * lb)) < 0.02) {
        ok = true; th = Math.atan2(az, ax); th -= Math.floor(th / (Math.PI / 2)) * (Math.PI / 2); break;
      }
    }
    let H = 0;
    for (let k = 0; k < 3; k++) H = Math.max(H, tops.get(X[k], Y[k], Z[k]) ?? 0);
    if (!ok || H < 3) continue;
    const cx = Math.cos(th), sz = Math.sin(th);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (let k = 0; k < 3; k++) { const u = X[k] * cx + Z[k] * sz, v = -X[k] * sz + Z[k] * cx; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    for (let k = 0; k < 3; k++) { const i = I[k]; if (kind[i] === 1) continue; kind[i] = 2; grow(i, u0, u1, v0, v1); roof[2 * i] = th; roof[2 * i + 1] = Math.max(roof[2 * i + 1], H); }
  }
  for (let i = 0; i < n; i++) if (!kind[i]) face[4 * i] = face[4 * i + 1] = face[4 * i + 2] = face[4 * i + 3] = 0;
  geo.setAttribute("aFace", new THREE.BufferAttribute(face, 4));
  geo.setAttribute("aRoof", new THREE.BufferAttribute(roof, 2));
}

// party: a party city's buildings (party.js): their windows lit round the clock, magenta, violet and cyan among the warm.
export function patchFacade(mat, stone, party = false) {
  if (!mat || done.has(mat)) return;
  done.add(mat);
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uStone = { value: stone ? 1 : 0 };
    sh.uniforms.uParty = { value: party ? 1 : 0 };
    sh.uniforms.uNight = uNight;
    sh.vertexShader = "attribute vec4 aFace; attribute vec2 aRoof; varying vec4 vFace; varying vec2 vRoof; varying vec3 vOp; varying vec3 vOn;\n" +
      sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n  vFace = aFace; vRoof = aRoof; vOp = position; vOn = normal;");
    sh.fragmentShader = `varying vec4 vFace; varying vec2 vRoof; varying vec3 vOp; varying vec3 vOn; uniform float uStone; uniform float uNight; uniform float uParty;
vec3 fLampCol(float k, vec3 warm) {               // a party town's lamps: magenta, violet and cyan among the warm ones
  vec3 p = k < 0.17 ? vec3(1.0, 0.2, 0.75) : k < 0.25 ? vec3(0.62, 0.3, 1.0) : k < 0.28 ? vec3(0.25, 0.95, 0.9) : warm;
  return mix(warm, p, uParty);
}
float fHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 15731.743); }
float fNoise(vec2 p) { vec2 i = floor(p), f = fract(p), w = f * f * (3.0 - 2.0 * f);
  return mix(mix(fHash(i), fHash(i + vec2(1.0, 0.0)), w.x), mix(fHash(i + vec2(0.0, 1.0)), fHash(i + vec2(1.0, 1.0)), w.x), w.y); }
float fBox(vec2 p, vec2 c, vec2 h) { vec2 d = abs(p - c) - h; return max(d.x, d.y); }
` + sh.fragmentShader.replace("#include <color_fragment>", `#include <color_fragment>
  vec3 fLamp = vec3(0.0);
  {
    vec3 nO = normalize(vOn);
    vec3 base = diffuseColor.rgb;
    if (abs(nO.y) < 0.3) {
      float H = vFace.y - vFace.x, Wd = vFace.w - vFace.z;
      if (H >= 5.0 && Wd >= 5.0) {
        vec2 tH = normalize(vec2(-nO.z, nO.x));
        float u = clamp(dot(vOp.xz, tH) - vFace.z, 0.0, Wd), z = clamp(vOp.y - vFace.x, 0.0, H), top = H - z;
        float sty = fHash(vec2(vFace.x * 1.7 + 3.1, vFace.y * 0.9));             // one style per building (its walls share z0, z1)
        float g0 = mix(4.5, 5.2, uStone), st = mix(3.4, 4.6, uStone);
        float fl = z < g0 ? z / g0 : 1.0 + (z - g0) / st;
        float fz = fract(fl), fi = floor(fl);
        float bw = mix(mix(3.2, 2.4, step(0.72, sty)), 4.4, uStone);
        float nb = max(floor((Wd - 1.6) / bw), 1.0), bay = (Wd - 1.6) / nb, bu = (u - 0.8) / bay, fu = fract(bu), bi = floor(bu);
        float hw = 0.28, wb = 0.26, wt = 0.82;                                  // punched
        if (sty < 0.22) { hw = 0.5; wb = 0.32; wt = 0.76; }                    // ribbon
        else if (sty > 0.72) { hw = 0.22; wb = 0.18; wt = 0.9; }               // tall, paired
        hw = mix(hw, 0.17, uStone); wb = mix(wb, 0.2, uStone); wt = mix(wt, 0.86, uStone);
        float h = fHash(vec2(bi, fi) + vFace.zx * 0.013);
        float inWin = step(0.0, bu) * step(bu, nb) * step(1.0, top) * step(1.2, z);
        float win = inWin * step(0.5 - hw, fu) * step(fu, 0.5 + hw) * step(wb, fz) * step(fz, wt) * step(h, mix(0.95, 0.8, uStone));
        vec3 tint = mix(vec3(0.035, 0.045, 0.06), mix(vec3(0.03, 0.06, 0.07), vec3(0.07, 0.055, 0.04), step(0.5, fract(sty * 7.0))), step(0.6, fract(sty * 3.0)));
        vec3 glass = mix(tint, vec3(0.2, 0.25, 0.31), smoothstep(wb, wt, fz));
        glass = mix(glass, base * 0.45, step(0.84, h) * (1.0 - uStone) * step(0.22, sty));   // shuttered
        glass = mix(glass, vec3(0.95, 0.78, 0.5), step(h, 0.035));                            // a lamp on
        float fr = inWin * step(0.5 - hw - 0.04, fu) * step(fu, 0.5 + hw + 0.04) * step(wb - 0.05, fz) * step(fz, wt + 0.03) * (1.0 - win);
        vec3 pat = mix(mix(base, base * 1.12, fr * 0.8), glass, win);
        pat *= 1.0 - 0.14 * (1.0 - smoothstep(0.0, 0.06, fz)) * step(g0, z);   // slab line
        pat *= 1.0 - 0.1 * (1.0 - smoothstep(0.7, 1.0, top));                  // parapet band
        float glassShare = 2.0 * hw * (wt - wb) * mix(0.9, 0.8, uStone);
        vec3 avg = mix(base, vec3(0.1, 0.12, 0.15), glassShare * 0.75);
        float px = max(fwidth(fl), fwidth(bu));
        vec3 col = mix(pat, avg, smoothstep(0.07, 0.3, px));
        float lampShare = mix(mix(0.035, 0.45, uNight), mix(0.25, 0.6, uNight), uParty);   // by night more lamps come on
        float lit = mix(uNight, max(uNight, 0.3), uParty);                     // a party town is lit by day too
        vec3 lampC = fLampCol(fract(h * 53.0), mix(vec3(1.0, 0.62, 0.3), vec3(1.0, 0.8, 0.5), fract(h * 37.0))) * win * step(h, lampShare);
        vec3 lampAvg = mix(vec3(1.0, 0.7, 0.4), vec3(0.95, 0.55, 0.62), uParty) * glassShare * lampShare * 0.8;
        // windows too small to draw light up in blocks (3 bays by 2 storeys), so a far wall reads as scattered lights
        float bh = fHash(floor(vec2(bu / 3.0, fl / 2.0)) + vec2(sty * 57.0, vFace.x * 0.37));
        vec3 block = fLampCol(fract(bh * 41.0), mix(vec3(1.0, 0.62, 0.3), vec3(1.0, 0.8, 0.5), fract(bh * 23.0))) * glassShare * 0.9 * step(bh, lampShare)
          * step(1.2, z) * step(1.0, top);
        fLamp = mix(mix(lampC * 2.2, block, smoothstep(0.07, 0.3, px)), lampAvg * 1.1, smoothstep(0.25, 0.8, px / 3.0)) * lit;
        col *= mix(0.84, 1.0, smoothstep(0.0, 1.4, min(u, Wd - u)));            // corners
        col *= mix(0.7, 1.0, smoothstep(0.0, 2.2, z));                          // the foot
        diffuseColor.rgb = col;
      }
    } else if (nO.y > 0.9) {
      float gr = 0.92 + 0.12 * fNoise(vOp.xz * 0.6) + 0.06 * fNoise(vOp.xz * 3.1);
      vec3 col = base * gr;
      float Wu = vFace.y - vFace.x, Wv = vFace.w - vFace.z;
      if (vRoof.y >= 3.0 && Wu >= 4.0 && Wv >= 4.0 && Wu < 250.0 && Wv < 250.0) {
        vec2 t = vec2(cos(vRoof.x), sin(vRoof.x));
        vec2 q = vec2(dot(vOp.xz, t), dot(vOp.xz, vec2(-t.y, t.x))) - vec2(vFace.x, vFace.z);
        float e = min(min(q.x, Wu - q.x), min(q.y, Wv - q.y));
        vec3 pat = col;
        pat *= mix(0.8, 1.0, smoothstep(0.3, 1.8, e));                        // the parapet's shadow
        pat = mix(pat, base * 1.18 + 0.03, 1.0 - smoothstep(0.25, 0.35, e));   // coping
        float rid = fHash(vec2(vFace.x, vFace.z) * 0.37 + vRoof.y);
        if (min(Wu, Wv) > 10.0) {
          vec2 c = vec2(Wu, Wv) * (0.3 + 0.4 * vec2(fHash(vec2(rid, 1.0)), fHash(vec2(rid, 2.0))));
          vec2 hh = vec2(2.2, 1.7);                                           // a stair hut
          float dS = fBox(q - vec2(0.8, -0.8), c, hh);
          pat *= mix(0.72, 1.0, smoothstep(-0.2, 0.6, dS));
          pat = mix(pat, base * 0.9, 1.0 - step(0.0, fBox(q, c, hh)));
          vec2 cell = floor((q - 3.0) / 6.0), cq = (q - 3.0) - cell * 6.0;
          float ph = fHash(cell + rid * 13.0);
          if (ph < 0.3 && q.x > 3.0 && q.y > 3.0 && q.x < Wu - 3.0 && q.y < Wv - 3.0) {   // plant boxes
            vec2 pc = vec2(3.0) + (vec2(fHash(cell + 7.1), fHash(cell + 3.3)) - 0.5) * 1.6;
            vec2 ph2 = mix(vec2(1.1, 0.8), vec2(0.7, 1.3), step(0.15, ph));
            float dP = fBox(cq, pc, ph2);
            pat *= mix(0.75, 1.0, smoothstep(-0.1, 0.45, fBox(cq - vec2(0.5, -0.5), pc, ph2)));
            pat = mix(pat, mix(vec3(0.42, 0.43, 0.44), base, 0.25) * (0.9 + 0.2 * step(0.0, cq.x - pc.x)), 1.0 - step(0.0, dP));
          }
        }
        float px = max(fwidth(q.x), fwidth(q.y));
        col = mix(pat, col * 0.95, smoothstep(0.35, 1.2, px));
      }
      diffuseColor.rgb = col;
    }
  }`).replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
  totalEmissiveRadiance += fLamp;`);
  };
  mat.needsUpdate = true;
}

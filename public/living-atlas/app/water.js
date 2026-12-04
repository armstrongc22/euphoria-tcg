// Living Atlas: the water (polish pass, 2026-12-03). One clock drives every water surface.
// - The sea (overview material M_Web_Sea): colour by depth and coastal foam from sea_depth.png (scripts/web/web_04_water.py:
//   R = sqrt(depth / 4.5 km), G = 1 - distance from land / 4 km), wave normals in three bands that fade with the viewing
//   distance (so they never shimmer), slicks of calm and rough water drifting with the wind, the sun's glitter, and the sky
//   by Fresnel. Over an underwater city it clears as the camera closes in (uSpots, as before).
// - City water (M_City_water: harbours, canals, pools, rivers): fine ripples, glitter and the sky by Fresnel, on its upward
//   faces only.
// - Falls (M_City_falls): streaks pouring down the sheet, and mist at each fall's foot.
import * as THREE from "three";

const NOISE = /* glsl */`
float wHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float wNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(wHash(i), wHash(i + vec2(1.0, 0.0)), u.x), mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
// the slope of five directional waves round the wind (wavelengths about L, deep-water speeds; p and L in km, t in s)
vec2 wSlope(vec2 p, float L, float t, float seed) {
  vec2 g = vec2(0.0);
  for (int i = 0; i < 5; i++) {
    float a = seed + float(i) * 2.39996;
    vec2 d = vec2(cos(0.6 + 0.35 * sin(a * 3.1)), sin(0.6 + 0.35 * sin(a * 3.1)));
    float l = L * (0.55 + 0.3 * float(i));
    float k = 6.2831853 / l;
    g += d * cos(dot(d, p) * k - t * sqrt(0.00981 * k) + a * 7.0) * 0.4;
  }
  return g;
}`;

export function makeWater({ W, D, S, VEX, sky, sunDir, upright }) {
  const uT = { value: 0 };
  const uSky = { value: sky.clone().multiplyScalar(1.08) };
  const depthTex = new THREE.TextureLoader().load("../assets/sea_depth.png", (t) => { t.needsUpdate = true; });
  depthTex.colorSpace = THREE.NoColorSpace; depthTex.flipY = false;
  depthTex.wrapS = depthTex.wrapT = THREE.ClampToEdgeWrapping;
  depthTex.anisotropy = 4;
  const done = new WeakSet();
  const mists = [];
  let level = 1;                                            // the time of day's light on the mist (setLight)

  // ------------------------------------------------------------------ the sea
  function patchSea(mat, spots = [], clear = { value: 0 }) {
    if (!mat || done.has(mat)) return;
    done.add(mat);
    if (spots.length) mat.side = THREE.DoubleSide;
    mat.roughness = 0.1; mat.metalness = 0.0;
    const n = Math.max(spots.length, 1);
    const sp = spots.length ? spots : [new THREE.Vector3(1e6, 1e6, 1)];
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, {
        uT, uSky, uDepth: { value: depthTex }, uWD: { value: new THREE.Vector2(W, D) }, uS: { value: S },
        uShallow: { value: new THREE.Color("#2f9e9a") }, uShelf: { value: new THREE.Color("#1d6f88") },
        uDeep: { value: new THREE.Color("#0a2c48") }, uFoam: { value: new THREE.Color("#eef3f4") },
        uSpots: { value: sp }, uClear: clear,
      });
      sh.vertexShader = "varying vec3 vWp;\n" + sh.vertexShader.replace("#include <worldpos_vertex>",
        "#include <worldpos_vertex>\n  vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      sh.fragmentShader = `varying vec3 vWp; uniform float uT; uniform vec3 uSky; uniform sampler2D uDepth; uniform vec2 uWD;
uniform float uS; uniform vec3 uShallow, uShelf, uDeep, uFoam; uniform vec3 uSpots[${n}]; uniform float uClear;
${NOISE}
` + sh.fragmentShader
        .replace("#include <color_fragment>", `#include <color_fragment>
  vec4 dTx = texture2D(uDepth, vec2(vWp.x / uWD.x + 0.5, vWp.z / uWD.y + 0.5));
  float dKm = dTx.r * dTx.r * 4.5;
  float coastKm = (1.0 - dTx.g) * 4.0;
  vec2 pk = vWp.xz / uS;
  float camKm = length(cameraPosition - vWp) / uS;
  vec3 wc = mix(uShallow, uShelf, smoothstep(0.0, 0.06, dKm));
  wc = mix(wc, uDeep, smoothstep(0.08, 1.6, dKm));
  float slick = smoothstep(0.3, 0.75, wNoise(pk / 38.0 + vec2(uT * 0.0021, uT * 0.0013)));
  float band = (1.0 - smoothstep(0.05, 0.55, coastKm)) * smoothstep(0.0004, 0.005, dKm);
  float roll = sin(coastKm * 26.0 - uT * 0.8 + 4.0 * wNoise(pk * 2.3));
  float brk = smoothstep(0.38, 0.72, wNoise(pk * 6.0 + vec2(uT * 0.05, -uT * 0.03)));
  float lace = wNoise(pk * 22.0 - vec2(uT * 0.08));
  float foam = band * smoothstep(0.62, 0.97, roll * 0.5 + 0.5) * brk * (0.55 + 0.45 * lace) * 0.8;
  foam = max(foam, band * (1.0 - smoothstep(0.0, 0.18, coastKm)) * 0.45 * lace);
  diffuseColor.rgb = mix(wc, uFoam, foam);
  diffuseColor.a = max(mix(0.5, 0.9, smoothstep(0.0, 0.18, dKm)), foam * 0.95);`)
        .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
  roughnessFactor = mix(0.05, 0.22, slick) + foam * 0.6;
  // far off, a broad sheen: the slicks' mirror-smooth patches would throw the sun's (or moon's) glint back as blotches
  roughnessFactor = mix(roughnessFactor, 0.62, smoothstep(30.0, 250.0, length(cameraPosition - vWp) / uS));`)
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
  vec2 sl = wSlope(pk, 0.12, uT, 0.3) * 0.06 * (1.0 - smoothstep(10.0, 40.0, camKm));
  sl += wSlope(pk, 0.9, uT, 1.1) * 0.07 * (1.0 - smoothstep(60.0, 240.0, camKm));
  sl += (vec2(wNoise(pk / 7.0 + uT * 0.004), wNoise(pk / 7.0 + 17.0 - uT * 0.003)) - 0.5) * 0.16 * (1.0 - smoothstep(500.0, 1800.0, camKm));
  sl *= (0.55 + 0.9 * slick) * (1.0 - foam);
  vec3 nW = normalize(vec3(-sl.x, 1.0, -sl.y));
  normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz) * faceDirection;`)
        .replace("#include <opaque_fragment>", `{
    float NdV = max(dot(nW, normalize(cameraPosition - vWp)), 0.0);
    float Fr = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
    outgoingLight = mix(outgoingLight, mix(uSky, uSky * 0.82, NdV), Fr * (1.0 - foam) * 0.85);
    diffuseColor.a = mix(diffuseColor.a, 1.0, Fr * 0.6);
  }
  #include <opaque_fragment>`)
        .replace("#include <dithering_fragment>", `#include <dithering_fragment>
  float inside = 0.0;
  for (int i = 0; i < ${n}; i++) inside = max(inside, 1.0 - smoothstep(0.8, 1.0, distance(vWp.xz, uSpots[i].xy) / uSpots[i].z));
  gl_FragColor.a *= mix(1.0, 0.3, inside * uClear);`);
    };
    mat.needsUpdate = true;
  }

  // ------------------------------------------------------------------ city water (object space: metres, +y up)
  function patchCityWater(mat) {
    if (!mat || done.has(mat)) return;
    done.add(mat);
    mat.roughness = 0.08; mat.metalness = 0.0;
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uT, uSky, uS: { value: S } });
      sh.vertexShader = "varying vec3 vWp; varying vec3 vOp; varying float vUp;\n" + sh.vertexShader.replace("#include <worldpos_vertex>",
        "#include <worldpos_vertex>\n  vWp = (modelMatrix * vec4(transformed, 1.0)).xyz; vOp = position; vUp = normal.y;");
      sh.fragmentShader = `varying vec3 vWp; varying vec3 vOp; varying float vUp; uniform float uT; uniform vec3 uSky; uniform float uS;
${NOISE}
` + sh.fragmentShader
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
  float camKm = length(cameraPosition - vWp) / uS;
  float up = smoothstep(0.7, 0.95, vUp);
  vec2 pm = vOp.xz / 1000.0;
  vec2 sl = wSlope(pm, 0.006, uT, 0.7) * 0.09 * (1.0 - smoothstep(1.5, 5.0, camKm));
  sl += wSlope(pm, 0.03, uT, 2.3) * 0.08 * (1.0 - smoothstep(6.0, 25.0, camKm));
  vec3 nW = normalize(vec3(-sl.x, 1.0, -sl.y));
  if (up > 0.0) normal = normalize(mix(normal, normalize((viewMatrix * vec4(nW, 0.0)).xyz), up));`)
        .replace("#include <opaque_fragment>", `if (up > 0.0) {
    float NdV = max(dot(nW, normalize(cameraPosition - vWp)), 0.0);
    float Fr = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
    outgoingLight = mix(outgoingLight, mix(uSky, uSky * 0.8, NdV), Fr * 0.8 * up);
  }
  #include <opaque_fragment>`);
    };
    mat.needsUpdate = true;
  }

  // ------------------------------------------------------------------ falls: streaks pouring down, mist at the foot
  function patchFalls(mat) {
    if (!mat || done.has(mat)) return;
    done.add(mat);
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uT });
      sh.vertexShader = "varying vec3 vOp; varying vec3 vOn;\n" + sh.vertexShader.replace("#include <begin_vertex>",
        "#include <begin_vertex>\n  vOp = position; vOn = normal;");
      sh.fragmentShader = `varying vec3 vOp; varying vec3 vOn; uniform float uT;
${NOISE}
` + sh.fragmentShader.replace("#include <color_fragment>", `#include <color_fragment>
  float acr = abs(vOn.x) > abs(vOn.z) ? vOp.z : vOp.x;
  float fl = vOp.y + uT * 16.0;
  float st = 0.55 * wNoise(vec2(acr * 0.35, fl * 0.04)) + 0.45 * wNoise(vec2(acr * 1.3 + 7.0, fl * 0.11));
  diffuseColor.rgb = mix(diffuseColor.rgb * vec3(0.55, 0.62, 0.68), vec3(0.97, 0.985, 1.0), smoothstep(0.32, 0.72, st));`);
    };
    mat.needsUpdate = true;
  }

  // the foot of each fall in a falls mesh: 60 m cells, each the lowest round it with a drop of 25 m or more above
  const mistTex = (() => {
    const c = document.createElement("canvas"); c.width = c.height = 64;
    const g = c.getContext("2d"), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(0.45, "rgba(255,255,255,0.45)"); gr.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  function addMist(mesh, terrainMode) {
    const pos = mesh.geometry?.attributes?.position;
    if (!pos) return 0;
    mesh.updateMatrix();
    const v = new THREE.Vector3(), cells = new Map(), C = 60;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrix);
      const k = `${Math.floor(v.x / C)},${Math.floor(v.z / C)}`;
      const c = cells.get(k);
      if (!c) cells.set(k, { lo: v.y, hi: v.y, x: v.x, z: v.z });
      else { if (v.y < c.lo) { c.lo = v.y; c.x = v.x; c.z = v.z; } c.hi = Math.max(c.hi, v.y); }
    }
    const feet = [];
    for (const [k, c] of cells) {
      const [i, j] = k.split(",").map(Number);
      let lowest = true, top = c.hi;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        if (!di && !dj) continue;
        const nb = cells.get(`${i + di},${j + dj}`);
        if (nb) { if (nb.lo < c.lo - 0.5) lowest = false; top = Math.max(top, nb.hi); }
      }
      if (lowest && top - c.lo >= 25) feet.push({ ...c, drop: top - c.lo });
    }
    feet.sort((a, b) => b.drop - a.drop);
    const kept = [];
    for (const f of feet) if (kept.length < 40 && kept.every((q) => Math.hypot(q.x - f.x, q.z - f.z) > 120)) kept.push(f);
    for (const f of kept) {
      const s = THREE.MathUtils.clamp(f.drop * 0.35, 40, 160);
      for (let k = 0; k < 2; k++) {
        const m = new THREE.SpriteMaterial({ map: mistTex, color: new THREE.Color(0xf4f7f8).multiplyScalar(level), transparent: true, depthWrite: false, opacity: 0 });
        const sp = new THREE.Sprite(m);
        const sk = s * (k ? 1.6 : 1.0);
        sp.position.set(f.x + (k ? 12 : 0), f.lo + sk * 0.28, f.z + (k ? -8 : 0));
        sp.scale.set(sk, terrainMode ? sk / VEX : sk, 1);
        mesh.parent.add(sp);
        if (terrainMode) upright(sp, sk / VEX);
        mists.push({ sp, base: k ? 0.22 : 0.38, ph: Math.random() * 6.28 });
      }
    }
    return kept.length;
  }

  function update(now) {
    uT.value = (now / 1000) % 100000;
    for (const m of mists) m.sp.material.opacity = m.base * (0.75 + 0.25 * Math.sin(uT.value * 1.1 + m.ph));
  }
  function forget(gone) {                                   // a city LOD dropped (main.js dropLod): its mist goes with it
    for (let i = mists.length - 1; i >= 0; i--) if (gone.has(mists[i].sp)) mists.splice(i, 1);
  }
  // the visitor's time of day (daylight.js): the sky the water reflects, and the light on the mist
  function setLight(sky, lvl) {
    uSky.value.copy(sky).multiplyScalar(1.08); level = lvl;
    for (const m of mists) m.sp.material.color.setHex(0xf4f7f8).multiplyScalar(lvl);
  }
  return { patchSea, patchCityWater, patchFalls, addMist, update, uT, forget, setLight };
}

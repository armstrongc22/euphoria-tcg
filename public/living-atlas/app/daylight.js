// Living Atlas: the light of the visitor's own time of day (owner, 2026-12-04: "add a feature that maps the time of day to
// the users time"). Pure functions: a local date in, the sun and the scene's light levels out. No location is asked for:
//   - the day's length follows the season at a mid latitude (35 degrees), with solar noon at 12:00 standard time;
//   - the visitor's clock says whether it is on summer time (noon moves to 13:00) and which hemisphere keeps it (a zone whose
//     offset grows in January is southern: its seasons are mirrored); a zone without summer time is taken as northern.
// The sun rises in the east and sets in the west and crosses the north side of the map, so the afternoon light falls from
// the west-north-west, as in the approved renders (the relief reads lit from the upper left). By night a moon lights the
// world from the opposite side of the sky.
import * as THREE from "three";

const RAD = Math.PI / 180;
const LAT = 35 * RAD;
const smooth = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };

export function clockFacts(date) {
  const y = date.getFullYear();
  const jan = new Date(y, 0, 1).getTimezoneOffset(), jul = new Date(y, 6, 1).getTimezoneOffset();
  return { south: jan < jul, summerTime: date.getTimezoneOffset() < Math.max(jan, jul) };
}

/** The sun at a local date: elevation (degrees), and its direction in the scene (x east, y up, z towards the map's foot). */
export function sunAt(date) {
  const { south, summerTime } = clockFacts(date);
  const doy = (date - new Date(date.getFullYear(), 0, 1)) / 864e5;
  const decl = (south ? -1 : 1) * 23.44 * RAD * Math.sin(2 * Math.PI * (doy - 81) / 365);
  const hours = date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600 - (summerTime ? 1 : 0);
  const H = (hours - 12) * 15 * RAD;                       // the hour angle: 0 at solar noon
  const el = Math.asin(Math.sin(LAT) * Math.sin(decl) + Math.cos(LAT) * Math.cos(decl) * Math.cos(H));
  const cosAz = (Math.sin(decl) - Math.sin(el) * Math.sin(LAT)) / Math.max(Math.cos(el) * Math.cos(LAT), 1e-6);
  let az = Math.acos(Math.min(Math.max(cosAz, -1), 1));   // from north, clockwise: east 90, west 270
  if (H > 0) az = 2 * Math.PI - az;
  // the scene's z runs down the map (south): mirroring z puts the midday sun over the map's north side
  const dir = new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).normalize();
  return { elevation: el / RAD, azimuth: az / RAD, dir };
}

const C = (h) => new THREE.Color(h);
// The sky by the sun's elevation (degrees), from deep night to full day.
const SKY = [[-14, C(0x0b1222)], [-7, C(0x27324f)], [-2.5, C(0x7a6f86)], [1, C(0xc99a83)], [5, C(0xbfb2a2)], [12, C(0x9fb3c6)]];
function skyAt(el, out) {
  if (el <= SKY[0][0]) return out.copy(SKY[0][1]);
  for (let i = 1; i < SKY.length; i++) {
    if (el <= SKY[i][0]) return out.lerpColors(SKY[i - 1][1], SKY[i][1], smooth(SKY[i - 1][0], SKY[i][0], el));
  }
  return out.copy(SKY[SKY.length - 1][1]);
}

const DAY_SUN = C(0xfff1dc), LOW_SUN = C(0xffa060), MOON = C(0xa9bde8);
const HEMI_SKY_DAY = C(0xdfe8f2), HEMI_SKY_NIGHT = C(0x5f76aa), HEMI_GROUND_DAY = C(0x3a3226), HEMI_GROUND_NIGHT = C(0x12151c);

/**
 * The scene's light for a local date. `day` is the ambient level (0 night, 1 day); `night` brings the windows' lamps on
 * (from a little before sunset); `stars` shows the stars once the sky is dark; `level` scales what no light reaches
 * (roads, clouds, mist, the floating lake).
 */
export function lightAt(date) {
  const sun = sunAt(date), el = sun.elevation;
  const sunUp = smooth(-2, 6, el), moonUp = 1 - smooth(-12, -3, el), day = smooth(-10, 6, el);
  const moonEl = Math.max(35, -el) * RAD;
  const moonDir = new THREE.Vector3(-sun.dir.x, 0, -sun.dir.z);
  if (moonDir.lengthSq() < 1e-6) moonDir.set(0.6, 0, -0.8);
  moonDir.normalize().multiplyScalar(Math.cos(moonEl)).setY(Math.sin(moonEl));
  const useSun = sunUp > 0;
  return {
    elevation: el,
    dir: useSun ? sun.dir : moonDir.normalize(),
    lightColour: useSun ? LOW_SUN.clone().lerp(DAY_SUN, smooth(1, 20, el)) : MOON.clone(),
    lightIntensity: useSun ? 2.2 * sunUp : 0.5 * moonUp,
    hemiSky: HEMI_SKY_NIGHT.clone().lerp(HEMI_SKY_DAY, day),
    hemiGround: HEMI_GROUND_NIGHT.clone().lerp(HEMI_GROUND_DAY, day),
    hemiIntensity: 0.3 + (1.1 - 0.3) * day,
    sky: skyAt(el, new THREE.Color()),
    day,
    night: 1 - smooth(-6, 4, el),
    stars: 1 - smooth(-13, -6, el),
    level: 0.22 + 0.78 * day,
  };
}

/** A few words for the time of day, for the Layers panel. */
export function phaseOf(date, el) {
  if (el < -6) return "night";
  const pm = date.getHours() >= 12;
  if (el < 4) return pm ? "dusk" : "dawn";
  if (el < 20) return pm ? "late afternoon" : "early morning";
  return pm ? "afternoon" : "morning";
}

/** The stars: points on the upper sky, kept at the camera so they stay at infinity. */
export function makeStars(n = 1400) {
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let s = 12345; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < n; i++) {
    const y = 0.04 + 0.96 * Math.sqrt(rnd()), a = rnd() * 2 * Math.PI, r = Math.sqrt(1 - y * y);
    pos.set([r * Math.cos(a) * 150, y * 150, r * Math.sin(a) * 150], i * 3);
    const b = 0.45 + 0.55 * rnd() ** 3, w = rnd();
    col.set([b * (0.9 + 0.1 * w), b * 0.93, b * (1.05 - 0.1 * w)], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  const m = new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0,
    depthWrite: false, fog: false });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false; p.renderOrder = -1; p.visible = false;
  return p;
}

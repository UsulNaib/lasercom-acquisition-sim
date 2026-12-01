// Link geometry: SGP4 propagation, pass search, Sun position and per-terminal constraints.
import * as sat from '../vendor/satellite.es.js';

const DEG = Math.PI / 180;
const RE_KM = 6378.137;
const C_MS = 299792458;

// Constraint bits (per terminal, per sample)
export const VIOL = { ELEV: 1, SUN: 2, FOR: 4, RATE: 8, KEYHOLE: 16, EARTH: 32 };
export const VIOL_LABEL = {
  1: 'Below min elevation', 2: 'Sun exclusion', 4: 'Outside field of regard',
  8: 'Max tracking rate exceeded', 16: 'Above max elevation (keyhole)', 32: 'Earth blocks line of sight',
};
export function violText(mask) {
  return Object.keys(VIOL_LABEL).filter((b) => mask & b).map((b) => VIOL_LABEL[b]).join(', ');
}

// ---------------------------------------------------------------- vectors
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const n = norm(a); return [a[0] / n, a[1] / n, a[2] / n]; };
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const angleBetween = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b)))));
const xyz = (p) => [p.x, p.y, p.z];

// ---------------------------------------------------------------- TLE helpers
export function tleChecksum(line) {
  let s = 0;
  for (const ch of line.slice(0, 68)) {
    if (ch >= '0' && ch <= '9') s += +ch;
    else if (ch === '-') s += 1;
  }
  return s % 10;
}

export function parseTleText(text) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim());
  const i1 = lines.findIndex((l) => l.startsWith('1 '));
  if (i1 < 0 || !lines[i1 + 1] || !lines[i1 + 1].startsWith('2 ')) throw new Error('No valid TLE found in response');
  return { name: i1 > 0 ? lines[i1 - 1].trim() : '', line1: lines[i1], line2: lines[i1 + 1] };
}

// Alpha-5 catalogue numbers (A0000 = 100000) for objects beyond 99999.
function catalogNumber(field) {
  const f = field.trim();
  if (/^[0-9]+$/.test(f)) return parseInt(f, 10);
  const m = /^([A-HJ-NP-Z])([0-9]{4})$/.exec(f);
  if (!m) return NaN;
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return (10 + letters.indexOf(m[1])) * 10000 + parseInt(m[2], 10);
}

/**
 * All element sets in a TLE / 3LE text (e.g. a CelesTrak or Space-Track download, one or many objects).
 * Name lines are optional ("0 NAME" from Space-Track is accepted). Returns
 * [{ name, line1, line2, catnr, epoch (ISO), checksumOk }].
 */
export function parseTleFile(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());
  const out = [];
  for (let i = 0; i < lines.length - 1; i++) {
    const l1 = lines[i], l2 = lines[i + 1];
    if (!(l1.startsWith('1 ') && l2.startsWith('2 ') && l1.length >= 68 && l2.length >= 68)) continue;
    let name = '';
    if (i > 0 && !lines[i - 1].startsWith('1 ') && !lines[i - 1].startsWith('2 ')) name = lines[i - 1].replace(/^0 /, '').trim();
    const line1 = l1.slice(0, 69), line2 = l2.slice(0, 69);
    const ck = (l) => l.length < 69 || tleChecksum(l) === +l[68];
    const catnr = catalogNumber(line1.slice(2, 7));
    let epoch = null;
    try { epoch = tleEpoch(line1).toISOString(); } catch { /* ignore */ }
    out.push({ name: name || `NORAD ${catnr}`, line1, line2, catnr, epoch, checksumOk: ck(line1) && ck(line2) });
    i++;
  }
  return out;
}

export function tleEpoch(line1) {
  const yy = parseInt(line1.slice(18, 20), 10);
  const doy = parseFloat(line1.slice(20, 32));
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  return new Date(Date.UTC(year, 0, 1) + (doy - 1) * 86400000);
}

function fmtField(v, width, decimals) {
  return v.toFixed(decimals).padStart(width, ' ');
}

// Derive a TLE for a second satellite by offsetting inclination, RAAN and mean anomaly.
export function offsetTle(line1, line2, { dM = 0, dRaan = 0, dIncl = 0 } = {}) {
  const wrap = (x) => ((x % 360) + 360) % 360;
  const incl = Math.min(180, Math.max(0, parseFloat(line2.slice(8, 16)) + dIncl));
  const raan = wrap(parseFloat(line2.slice(17, 25)) + dRaan);
  const m = wrap(parseFloat(line2.slice(43, 51)) + dM);
  let l2 = line2.slice(0, 8) + fmtField(incl, 8, 4) + ' ' + fmtField(raan, 8, 4) + line2.slice(25, 43) + fmtField(m, 8, 4) + line2.slice(51, 68);
  l2 = l2 + tleChecksum(l2);
  return [line1, l2];
}

export function makeSatrec(l1, l2) {
  const rec = sat.twoline2satrec(l1.trim(), l2.trim());
  if (rec.error) throw new Error(`TLE could not be parsed (SGP4 error ${rec.error})`);
  return rec;
}

function propagate(rec, date) {
  const pv = sat.propagate(rec, date);
  if (!pv || !pv.position) throw new Error('SGP4 propagation failed (orbit decayed or invalid TLE)');
  return { r: xyz(pv.position), v: xyz(pv.velocity) };
}

// ---------------------------------------------------------------- Sun
// Low-precision solar direction (Astronomical Almanac), ECI (true-of-date ~ TEME), unit vector.
export function sunDirEci(date) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.460 + 0.9856474 * n) * DEG;
  const g = (357.528 + 0.9856003 * n) * DEG;
  const lam = L + (1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG;
  const eps = (23.439 - 0.0000004 * n) * DEG;
  return [Math.cos(lam), Math.cos(eps) * Math.sin(lam), Math.sin(eps) * Math.sin(lam)];
}

// ---------------------------------------------------------------- ground station
function gsEci(gs, date) {
  const gmst = sat.gstime(date);
  const gd = { latitude: gs.latDeg * DEG, longitude: gs.lonDeg * DEG, height: gs.altM / 1000 };
  return { r: xyz(sat.ecfToEci(sat.geodeticToEcf(gd), gmst)), gd, gmst };
}

function lookAngles(gs, satR, date) {
  const gmst = sat.gstime(date);
  const gd = { latitude: gs.latDeg * DEG, longitude: gs.lonDeg * DEG, height: gs.altM / 1000 };
  const ecf = sat.eciToEcf({ x: satR[0], y: satR[1], z: satR[2] }, gmst);
  const la = sat.ecfToLookAngles(gd, ecf);
  return { az: la.azimuth / DEG, el: la.elevation / DEG, range: la.rangeSat };
}

function subPoint(r, date) {
  const g = sat.eciToGeodetic({ x: r[0], y: r[1], z: r[2] }, sat.gstime(date));
  let lon = g.longitude / DEG;
  lon = ((lon + 540) % 360) - 180;
  return { lat: g.latitude / DEG, lon, altKm: g.height };
}

// Minimum altitude of the straight segment between two ECI points (spherical Earth).
function grazingAltKm(r1, r2) {
  const d = sub(r2, r1);
  const t = Math.max(0, Math.min(1, -dot(r1, d) / dot(d, d)));
  return norm([r1[0] + d[0] * t, r1[1] + d[1] * t, r1[2] + d[2] * t]) - RE_KM;
}

function mountVector(axis, r, v) {
  switch (axis) {
    case 'zenith': return unit(r);
    case 'velocity': return unit(v);
    case 'antiVelocity': return scale(unit(v), -1);
    case 'crossTrackPos': return unit(cross(r, v));
    case 'crossTrackNeg': return scale(unit(cross(r, v)), -1);
    case 'nadir':
    default: return scale(unit(r), -1);
  }
}

// Express a vector in the local LVLH frame of a satellite (x: along, y: cross, z: radial).
function toLvlh(vec, r, v) {
  const z = unit(r);
  const y = unit(cross(r, v));
  const x = cross(y, z);
  return [dot(vec, x), dot(vec, y), dot(vec, z)];
}

// Sun elevation above the local horizon of a ground station [deg].
export function sunElevationAt(gs, date) {
  const up = unit(gsEci(gs, date).r);
  return 90 - angleBetween(up, sunDirEci(date)) / DEG;
}

// All S2G passes above the minimum elevation in the configured search window.
export function listPasses(cfg) {
  const rec = makeSatrec(cfg.orbit.tleA1, cfg.orbit.tleA2);
  const start = resolveStartTime(cfg);
  const days = Math.max(0.01, Math.min(30, cfg.scenario.passSearchDays || 2));
  return findPasses(rec, cfg.groundStation, start, days * 24, cfg.groundStation.minElevationDeg);
}

// ---------------------------------------------------------------- pass search
export function findPasses(rec, gs, start, hours, minEl) {
  const passes = [];
  const step = 20;
  const end = start.getTime() + hours * 3600e3;
  let prevEl = -90;
  let rise = null;
  let maxEl = -90;
  let tMax = null;
  let above = 0;
  const elAt = (t) => lookAngles(gs, propagate(rec, new Date(t)).r, new Date(t)).el;
  const refine = (t0, t1, up) => { // bisection to 1 s
    let a = t0, b = t1;
    while (b - a > 1000) {
      const m = (a + b) / 2;
      const ok = elAt(m) >= 0;
      if (ok === up) b = m; else a = m;
    }
    return new Date(Math.round(b / 1000) * 1000);
  };
  for (let t = start.getTime(); t <= end; t += step * 1000) {
    const el = elAt(t);
    if (el >= 0 && prevEl < 0) {
      rise = t === start.getTime() ? new Date(t) : refine(t - step * 1000, t, true);
      maxEl = el; tMax = t;
    }
    if (rise && el > maxEl) { maxEl = el; tMax = t; }
    if (rise && el >= minEl) above += step;
    if (el < 0 && prevEl >= 0 && rise) {
      const set = refine(t - step * 1000, t, false);
      passes.push({ rise, set, maxEl, tMax: new Date(tMax), aboveMinS: above, sunElDeg: sunElevationAt(gs, new Date(tMax)) });
      rise = null; maxEl = -90; above = 0;
    }
    prevEl = el;
  }
  return passes.filter((p) => p.maxEl >= minEl);
}

// ---------------------------------------------------------------- start time
export function resolveStartTime(cfg) {
  const s = (cfg.scenario.startTimeUtc || '').trim();
  if (s) {
    const d = new Date(s);
    if (isNaN(d)) throw new Error(`Invalid start time "${s}"`);
    return d;
  }
  const ep = tleEpoch(cfg.orbit.tleA1);
  return new Date(ep.getTime() + (cfg.scenario.assumedTleAgeDays || 0) * 86400e3);
}

export function satBTle(cfg) {
  const o = cfg.orbit;
  if (o.satBSource === 'tle') return [o.tleB1, o.tleB2];
  return offsetTle(o.tleA1, o.tleA2, { dM: o.offsetMeanAnomalyDeg, dRaan: o.offsetRaanDeg, dIncl: o.offsetInclinationDeg });
}

// ---------------------------------------------------------------- main
// Returns 1 Hz geometry samples over the simulation window.
export function computeGeometry(cfg) {
  const sc = cfg.scenario;
  if (sc.geometryMode === 'fixed') return fixedGeometry(cfg);

  const recA = makeSatrec(cfg.orbit.tleA1, cfg.orbit.tleA2);
  const searchStart = resolveStartTime(cfg);
  let t0, t1, pass = null, recB = null, tleB = null, passIndex = null, passCount = null, passWarning = null;

  if (sc.linkType === 'S2G') {
    const passes = listPasses(cfg);
    if (!passes.length) throw new Error(`No pass above ${cfg.groundStation.minElevationDeg}° within ${sc.passSearchDays} days of ${searchStart.toISOString()}`);
    passIndex = 0;
    const sel = Date.parse(sc.passRiseUtc || '');
    if (isFinite(sel)) {
      const k = passes.findIndex((p) => Math.abs(p.rise.getTime() - sel) < 300e3);
      if (k >= 0) passIndex = k;
      else passWarning = `Selected pass (${sc.passRiseUtc}) is not in the search window any more – using the first pass.`;
    }
    pass = passes[passIndex];
    passCount = passes.length;
    t0 = pass.rise.getTime();
    t1 = Math.min(pass.set.getTime(), t0 + sc.maxSimDurationS * 1000);
  } else {
    tleB = satBTle(cfg);
    recB = makeSatrec(tleB[0], tleB[1]);
    t0 = Math.round(searchStart.getTime() / 1000) * 1000;
    t1 = t0 + sc.maxSimDurationS * 1000;
  }

  const n = Math.floor((t1 - t0) / 1000) + 1;
  const g = {
    mode: 'tle', linkType: sc.linkType, t0: new Date(t0).toISOString(), n, dt: 1,
    tleEpochA: tleEpoch(cfg.orbit.tleA1).toISOString(),
    tleAgeDaysA: (t0 - tleEpoch(cfg.orbit.tleA1).getTime()) / 86400e3,
    tleAgeDaysB: null,
    pass: pass && { rise: pass.rise.toISOString(), set: pass.set.toISOString(), maxEl: pass.maxEl, tMax: pass.tMax.toISOString(), index: passIndex, count: passCount, warning: passWarning },
    rangeKm: new Float64Array(n), rateUradS: new Float64Array(n), paaUrad: new Float64Array(n),
    elevDeg: new Float64Array(n), azDeg: new Float64Array(n), sunElevDeg: new Float64Array(n),
    sunSepA: new Float64Array(n), sunSepB: new Float64Array(n),
    forA: new Float64Array(n), forB: new Float64Array(n),
    mechRateA: new Float64Array(n), mechRateB: new Float64Array(n),
    grazingKm: new Float64Array(n),
    subA: [], subB: [], sunAz: new Float64Array(n),
  };
  if (recB) g.tleAgeDaysB = (t0 - tleEpoch(tleB[0]).getTime()) / 86400e3;
  if (sc.linkType === 'S2G') g.tleAgeDaysB = g.tleAgeDaysA; // ground knows sat through TLE A

  const state = (ms) => {
    const date = new Date(ms);
    const a = propagate(recA, date);
    let b;
    if (recB) b = propagate(recB, date);
    else {
      const gse = gsEci(cfg.groundStation, date);
      // Earth rotation velocity of the station
      const w = 7.2921159e-5;
      b = { r: gse.r, v: [-w * gse.r[1], w * gse.r[0], 0] };
    }
    return { date, a, b };
  };

  const tA = cfg.terminals.A, tB = cfg.terminals.B;
  let prev = state(t0 - 1000);
  let prevLook = sc.linkType === 'S2G' ? lookAngles(cfg.groundStation, prev.a.r, prev.date) : null;
  for (let i = 0; i < n; i++) {
    const cur = state(t0 + i * 1000);
    const losAB = sub(cur.b.r, cur.a.r); // from A to B
    const losPrev = sub(prev.b.r, prev.a.r);
    const range = norm(losAB);
    const rate = angleBetween(losAB, losPrev); // rad/s (inertial)
    g.rangeKm[i] = range;
    g.rateUradS[i] = rate * 1e6;
    g.paaUrad[i] = 2 * rate * range * 1000 / C_MS * 1e6;
    const sun = sunDirEci(cur.date);
    g.sunSepA[i] = angleBetween(losAB, sun) / DEG;
    g.sunSepB[i] = angleBetween(scale(losAB, -1), sun) / DEG;
    g.forA[i] = angleBetween(losAB, mountVector(tA.mountAxis, cur.a.r, cur.a.v)) / DEG;
    // Mechanical rate for A: LOS rate relative to its LVLH (body) frame.
    const la = toLvlh(unit(losAB), cur.a.r, cur.a.v), lp = toLvlh(unit(losPrev), prev.a.r, prev.a.v);
    g.mechRateA[i] = angleBetween(la, lp) / DEG;
    g.subA.push(subPoint(cur.a.r, cur.date));
    if (sc.linkType === 'S2G') {
      const look = lookAngles(cfg.groundStation, cur.a.r, cur.date);
      g.elevDeg[i] = look.el;
      g.azDeg[i] = ((look.az % 360) + 360) % 360;
      g.forB[i] = 90 - look.el; // zenith angle for an az/el mount
      let daz = look.az - prevLook.az;
      daz = ((daz + 540) % 360) - 180;
      g.mechRateB[i] = Math.max(Math.abs(daz), Math.abs(look.el - prevLook.el));
      prevLook = look;
      const up = unit(cur.b.r);
      g.sunElevDeg[i] = 90 - angleBetween(up, sun) / DEG;
      // sun azimuth (for sky plot) from local ENU
      const east = unit(cross([0, 0, 1], up));
      const north = cross(up, east);
      g.sunAz[i] = ((Math.atan2(dot(sun, east), dot(sun, north)) / DEG) + 360) % 360;
      g.grazingKm[i] = NaN;
      if (i === 0) g.gs = { lat: cfg.groundStation.latDeg, lon: cfg.groundStation.lonDeg };
    } else {
      g.elevDeg[i] = NaN; g.azDeg[i] = NaN; g.sunElevDeg[i] = NaN;
      g.forB[i] = angleBetween(scale(losAB, -1), mountVector(tB.mountAxis, cur.b.r, cur.b.v)) / DEG;
      const lb = toLvlh(unit(scale(losAB, -1)), cur.b.r, cur.b.v), lbp = toLvlh(unit(scale(losPrev, -1)), prev.b.r, prev.b.v);
      g.mechRateB[i] = angleBetween(lb, lbp) / DEG;
      g.grazingKm[i] = grazingAltKm(cur.a.r, cur.b.r);
      g.subB.push(subPoint(cur.b.r, cur.date));
    }
    prev = cur;
  }
  applyConstraints(g, cfg);
  return g;
}

function fixedGeometry(cfg) {
  const f = cfg.fixedGeometry;
  const n = Math.max(2, Math.floor(Math.min(f.durationS, cfg.scenario.maxSimDurationS)) + 1);
  const fill = (v) => new Float64Array(n).fill(v);
  const g = {
    mode: 'fixed', linkType: cfg.scenario.linkType, t0: new Date(Date.UTC(2026, 0, 1)).toISOString(), n, dt: 1,
    tleAgeDaysA: cfg.scenario.assumedTleAgeDays, tleAgeDaysB: cfg.scenario.assumedTleAgeDays, pass: null,
    rangeKm: fill(f.rangeKm), rateUradS: fill(f.angularRateUradS),
    paaUrad: fill(2 * f.angularRateUradS * 1e-6 * f.rangeKm * 1000 / C_MS * 1e6),
    elevDeg: fill(cfg.scenario.linkType === 'S2G' ? f.elevationDeg : NaN), azDeg: fill(NaN), sunElevDeg: fill(NaN),
    sunSepA: fill(180), sunSepB: fill(180), forA: fill(0), forB: fill(0), mechRateA: fill(0), mechRateB: fill(0),
    grazingKm: fill(NaN), subA: [], subB: [], sunAz: fill(NaN),
  };
  g.violA = new Uint8Array(n);
  g.violB = new Uint8Array(n);
  return g;
}

// Evaluate per-terminal constraint violations for each sample.
export function applyConstraints(g, cfg) {
  const n = g.n;
  g.violA = new Uint8Array(n);
  g.violB = new Uint8Array(n);
  if (g.mode === 'fixed') return g;
  const tA = cfg.terminals.A, tB = cfg.terminals.B;
  const gs = cfg.groundStation;
  for (let i = 0; i < n; i++) {
    let a = 0, b = 0;
    if (g.linkType === 'S2G') {
      if (g.elevDeg[i] < gs.minElevationDeg) { a |= VIOL.ELEV; b |= VIOL.ELEV; }
      if (g.elevDeg[i] > gs.maxElevationDeg) b |= VIOL.KEYHOLE;
    } else if (g.grazingKm[i] < cfg.constraints.earthGrazingAltKm) { a |= VIOL.EARTH; b |= VIOL.EARTH; }
    if (g.sunSepA[i] < tA.sunExclusionDeg) a |= VIOL.SUN;
    // Ground: the Sun only matters when it is above the horizon
    if (g.sunSepB[i] < tB.sunExclusionDeg && !(g.linkType === 'S2G' && g.sunElevDeg[i] < 0)) b |= VIOL.SUN;
    if (g.forA[i] > tA.forHalfAngleDeg) a |= VIOL.FOR;
    if (g.forB[i] > tB.forHalfAngleDeg) b |= VIOL.FOR;
    if (g.mechRateA[i] > tA.maxTrackRateDegS) a |= VIOL.RATE;
    if (g.mechRateB[i] > tB.maxTrackRateDegS) b |= VIOL.RATE;
    g.violA[i] = a; g.violB[i] = b;
  }
  return g;
}

// Plain-object version for postMessage / JSON
export function geometryToPlain(g) {
  const o = {};
  for (const [k, v] of Object.entries(g)) o[k] = ArrayBuffer.isView(v) ? Array.from(v) : v;
  return o;
}

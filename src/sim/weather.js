// Cloud forecasts from the Open-Meteo ensemble API (https://open-meteo.com, data CC BY 4.0)
// and their conversion into the cloud blockage process of the space-to-ground link.
//
// Response format (Open-Meteo source, ForecastApiResult): member 0 is "<var>", further members are
// "<var>_member01", "<var>_member02", ...  Generic model names (ecmwf_ifs025, icon_seamless, gfs025,
// gem_global) are remapped by the ensemble endpoint to their ensemble domains.
// The station altitude is sent as `elevation`: Open-Meteo then picks the terrain-optimised grid cell
// (closest model terrain height) – important on mountain sites such as Tenerife.
//
// Clouds relative to the station: with pressure-level data (cloud cover per level, derived by
// Open-Meteo from relative humidity with the Sundqvist scheme, plus geopotential heights) only the
// levels at or above the station count. Without it, the low layer (0–3 km) is scaled by the part of
// it that lies above the station.

export const WEATHER_MODELS = {
  ecmwf_ifs025: { label: 'ECMWF IFS ensemble 0.25° (51 members, 15 days)', days: 15 },
  gem_global: { label: 'CMC GEM ensemble (21 members, 16 days)', days: 16 },
  gfs025: { label: 'NOAA GEFS 0.25° (31 members, 10 days)', days: 10 },
  icon_seamless: { label: 'DWD ICON EPS (40 members, 7.5 days; total cloud only)', days: 7.5 },
};

const VARS = {
  total: 'cloud_cover', low: 'cloud_cover_low', mid: 'cloud_cover_mid', high: 'cloud_cover_high',
  w850: 'wind_speed_850hPa', w500: 'wind_speed_500hPa', w200: 'wind_speed_200hPa', w10: 'wind_speed_10m', rh: 'relative_humidity_2m',
};
export const CLOUD_LEVELS = [1000, 925, 850, 700, 600, 500, 400, 300, 250, 200]; // hPa
const MET_LEVELS = [1000, 925, 850, 700, 600, 500];                                // rh + wind for station level
const LOW_KM = 1.5, MID_KM = 5, HIGH_KM = 9;

const ymd = (d) => d.toISOString().slice(0, 10);

// Which archive serves a period: the ensemble API keeps the last 93 days (Open-Meteo source,
// historyStartDate = now − 93 d); older periods back to 2016 come from the historical-forecast API
// (archived deterministic forecasts, one member).
export const ENSEMBLE_HISTORY_DAYS = 90;
export const HISTORICAL_START = Date.UTC(2016, 0, 1);
export function weatherSource(startMs, nowMs = Date.now()) {
  if (startMs < HISTORICAL_START) return null;
  return startMs >= nowMs - ENSEMBLE_HISTORY_DAYS * 86400e3 ? 'ensemble' : 'historical';
}

export function forecastUrl(lat, lon, model, start, end, elevationM, source = 'ensemble') {
  const hourly = [
    ...Object.values(VARS),
    ...CLOUD_LEVELS.map((l) => `cloud_cover_${l}hPa`),
    ...CLOUD_LEVELS.map((l) => `geopotential_height_${l}hPa`),
    ...MET_LEVELS.map((l) => `relative_humidity_${l}hPa`),
    ...MET_LEVELS.filter((l) => l !== 850 && l !== 500).map((l) => `wind_speed_${l}hPa`),
  ];
  const q = new URLSearchParams({
    latitude: lat.toFixed(4), longitude: lon.toFixed(4),
    hourly: hourly.join(','), models: model,
    wind_speed_unit: 'ms', timeformat: 'unixtime',
    start_date: ymd(start), end_date: ymd(end),
  });
  if (Number.isFinite(elevationM)) q.set('elevation', String(Math.round(elevationM)));
  if (source === 'historical') {
    q.delete('models'); // best available model for that date
    return `https://historical-forecast-api.open-meteo.com/v1/forecast?${q}`;
  }
  return `https://ensemble-api.open-meteo.com/v1/ensemble?${q}`;
}

const round = (arr, d) => arr.map((v) => (v === null || v === undefined ? null : +(+v).toFixed(d)));
const hasData = (arr) => Array.isArray(arr) && arr.some((v) => v !== null && v !== undefined);

// Turn the API response into a compact snapshot that is stored in the configuration JSON.
export function parseEnsemble(json, model, fetchedAt = new Date(), stationAltM = null, source = 'ensemble') {
  if (!json || json.error) throw new Error(json && json.reason ? `Open-Meteo: ${json.reason}` : 'Empty response from Open-Meteo');
  const h = json.hourly;
  if (!h || !Array.isArray(h.time) || !h.time.length) throw new Error('Open-Meteo response has no hourly data');
  let nMembers = 1;
  for (const k of Object.keys(h)) { const m = /_member(\d+)$/.exec(k); if (m) nMembers = Math.max(nMembers, +m[1] + 1); }
  const members = [];
  for (let m = 0; m < nMembers; m++) {
    const suf = m === 0 ? '' : `_member${String(m).padStart(2, '0')}`;
    const mem = {};
    let any = false;
    for (const [key, name] of Object.entries(VARS)) {
      const arr = h[name + suf];
      mem[key] = hasData(arr) ? round(arr, key.startsWith('w') ? 1 : 0) : null;
      if (mem[key] && ['total', 'low', 'mid', 'high'].includes(key)) any = true;
    }
    const pl = { cc: {}, rh: {}, ws: {} };
    let anyPl = false;
    for (const l of CLOUD_LEVELS) { const a = h[`cloud_cover_${l}hPa${suf}`]; if (hasData(a)) { pl.cc[l] = round(a, 0); anyPl = true; } }
    for (const l of MET_LEVELS) {
      const r = h[`relative_humidity_${l}hPa${suf}`]; if (hasData(r)) pl.rh[l] = round(r, 0);
      const w = h[`wind_speed_${l}hPa${suf}`]; if (hasData(w)) pl.ws[l] = round(w, 1);
    }
    if (mem.w850 && !pl.ws[850]) pl.ws[850] = mem.w850;
    if (mem.w500 && !pl.ws[500]) pl.ws[500] = mem.w500;
    if (anyPl) { mem.pl = pl; any = true; }
    if (any) members.push(mem);
  }
  if (!members.length) throw new Error('Open-Meteo returned no cloud data for this model, location and period');
  // Heights of the pressure levels (control member; the spread between members is negligible here)
  const gh = {};
  for (const l of CLOUD_LEVELS) {
    const a = h[`geopotential_height_${l}hPa`];
    if (hasData(a)) gh[l] = a.map((v) => (v === null || v === undefined ? null : Math.round(v / 10) * 10));
  }
  const snap = {
    source: source === 'historical' ? 'Open-Meteo historical forecast API (CC BY 4.0)' : 'Open-Meteo ensemble API (CC BY 4.0)',
    kind: source, model: source === 'historical' ? 'best_match' : model, fetchedUtc: fetchedAt.toISOString(),
    lat: json.latitude, lon: json.longitude, modelElevationM: json.elevation ?? null, stationAltM,
    times: h.time.map((t) => +t), members, gh: Object.keys(gh).length ? gh : null,
  };
  return trimSnapshot(snap);
}

// Drop leading/trailing hours in which no member has any cloud value (e.g. archive not available
// for the first days of the request), so the reported coverage matches the real data.
function trimSnapshot(snap) {
  const n = snap.times.length;
  const has = (k) => snap.members.some((m) => ['total', 'low', 'mid', 'high'].some((v) => m[v] && m[v][k] != null)
    || (m.pl && Object.values(m.pl.cc).some((a) => a[k] != null)));
  let a = 0, b = n - 1;
  while (a < n && !has(a)) a++;
  while (b > a && !has(b)) b--;
  if (a >= n) throw new Error('Open-Meteo returned no cloud data for this model, location and period');
  if (a === 0 && b === n - 1) return snap;
  const cut = (arr) => (Array.isArray(arr) ? arr.slice(a, b + 1) : arr);
  snap.times = cut(snap.times);
  for (const m of snap.members) {
    for (const k of Object.keys(m)) if (Array.isArray(m[k])) m[k] = cut(m[k]);
    if (m.pl) for (const kind of Object.keys(m.pl)) for (const l of Object.keys(m.pl[kind])) m.pl[kind][l] = cut(m.pl[kind][l]);
  }
  if (snap.gh) for (const l of Object.keys(snap.gh)) snap.gh[l] = cut(snap.gh[l]);
  return snap;
}

export function snapshotRange(snap) {
  if (!snap || !snap.times || !snap.times.length) return null;
  return [snap.times[0] * 1000, snap.times[snap.times.length - 1] * 1000];
}

export function snapshotCovers(snap, t0Ms, t1Ms) {
  const r = snapshotRange(snap);
  return !!r && t0Ms >= r[0] && t1Ms <= r[1];
}

export function hasPressureLevels(snap) {
  return !!(snap && snap.gh && snap.members.some((m) => m.pl && Object.keys(m.pl.cc).length));
}

function interp(arr, k, f) {
  if (!arr) return null;
  const a = arr[k], b = arr[Math.min(arr.length - 1, k + 1)];
  const na = a === null || a === undefined, nb = b === null || b === undefined;
  if (na && nb) return null;
  if (na) return b;
  if (nb) return a;
  return a + (b - a) * f;
}

function timeIndex(snap, tMs) {
  const t = tMs / 1000, times = snap.times;
  let k = 0;
  if (t >= times[times.length - 1]) k = times.length - 1;
  else if (t > times[0]) k = Math.max(0, Math.min(times.length - 2, Math.floor((t - times[0]) / (times[1] - times[0]))));
  const step = times.length > 1 ? times[1] - times[0] : 3600;
  return [k, Math.max(0, Math.min(1, (t - times[k]) / step))];
}

// Weather of member m at time tMs (linear interpolation of the hourly values).
export function sampleMember(snap, m, tMs) {
  const mem = snap.members[m % snap.members.length];
  const [k, f] = timeIndex(snap, tMs);
  const out = {};
  for (const key of Object.keys(VARS)) out[key] = interp(mem[key], k, f);
  if (mem.pl && snap.gh) {
    out.pl = { cc: {}, rh: {}, ws: {} };
    for (const kind of ['cc', 'rh', 'ws']) for (const [l, arr] of Object.entries(mem.pl[kind] || {})) out.pl[kind][l] = interp(arr, k, f);
    out.gh = {};
    for (const [l, arr] of Object.entries(snap.gh)) out.gh[l] = interp(arr, k, f);
  }
  return out;
}

/**
 * Cloud above the station at one instant.
 * @returns {{ thick, high, hcAboveM, windMs, method }} fractions 0–1, mean height of the blocking
 *   cloud above the station and the wind at that height.
 */
export function cloudsAboveStation(s, altM, defaultWind = 10) {
  const alt = Math.max(0, altM || 0);
  if (s.pl && s.gh && Object.keys(s.pl.cc).length) {
    let low = 0, mid = 0, high = 0, wsum = 0, hsum = 0, vsum = 0;
    for (const l of CLOUD_LEVELS) {
      const cc = s.pl.cc[l], z = s.gh[l];
      if (cc === null || cc === undefined || z === null || z === undefined) continue;
      if (z < alt - 150) continue; // level below the station: cloud there does not block
      const c = Math.max(0, Math.min(100, cc)) / 100;
      if (l >= 700) low = Math.max(low, c);
      else if (l >= 400) mid = Math.max(mid, c);
      else { high = Math.max(high, c); continue; }
      const ws = s.pl.ws[l] ?? (l >= 700 ? s.w850 : s.w500) ?? defaultWind;
      wsum += c; hsum += c * Math.max(100, z - alt); vsum += c * ws;
    }
    const thick = 1 - (1 - low) * (1 - mid); // maximum overlap within a deck, random between decks
    return { thick, high, hcAboveM: wsum > 0 ? hsum / wsum : LOW_KM * 1000, windMs: wsum > 0 ? vsum / wsum : (s.w850 ?? defaultWind), method: 'levels' };
  }
  // Layer fallback: only the part of each layer above the station counts.
  const lowPart = Math.max(0, Math.min(1, (3000 - alt) / 3000));
  const midPart = Math.max(0, Math.min(1, (8000 - Math.max(alt, 3000)) / 5000));
  let thick, lo = 0, mi = 0;
  if (s.low !== null && s.low !== undefined && s.mid !== null && s.mid !== undefined) {
    lo = (s.low / 100) * lowPart; mi = (s.mid / 100) * midPart; thick = 1 - (1 - lo) * (1 - mi);
  } else thick = (s.total != null ? s.total / 100 : 0) * (alt > 1500 ? 0.5 : 1);
  const hc = lo + mi > 0
    ? (lo * Math.max(100, (alt + 3000) / 2 - alt) + mi * Math.max(500, MID_KM * 1000 - alt)) / (lo + mi)
    : Math.max(300, LOW_KM * 1000 - alt);
  const wind = lo + mi > 0 ? ((s.w850 ?? defaultWind) * lo + (s.w500 ?? defaultWind) * mi) / (lo + mi) : (s.w850 ?? defaultWind);
  return { thick, high: (s.high ?? 0) / 100, hcAboveM: hc, windMs: wind, method: 'layers' };
}

// Relative humidity and wind at the station height (pressure levels interpolated in height);
// stations near sea level or without level data use the 2 m / 10 m values.
export function stationLevel(s, altM) {
  const alt = altM || 0;
  const pts = (kind) => (s.pl && s.gh
    ? MET_LEVELS.map((l) => [s.gh[l], s.pl[kind][l]]).filter(([z, v]) => z != null && v != null).sort((a, b) => a[0] - b[0])
    : []);
  const at = (kind) => {
    const p = pts(kind);
    if (alt < 300 || p.length < 2 || alt < p[0][0]) return null;
    for (let i = 0; i < p.length - 1; i++) {
      if (alt >= p[i][0] && alt <= p[i + 1][0]) return p[i][1] + (p[i + 1][1] - p[i][1]) * (alt - p[i][0]) / (p[i + 1][0] - p[i][0]);
    }
    return p[p.length - 1][1];
  };
  const rh = at('rh'), wind = at('ws');
  return { rh: rh ?? s.rh, wind: wind ?? s.w10, fromLevels: rh != null || wind != null };
}

const slant = (f0, secz, factor) => 1 - Math.pow(Math.max(0, 1 - Math.min(0.999, f0)), 1 + factor * (Math.min(secz, 5) - 1));

/**
 * Per geometry sample (1 Hz) cloud parameters for one ensemble member:
 *   fBlock, meanBlockS: thick (low/mid) cloud above the station – fraction and mean blockage duration
 *   fHigh,  meanHighS:  thin high cloud (cirrus) – fraction and mean duration
 */
export function weatherSeries(cfg, geom, snap, member) {
  const W = cfg.weather;
  const alt = cfg.groundStation.altM;
  const n = geom.n;
  const t0 = Date.parse(geom.t0);
  const out = { member: member % snap.members.length, fBlock: new Float32Array(n), meanBlockS: new Float32Array(n), fHigh: new Float32Array(n), meanHighS: new Float32Array(n) };
  const size = Math.max(0.05, W.cloudSizeKm) * 1000;
  const hHigh = Math.max(1000, HIGH_KM * 1000 - alt);
  let c = null, s = null, cacheT = NaN;
  for (let i = 0; i < n; i++) {
    const tMs = t0 + i * 1000;
    if (!(Math.abs(tMs - cacheT) < 60e3)) { s = sampleMember(snap, member, tMs); c = cloudsAboveStation(s, alt, W.defaultWindMs); cacheT = tMs; }
    const el = Math.max(1, geom.elevDeg[i]);
    const sinEl = Math.sin(el * Math.PI / 180);
    const secz = 1 / sinEl;
    out.fBlock[i] = slant(c.thick, secz, W.slantPathFactor);
    out.fHigh[i] = slant(c.high, secz, W.slantPathFactor);
    // Speed of the cloud across the beam: wind at the cloud height combined with the sweep of the
    // line of sight through that layer (LOS angular rate × slant distance from the station).
    const omega = (geom.rateUradS[i] || 0) * 1e-6;
    out.meanBlockS[i] = Math.max(2, size / Math.max(0.5, Math.hypot(c.windMs, omega * c.hcAboveM / sinEl)));
    out.meanHighS[i] = Math.max(2, 3 * size / Math.max(0.5, Math.hypot(s.w500 ?? W.defaultWindMs, omega * hHigh / sinEl)));
  }
  return out;
}

// Thick-cloud fraction above the station (no slant scaling).
export function blockingFraction(s, altM = 0) { return cloudsAboveStation(s, altM).thick; }

// Ensemble summary at one instant (used to rank passes).
export function ensembleAt(snap, tMs, altM = 0) {
  const cs = snap.members.map((_, m) => cloudsAboveStation(sampleMember(snap, m, tMs), altM));
  const fs = cs.map((x) => x.thick).sort((a, b) => a - b);
  const q = (p) => fs[Math.min(fs.length - 1, Math.max(0, Math.round(p * (fs.length - 1))))];
  // total cover at all heights (incl. below the station), for comparison
  const totals = snap.members.map((_, m) => { const x = sampleMember(snap, m, tMs); return x.total != null ? x.total / 100 : (x.low != null ? 1 - (1 - x.low / 100) * (1 - (x.mid ?? 0) / 100) : null); }).filter((v) => v != null);
  const totalMean = totals.length ? totals.reduce((a, b) => a + b, 0) / totals.length : null;
  return { mean: fs.reduce((a, b) => a + b, 0) / fs.length, p10: q(0.1), p50: q(0.5), p90: q(0.9), high: cs.reduce((a, x) => a + x.high, 0) / cs.length, members: fs.length, method: cs[0].method, totalMean };
}

// Ensemble median of one variable at a time (null if no member has it).
export function ensembleMedian(snap, tMs, key) {
  const v = snap.members.map((_, m) => sampleMember(snap, m, tMs)[key]).filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
}

// Ensemble medians of station-level humidity and wind.
export function ensembleStation(snap, tMs, altM) {
  const sl = snap.members.map((_, m) => stationLevel(sampleMember(snap, m, tMs), altM));
  const med = (vals) => { const v = vals.filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
  return { rh: med(sl.map((x) => x.rh)), wind: med(sl.map((x) => x.wind)), fromLevels: sl.some((x) => x.fromLevels) };
}

// Ensemble-mean cloud cover per pressure level with its height (for the profile chart).
export function cloudProfile(snap, tMs) {
  if (!hasPressureLevels(snap)) return null;
  const rows = [];
  for (const l of CLOUD_LEVELS) {
    const vals = snap.members.map((_, m) => sampleMember(snap, m, tMs)).filter((x) => x.pl && x.pl.cc[l] != null);
    if (!vals.length) continue;
    const z = vals[0].gh[l];
    if (z == null) continue;
    const cc = vals.map((x) => x.pl.cc[l]).sort((a, b) => a - b);
    rows.push({ level: l, heightM: z, mean: cc.reduce((a, b) => a + b, 0) / cc.length, p90: cc[Math.round(0.9 * (cc.length - 1))] });
  }
  return rows.sort((a, b) => a.heightM - b.heightM);
}

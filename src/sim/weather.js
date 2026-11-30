// Cloud forecasts from the Open-Meteo ensemble API (https://open-meteo.com, data CC BY 4.0)
// and their conversion into the cloud blockage process of the space-to-ground link.
//
// Response format (Open-Meteo source, ForecastApiResult): member 0 is "<var>", further members are
// "<var>_member01", "<var>_member02", ...  Generic model names (ecmwf_ifs025, icon_seamless, gfs025,
// gem_global) are remapped by the ensemble endpoint to their ensemble domains.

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
const LOW_KM = 1.5, MID_KM = 5, HIGH_KM = 9;

const ymd = (d) => d.toISOString().slice(0, 10);

export function forecastUrl(lat, lon, model, start, end) {
  const q = new URLSearchParams({
    latitude: lat.toFixed(4), longitude: lon.toFixed(4),
    hourly: Object.values(VARS).join(','), models: model,
    wind_speed_unit: 'ms', timeformat: 'unixtime',
    start_date: ymd(start), end_date: ymd(end),
  });
  return `https://ensemble-api.open-meteo.com/v1/ensemble?${q}`;
}

// Turn the API response into a compact snapshot that is stored in the configuration JSON.
export function parseEnsemble(json, model, fetchedAt = new Date()) {
  if (!json || json.error) throw new Error(json && json.reason ? `Open-Meteo: ${json.reason}` : 'Empty response from Open-Meteo');
  const h = json.hourly;
  if (!h || !Array.isArray(h.time) || !h.time.length) throw new Error('Open-Meteo response has no hourly data');
  let nMembers = 1;
  for (const k of Object.keys(h)) { const m = /_member(\d+)$/.exec(k); if (m) nMembers = Math.max(nMembers, +m[1] + 1); }
  const round = (arr, d) => arr.map((v) => (v === null || v === undefined ? null : +(+v).toFixed(d)));
  const members = [];
  for (let m = 0; m < nMembers; m++) {
    const suf = m === 0 ? '' : `_member${String(m).padStart(2, '0')}`;
    const mem = {};
    let any = false;
    for (const [key, name] of Object.entries(VARS)) {
      const arr = h[name + suf];
      mem[key] = arr ? round(arr, key.startsWith('w') ? 1 : 0) : null;
      if (arr && ['total', 'low', 'mid', 'high'].includes(key) && arr.some((v) => v !== null)) any = true;
    }
    if (any) members.push(mem);
  }
  if (!members.length) throw new Error('Open-Meteo returned no cloud data for this model and location');
  return {
    source: 'Open-Meteo ensemble API (CC BY 4.0)', model, fetchedUtc: fetchedAt.toISOString(),
    lat: json.latitude, lon: json.longitude, times: h.time.map((t) => +t), members,
  };
}

export function snapshotRange(snap) {
  if (!snap || !snap.times || !snap.times.length) return null;
  return [snap.times[0] * 1000, snap.times[snap.times.length - 1] * 1000];
}

export function snapshotCovers(snap, t0Ms, t1Ms) {
  const r = snapshotRange(snap);
  return !!r && t0Ms >= r[0] && t1Ms <= r[1];
}

function interp(arr, k, f) {
  if (!arr) return null;
  const a = arr[k], b = arr[Math.min(arr.length - 1, k + 1)];
  if (a === null && b === null) return null;
  if (a === null) return b;
  if (b === null) return a;
  return a + (b - a) * f;
}

// Weather of member m at time tMs (linear interpolation of the hourly values).
export function sampleMember(snap, m, tMs) {
  const mem = snap.members[m % snap.members.length];
  const t = tMs / 1000;
  const times = snap.times;
  let k = 0;
  if (t <= times[0]) k = 0;
  else if (t >= times[times.length - 1]) k = times.length - 1;
  else { k = Math.floor((t - times[0]) / (times[1] - times[0])); k = Math.max(0, Math.min(times.length - 2, k)); }
  const step = times.length > 1 ? times[1] - times[0] : 3600;
  const f = Math.max(0, Math.min(1, (t - times[k]) / step));
  const out = {};
  for (const key of Object.keys(VARS)) out[key] = interp(mem[key], k, f);
  return out;
}

// Fraction of the sky blocked by optically thick (low + mid) cloud, random overlap of the layers.
// Falls back to total cloud cover when a model provides no layers.
export function blockingFraction(s) {
  if (s.low !== null && s.mid !== null) return 1 - (1 - s.low / 100) * (1 - s.mid / 100);
  return s.total !== null ? s.total / 100 : 0;
}

const slant = (f0, secz, factor) => 1 - Math.pow(Math.max(0, 1 - Math.min(0.999, f0)), 1 + factor * (Math.min(secz, 5) - 1));

/**
 * Per geometry sample (1 Hz) cloud parameters for one ensemble member:
 *   fBlock, meanBlockS: thick (low/mid) cloud blockage fraction and mean blockage duration
 *   fHigh,  meanHighS:  thin high cloud (cirrus) fraction and mean duration
 */
export function weatherSeries(cfg, geom, snap, member) {
  const W = cfg.weather;
  const n = geom.n;
  const t0 = Date.parse(geom.t0);
  const out = { member: member % snap.members.length, fBlock: new Float32Array(n), meanBlockS: new Float32Array(n), fHigh: new Float32Array(n), meanHighS: new Float32Array(n) };
  const size = Math.max(0.05, W.cloudSizeKm) * 1000;
  for (let i = 0; i < n; i++) {
    const s = sampleMember(snap, member, t0 + i * 1000);
    const el = Math.max(1, geom.elevDeg[i]);
    const sinEl = Math.sin(el * Math.PI / 180);
    const secz = 1 / sinEl;
    const fb0 = blockingFraction(s);
    out.fBlock[i] = slant(fb0, secz, W.slantPathFactor);
    out.fHigh[i] = slant((s.high ?? 0) / 100, secz, W.slantPathFactor);
    // Cloud height weighted by layer cover; speed = wind at that level combined with the sweep of the
    // line of sight through the layer (LOS angular rate × slant distance to the layer).
    const lo = s.low ?? 0, mi = s.mid ?? 0;
    const hc = lo + mi > 0 ? (lo * LOW_KM + mi * MID_KM) / (lo + mi) : LOW_KM;
    const wind = (lo + mi > 0 ? ((s.w850 ?? W.defaultWindMs) * lo + (s.w500 ?? W.defaultWindMs) * mi) / (lo + mi) : (s.w850 ?? W.defaultWindMs));
    const omega = (geom.rateUradS[i] || 0) * 1e-6;
    const sweep = omega * hc * 1000 / sinEl;
    out.meanBlockS[i] = Math.max(2, size / Math.max(0.5, Math.hypot(wind, sweep)));
    const sweepH = omega * HIGH_KM * 1000 / sinEl;
    out.meanHighS[i] = Math.max(2, 3 * size / Math.max(0.5, Math.hypot(s.w500 ?? W.defaultWindMs, sweepH)));
  }
  return out;
}

// Ensemble summary at one instant (used to rank passes): mean blocked fraction and spread.
export function ensembleAt(snap, tMs) {
  const fs = snap.members.map((_, m) => blockingFraction(sampleMember(snap, m, tMs))).sort((a, b) => a - b);
  const q = (p) => fs[Math.min(fs.length - 1, Math.max(0, Math.round(p * (fs.length - 1))))];
  const highs = snap.members.map((_, m) => (sampleMember(snap, m, tMs).high ?? 0) / 100);
  return { mean: fs.reduce((a, b) => a + b, 0) / fs.length, p10: q(0.1), p50: q(0.5), p90: q(0.9), high: highs.reduce((a, b) => a + b, 0) / highs.length, members: fs.length };
}

// Ensemble median of one variable at a time (null if no member has it).
export function ensembleMedian(snap, tMs, key) {
  const v = snap.members.map((_, m) => sampleMember(snap, m, tMs)[key]).filter((x) => x !== null && x !== undefined).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
}

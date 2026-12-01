// Monte Carlo driver and statistics.
import { simulateRun, ST, ST_ORDER } from './pat.js';
import { weatherSeries, snapshotCovers, WEATHER_MODELS } from './weather.js';

// Weather-driven cloud series, one per ensemble member (null = manual cloud settings).
export function prepareWeather(cfg, geom) {
  const W = cfg.weather;
  if (!W || !W.enabled || geom.linkType !== 'S2G') return null;
  if (geom.mode !== 'tle') throw new Error('The weather forecast needs a real pass (TLE geometry), not a fixed geometry.');
  const snap = W.snapshot;
  const t0 = Date.parse(geom.t0), t1 = t0 + (geom.n - 1) * 1000;
  if (!snap || !snap.members || !snap.members.length) throw new Error('Weather forecast is enabled but no forecast has been fetched yet (Atmosphere → Fetch forecast).');
  if (!snapshotCovers(snap, t0, t1)) throw new Error(`The fetched forecast (${new Date(snap.times[0] * 1000).toISOString().slice(0, 16)}Z – ${new Date(snap.times[snap.times.length - 1] * 1000).toISOString().slice(0, 16)}Z) does not cover the selected pass (${geom.t0.slice(0, 16)}Z). Fetch it again or pick another pass.`);
  return snap.members.map((_, m) => weatherSeries(cfg, geom, snap, m));
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// Wilson score interval for a binomial proportion (95 %).
export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0];
  const p = k / n;
  const d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

export function runMonteCarlo(cfg, geom, onProgress) {
  const N = Math.max(1, Math.floor(cfg.scenario.runs));
  const traceRun = Math.min(N - 1, Math.max(0, Math.floor(cfg.scenario.traceRun || 0)));
  const runs = [];
  let trace = null;
  const t0 = Date.now();
  const wx = prepareWeather(cfg, geom);
  for (let r = 0; r < N; r++) {
    const res = simulateRun(cfg, geom, r, r === traceRun, wx ? wx[r % wx.length] : null);
    if (r === traceRun) trace = res;
    runs.push(res);
    if (onProgress) onProgress(r + 1, N);
  }
  const stats = aggregate(cfg, geom, runs);
  stats.elapsedMs = Date.now() - t0;
  if (wx) {
    const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
    stats.weather = {
      model: cfg.weather.snapshot.model, label: cfg.weather.snapshot.kind === 'historical' ? 'archived forecast (best model, deterministic)' : (WEATHER_MODELS[cfg.weather.snapshot.model]?.label || cfg.weather.snapshot.model),
      members: wx.length, fetchedUtc: cfg.weather.snapshot.fetchedUtc,
      meanBlocked: mean(wx.map((w) => mean(Array.from(w.fBlock)))),
      fBlockMean: Array.from({ length: geom.n }, (_, i) => mean(wx.map((w) => w.fBlock[i]))),
      fBlockP10: Array.from({ length: geom.n }, (_, i) => { const v = wx.map((w) => w.fBlock[i]).sort((a, b) => a - b); return v[Math.round(0.1 * (v.length - 1))]; }),
      fBlockP90: Array.from({ length: geom.n }, (_, i) => { const v = wx.map((w) => w.fBlock[i]).sort((a, b) => a - b); return v[Math.round(0.9 * (v.length - 1))]; }),
      meanCloudTime: mean(runs.map((r) => r.cloudTime)),
    };
  }
  // Strip heavy per-run arrays except what the UI needs.
  const perRun = runs.map((r) => ({
    run: r.run, acqTime: r.acqTime, firstLinkT: r.firstLinkT, linkUps: r.linkUps,
    availability: r.availability, commTime: r.commTime, attempts: r.attempts.length, wxMember: r.wxMember, cloudTime: r.cloudTime,
    firstAttemptSuccess: !!(r.attempts[0] && r.attempts[0].success), hits: r.hits,
  }));
  return {
    stats, perRun,
    trace: {
      run: trace.run, tStart: trace.tStart, firstLinkT: trace.firstLinkT, acqTime: trace.acqTime,
      attempts: trace.attempts, linkUps: trace.linkUps, availability: trace.availability,
      stateA: Array.from(trace.stateA), stateB: Array.from(trace.stateB), linkUp: Array.from(trace.linkUp),
      ...trace.trace,
    },
  };
}

export function aggregate(cfg, geom, runs) {
  const N = runs.length;
  const n = geom.n;
  const req = cfg.pat.acqTimeRequirementS;
  const acq = runs.map((r) => r.acqTime).filter((x) => x !== null).sort((a, b) => a - b);
  const linked = acq.length;
  const withinReq = acq.filter((x) => x <= req).length;
  const firstAttempt = runs.filter((r) => r.attempts[0] && r.attempts[0].success).length;

  // Per attempt statistics
  const allAttempts = runs.flatMap((r) => r.attempts);
  const coldAtt = allAttempts.filter((a) => !a.warm);
  const warmAtt = allAttempts.filter((a) => a.warm);
  const reasons = {};
  for (const a of allAttempts) if (!a.success) reasons[a.reason || 'Unknown'] = (reasons[a.reason || 'Unknown'] || 0) + 1;

  // State occupancy vs time
  const occ = { A: {}, B: {} };
  for (const s of ST_ORDER) { occ.A[s] = new Float32Array(n); occ.B[s] = new Float32Array(n); }
  const linkProb = new Float32Array(n);
  for (const r of runs) {
    for (let i = 0; i < n; i++) {
      const a = r.stateA[i], b = r.stateB[i];
      if (occ.A[a]) occ.A[a][i] += 1 / N;
      if (occ.B[b]) occ.B[b][i] += 1 / N;
      linkProb[i] += r.linkUp[i] / N;
    }
  }
  const tStart = runs.find((r) => r.tStart !== null);

  // CDF of first acquisition time
  const cdf = acq.map((x, k) => [x, (k + 1) / N]);

  const mean = (arr) => (arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : null);
  return {
    runs: N,
    tStart: tStart ? tStart.tStart : null,
    pLink: linked / N, pLinkCI: wilson(linked, N),
    pWithinReq: withinReq / N, pWithinReqCI: wilson(withinReq, N),
    pFirstAttempt: firstAttempt / N, pFirstAttemptCI: wilson(firstAttempt, N),
    acqMedian: quantile(acq, 0.5), acqP90: quantile(acq, 0.9), acqP10: quantile(acq, 0.1), acqMax: acq.length ? acq[acq.length - 1] : null,
    acqTimes: acq, cdf,
    attemptsTotal: allAttempts.length,
    pAttemptCold: coldAtt.length ? coldAtt.filter((a) => a.success).length / coldAtt.length : null, nCold: coldAtt.length,
    pAttemptWarm: warmAtt.length ? warmAtt.filter((a) => a.success).length / warmAtt.length : null, nWarm: warmAtt.length,
    failReasons: reasons,
    meanAvailability: mean(runs.map((r) => r.availability)),
    meanLinkUps: mean(runs.map((r) => r.linkUps)),
    meanReacq: mean(runs.map((r) => Math.max(0, r.linkUps - 1))),
    occupancy: { A: mapArr(occ.A), B: mapArr(occ.B) },
    linkProb: Array.from(linkProb),
    COMM: ST.COMM,
  };
}

function mapArr(o) {
  const out = {};
  for (const k of Object.keys(o)) out[k] = Array.from(o[k], (x) => +x.toFixed(4));
  return out;
}

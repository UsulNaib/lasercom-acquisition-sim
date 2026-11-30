// Time-stepped simulation of the OCT leader/follower PAT state machine for one Monte Carlo run.
//
// Each terminal runs its own copy of the state machine on its own (imperfect) clock.
// There is no side channel: the terminals only interact through the light they send.
import { makeRng, ouStep } from './rng.js';
import { atmosphereAt, spreadDivergence } from './atmosphere.js';

export const ST = { OFF: 0, STANDBY: 2, P1A: 3, P1B: 4, P2: 5, FA: 6, COMM: 7, STOP: 8, PREP: 9, INHIBIT: 10 };
export const ST_NAME = {
  0: 'Off', 2: 'Standby', 3: 'Phase 1A', 4: 'Phase 1B', 5: 'Phase 2', 6: 'Fine acquisition',
  7: 'Communication', 8: 'Stop', 9: 'Prepare', 10: 'Inhibit (constraint)',
};
export const ST_ORDER = [2, 3, 4, 5, 6, 7, 9, 10, 8];

const LN10_10 = 10 / Math.LN10; // dB per neper of power (4.343)
const K_GAUSS = 2 * LN10_10;    // 10*log10(exp(-2x²)) = -8.686 x²

export function tleErrorKm(eph, ageDays) {
  const a = Math.abs(ageDays || 0);
  return eph.tleErrAtEpochKm + eph.tleErrGrowthKmPerDay * a + eph.tleErrGrowthKmPerDay2 * a * a;
}


function spiralOffset(tau, v, sep, phase0, out) {
  const r = Math.sqrt(Math.max(0, sep * v * tau / Math.PI));
  const phi = 2 * Math.PI * r / sep + phase0;
  out[0] = r * Math.cos(phi);
  out[1] = r * Math.sin(phi);
  return r;
}

function makeTerminal(id, T, role, cfg, geom, rng) {
  const sigmaClock = T.clockSyncSigmaMs / 1000;
  const partnerAge = id === 'A' ? geom.tleAgeDaysB : geom.tleAgeDaysA;
  const sEph = T.usesTleForPartner ? tleErrorKm(cfg.ephemeris, partnerAge) : T.preciseEphemErrKm;
  const sCross = T.usesTleForPartner ? sEph * cfg.ephemeris.crossTrackFactor : T.preciseEphemErrKm;
  return {
    id, T, role,
    clockOffset: rng.gauss(sigmaClock),
    clockDrift: rng.gauss(T.clockDriftPpm * 1e-6),
    biasX: rng.gauss(T.pointingBiasUrad), biasY: rng.gauss(T.pointingBiasUrad),
    ephAlongKm: rng.gauss(sEph), ephCrossKm: rng.gauss(sCross),
    paaX: rng.gauss(T.paaErrorUrad), paaY: rng.gauss(T.paaErrorUrad),
    cX: 0, cY: 0,                 // accumulated pointing correction
    txFadeDb: rng.gauss(T.txPowerFluctDb),
    txDbm: 10 * Math.log10(T.txPowerW * 1000),
    rxAreaDb: 10 * Math.log10(Math.PI * T.rxApertureM * T.rxApertureM / 4),
    spiralPhase: rng.uniform() * 2 * Math.PI,
    state: ST.STANDBY, stateEnterL: 0,
    attemptStartL: 0, nextStartL: 0,
    hasFix: false, fixL: 0, scanStartL: 0, armed: true,
    locked: false, stableS: 0, lossS: 0, lastTrackL: null,
    hits: 0, eX: 0, eY: 0, eSX: 0, eSY: 0,
    txOn: false, rxOn: false, scanning: false, txDivUrad: 0, txErrX: 0, txErrY: 0, prxDbm: -Infinity,
  };
}

const ACQ_STATES = new Set([ST.P1A, ST.P1B, ST.P2]);

/**
 * Simulate one Monte Carlo realisation.
 * @param {object} cfg normalised configuration
 * @param {object} geom geometry (1 Hz samples, typed arrays or plain arrays)
 * @param {number} runIndex
 * @param {boolean} trace keep detailed traces (for the run shown in the UI)
 */
export function simulateRun(cfg, geom, runIndex, trace = false, wx = null) {
  const rng = makeRng((cfg.scenario.seed >>> 0) + runIndex * 7919 + 1);
  const pat = cfg.pat;
  const isS2G = geom.linkType === 'S2G';
  const leaderId = pat.leader === 'B' ? 'B' : 'A';
  const A = makeTerminal('A', cfg.terminals.A, leaderId === 'A' ? 'L' : 'F', cfg, geom, rng);
  const B = makeTerminal('B', cfg.terminals.B, leaderId === 'B' ? 'L' : 'F', cfg, geom, rng);
  A.partner = B; B.partner = A;
  const term = [A, B];
  const leader = leaderId === 'A' ? A : B;

  const n = geom.n;
  const Tend = n - 1;
  const atm = cfg.atmosphere;
  const sigmaClockMax = Math.max(cfg.terminals.A.clockSyncSigmaMs, cfg.terminals.B.clockSyncSigmaMs) / 1000;

  // Commanded common start time: first instant where both terminals are free of constraints.
  let firstOk = -1;
  for (let i = 0; i < n; i++) if (!geom.violA[i] && !geom.violB[i]) { firstOk = i; break; }
  const tStart = firstOk >= 0 ? firstOk + pat.startDelayS : Infinity;

  const omega = pat.omegaA;
  const slotAtOrAfter = (L) => {
    if (L <= tStart) return tStart;
    if (!(omega > 0)) return Infinity;
    return tStart + Math.ceil((L - tStart) / omega - 1e-9) * omega;
  };
  for (const X of term) X.nextStartL = tStart;

  const localOf = (X, t) => t + X.clockOffset + X.clockDrift * t;
  const trueOf = (X, L) => (L - X.clockOffset) / (1 + X.clockDrift);

  // fading processes (unit-variance normalised log-irradiance), uplink = into A from ground B
  let fadeUp = rng.normal(), fadeDown = rng.normal();
  // S2G turbulence processes (unit variance, scaled per step): uplink beam wander, downlink AoA residual
  let bwX = rng.normal(), bwY = rng.normal(), aoX = rng.normal(), aoY = rng.normal();
  const ground = isS2G ? B : null; // in S2G terminal B is the ground station
  let atmCacheI = -1, aq = null;
  // Clouds: two on/off (telegraph) processes – thick low/mid cloud that blocks the link and thin
  // high cloud (cirrus) with a small loss. Fractions and mean durations come either from the manual
  // settings (constant) or from a weather-forecast ensemble member (per 1 Hz geometry sample).
  const manualF = isS2G && !wx ? Math.min(0.99, Math.max(0, atm.cloudCoverFraction || 0)) : 0;
  const manualMean = Math.max(0.1, atm.cloudMeanBlockS || 30);
  const cloudAt = (k) => (wx ? [Math.min(0.99, wx.fBlock[k]), wx.meanBlockS[k], Math.min(0.99, wx.fHigh[k]), wx.meanHighS[k]] : [manualF, manualMean, 0, 1]);
  const c0 = cloudAt(0);
  let cloudy = c0[0] > 0 && rng.uniform() < c0[0];
  let cirrus = c0[2] > 0 && rng.uniform() < c0[2];
  const cloudCode = () => (cloudy ? 1 : cirrus ? 2 : 0);
  // switch with the hazard rate of a stationary telegraph process (fraction f, mean on-time m)
  const flip = (on, f, m, dt) => {
    if (!(f > 0)) return on; // no cloud expected: a present cloud clears
    const mean = on ? m : m * (1 - f) / f;
    return rng.uniform() < 1 - Math.exp(-dt / Math.max(0.1, mean));
  };
  let cloudTime = 0;

  // outputs
  const stateA = new Uint8Array(n), stateB = new Uint8Array(n), linkUp = new Uint8Array(n);
  let nextRecord = 0;
  let linkWasUp = false, firstLinkT = null, linkUps = 0, commTime = 0, validTime = 0;
  const attempts = [];
  let curAttempt = null;
  const tr = trace ? {
    seg: { A: [], B: [] }, hits: [], scan: { A: [], B: [] }, prx: { A: [], B: [] }, perr: { A: [], B: [] },
    clock: { A: A.clockOffset, B: B.clockOffset }, ephErrKm: { A: [A.ephAlongKm, A.ephCrossKm], B: [B.ephAlongKm, B.ephCrossKm] },
    bias: { A: [A.biasX, A.biasY], B: [B.biasX, B.biasY] },
    clouds: [[0, cloudCode()]],
  } : null;
  let nextTraceSample = 0;
  const scanTraceMax = 60000;

  const enter = (X, s, L, t) => {
    if (X.state === s) return;
    if (trace) {
      const segs = tr.seg[X.id];
      if (segs.length) segs[segs.length - 1][1] = t;
      segs.push([t, t, s]);
    }
    X.state = s; X.stateEnterL = L;
    X.locked = false; X.stableS = 0; X.lossS = 0; X.armed = true;
    X.scanStartL = L;
    if (X === leader) {
      if (s === ST.P1A || (s === ST.P2 && !curAttempt)) {
        curAttempt = { tStart: t, warm: s === ST.P2, success: false, acqTime: null, end: null, reason: null };
        attempts.push(curAttempt);
      } else if ((s === ST.PREP || s === ST.INHIBIT || s === ST.STOP) && curAttempt) {
        curAttempt.end = t;
        if (!curAttempt.success) curAttempt.reason = failReason(X, s);
        curAttempt = null;
      }
    }
  };
  let lastLeaderState = ST.STANDBY;
  const failReason = (X, s) => {
    if (s === ST.INHIBIT) return 'Constraint (inhibit)';
    if (lastLeaderState === ST.P2) return 'Phase 2 timeout';
    if (lastLeaderState === ST.FA) return 'Fine acquisition timeout';
    return 'Timeout';
  };

  const beginAttempt = (X, L, t) => {
    const unc = X.lastTrackL == null ? Infinity
      : 3 * X.T.trackResidualUrad + pat.uncertaintyGrowthUradS * (L - X.lastTrackL);
    X.attemptStartL = X.nextStartL;
    if (pat.warmStartEnabled && unc < pat.warmStartThresholdUrad) {
      X.hasFix = true; X.fixL = L;
      enter(X, ST.P2, L, t);
    } else {
      X.hasFix = false;
      enter(X, ST.P1A, L, t);
    }
  };

  const coneOf = (X, L) => {
    if (!X.hasFix) return pat.tucUrad;
    const c = pat.residualConeFactor * X.T.centroidAcqUrad + pat.uncertaintyGrowthUradS * (L - X.fixL);
    return Math.min(pat.tucUrad, Math.max(c, X.T.spiralSeparationUrad));
  };

  // phase-2 scanner set
  const bothScan = pat.phase2Scanner === 'both' && A.T.simultaneousTxRx && B.T.simultaneousTxRx;
  const scansInP2 = (X) => {
    if (pat.phase2Scanner === 'both') return bothScan || X.role === 'L';
    return pat.phase2Scanner === 'follower' ? X.role === 'F' : X.role === 'L';
  };

  function toPrep(X, L, tt) {
    if (X.role === 'L') lastLeaderState = X.state;
    if (omega > 0) {
      X.nextStartL = slotAtOrAfter(L + Math.max(X.T.settleTimeS, pat.deltaPrep));
      enter(X, ST.PREP, L, tt);
    } else enter(X, ST.STOP, L, tt);
  }

  const sp = [0, 0];
  let lastScanRec = -1;
  let t = 0;
  let guard = 0;
  while (t <= Tend && guard++ < 5e7) {
    const i = Math.min(n - 1, Math.floor(t));
    const f = Math.min(1, t - i);
    const j = Math.min(n - 1, i + 1);
    const R = geom.rangeKm[i] + (geom.rangeKm[j] - geom.rangeKm[i]) * f;
    const w = geom.rateUradS[i] + (geom.rateUradS[j] - geom.rateUradS[i]) * f;
    const el = isS2G ? geom.elevDeg[i] + (geom.elevDeg[j] - geom.elevDeg[i]) * f : 90;
    const viol = { A: geom.violA[i], B: geom.violB[i] };
    if (isS2G && i !== atmCacheI) { aq = atmosphereAt(atm, el, cfg.terminals.B, geom.paaUrad[i]); atmCacheI = i; }
    const daySky = isS2G && geom.sunElevDeg[i] > 0 ? (atm.daySkyPenaltyDb || 0) : 0;
    const cw = cloudAt(i);

    // ---------------- state machine transitions (per terminal, on its own clock)
    for (const X of term) {
      const L = localOf(X, t);
      const v = viol[X.id];
      if (X.state === ST.STOP) continue;
      if (v && X.state !== ST.INHIBIT) {
        if (X.role === 'L') lastLeaderState = X.state;
        enter(X, ST.INHIBIT, L, t);
        continue;
      }
      switch (X.state) {
        case ST.INHIBIT:
          if (!v) {
            if (L < tStart) { X.nextStartL = tStart; enter(X, ST.STANDBY, L, t); }
            else if (omega > 0) {
              X.nextStartL = slotAtOrAfter(L + Math.max(X.T.settleTimeS, pat.deltaPrep));
              enter(X, ST.PREP, L, t);
            } else enter(X, ST.STOP, L, t);
          }
          break;
        case ST.STANDBY:
        case ST.PREP:
          if (L >= X.nextStartL) beginAttempt(X, L, t);
          break;
        case ST.P1A:
          if (L >= X.attemptStartL + pat.delta1A) enter(X, ST.P1B, L, t);
          break;
        case ST.P1B:
          if (L >= X.attemptStartL + pat.delta1A + pat.delta1B) enter(X, ST.P2, L, t);
          break;
        case ST.P2:
          if (L >= X.stateEnterL + pat.deltaMax2) toPrep(X, L, t);
          break;
        case ST.FA:
          if (L >= X.stateEnterL + pat.deltaMaxFA) toPrep(X, L, t);
          break;
        default: break;
      }
    }

    // ---------------- pointing errors and transmit configuration
    for (const X of term) {
      const L = localOf(X, t);
      const dClock = X.clockOffset + X.clockDrift * t;
      X.eSX = X.ephAlongKm / R * 1e6 + w * dClock + X.biasX + X.cX;
      X.eSY = X.ephCrossKm / R * 1e6 + X.biasY + X.cY;
      const jit = X.T.pointingJitterUrad;
      X.eX = X.eSX + (jit > 0 ? jit * rng.normal() : 0);
      X.eY = X.eSY + (jit > 0 ? jit * rng.normal() : 0);
      if (X === ground && X.locked) { X.eX += aq.aoaResidual * aoX; X.eY += aq.aoaResidual * aoY; }
      X.txOn = false; X.rxOn = false; X.scanning = false; X.sensor = 0;
      let cone = 0;
      switch (X.state) {
        case ST.P1A:
        case ST.P1B: {
          const scanner = (X.state === ST.P1A) === (X.role === 'L');
          if (scanner) { X.txOn = true; X.scanning = true; X.rxOn = X.T.simultaneousTxRx; cone = coneOf(X, L); }
          else { X.rxOn = true; }
          X.sensor = 1; X.txDivUrad = X.T.acqDivergenceUrad;
          break;
        }
        case ST.P2: {
          const scanner = scansInP2(X);
          X.txOn = scanner || X.T.simultaneousTxRx;
          X.scanning = scanner;
          X.rxOn = !scanner || X.T.simultaneousTxRx;
          cone = scanner ? coneOf(X, L) : 0;
          X.sensor = 1; X.txDivUrad = X.T.acqDivergenceUrad;
          break;
        }
        case ST.FA:
          X.txOn = true; X.rxOn = true; X.sensor = 2; X.txDivUrad = X.T.commDivergenceUrad;
          if (!X.locked) { X.scanning = true; cone = pat.faConeUrad; }
          break;
        case ST.COMM:
          X.txOn = true; X.rxOn = true; X.sensor = 3; X.txDivUrad = X.T.commDivergenceUrad;
          break;
        default: break;
      }
      X.txErrX = X.eX + X.paaX; X.txErrY = X.eY + X.paaY;
      if (X === ground) { // uplink beam wander (pre-compensated only while tracking the downlink)
        const sw = X.locked ? aq.wanderTracked : aq.wanderFull;
        X.txErrX += sw * bwX; X.txErrY += sw * bwY;
      }
      X.cone = cone;
      if (X.scanning && cone > 0) {
        let tau = L - X.scanStartL;
        const v = X.T.spiralVelocityUradS, s = X.T.spiralSeparationUrad;
        const r = spiralOffset(tau, v, s, X.spiralPhase, sp);
        if (r > cone) { X.scanStartL = L; spiralOffset(0, v, s, X.spiralPhase, sp); }
        X.spX = sp[0]; X.spY = sp[1];
        X.txErrX += sp[0]; X.txErrY += sp[1];
      } else { X.spX = 0; X.spY = 0; }
    }

    // ---------------- received power
    const atmDb = isS2G ? aq.attenuationDb + (cloudy ? (atm.cloudAttenuationDb ?? 40) : cirrus ? (cfg.weather?.highCloudAttenuationDb ?? 3) : 0) : 0;
    for (const X of term) {
      const Y = X.partner; // transmitter
      if (!Y.txOn || !X.rxOn) { X.prxDbm = -Infinity; continue; }
      const div = Y === ground ? spreadDivergence(Y.txDivUrad, aq.seeingFullUrad) : Y.txDivUrad;
      const wRad = div * 0.5e-6;
      const Rm = R * 1000;
      const theta = Math.hypot(Y.txErrX, Y.txErrY) / (div * 0.5);
      let fadeDb = 0;
      if (isS2G) {
        const s2 = X.id === 'A' ? aq.sI2Up : aq.sI2Down;
        const sl = Math.sqrt(Math.log(1 + s2));
        const xf = X.id === 'A' ? fadeUp : fadeDown;
        fadeDb = LN10_10 * (-0.5 * sl * sl + sl * xf);
      }
      X.prxDbm = Y.txDbm + Y.txFadeDb + 10 * Math.log10(2 / (Math.PI * wRad * wRad * Rm * Rm))
        + X.rxAreaDb - X.T.rxLossDb - atmDb + fadeDb - K_GAUSS * theta * theta;
    }

    // ---------------- dt selection
    let dt = 0.5;
    for (const X of term) {
      if (X.state === ST.FA || X.state === ST.COMM) dt = Math.min(dt, cfg.scenario.commStepMs / 1000);
      if (X.scanning) {
        const beam = X.txDivUrad * 0.5;
        dt = Math.min(dt, Math.max(2e-5, 0.2 * beam / X.T.spiralVelocityUradS), cfg.scenario.maxScanStepMs / 1000);
      }
    }
    // do not step over scheduled local-time events
    for (const X of term) {
      const L = localOf(X, t);
      let ev = Infinity;
      if (X.state === ST.STANDBY || X.state === ST.PREP) ev = X.nextStartL;
      else if (X.state === ST.P1A) ev = X.attemptStartL + pat.delta1A;
      else if (X.state === ST.P1B) ev = X.attemptStartL + pat.delta1A + pat.delta1B;
      else if (X.state === ST.P2) ev = X.stateEnterL + pat.deltaMax2;
      else if (X.state === ST.FA) ev = X.stateEnterL + pat.deltaMaxFA;
      if (ev > L && ev < Infinity) dt = Math.min(dt, Math.max(1e-6, trueOf(X, ev) - t + 1e-7));
    }

    // ---------------- detection, tracking, hit corrections
    for (const X of term) {
      if (!X.rxOn) continue;
      const L = localOf(X, t);
      const T = X.T;
      const eMag = Math.hypot(X.eX, X.eY);
      const p = X.prxDbm;
      const pen = X === ground ? daySky : 0;            // sky background raises detection thresholds
      const couple = X === ground ? aq.couplingLossDb : 0; // loss into the data receiver
      if (X.sensor === 1) { // acquisition sensor
        const inFov = eMag < T.acqFovUrad / 2;
        if (inFov && p >= T.acqSensitivityDbm + pen) {
          if (X.armed) {
            X.armed = false; X.hits++;
            const nx = rng.gauss(T.centroidAcqUrad), ny = rng.gauss(T.centroidAcqUrad);
            X.cX += -X.eSX + nx; X.cY += -X.eSY + ny;
            X.eSX = nx; X.eSY = ny;
            X.hasFix = true; X.fixL = L;
            if (X.scanning) X.scanStartL = L; // restart own spiral on the reduced cone
            if (trace) tr.hits.push([t, X.id, X.state, p]);
          }
          if (X.state === ST.P2 && Math.hypot(X.eSX, X.eSY) < T.fineFovUrad / 2 && p >= T.fineSensitivityDbm + pen) {
            enter(X, ST.FA, L, t);
          }
        } else if (p < T.acqSensitivityDbm + pen) X.armed = true;
      } else if (X.sensor >= 2) { // fine sensor: closed-loop tracking
        const inFov = eMag < T.fineFovUrad / 2;
        const sees = inFov && p >= T.fineSensitivityDbm + pen;
        if (sees) {
          const a = Math.exp(-dt / Math.max(1e-4, T.trackLoopTimeMs / 1000));
          const ns = T.trackResidualUrad * Math.sqrt(1 - a * a);
          X.cX += (a - 1) * X.eSX + ns * rng.normal();
          X.cY += (a - 1) * X.eSY + ns * rng.normal();
          if (!X.locked) X.scanStartL = L;
          X.locked = true;
          X.lastTrackL = L;
        } else X.locked = false;
        const good = sees && p - couple >= T.trackSensitivityDbm;
        if (X.state === ST.FA) {
          X.stableS = good ? X.stableS + dt : 0;
          if (X.stableS >= pat.stableTimeS) enter(X, ST.COMM, L, t);
        } else if (X.state === ST.COMM) {
          X.lossS = good ? 0 : X.lossS + dt;
          if (X.lossS >= pat.lossTimeoutMs / 1000) { X.hasFix = true; X.fixL = L; enter(X, ST.FA, L, t); }
        }
      }
    }

    // ---------------- bookkeeping
    const up = A.state === ST.COMM && B.state === ST.COMM;
    if (up && !linkWasUp) {
      linkUps++;
      if (firstLinkT === null) firstLinkT = t;
      if (curAttempt && !curAttempt.success) { curAttempt.success = true; curAttempt.acqTime = t - curAttempt.tStart; }
    }
    linkWasUp = up;
    if (up) commTime += dt;
    if (!viol.A && !viol.B) validTime += dt;
    while (nextRecord <= t + dt && nextRecord < n) {
      stateA[nextRecord] = A.state; stateB[nextRecord] = B.state; linkUp[nextRecord] = up ? 1 : 0;
      nextRecord++;
    }
    if (trace && t - lastScanRec >= 0.002) {
      lastScanRec = t;
      for (const X of term) {
        if ((X.scanning || (X.rxOn && X.sensor === 1)) && tr.scan[X.id].length < scanTraceMax) {
          // tx pointing offset (scanner) or rx boresight error (receiver), relative to true LOS
          tr.scan[X.id].push([+t.toFixed(4), X.state, +X.txErrX.toFixed(1), +X.txErrY.toFixed(1), X.scanning ? 1 : 0, +X.eSX.toFixed(1), +X.eSY.toFixed(1)]);
        }
      }
    }
    if (trace) {
      if (t >= nextTraceSample) {
        for (const X of term) {
          tr.prx[X.id].push([+t.toFixed(2), isFinite(X.prxDbm) ? +X.prxDbm.toFixed(2) : null]);
          tr.perr[X.id].push([+t.toFixed(2), +Math.hypot(X.eSX, X.eSY).toFixed(2)]);
        }
        nextTraceSample = t + 0.1;
      }
    }

    // ---------------- advance random processes
    for (const X of term) X.txFadeDb = ouStep(X.txFadeDb, dt, X.T.txPowerCorrTimeS, X.T.txPowerFluctDb, rng);
    if (isS2G) {
      fadeUp = ouStep(fadeUp, dt, aq.tau0, 1, rng);
      fadeDown = ouStep(fadeDown, dt, aq.tau0, 1, rng);
      bwX = ouStep(bwX, dt, aq.wanderTau, 1, rng); bwY = ouStep(bwY, dt, aq.wanderTau, 1, rng);
      aoX = ouStep(aoX, dt, aq.aoaTau, 1, rng); aoY = ouStep(aoY, dt, aq.aoaTau, 1, rng);
      if (cloudy) cloudTime += dt;
      const before = cloudCode();
      if (flip(cloudy, cw[0], cw[1], dt)) cloudy = !cloudy;
      if (flip(cirrus, cw[2], cw[3], dt)) cirrus = !cirrus;
      if (trace && cloudCode() !== before) tr.clouds.push([t + dt, cloudCode()]);
    }
    t += dt;
  }
  if (curAttempt) { curAttempt.end = Tend; if (!curAttempt.success) curAttempt.reason = 'End of link window'; }
  while (nextRecord < n) { stateA[nextRecord] = A.state; stateB[nextRecord] = B.state; nextRecord++; }
  if (trace) for (const id of ['A', 'B']) { const s = tr.seg[id]; if (s.length) s[s.length - 1][1] = Tend; }

  return {
    run: runIndex, tStart: isFinite(tStart) ? tStart : null,
    firstLinkT, acqTime: firstLinkT !== null && isFinite(tStart) ? firstLinkT - tStart : null,
    linkUps, commTime, validTime, availability: validTime > 0 ? commTime / validTime : 0,
    attempts, hits: { A: A.hits, B: B.hits }, cloudTime, wxMember: wx ? wx.member : null,
    stateA, stateB, linkUp,
    trace: tr, sigmaClockMax,
  };
}

// Built-in example configurations.
import { DEFAULT_CONFIG, deepClone, normalizeConfig } from './config.js';

function spaceTerminal(name, mountAxis) {
  return {
    name, txPowerW: 1, rxApertureM: 0.08, acqDivergenceUrad: 200, commDivergenceUrad: 25,
    mountAxis, forHalfAngleDeg: 30, usesTleForPartner: true, pointingBiasUrad: 100,
    maxTrackRateDegS: 2, sunExclusionDeg: 5, clockSyncSigmaMs: 1, acqFovUrad: 6000,
  };
}

export const PRESETS = {
  's2g-iss': {
    label: 'Space→ground: ISS over OGS Tenerife (TLE)',
    make: () => deepClone(DEFAULT_CONFIG),
  },
  's2g-keyhole': {
    label: 'Space→ground: keyhole + scintillation (reacquisition)',
    make: () => normalizeConfig({
      name: 'S2G – keyhole and deep fades causing reacquisition',
      groundStation: { maxElevationDeg: 45 },
      atmosphere: { scintIndexUplinkZenith: 0.8 },
      terminals: { A: { trackSensitivityDbm: -38, fineSensitivityDbm: -45 } },
      pat: { warmStartThresholdUrad: 400 },
    }),
  },
  's2s-inplane': {
    label: 'Space↔space: in-plane leader/follower (TLE offset)',
    make: () => normalizeConfig({
      name: 'S2S – in-plane crosslink, B 8° ahead of A',
      scenario: { linkType: 'S2S', maxSimDurationS: 600 },
      orbit: { satBSource: 'offset', offsetMeanAnomalyDeg: 8, offsetRaanDeg: 0, offsetInclinationDeg: 0 },
      pat: { tucUrad: 3000 },
      terminals: { A: spaceTerminal('Sat A OCT', 'velocity'), B: spaceTerminal('Sat B OCT', 'antiVelocity') },
    }),
  },
  's2s-crossplane': {
    label: 'Space↔space: cross-plane crosslink (TLE offset)',
    make: () => normalizeConfig({
      name: 'S2S – cross-plane crosslink, ΔRAAN 12°',
      scenario: { linkType: 'S2S', maxSimDurationS: 1800 },
      orbit: { satBSource: 'offset', offsetMeanAnomalyDeg: 2, offsetRaanDeg: 12, offsetInclinationDeg: 0 },
      pat: { tucUrad: 3000 },
      terminals: {
        A: { ...spaceTerminal('Sat A OCT', 'crossTrackPos'), forHalfAngleDeg: 80, maxTrackRateDegS: 1 },
        B: { ...spaceTerminal('Sat B OCT', 'crossTrackNeg'), forHalfAngleDeg: 80, maxTrackRateDegS: 1 },
      },
    }),
  },
  's2s-fixed': {
    label: 'Space↔space: fixed synthetic geometry',
    make: () => normalizeConfig({
      name: 'S2S – fixed 2500 km geometry',
      scenario: { linkType: 'S2S', geometryMode: 'fixed', assumedTleAgeDays: 0.5 },
      fixedGeometry: { rangeKm: 2500, angularRateUradS: 1100, durationS: 600 },
      terminals: { A: spaceTerminal('Sat A OCT', 'velocity'), B: spaceTerminal('Sat B OCT', 'antiVelocity') },
    }),
  },
};

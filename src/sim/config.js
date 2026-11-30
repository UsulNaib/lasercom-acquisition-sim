// Default configuration, form schema and JSON (de)serialisation helpers.
// Angles in µrad unless the unit says deg. Powers in W / dBm. Times in s unless ms.

export const CONFIG_VERSION = 1;

// Classic ISS example TLE (epoch 2008-09-20). Use "Fetch TLE" for a fresh one.
const ISS_TLE1 = '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927';
const ISS_TLE2 = '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537';

function terminal(overrides) {
  return Object.assign({
    name: 'Terminal',
    txPowerW: 1.0,
    txPowerFluctDb: 0.3,
    txPowerCorrTimeS: 1.0,
    acqDivergenceUrad: 200,
    commDivergenceUrad: 25,
    rxApertureM: 0.08,
    rxLossDb: 3,
    txApertureM: 0.08,
    acqSensitivityDbm: -60,
    fineSensitivityDbm: -55,
    trackSensitivityDbm: -50,
    acqFovUrad: 4000,
    fineFovUrad: 300,
    spiralVelocityUradS: 15000,
    spiralSeparationUrad: 150,
    pointingBiasUrad: 100,
    pointingJitterUrad: 5,
    centroidAcqUrad: 20,
    trackResidualUrad: 2,
    trackLoopTimeMs: 20,
    clockSyncSigmaMs: 1,
    clockDriftPpm: 0.1,
    paaErrorUrad: 3,
    usesTleForPartner: false,
    preciseEphemErrKm: 0.01,
    simultaneousTxRx: true,
    mountAxis: 'nadir',
    forHalfAngleDeg: 70,
    maxTrackRateDegS: 5,
    sunExclusionDeg: 5,
    settleTimeS: 5,
  }, overrides);
}

export const DEFAULT_CONFIG = {
  version: CONFIG_VERSION,
  name: 'S2G – LEO satellite to optical ground station',
  scenario: {
    linkType: 'S2G',          // 'S2G' | 'S2S'
    geometryMode: 'tle',      // 'tle' | 'fixed'
    startTimeUtc: '',         // ISO; blank => TLE epoch + assumedTleAgeDays
    assumedTleAgeDays: 0.5,
    passSearchDays: 2,
    passRiseUtc: '',          // rise time of the selected S2G pass; blank = first pass
    maxSimDurationS: 900,
    runs: 100,
    seed: 12345,
    traceRun: 0,
    commStepMs: 5,
    maxScanStepMs: 2,
  },
  orbit: {
    noradIdA: 25544,
    tleA1: ISS_TLE1,
    tleA2: ISS_TLE2,
    satBSource: 'offset',     // 'tle' | 'offset'
    noradIdB: 0,
    tleB1: '',
    tleB2: '',
    offsetMeanAnomalyDeg: 8,
    offsetRaanDeg: 0,
    offsetInclinationDeg: 0,
  },
  fixedGeometry: {
    rangeKm: 1500,
    angularRateUradS: 3000,
    durationS: 600,
    elevationDeg: 40,
  },
  groundStation: {
    name: 'OGS Tenerife',
    latDeg: 28.2996,
    lonDeg: -16.5103,
    altM: 2393,
    minElevationDeg: 15,
    maxElevationDeg: 88,
  },
  constraints: {
    earthGrazingAltKm: 80,
  },
  atmosphere: {
    autoProfile: true,           // derive turbulence from the pass (day/night), site and forecast
    autoInfo: '',                // explanation of the automatic choice (read-only)
    wavelengthNm: 1550,
    zenithAttenuationDb: 1.0,
    r0ZenithCm: 10,              // Fried parameter at 500 nm, zenith
    greenwoodZenithHz: 40,       // Greenwood frequency at 500 nm, zenith
    theta0ZenithUrad: 8,         // isoplanatic angle at 500 nm, zenith
    scintIndexUplinkZenith: 0.3, // at the operating wavelength
    scintIndexDownlinkZenith: 0.05,
    uplinkBeamWander: true,
    uplinkBeamSpread: true,
    uplinkPrecompensation: true,
    rxCoupling: 'direct',        // 'direct' | 'smf' | 'smfAO'
    aoStrehl: 0.5,
    daySkyPenaltyDb: 0,
    cloudCoverFraction: 0,
    cloudMeanBlockS: 30,
    cloudAttenuationDb: 40,
  },

  weather: {
    enabled: false,              // use the cloud forecast instead of the manual cloud settings
    model: 'ecmwf_ifs025',
    slantPathFactor: 0.3,        // extra cloud probability at low elevation
    cloudSizeKm: 2,              // typical cloud size along the motion
    defaultWindMs: 10,           // used when the model has no wind at the cloud level
    highCloudAttenuationDb: 3,   // thin cirrus
    snapshot: null,              // fetched forecast (stored for reproducibility)
  },
  ephemeris: {
    tleErrAtEpochKm: 0.5,
    tleErrGrowthKmPerDay: 1.0,
    tleErrGrowthKmPerDay2: 0.3,
    crossTrackFactor: 0.3,
  },
  pat: {
    leader: 'A',               // 'A' | 'B'
    tucUrad: 2500,
    delta1A: 20,
    delta1B: 20,
    deltaMax2: 30,
    deltaMaxFA: 20,
    omegaA: 90,
    deltaPrep: 10,
    startDelayS: 5,
    phase2Scanner: 'both',     // 'leader' | 'follower' | 'both'
    residualConeFactor: 4,
    uncertaintyGrowthUradS: 2,
    faConeUrad: 30,
    stableTimeS: 0.5,
    lossTimeoutMs: 50,
    warmStartEnabled: true,
    warmStartThresholdUrad: 200,
    acqTimeRequirementS: 100,
  },
  terminals: {
    A: terminal({ name: 'LEO satellite OCT', mountAxis: 'nadir', forHalfAngleDeg: 65, usesTleForPartner: false, maxTrackRateDegS: 3, trackSensitivityDbm: -38, fineSensitivityDbm: -45 }),
    B: terminal({
      name: 'Optical ground station', txPowerW: 2, rxApertureM: 0.4, txApertureM: 0.1, acqDivergenceUrad: 800, commDivergenceUrad: 60,
      mountAxis: 'zenith', forHalfAngleDeg: 90, usesTleForPartner: true, pointingBiasUrad: 30,
      maxTrackRateDegS: 5, clockSyncSigmaMs: 0.5, sunExclusionDeg: 15, acqFovUrad: 8000,
    }),
  },
};

export function deepClone(o) { return JSON.parse(JSON.stringify(o)); }

function mergeInto(target, src) {
  for (const k of Object.keys(src || {})) {
    const v = src[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') {
      mergeInto(target[k], v);
    } else if (k in target || typeof target !== 'object') {
      target[k] = v;
    } else {
      target[k] = v; // keep unknown keys (forward compatibility)
    }
  }
  return target;
}

// Fill any missing keys from the defaults so old/partial JSON files still load.
export function normalizeConfig(cfg) {
  const out = mergeInto(deepClone(DEFAULT_CONFIG), cfg || {});
  out.version = CONFIG_VERSION;
  return out;
}

export function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
export function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]];
  o[keys[keys.length - 1]] = value;
}

// ---------------------------------------------------------------------------
// Form schema. `show` is an optional predicate on the config.
const isTle = (c) => c.scenario.geometryMode === 'tle';
const isS2G = (c) => c.scenario.linkType === 'S2G';
const isS2S = (c) => c.scenario.linkType === 'S2S';

const MOUNTS = ['nadir', 'zenith', 'velocity', 'antiVelocity', 'crossTrackPos', 'crossTrackNeg'];

function terminalFields(id) {
  const p = `terminals.${id}.`;
  return [
    { path: p + 'name', label: 'Name', type: 'text' },
    { group: 'Transmitter' },
    { path: p + 'txPowerW', label: 'Tx power', unit: 'W', step: 0.1 },
    { path: p + 'txPowerFluctDb', label: 'Tx power fluctuation (1σ)', unit: 'dB', step: 0.1, help: 'Laser power fluctuation, Ornstein-Uhlenbeck in dB' },
    { path: p + 'txPowerCorrTimeS', label: 'Power fluctuation corr. time', unit: 's', step: 0.1 },
    { path: p + 'acqDivergenceUrad', label: 'Acq. beam divergence (1/e² full)', unit: 'µrad' },
    { path: p + 'commDivergenceUrad', label: 'Comm beam divergence (1/e² full)', unit: 'µrad' },
    { path: p + 'paaErrorUrad', label: 'Point-ahead error (1σ)', unit: 'µrad' },
    { path: p + 'txApertureM', label: 'Tx aperture diameter', unit: 'm', step: 0.01 },
    { group: 'Receiver' },
    { path: p + 'rxApertureM', label: 'Rx aperture diameter', unit: 'm', step: 0.01 },
    { path: p + 'rxLossDb', label: 'Rx optical losses', unit: 'dB', step: 0.5 },
    { path: p + 'acqSensitivityDbm', label: 'Acq. sensor sensitivity', unit: 'dBm' },
    { path: p + 'fineSensitivityDbm', label: 'Fine sensor sensitivity', unit: 'dBm' },
    { path: p + 'trackSensitivityDbm', label: 'Tracking / comm threshold', unit: 'dBm' },
    { path: p + 'acqFovUrad', label: 'Acq. sensor FOV (full)', unit: 'µrad' },
    { path: p + 'fineFovUrad', label: 'Fine sensor FOV (full)', unit: 'µrad' },
    { path: p + 'centroidAcqUrad', label: 'Acq. centroid error (1σ)', unit: 'µrad' },
    { path: p + 'trackResidualUrad', label: 'Tracking residual (1σ)', unit: 'µrad', step: 0.5 },
    { path: p + 'trackLoopTimeMs', label: 'Tracking loop time constant', unit: 'ms' },
    { path: p + 'simultaneousTxRx', label: 'Simultaneous Tx/Rx while scanning', type: 'bool' },
    { group: 'Scan' },
    { path: p + 'spiralVelocityUradS', label: 'Spiral velocity', unit: 'µrad/s' },
    { path: p + 'spiralSeparationUrad', label: 'Spiral separation', unit: 'µrad' },
    { group: 'Imperfections' },
    { path: p + 'pointingBiasUrad', label: 'Pointing bias (1σ per axis)', unit: 'µrad' },
    { path: p + 'pointingJitterUrad', label: 'Pointing jitter (rms per axis)', unit: 'µrad', step: 0.5 },
    { path: p + 'clockSyncSigmaMs', label: 'Time sync error (1σ)', unit: 'ms', step: 0.1 },
    { path: p + 'clockDriftPpm', label: 'Clock drift (1σ)', unit: 'ppm', step: 0.1 },
    { path: p + 'usesTleForPartner', label: 'Partner ephemeris from TLE', type: 'bool', help: 'If off, the precise ephemeris error below is used' },
    { path: p + 'preciseEphemErrKm', label: 'Precise ephemeris error (1σ)', unit: 'km', step: 0.01 },
    { group: 'Mechanics & limits' },
    { path: p + 'mountAxis', label: 'Field-of-regard axis', type: 'select', options: MOUNTS },
    { path: p + 'forHalfAngleDeg', label: 'Field-of-regard half angle', unit: 'deg' },
    { path: p + 'maxTrackRateDegS', label: 'Max tracking rate', unit: 'deg/s', step: 0.1 },
    { path: p + 'sunExclusionDeg', label: 'Sun exclusion half angle', unit: 'deg' },
    { path: p + 'settleTimeS', label: 'Slew & settle time before start', unit: 's' },
  ];
}

export const SCHEMA = [
  {
    id: 'scenario', title: 'Scenario', open: true, fields: [
      { path: 'name', label: 'Configuration name', type: 'text' },
      { path: 'scenario.linkType', label: 'Link type', type: 'select', options: [['S2G', 'Space to ground'], ['S2S', 'Space to space']] },
      { path: 'scenario.geometryMode', label: 'Geometry', type: 'select', options: [['tle', 'Real orbit (TLE)'], ['fixed', 'Fixed (synthetic)']] },
      { path: 'scenario.startTimeUtc', label: 'Search start (UTC)', type: 'text', show: isTle, help: 'ISO time, e.g. 2026-12-01T00:00:00Z. Blank = TLE epoch + assumed age' },
      { path: 'scenario.assumedTleAgeDays', label: 'TLE age if start blank', unit: 'days', step: 0.1, show: isTle },
      { path: 'scenario.passSearchDays', label: 'Pass search window', unit: 'days', step: 0.5, min: 0.5, show: (c) => isTle(c) && isS2G(c) },
      { path: 'scenario.passRiseUtc', label: 'Pass', type: 'pass', show: (c) => isTle(c) && isS2G(c), help: 'Passes above the min elevation within the search window. ☀ = Sun above the horizon at culmination.' },
      { path: 'scenario.maxSimDurationS', label: 'Max simulated duration', unit: 's' },
      { path: 'scenario.runs', label: 'Monte Carlo runs', min: 1 },
      { path: 'scenario.seed', label: 'Random seed' },
      { path: 'scenario.traceRun', label: 'Run shown in detail', min: 0 },
      { path: 'scenario.commStepMs', label: 'Time step in tracking', unit: 'ms', step: 0.5 },
      { path: 'scenario.maxScanStepMs', label: 'Max time step in scanning', unit: 'ms', step: 0.1 },
    ],
  },
  {
    id: 'orbit', title: 'Orbit', open: true, show: isTle, fields: [
      { path: 'orbit.noradIdA', label: 'Satellite A NORAD ID', type: 'norad', target: 'A' },
      { path: 'orbit.tleA1', label: 'TLE A line 1', type: 'text', mono: true },
      { path: 'orbit.tleA2', label: 'TLE A line 2', type: 'text', mono: true },
      { path: 'orbit.satBSource', label: 'Satellite B from', type: 'select', options: [['offset', 'Offset of A'], ['tle', 'Own TLE / NORAD ID']], show: isS2S },
      { path: 'orbit.noradIdB', label: 'Satellite B NORAD ID', type: 'norad', target: 'B', show: (c) => isS2S(c) && c.orbit.satBSource === 'tle' },
      { path: 'orbit.tleB1', label: 'TLE B line 1', type: 'text', mono: true, show: (c) => isS2S(c) && c.orbit.satBSource === 'tle' },
      { path: 'orbit.tleB2', label: 'TLE B line 2', type: 'text', mono: true, show: (c) => isS2S(c) && c.orbit.satBSource === 'tle' },
      { path: 'orbit.offsetMeanAnomalyDeg', label: 'B mean anomaly offset', unit: 'deg', step: 0.1, show: (c) => isS2S(c) && c.orbit.satBSource === 'offset' },
      { path: 'orbit.offsetRaanDeg', label: 'B RAAN offset', unit: 'deg', step: 0.1, show: (c) => isS2S(c) && c.orbit.satBSource === 'offset' },
      { path: 'orbit.offsetInclinationDeg', label: 'B inclination offset', unit: 'deg', step: 0.1, show: (c) => isS2S(c) && c.orbit.satBSource === 'offset' },
    ],
  },
  {
    id: 'fixed', title: 'Fixed geometry', show: (c) => !isTle(c), fields: [
      { path: 'fixedGeometry.rangeKm', label: 'Range', unit: 'km' },
      { path: 'fixedGeometry.angularRateUradS', label: 'Line-of-sight angular rate', unit: 'µrad/s' },
      { path: 'fixedGeometry.durationS', label: 'Link window duration', unit: 's' },
      { path: 'fixedGeometry.elevationDeg', label: 'Elevation (S2G)', unit: 'deg', show: isS2G },
    ],
  },
  {
    id: 'gs', title: 'Ground station & limits', show: isS2G, fields: [
      { path: 'groundStation.name', label: 'Name', type: 'text' },
      { path: 'groundStation.latDeg', label: 'Latitude', unit: 'deg', step: 0.0001 },
      { path: 'groundStation.lonDeg', label: 'Longitude', unit: 'deg', step: 0.0001 },
      { path: 'groundStation.altM', label: 'Altitude', unit: 'm' },
      { path: 'groundStation.minElevationDeg', label: 'Min elevation', unit: 'deg' },
      { path: 'groundStation.maxElevationDeg', label: 'Max elevation (keyhole)', unit: 'deg' },
    ],
  },
  {
    id: 'atm', title: 'Atmosphere (space–ground)', show: isS2G, fields: [
      { path: 'atmosphere.autoProfile', label: 'Choose automatically from pass & forecast', type: 'bool' },
      { path: 'atmosphere.autoInfo', label: 'Automatic choice', type: 'info', show: (c) => c.atmosphere.autoProfile },
      { path: 'atmosphere.wavelengthNm', label: 'Operating wavelength', unit: 'nm' },
      { path: 'atmosphere.zenithAttenuationDb', label: 'Clear-sky loss at zenith', unit: 'dB', step: 0.1 },
      { group: 'Turbulence (zenith, 500 nm reference)' },
      { path: 'atmosphere.r0ZenithCm', label: 'Fried parameter r0', unit: 'cm', step: 0.5 },
      { path: 'atmosphere.greenwoodZenithHz', label: 'Greenwood frequency fG', unit: 'Hz' },
      { path: 'atmosphere.theta0ZenithUrad', label: 'Isoplanatic angle θ0', unit: 'µrad', step: 0.5 },
      { group: 'Scintillation (zenith, operating λ)' },
      { path: 'atmosphere.scintIndexUplinkZenith', label: 'Uplink scintillation index σI²', step: 0.01 },
      { path: 'atmosphere.scintIndexDownlinkZenith', label: 'Downlink scintillation index σI²', step: 0.01 },
      { group: 'Uplink beam' },
      { path: 'atmosphere.uplinkBeamWander', label: 'Beam wander', type: 'bool' },
      { path: 'atmosphere.uplinkBeamSpread', label: 'Turbulent beam spreading', type: 'bool' },
      { path: 'atmosphere.uplinkPrecompensation', label: 'Tip/tilt pre-compensation from downlink', type: 'bool' },
      { group: 'Ground receiver' },
      { path: 'atmosphere.rxCoupling', label: 'Data receiver coupling', type: 'select', options: [['direct', 'Free-space detector (no loss)'], ['smf', 'Single-mode fibre, tip/tilt only'], ['smfAO', 'Single-mode fibre with AO']] },
      { path: 'atmosphere.aoStrehl', label: 'AO Strehl ratio', step: 0.05, show: (c) => c.atmosphere.rxCoupling === 'smfAO' },
      { path: 'atmosphere.daySkyPenaltyDb', label: 'Daytime sky background penalty', unit: 'dB', step: 0.5 },
      { group: 'Clouds' },
      { path: 'atmosphere.cloudCoverFraction', label: 'Fraction of time blocked by clouds', step: 0.05, min: 0 },
      { path: 'atmosphere.cloudMeanBlockS', label: 'Mean cloud blockage duration', unit: 's' },
      { path: 'atmosphere.cloudAttenuationDb', label: 'Attenuation through thick cloud', unit: 'dB' },
      { group: 'Cloud forecast (Open-Meteo ensemble)' },
      { path: 'weather.enabled', label: 'Use weather forecast for clouds', type: 'bool' },
      { path: 'weather.model', label: 'Ensemble model', type: 'select', options: [['ecmwf_ifs025', 'ECMWF IFS (51 members, 15 d)'], ['gem_global', 'CMC GEM (21 members, 16 d)'], ['gfs025', 'NOAA GEFS (31 members, 10 d)'], ['icon_seamless', 'DWD ICON EPS (40 members, 7.5 d)']] },
      { path: 'weather.snapshot', label: 'Forecast data', type: 'weather' },
      { path: 'weather.slantPathFactor', label: 'Slant-path factor', step: 0.05, min: 0 },
      { path: 'weather.cloudSizeKm', label: 'Typical cloud size', unit: 'km', step: 0.5 },
      { path: 'weather.defaultWindMs', label: 'Default wind at cloud level', unit: 'm/s' },
      { path: 'weather.highCloudAttenuationDb', label: 'Attenuation through cirrus (high cloud)', unit: 'dB', step: 0.5 },
    ],
  },
  {
    id: 's2s', title: 'Space-to-space limits', show: isS2S, fields: [
      { path: 'constraints.earthGrazingAltKm', label: 'Min line-of-sight grazing altitude', unit: 'km' },
    ],
  },
  {
    id: 'eph', title: 'Orbit knowledge (TLE age)', fields: [
      { path: 'ephemeris.tleErrAtEpochKm', label: 'Along-track error at epoch', unit: 'km', step: 0.1 },
      { path: 'ephemeris.tleErrGrowthKmPerDay', label: 'Error growth (linear)', unit: 'km/day', step: 0.1 },
      { path: 'ephemeris.tleErrGrowthKmPerDay2', label: 'Error growth (quadratic)', unit: 'km/day²', step: 0.05 },
      { path: 'ephemeris.crossTrackFactor', label: 'Cross-track / along-track ratio', step: 0.05 },
    ],
  },
  {
    id: 'pat', title: 'PAT sequence', open: true, fields: [
      {
        path: 'pat.leader', label: 'Leader', type: 'select', swap: true,
        options: (c) => (c.scenario.linkType === 'S2G'
          ? [['A', 'Satellite leads (A)'], ['B', 'Ground station leads (B)']]
          : [['A', 'Sat A leads'], ['B', 'Sat B leads']]),
        help: 'The leader scans in Phase 1A, the follower in Phase 1B. Swapping changes only the roles; each terminal keeps its hardware parameters.',
      },
      { path: 'pat.tucUrad', label: 'TUC – initial uncertainty cone radius', unit: 'µrad' },
      { path: 'pat.startDelayS', label: 't_START after link becomes possible', unit: 's' },
      { path: 'pat.delta1A', label: 'δA1 – Phase 1A duration', unit: 's' },
      { path: 'pat.delta1B', label: 'δA1B – Phase 1B duration', unit: 's' },
      { path: 'pat.deltaMax2', label: 'δMax2 – Phase 2 timeout', unit: 's' },
      { path: 'pat.deltaMaxFA', label: 'δMaxFA – Fine acq. timeout', unit: 's' },
      { path: 'pat.omegaA', label: 'ΩA – acquisition period (0 = no retry)', unit: 's' },
      { path: 'pat.deltaPrep', label: 'δA – preparation duration', unit: 's' },
      { path: 'pat.phase2Scanner', label: 'Phase 2 scanner', type: 'select', options: [['both', 'Both (if simultaneous Tx/Rx)'], ['leader', 'Leader'], ['follower', 'Follower']] },
      { path: 'pat.residualConeFactor', label: 'Residual cone (× centroid σ)', step: 0.5 },
      { path: 'pat.uncertaintyGrowthUradS', label: 'Uncertainty growth after hit', unit: 'µrad/s', step: 0.5 },
      { path: 'pat.faConeUrad', label: 'Fine acq. scan cone radius', unit: 'µrad' },
      { path: 'pat.stableTimeS', label: 'Stable tracking time to enter Comm', unit: 's', step: 0.1 },
      { path: 'pat.lossTimeoutMs', label: 'Loss-of-signal timeout', unit: 'ms' },
      { path: 'pat.warmStartEnabled', label: 'Warm start (skip Phase 1) on reacquisition', type: 'bool' },
      { path: 'pat.warmStartThresholdUrad', label: 'Warm start max uncertainty', unit: 'µrad' },
      { path: 'pat.acqTimeRequirementS', label: 'Acquisition time requirement', unit: 's' },
    ],
  },
  { id: 'termA', title: 'Terminal A', fields: terminalFields('A') },
  { id: 'termB', title: 'Terminal B', fields: terminalFields('B') },
];

// Minimal validation returning a list of human readable problems.
export function validateConfig(c) {
  const errs = [];
  const pos = (path) => { const v = getPath(c, path); if (!(typeof v === 'number' && v > 0)) errs.push(`${path} must be > 0`); };
  ['scenario.runs', 'scenario.maxSimDurationS', 'scenario.commStepMs', 'scenario.maxScanStepMs', 'pat.tucUrad'].forEach(pos);
  for (const id of ['A', 'B']) {
    ['txPowerW', 'acqDivergenceUrad', 'commDivergenceUrad', 'rxApertureM', 'acqFovUrad', 'fineFovUrad',
      'spiralVelocityUradS', 'spiralSeparationUrad'].forEach((k) => pos(`terminals.${id}.${k}`));
  }
  if (c.scenario.geometryMode === 'tle' && !(c.orbit.tleA1 && c.orbit.tleA2)) errs.push('TLE for satellite A is missing');
  if (c.scenario.linkType === 'S2G' && c.groundStation.minElevationDeg >= c.groundStation.maxElevationDeg) errs.push('Min elevation must be below max elevation');
  return errs;
}

// ---------------------------------------------------------------------------
// Separate files for a space terminal and for a ground station (site + atmosphere + ground terminal).
export const FILE_KIND = { SPACE: 'oct-space-terminal', GROUND: 'oct-ground-station' };

export function exportSpaceTerminal(cfg, id) {
  return { kind: FILE_KIND.SPACE, version: CONFIG_VERSION, name: cfg.terminals[id].name, terminal: deepClone(cfg.terminals[id]) };
}

export function exportGroundStation(cfg) {
  return {
    kind: FILE_KIND.GROUND, version: CONFIG_VERSION, name: cfg.groundStation.name,
    site: deepClone(cfg.groundStation), atmosphere: deepClone(cfg.atmosphere), terminal: deepClone(cfg.terminals.B),
  };
}

const fillTerminal = (t, def) => mergeInto(deepClone(def), t || {});

// Returns a new config with the space terminal from `data` placed in slot `id` ('A' or 'B').
// Accepts a space-terminal file or a full configuration (takes its terminal A).
export function importSpaceTerminal(cfg, id, data) {
  let t;
  if (data && data.kind === FILE_KIND.SPACE) t = data.terminal;
  else if (data && data.kind === FILE_KIND.GROUND) throw new Error('This is a ground station file – import it in the ground station section.');
  else if (data && data.terminals && data.terminals.A) t = data.terminals.A;
  else throw new Error('Not a space terminal file (expected "kind": "oct-space-terminal").');
  const out = deepClone(cfg);
  out.terminals[id] = fillTerminal(t, DEFAULT_CONFIG.terminals.A);
  return out;
}

// Returns a new config with site, atmosphere and ground terminal (slot B) from `data`.
// Accepts a ground-station file or a full S2G configuration.
export function importGroundStation(cfg, data) {
  let site, atmo, t;
  if (data && data.kind === FILE_KIND.GROUND) ({ site, atmosphere: atmo, terminal: t } = data);
  else if (data && data.kind === FILE_KIND.SPACE) throw new Error('This is a space terminal file – import it in a terminal section.');
  else if (data && data.groundStation && data.terminals) { site = data.groundStation; atmo = data.atmosphere; t = data.terminals.B; }
  else throw new Error('Not a ground station file (expected "kind": "oct-ground-station").');
  if (!site || typeof site.latDeg !== 'number' || typeof site.lonDeg !== 'number') throw new Error('Ground station file has no valid latitude/longitude.');
  const out = deepClone(cfg);
  out.groundStation = mergeInto(deepClone(DEFAULT_CONFIG.groundStation), site);
  if (atmo) out.atmosphere = mergeInto(deepClone(DEFAULT_CONFIG.atmosphere), atmo);
  if (t) out.terminals.B = fillTerminal(t, DEFAULT_CONFIG.terminals.B);
  return out;
}

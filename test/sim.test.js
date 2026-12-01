import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRng } from '../src/sim/rng.js';
import { DEFAULT_CONFIG, deepClone, normalizeConfig, validateConfig, SCHEMA, getPath } from '../src/sim/config.js';
import { tleChecksum, offsetTle, makeSatrec, computeGeometry, parseTleText, tleEpoch, VIOL } from '../src/sim/geometry.js';
import { simulateRun, ST } from '../src/sim/pat.js';
import { runMonteCarlo, wilson } from '../src/sim/montecarlo.js';
import { PRESETS } from '../src/sim/presets.js';

const base = () => deepClone(DEFAULT_CONFIG);
const quick = (c, runs = 8) => { c.scenario.runs = runs; return runMonteCarlo(c, computeGeometry(c)).stats; };

test('rng is deterministic per seed', () => {
  const a = makeRng(7), b = makeRng(7);
  for (let i = 0; i < 100; i++) assert.equal(a.normal(), b.normal());
});

test('TLE checksum, parsing and offset', () => {
  const c = base();
  assert.equal(tleChecksum(c.orbit.tleA1), +c.orbit.tleA1[68]);
  assert.equal(tleChecksum(c.orbit.tleA2), +c.orbit.tleA2[68]);
  const [, l2] = offsetTle(c.orbit.tleA1, c.orbit.tleA2, { dM: 10, dRaan: 5 });
  assert.equal(l2.length, 69);
  assert.equal(tleChecksum(l2), +l2[68]);
  assert.ok(makeSatrec(c.orbit.tleA1, l2));
  const t = parseTleText(`ISS (ZARYA)\n${c.orbit.tleA1}\n${c.orbit.tleA2}\n`);
  assert.equal(t.name, 'ISS (ZARYA)');
  assert.equal(tleEpoch(c.orbit.tleA1).toISOString().slice(0, 10), '2008-09-20');
});

test('config normalisation fills missing keys and every schema path exists', () => {
  const c = normalizeConfig({ pat: { tucUrad: 999 } });
  assert.equal(c.pat.tucUrad, 999);
  assert.equal(c.terminals.B.txPowerW, DEFAULT_CONFIG.terminals.B.txPowerW);
  assert.deepEqual(normalizeConfig(JSON.parse(JSON.stringify(c))), c);
  for (const sec of SCHEMA) for (const f of sec.fields) if (f.path) assert.notEqual(getPath(c, f.path), undefined, f.path);
  assert.deepEqual(validateConfig(c), []);
});

test('S2G geometry finds an ISS pass and flags low elevation', () => {
  const g = computeGeometry(base());
  assert.ok(g.pass && g.pass.maxEl > 15);
  assert.ok(g.violB[0] & VIOL.ELEV);
  const iMax = g.elevDeg.indexOf(Math.max(...g.elevDeg));
  assert.ok(g.rangeKm[iMax] < g.rangeKm[0]);
});

test('ideal terminals always acquire after the scheduled phase 1', () => {
  const c = base();
  for (const id of ['A', 'B']) Object.assign(c.terminals[id], { pointingBiasUrad: 0, pointingJitterUrad: 0, clockSyncSigmaMs: 0, clockDriftPpm: 0, txPowerFluctDb: 0, usesTleForPartner: false, preciseEphemErrKm: 0 });
  const s = quick(c, 5);
  assert.equal(s.pLink, 1);
  const expect = c.pat.delta1A + c.pat.delta1B;
  assert.ok(s.acqMedian >= expect && s.acqMedian < expect + 5, `acq ${s.acqMedian}`);
});

test('large time-sync error degrades acquisition probability', () => {
  const good = quick(base(), 10);
  const c = base();
  c.terminals.A.clockSyncSigmaMs = 3000;
  const bad = quick(c, 10);
  assert.ok(bad.pLink < good.pLink, `${bad.pLink} vs ${good.pLink}`);
});

test('old TLE (stale orbit knowledge) degrades acquisition', () => {
  const c = base();
  c.scenario.startTimeUtc = '';
  c.scenario.assumedTleAgeDays = 0.2;
  const fresh = quick(c, 10);
  c.ephemeris.tleErrGrowthKmPerDay = 8; // same pass, much worse knowledge
  const stale = quick(c, 10);
  assert.ok(stale.pLink < fresh.pLink, `${stale.pLink} vs ${fresh.pLink}`);
});

test('no retry when the acquisition period is zero', () => {
  const c = base();
  c.pat.omegaA = 0;
  c.terminals.A.clockSyncSigmaMs = 3000;
  const g = computeGeometry(c);
  for (let r = 0; r < 5; r++) assert.ok(simulateRun(c, g, r).attempts.length <= 1);
});

test('keyhole forces an inhibit and a reacquisition', () => {
  const c = PRESETS['s2g-keyhole'].make();
  const g = computeGeometry(c);
  const r = simulateRun(c, g, 0, true);
  assert.ok(r.linkUps >= 2, `link-ups ${r.linkUps}`);
  assert.ok(r.trace.seg.B.some((s) => s[2] === ST.INHIBIT && s[0] > 200));
});

test('all presets run', () => {
  for (const [k, p] of Object.entries(PRESETS)) {
    const s = quick(p.make(), 2);
    assert.ok(s.runs === 2, k);
  }
});

test('Wilson interval brackets the estimate', () => {
  const [lo, hi] = wilson(8, 10);
  assert.ok(lo < 0.8 && hi > 0.8 && hi <= 1);
});

test('S2G roles can be swapped: the ground station scans in Phase 1A when it leads', () => {
  const c = base();
  c.pat.leader = 'B';
  const g = computeGeometry(c);
  const r = simulateRun(c, g, 0, true);
  const p1aScanB = r.trace.scan.B.filter((p) => p[1] === ST.P1A && p[4] === 1).length;
  const p1aScanA = r.trace.scan.A.filter((p) => p[1] === ST.P1A && p[4] === 1).length;
  assert.ok(p1aScanB > 0 && p1aScanA === 0, `B scans ${p1aScanB}, A scans ${p1aScanA}`);
  assert.ok(r.attempts.length >= 1);
  const s = quick(c, 5);
  assert.ok(s.pLink > 0);
});

test('passes within the configurable search window can be selected', async () => {
  const { listPasses } = await import('../src/sim/geometry.js');
  const c = base();
  assert.equal(c.scenario.passSearchDays, 2);
  const two = listPasses(c);
  c.scenario.passSearchDays = 4;
  const four = listPasses(c);
  assert.ok(four.length > two.length, `${four.length} vs ${two.length}`);
  c.scenario.passRiseUtc = four[3].rise.toISOString();
  const g = computeGeometry(c);
  assert.equal(g.pass.index, 3);
  assert.equal(g.pass.rise, four[3].rise.toISOString());
  c.scenario.passRiseUtc = '1999-01-01T00:00:00Z';
  assert.ok(computeGeometry(c).pass.warning);
});

test('every configurable parameter has an explanation', async () => {
  const { tipFor } = await import('../src/sim/tips.js');
  for (const sec of SCHEMA) for (const f of sec.fields) if (f.path) assert.ok(tipFor(f.path), `missing tip for ${f.path}`);
});

test('space terminal and ground station files round-trip separately', async () => {
  const { exportSpaceTerminal, exportGroundStation, importSpaceTerminal, importGroundStation } = await import('../src/sim/config.js');
  const c = base();
  c.terminals.A.txPowerW = 7; c.groundStation.latDeg = 48.1; c.atmosphere.scintIndexUplinkZenith = 0.9; c.terminals.B.rxApertureM = 1.0;
  const sp = JSON.parse(JSON.stringify(exportSpaceTerminal(c, 'A')));
  const gs = JSON.parse(JSON.stringify(exportGroundStation(c)));
  const d = base();
  const d1 = importSpaceTerminal(d, 'A', sp);
  assert.equal(d1.terminals.A.txPowerW, 7);
  assert.equal(d1.groundStation.latDeg, d.groundStation.latDeg); // untouched
  const d2 = importGroundStation(d1, gs);
  assert.equal(d2.groundStation.latDeg, 48.1);
  assert.equal(d2.atmosphere.scintIndexUplinkZenith, 0.9);
  assert.equal(d2.terminals.B.rxApertureM, 1.0);
  assert.equal(d2.terminals.A.txPowerW, 7); // untouched
  assert.throws(() => importSpaceTerminal(d, 'A', gs), /ground station file/);
  assert.throws(() => importGroundStation(d, sp), /space terminal file/);
  delete sp.terminal.txPowerFluctDb; // partial files are filled from defaults
  assert.equal(importSpaceTerminal(d, 'B', sp).terminals.B.txPowerFluctDb, DEFAULT_CONFIG.terminals.A.txPowerFluctDb);
});

test('atmosphere scaling: r0, fG and θ0 follow Kolmogorov laws', async () => {
  const { atmosphereAt } = await import('../src/sim/atmosphere.js');
  const atm = { ...DEFAULT_CONFIG.atmosphere, wavelengthNm: 500 };
  const gt = DEFAULT_CONFIG.terminals.B;
  const z = atmosphereAt(atm, 90, gt);
  assert.ok(Math.abs(z.r0Cm - atm.r0ZenithCm) < 1e-9 && Math.abs(z.fG - atm.greenwoodZenithHz) < 1e-9);
  const low = atmosphereAt(atm, 30, gt); // sec z = 2
  assert.ok(Math.abs(low.r0Cm / z.r0Cm - Math.pow(2, -3 / 5)) < 1e-9);
  assert.ok(Math.abs(low.fG / z.fG - Math.pow(2, 3 / 5)) < 1e-9);
  const ir = atmosphereAt({ ...atm, wavelengthNm: 1550 }, 90, gt);
  assert.ok(Math.abs(ir.r0Cm / z.r0Cm - Math.pow(3.1, 6 / 5)) < 1e-9);
  assert.ok(low.wanderFull > z.wanderFull && low.sI2Up > z.sI2Up);
});

test('strong turbulence and clouds degrade the space-ground link', () => {
  const calm = base();
  Object.assign(calm.atmosphere, { r0ZenithCm: 20, greenwoodZenithHz: 20, scintIndexUplinkZenith: 0.05 });
  const sCalm = quick(calm, 8);
  const cloudy = base();
  Object.assign(cloudy.atmosphere, { cloudCoverFraction: 0.5, cloudMeanBlockS: 15 });
  const sCloud = quick(cloudy, 8);
  assert.ok(sCloud.meanAvailability < sCalm.meanAvailability, `${sCloud.meanAvailability} vs ${sCalm.meanAvailability}`);
  const fiber = base();
  Object.assign(fiber.atmosphere, { r0ZenithCm: 2, rxCoupling: 'smf' });
  fiber.terminals.B.trackSensitivityDbm = -20;
  const sFib = quick(fiber, 4);
  assert.ok(sFib.meanAvailability < sCalm.meanAvailability);
});

// Synthetic response in the Open-Meteo ensemble format: "<var>" (member 0) and "<var>_memberNN".
function fakeEnsemble(t0Ms, hours, members, lowPct) {
  const time = Array.from({ length: hours }, (_, k) => Math.floor(t0Ms / 3600e3) * 3600 + k * 3600);
  const hourly = { time };
  for (let m = 0; m < members; m++) {
    const suf = m === 0 ? '' : `_member${String(m).padStart(2, '0')}`;
    hourly['cloud_cover_low' + suf] = time.map(() => lowPct(m));
    hourly['cloud_cover_mid' + suf] = time.map(() => 0);
    hourly['cloud_cover_high' + suf] = time.map(() => 50);
    hourly['cloud_cover' + suf] = time.map(() => lowPct(m));
    hourly['wind_speed_850hPa' + suf] = time.map(() => 8);
    hourly['wind_speed_500hPa' + suf] = time.map(() => null);
  }
  return { latitude: 28.3, longitude: -16.5, hourly };
}

test('Open-Meteo ensemble parsing and cloud series', async () => {
  const { parseEnsemble, weatherSeries, ensembleAt, forecastUrl, snapshotCovers } = await import('../src/sim/weather.js');
  const c = base();
  c.groundStation.altM = 0; // sea-level station: the whole low layer counts
  const g = computeGeometry(c);
  const t0 = Date.parse(g.t0) - 3600e3;
  const snap = parseEnsemble(fakeEnsemble(t0, 6, 5, (m) => m * 20), 'ecmwf_ifs025');
  assert.equal(snap.members.length, 5);
  assert.ok(snapshotCovers(snap, Date.parse(g.t0), Date.parse(g.t0) + (g.n - 1) * 1000));
  c.weather.snapshot = snap; c.weather.slantPathFactor = 0;
  const s3 = weatherSeries(c, g, snap, 3);
  assert.ok(Math.abs(s3.fBlock[100] - 0.6) < 1e-6);
  assert.ok(Math.abs(s3.fHigh[100] - 0.5) < 1e-6);
  assert.ok(s3.meanBlockS[100] > 2);
  c.weather.slantPathFactor = 0.5;
  const sl = weatherSeries(c, g, snap, 3);
  const iLow = 0, iHigh = g.elevDeg.indexOf(Math.max(...g.elevDeg));
  assert.ok(sl.fBlock[iLow] > sl.fBlock[iHigh]);
  const e = ensembleAt(snap, Date.parse(g.pass.tMax));
  assert.ok(Math.abs(e.mean - 0.4) < 1e-9);
  assert.match(forecastUrl(28.3, -16.5, 'ecmwf_ifs025', new Date(t0), new Date(t0)), /ensemble-api\.open-meteo\.com\/v1\/ensemble\?.*cloud_cover_low/);
});

test('weather forecast drives cloud blockage in the simulation', async () => {
  const { parseEnsemble } = await import('../src/sim/weather.js');
  const c = base();
  c.groundStation.altM = 0;
  const g = computeGeometry(c);
  const t0 = Date.parse(g.t0) - 3600e3;
  c.weather.enabled = true;
  c.weather.snapshot = parseEnsemble(fakeEnsemble(t0, 6, 4, () => 0), 'ecmwf_ifs025');
  const clear = quick(c, 8);
  c.weather.snapshot = parseEnsemble(fakeEnsemble(t0, 6, 4, () => 70), 'ecmwf_ifs025');
  const cloudy = quick(c, 8);
  assert.ok(cloudy.meanAvailability < clear.meanAvailability - 0.2, `${cloudy.meanAvailability} vs ${clear.meanAvailability}`);
  assert.equal(cloudy.weather.members, 4);
  c.weather.snapshot = parseEnsemble(fakeEnsemble(t0 + 30 * 86400e3, 6, 4, () => 0), 'ecmwf_ifs025');
  assert.throws(() => quick(c, 1), /does not cover/);
});

test('automatic atmosphere: day worse than night, high site better, jet raises fG', async () => {
  const { autoAtmosphere } = await import('../src/sim/atmoauto.js');
  const gs = { altM: 2400 };
  const night = autoAtmosphere(gs, { sunElDeg: -30 }).values;
  const day = autoAtmosphere(gs, { sunElDeg: 50 }).values;
  assert.ok(day.r0ZenithCm < night.r0ZenithCm && day.greenwoodZenithHz > night.greenwoodZenithHz);
  assert.ok(day.daySkyPenaltyDb > 0 && night.daySkyPenaltyDb === 0);
  const sea = autoAtmosphere({ altM: 0 }, { sunElDeg: -30 }).values;
  assert.ok(sea.r0ZenithCm < night.r0ZenithCm && sea.zenithAttenuationDb > night.zenithAttenuationDb);
  const jet = autoAtmosphere(gs, { sunElDeg: -30, wind10: 5, wind200: 60 }).values;
  assert.ok(jet.greenwoodZenithHz > night.greenwoodZenithHz);
  const humid = autoAtmosphere(gs, { sunElDeg: -30, rh: 98 }).values;
  assert.ok(humid.zenithAttenuationDb > night.zenithAttenuationDb);
  // values stay in typical published ranges
  assert.ok(night.r0ZenithCm >= 10 && night.r0ZenithCm <= 18 && night.greenwoodZenithHz >= 20 && night.greenwoodZenithHz <= 80);
});

test('clouds below a mountain station do not block; station-level humidity and wind', async () => {
  const { parseEnsemble, cloudsAboveStation, sampleMember, stationLevel, forecastUrl } = await import('../src/sim/weather.js');
  const t0 = Date.UTC(2026, 11, 1);
  const time = [t0 / 1000, t0 / 1000 + 3600];
  const levels = { 1000: 100, 925: 800, 850: 1500, 700: 3100, 600: 4400, 500: 5800, 400: 7500, 300: 9600, 250: 10900, 200: 12400 };
  const hourly = { time };
  for (const [l, z] of Object.entries(levels)) {
    hourly[`geopotential_height_${l}hPa`] = [z, z];
    // marine stratocumulus at 925/850 hPa (below the station), thin cirrus at 250 hPa
    hourly[`cloud_cover_${l}hPa`] = l === '925' || l === '850' ? [100, 100] : l === '250' ? [40, 40] : [0, 0];
    if (+l >= 500) { hourly[`relative_humidity_${l}hPa`] = +l >= 850 ? [95, 95] : [20, 20]; hourly[`wind_speed_${l}hPa`] = +l >= 850 ? [4, 4] : [12, 12]; }
  }
  Object.assign(hourly, { cloud_cover_low: [100, 100], cloud_cover_mid: [0, 0], cloud_cover_high: [40, 40], cloud_cover: [100, 100], relative_humidity_2m: [95, 95], wind_speed_10m: [3, 3] });
  const snap = parseEnsemble({ latitude: 28.3, longitude: -16.5, elevation: 2100, hourly }, 'ecmwf_ifs025', new Date(), 2393);
  const s = sampleMember(snap, 0, t0 + 1800e3);
  const mountain = cloudsAboveStation(s, 2393);
  assert.equal(mountain.method, 'levels');
  assert.ok(mountain.thick < 1e-9, `thick ${mountain.thick}`);   // sea of clouds below Teide
  assert.ok(Math.abs(mountain.high - 0.4) < 1e-9);
  const coast = cloudsAboveStation(s, 0);
  assert.ok(coast.thick > 0.99);                                   // same clouds block a coastal station
  const st = stationLevel(s, 2393);
  assert.ok(st.fromLevels && st.rh < 60 && st.wind > 8, JSON.stringify(st)); // dry, windier above the inversion
  assert.equal(stationLevel(s, 0).rh, 95);
  assert.match(forecastUrl(28.3, -16.5, 'ecmwf_ifs025', new Date(t0), new Date(t0), 2393), /elevation=2393/);
  assert.match(forecastUrl(28.3, -16.5, 'ecmwf_ifs025', new Date(t0), new Date(t0), 2393), /cloud_cover_850hPa.*geopotential_height_850hPa/);
});

test('TLE files: several objects, optional name lines, Space-Track "0 " names, checksum check', async () => {
  const { parseTleFile } = await import('../src/sim/geometry.js');
  const c = base();
  const text = `﻿0 ISS (ZARYA)\r\n${c.orbit.tleA1}\r\n${c.orbit.tleA2}\r\n\r\n${c.orbit.tleA1.slice(0, 68)}0\n${c.orbit.tleA2}\n`;
  const sets = parseTleFile(text);
  assert.equal(sets.length, 2);
  assert.equal(sets[0].name, 'ISS (ZARYA)');
  assert.equal(sets[0].catnr, 25544);
  assert.ok(sets[0].checksumOk);
  assert.equal(sets[1].name, 'NORAD 25544');
  assert.equal(sets[1].checksumOk, false);
  assert.equal(parseTleFile('no tle here').length, 0);
});

test('weather source for past periods: archived ensemble ≤ 90 days, historical forecast back to 2016', async () => {
  const { weatherSource, forecastUrl } = await import('../src/sim/weather.js');
  const now = Date.UTC(2026, 11, 1);
  assert.equal(weatherSource(now + 5 * 86400e3, now), 'ensemble');
  assert.equal(weatherSource(now - 9 * 86400e3, now), 'ensemble');
  assert.equal(weatherSource(now - 200 * 86400e3, now), 'historical');
  assert.equal(weatherSource(Date.UTC(2008, 8, 21), now), null);
  const h = forecastUrl(28.3, -16.5, 'ecmwf_ifs025', new Date(Date.UTC(2025, 0, 1)), new Date(Date.UTC(2025, 0, 3)), 2393, 'historical');
  assert.match(h, /^https:\/\/historical-forecast-api\.open-meteo\.com\/v1\/forecast\?/);
  assert.doesNotMatch(h, /models=/);
  assert.match(h, /start_date=2025-01-01&end_date=2025-01-03|start_date=2025-01-01.*end_date=2025-01-03/);
});

test('empty leading/trailing hours are trimmed from a weather snapshot; all-empty fails', async () => {
  const { parseEnsemble, snapshotRange } = await import('../src/sim/weather.js');
  const t0 = Date.UTC(2026, 10, 22) / 1000;
  const time = Array.from({ length: 6 }, (_, k) => t0 + k * 3600);
  const vals = [null, null, 20, 30, 40, null];
  const sn = parseEnsemble({ hourly: { time, cloud_cover: vals, cloud_cover_member01: vals } }, 'ecmwf_ifs025');
  assert.deepEqual(snapshotRange(sn), [(t0 + 2 * 3600) * 1000, (t0 + 4 * 3600) * 1000]);
  assert.equal(sn.members[0].total.length, 3);
  assert.throws(() => parseEnsemble({ hourly: { time, cloud_cover: time.map(() => null) } }, 'x'), /no cloud data/);
});

test('examples applied as templates keep orbit, time window, site and weather', async () => {
  const { applyTemplate } = await import('../src/sim/presets.js');
  const cur = base();
  cur.orbit.tleA1 = 'MYTLE1'; cur.orbit.tleA2 = 'MYTLE2'; cur.orbit.noradIdA = 68495;
  cur.scenario.startTimeUtc = '2026-11-22T01:00:00Z'; cur.scenario.passRiseUtc = '2026-11-22T02:56:21Z'; cur.scenario.runs = 42;
  cur.groundStation.latDeg = 47.1; cur.groundStation.altM = 600;
  cur.weather.enabled = true; cur.weather.snapshot = { times: [1], members: [{}] };
  const ex = applyTemplate('s2s-inplane', cur);
  assert.equal(ex.scenario.linkType, 'S2S');
  assert.equal(ex.orbit.tleA1, 'MYTLE1');
  assert.equal(ex.orbit.satBSource, 'offset');
  assert.equal(ex.scenario.startTimeUtc, '2026-11-22T01:00:00Z');
  assert.equal(ex.scenario.runs, 42);
  assert.equal(ex.groundStation.latDeg, 47.1);
  assert.ok(ex.weather.snapshot);
  assert.equal(ex.terminals.A.mountAxis, 'velocity'); // scenario part comes from the example
  const kh = applyTemplate('s2g-keyhole', cur);
  assert.equal(kh.atmosphere.autoProfile, false);
  assert.equal(kh.groundStation.altM, 600);
});

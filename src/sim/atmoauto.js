// Automatic choice of the turbulence / clear-sky parameters for a space-to-ground pass.
//
// Inputs: the ground-station site (altitude), the Sun elevation at the pass culmination (day vs night)
// and, if a weather forecast is loaded, the ensemble-median winds near the ground and at the jet-stream
// level (200 hPa) and the relative humidity at 2 m.
// These are engineering heuristics calibrated to typical published site values; they give a sensible
// starting point, not a turbulence forecast. All values can be overridden manually.

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/**
 * @param {object} gs   cfg.groundStation (altM used)
 * @param {object} ctx  { sunElDeg, wind10, wind200, rh } – wind/rh may be null (no forecast)
 * @returns {{ values: object, explain: string[] }}
 */
export function autoAtmosphere(gs, ctx) {
  const altKm = Math.max(0, (gs.altM || 0) / 1000);
  const sunEl = ctx.sunElDeg ?? -90;
  const day = sunEl > 0;
  const explain = [];

  // Fried parameter at 500 nm, zenith. Night: better at high sites (less boundary-layer turbulence).
  const r0Night = clamp(7 + 3 * altKm, 5, 18);
  // Day: convective ground-layer turbulence grows with the Sun elevation.
  const dayFactor = day ? clamp(0.6 - 0.25 * Math.sin(sunEl * Math.PI / 180), 0.3, 0.6) : 1;
  const r0 = r0Night * dayFactor;
  explain.push(day ? `day (Sun ${sunEl.toFixed(0)}° at culmination)` : `night (Sun ${sunEl.toFixed(0)}°)`);
  explain.push(`site ${Math.round(altKm * 1000)} m → r0 ${r0.toFixed(1)} cm`);

  // Greenwood frequency fG = 0.427 v_eff / r0 with a turbulence-weighted wind speed: the ground layer
  // dominates in daytime, the jet stream (200 hPa) carries more weight at night.
  const vg = ctx.wind10 ?? 5, vj = ctx.wind200 ?? 25;
  const wg = day ? 0.8 : 0.5;
  const vEff = Math.pow(wg * Math.pow(vg, 5 / 3) + (1 - wg) * Math.pow(vj, 5 / 3), 3 / 5);
  const fG = 0.427 * vEff / (r0 / 100);
  const where = ctx.stationLevel ? `at station height ${Math.round(altKm * 1000)} m` : 'near ground';
  explain.push(`${ctx.wind10 != null ? 'forecast' : 'assumed'} winds ${vg.toFixed(0)} m/s ${where}, ${vj.toFixed(0)} m/s at 200 hPa → fG ${fG.toFixed(0)} Hz`);

  // Isoplanatic angle θ0 = 0.314 r0 / h_eff (turbulence-weighted height; lower by day).
  const hEff = day ? 3000 : 5000;
  const theta0 = 0.314 * (r0 / 100) / hEff * 1e6;

  // Scintillation (operating wavelength, zenith), scaled with the turbulence strength.
  const s = Math.pow(10 / r0, 5 / 6);
  const up = clamp(0.3 * s, 0.05, 1.5), down = clamp(0.05 * s, 0.01, 0.4);

  // Clear-sky loss at 1550 nm: falls with site altitude, haze adds loss at high humidity.
  const rh = ctx.rh;
  const att = 1.0 * Math.exp(-altKm / 1.5) + 0.1 + (rh != null ? 0.5 * clamp((rh - 80) / 20, 0, 1) : 0);
  explain.push(`clear-sky loss ${att.toFixed(2)} dB${rh != null ? ` (RH ${rh.toFixed(0)}% ${ctx.stationLevel ? 'at station height' : 'at 2 m'})` : ''}`);

  // Sky background in daytime raises the ground sensor thresholds.
  const sky = day ? 6 + 6 * Math.sin(Math.min(90, sunEl) * Math.PI / 180) : 0;

  const r = (x, d) => +x.toFixed(d);
  return {
    values: {
      r0ZenithCm: r(r0, 1), greenwoodZenithHz: r(fG, 0), theta0ZenithUrad: r(theta0, 1),
      scintIndexUplinkZenith: r(up, 2), scintIndexDownlinkZenith: r(down, 3),
      zenithAttenuationDb: r(att, 2), daySkyPenaltyDb: r(sky, 1),
    },
    explain,
  };
}

export const AUTO_FIELDS = ['r0ZenithCm', 'greenwoodZenithHz', 'theta0ZenithUrad', 'scintIndexUplinkZenith', 'scintIndexDownlinkZenith', 'zenithAttenuationDb', 'daySkyPenaltyDb'];

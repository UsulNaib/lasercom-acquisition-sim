// Turbulence and weather model for the space-to-ground link.
//
// Inputs are zenith values at a 500 nm reference wavelength (the usual way site seeing is quoted)
// and are scaled to the operating wavelength and the current elevation with Kolmogorov scaling laws:
//   r0 ∝ λ^(6/5) · sec(z)^(-3/5)      Fried parameter
//   fG ∝ λ^(-6/5) · sec(z)^(3/5)      Greenwood frequency
//   θ0 ∝ λ^(6/5) · sec(z)^(-8/5)      isoplanatic angle
//   σI² ∝ sec(z)^(11/6)               scintillation index (given at the operating wavelength)
// The formulas are first-order engineering approximations, not a full propagation simulation.

const LAMBDA_REF_NM = 500;

export const ATM_PROFILES = {
  night: {
    label: 'Night, good site',
    values: { r0ZenithCm: 15, greenwoodZenithHz: 25, theta0ZenithUrad: 10, scintIndexUplinkZenith: 0.2, scintIndexDownlinkZenith: 0.03, zenithAttenuationDb: 0.5, daySkyPenaltyDb: 0, cloudCoverFraction: 0 },
  },
  day: {
    label: 'Day, average turbulence',
    values: { r0ZenithCm: 5, greenwoodZenithHz: 60, theta0ZenithUrad: 5, scintIndexUplinkZenith: 0.5, scintIndexDownlinkZenith: 0.1, zenithAttenuationDb: 1.0, daySkyPenaltyDb: 10, cloudCoverFraction: 0 },
  },
  strong: {
    label: 'Day, strong turbulence',
    values: { r0ZenithCm: 2.5, greenwoodZenithHz: 120, theta0ZenithUrad: 3, scintIndexUplinkZenith: 1.0, scintIndexDownlinkZenith: 0.25, zenithAttenuationDb: 1.5, daySkyPenaltyDb: 15, cloudCoverFraction: 0 },
  },
  cloudy: {
    label: 'Night, broken clouds',
    values: { r0ZenithCm: 10, greenwoodZenithHz: 30, theta0ZenithUrad: 8, scintIndexUplinkZenith: 0.3, scintIndexDownlinkZenith: 0.05, zenithAttenuationDb: 1.0, daySkyPenaltyDb: 0, cloudCoverFraction: 0.3, cloudMeanBlockS: 20 },
  },
};

export function airmass(elDeg) {
  const e = Math.max(1, elDeg);
  return 1 / (Math.sin(e * Math.PI / 180) + 0.50572 * Math.pow(e + 6.07995, -1.6364));
}

/**
 * Atmospheric quantities at a given elevation.
 * @param {object} atm  cfg.atmosphere
 * @param {number} elDeg elevation of the line of sight
 * @param {object} gt  ground terminal parameters (rx/tx apertures, tracking loop)
 * @param {number} paaUrad point-ahead angle
 */
export function atmosphereAt(atm, elDeg, gt, paaUrad = 0) {
  const el = Math.max(1, elDeg);
  const secz = 1 / Math.sin(el * Math.PI / 180);
  const lam = (atm.wavelengthNm || 1550) * 1e-9;
  const wr = (atm.wavelengthNm || 1550) / LAMBDA_REF_NM;
  const r0 = Math.max(1e-3, (atm.r0ZenithCm / 100) * Math.pow(wr, 6 / 5) * Math.pow(secz, -3 / 5)); // m
  const fG = atm.greenwoodZenithHz * Math.pow(wr, -6 / 5) * Math.pow(secz, 3 / 5);                   // Hz
  const theta0 = atm.theta0ZenithUrad * Math.pow(wr, 6 / 5) * Math.pow(secz, -8 / 5);               // µrad
  const tau0 = fG > 0 ? 0.134 / fG : Infinity;                                                       // s
  const vEff = tau0 < Infinity ? 0.314 * r0 / tau0 : 0;                                              // m/s

  // single-axis tilt (G-tilt) of an aperture D: σ ≈ 0.42 (λ/D) (D/r0)^(5/6)
  const tilt = (D) => 0.42 * (lam / D) * Math.pow(D / r0, 5 / 6) * 1e6; // µrad
  const tiltTau = (D) => Math.max(tau0, vEff > 0 ? D / vEff : tau0);
  const Dtx = gt.txApertureM || 0.1, Drx = gt.rxApertureM || 0.4;

  // Uplink: beam wander = tilt of the transmit aperture. With tip/tilt pre-compensation from the
  // downlink, only the anisoplanatic part remains (point-ahead angle vs isoplanatic angle).
  const wanderFull = atm.uplinkBeamWander === false ? 0 : tilt(Dtx);
  const anisoFactor = theta0 > 0 ? Math.min(1, Math.pow(paaUrad / theta0, 5 / 6)) : 1;
  const wanderTracked = atm.uplinkPrecompensation ? wanderFull * anisoFactor : wanderFull;
  // Uplink short-term beam spread (seeing) added in quadrature to the vacuum divergence (full 1/e² angle).
  const seeingFullUrad = atm.uplinkBeamSpread === false ? 0 : 1.67 * lam / r0 * 1e6;

  // Downlink: angle-of-arrival tilt at the ground receiver, reduced by the tracking loop bandwidth
  // relative to the Tyler (tilt) frequency fT ≈ 0.33 fG (r0/D)^(1/6).
  const aoaFull = tilt(Drx);
  const fT = 0.33 * fG * Math.pow(r0 / Drx, 1 / 6);
  const fc = 1 / (2 * Math.PI * Math.max(1e-4, (gt.trackLoopTimeMs || 20) / 1000));
  const aoaResidual = aoaFull * Math.min(1, fT / fc);

  // Coupling of the downlink into the data receiver
  let couplingLossDb = 0;
  if (atm.rxCoupling === 'smf') couplingLossDb = 10 * Math.log10(1 + Math.pow(Drx / r0, 5 / 3));
  else if (atm.rxCoupling === 'smfAO') couplingLossDb = -10 * Math.log10(Math.min(1, Math.max(1e-3, atm.aoStrehl || 0.5)));

  const am = airmass(el);
  const cap = (x) => Math.min(3, Math.max(0, x));
  return {
    elDeg: el, secz, airmass: am, r0Cm: r0 * 100, fG, theta0, tau0, fT, fc,
    attenuationDb: atm.zenithAttenuationDb * am,
    sI2Up: cap(atm.scintIndexUplinkZenith * Math.pow(secz, 11 / 6)),
    sI2Down: cap(atm.scintIndexDownlinkZenith * Math.pow(secz, 11 / 6)),
    wanderFull, wanderTracked, anisoFactor, wanderTau: tiltTau(Dtx),
    seeingFullUrad, aoaFull, aoaResidual, aoaTau: tiltTau(Drx), couplingLossDb,
  };
}

// Effective full divergence of the uplink beam including turbulence spreading.
export function spreadDivergence(vacuumFullUrad, seeingFullUrad) {
  return Math.sqrt(vacuumFullUrad * vacuumFullUrad + seeingFullUrad * seeingFullUrad);
}

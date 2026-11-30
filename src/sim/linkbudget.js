// Nominal (no pointing error, no fades) link budget, used for the summary table in the UI.
function airmass(elDeg) {
  const e = Math.max(1, elDeg);
  return 1 / (Math.sin(e * Math.PI / 180) + 0.50572 * Math.pow(e + 6.07995, -1.6364));
}

export function nominalRxDbm(tx, rx, divUrad, rangeKm, atmDb) {
  const w = divUrad * 0.5e-6;
  const R = rangeKm * 1000;
  return 10 * Math.log10(tx.txPowerW * 1000) + 10 * Math.log10(2 / (Math.PI * w * w * R * R))
    + 10 * Math.log10(Math.PI * rx.rxApertureM ** 2 / 4) - rx.rxLossDb - atmDb;
}

// Rows: direction × (acq / comm) at min and max range of the link window.
export function linkBudgetTable(cfg, geom) {
  const valid = [];
  for (let i = 0; i < geom.n; i++) if (!geom.violA[i] && !geom.violB[i]) valid.push(i);
  const idx = valid.length ? valid : Array.from({ length: geom.n }, (_, i) => i);
  let iMin = idx[0], iMax = idx[0];
  for (const i of idx) {
    if (geom.rangeKm[i] < geom.rangeKm[iMin]) iMin = i;
    if (geom.rangeKm[i] > geom.rangeKm[iMax]) iMax = i;
  }
  const s2g = geom.linkType === 'S2G';
  const atm = (i) => (s2g ? cfg.atmosphere.zenithAttenuationDb * airmass(geom.elevDeg[i]) : 0);
  const { A, B } = cfg.terminals;
  const rows = [];
  for (const [txId, tx, rx] of [['A', A, B], ['B', B, A]]) {
    const dir = `${txId} → ${txId === 'A' ? 'B' : 'A'}`;
    for (const [mode, div, sens] of [['Acquisition', tx.acqDivergenceUrad, rx.acqSensitivityDbm], ['Communication', tx.commDivergenceUrad, rx.trackSensitivityDbm]]) {
      const pNear = nominalRxDbm(tx, rx, div, geom.rangeKm[iMin], atm(iMin));
      const pFar = nominalRxDbm(tx, rx, div, geom.rangeKm[iMax], atm(iMax));
      rows.push({ dir, mode, rangeNear: geom.rangeKm[iMin], rangeFar: geom.rangeKm[iMax], pNear, pFar, sens, marginNear: pNear - sens, marginFar: pFar - sens });
    }
  }
  return rows;
}

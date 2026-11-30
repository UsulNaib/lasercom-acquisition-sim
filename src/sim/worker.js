// Web worker: computes geometry and runs the Monte Carlo off the UI thread.
import { computeGeometry, geometryToPlain } from './geometry.js';
import { runMonteCarlo } from './montecarlo.js';

self.onmessage = (ev) => {
  const { id, cfg } = ev.data;
  try {
    const geom = computeGeometry(cfg);
    let last = 0;
    const result = runMonteCarlo(cfg, geom, (k, n) => {
      const now = Date.now();
      if (now - last > 150 || k === n) { last = now; self.postMessage({ id, type: 'progress', k, n }); }
    });
    self.postMessage({ id, type: 'done', geom: geometryToPlain(geom), result });
  } catch (e) {
    self.postMessage({ id, type: 'error', message: e.message || String(e) });
  }
};

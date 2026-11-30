// Seeded pseudo-random generator (mulberry32) with Gaussian helper.
export function makeRng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  let spare = null;
  const uniform = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => {
    if (spare !== null) { const s = spare; spare = null; return s; }
    let u, v, s;
    do {
      u = uniform() * 2 - 1;
      v = uniform() * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const m = Math.sqrt(-2 * Math.log(s) / s);
    spare = v * m;
    return u * m;
  };
  return { uniform, normal, gauss: (sigma) => sigma * normal() };
}

// Ornstein-Uhlenbeck process with exact discretisation (stationary std = sigma).
export function ouStep(x, dt, tau, sigma, rng) {
  if (!(sigma > 0)) return 0;
  if (!(tau > 0)) return sigma * rng.normal();
  const a = Math.exp(-dt / tau);
  return x * a + sigma * Math.sqrt(1 - a * a) * rng.normal();
}

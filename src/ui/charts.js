// Small dependency-free canvas chart helpers with hover tooltips.

export const COLORS = {
  text: '#191919', text2: '#666666', grid: '#ececec', axis: '#bdbdbd', surface: '#ffffff',
  s1: '#257de0', s2: '#f47230', s3: '#00b894', s4: '#f2a600', s5: '#6a4ce2', s6: '#008a17',
  good: '#0aac23', critical: '#dc3c3d', warning: '#fbb315', neutral: '#9c9c9c',
};

export const STATE_COLORS = {
  0: '#e6e6e6', 2: '#b5b5b5', 3: COLORS.s1, 4: COLORS.s2, 5: COLORS.s3, 6: COLORS.s4,
  7: COLORS.good, 8: '#5c5c5c', 9: COLORS.s5, 10: COLORS.critical,
};

const FONT = '12px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

function niceTicks(min, max, count = 6) {
  if (!isFinite(min) || !isFinite(max)) return [];
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  const raw = span / Math.max(2, count);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  // choose the "nice" step (1, 2, 2.5, 5, 10 × 10^n) whose tick count is closest to the target
  let best = null;
  for (const m of [1, 2, 2.5, 5, 10]) {
    const step = m * mag;
    const n = Math.floor(max / step + 1e-9) - Math.ceil(min / step - 1e-9) + 1;
    const score = Math.abs(n - count - 1) + (n < 3 ? 10 : 0);
    if (!best || score < best.score) best = { step, score };
  }
  const ticks = [];
  for (let v = Math.ceil(min / best.step - 1e-9) * best.step; v <= max + best.step * 1e-9; v += best.step) ticks.push(+v.toPrecision(12));
  return ticks;
}

export function arrMin(a, f = (x) => x) { let m = Infinity; for (const v of a) { const x = f(v); if (x < m) m = x; } return m; }
export function arrMax(a, f = (x) => x) { let m = -Infinity; for (const v of a) { const x = f(v); if (x > m) m = x; } return m; }

export function fmtNum(v, digits = 3) {
  if (v === null || v === undefined || !isFinite(v)) return '–';
  const a = Math.abs(v);
  if (a !== 0 && (a >= 1e5 || a < 1e-3)) return v.toExponential(2);
  return (+v.toPrecision(digits)).toLocaleString('en-US', { maximumFractionDigits: 3 });
}

function tooltipEl(container) {
  let tip = container.querySelector('.viz-tip');
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'viz-tip';
    container.appendChild(tip);
  }
  return tip;
}

// Base: sets up a HiDPI canvas inside `container`, returns drawing context and geometry.
function setup(container, height, margin) {
  container.classList.add('viz');
  let canvas = container.querySelector('canvas');
  if (!canvas) { canvas = document.createElement('canvas'); container.appendChild(canvas); }
  canvas.style.width = '0px'; // let the container take its layout width, not the previous canvas width
  const width = Math.max(260, container.clientWidth || 600);
  const dpr = window.devicePixelRatio || 1;
  canvas.width = width * dpr; canvas.height = height * dpr;
  canvas.style.width = width + 'px'; canvas.style.height = height + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.font = FONT;
  const m = Object.assign({ l: 56, r: 16, t: 12, b: 34 }, margin);
  return { canvas, ctx, width, height, m, pw: width - m.l - m.r, ph: height - m.t - m.b };
}

function legend(container, items) {
  let el = container.querySelector('.viz-legend');
  if (!el) { el = document.createElement('div'); el.className = 'viz-legend'; container.insertBefore(el, container.firstChild); }
  el.innerHTML = items.map((it) => `<span class="lg-item"><span class="lg-sw${it.dash ? ' dash' : ''}" style="--c:${it.color}"></span>${it.name}</span>`).join('');
}

function axes(g, xs, ys, xLabel, yLabel, xFmt = fmtNum, yFmt = fmtNum, yTicks = null) {
  const { ctx, m, pw, ph } = g;
  ctx.strokeStyle = COLORS.grid; ctx.lineWidth = 1;
  ctx.fillStyle = COLORS.text2; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (const v of ys ? (yTicks || niceTicks(ys.min, ys.max, Math.max(4, Math.floor(ph / 28)))) : []) {
    const y = ys.map(v);
    if (y < m.t - 1 || y > m.t + ph + 1) continue;
    ctx.beginPath(); ctx.moveTo(m.l, y + 0.5); ctx.lineTo(m.l + pw, y + 0.5); ctx.stroke();
    ctx.fillText(yFmt(v), m.l - 6, y);
  }
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (const v of niceTicks(xs.min, xs.max, Math.max(3, Math.floor(pw / 90)))) {
    const x = xs.map(v);
    if (x < m.l - 1 || x > m.l + pw + 1) continue;
    ctx.beginPath(); ctx.moveTo(x + 0.5, m.t + ph); ctx.lineTo(x + 0.5, m.t + ph + 4); ctx.strokeStyle = COLORS.axis; ctx.stroke();
    ctx.fillText(xFmt(v), x, m.t + ph + 6);
  }
  ctx.strokeStyle = COLORS.axis;
  ctx.beginPath(); ctx.moveTo(m.l, m.t + ph + 0.5); ctx.lineTo(m.l + pw, m.t + ph + 0.5); ctx.stroke();
  if (xLabel) { ctx.fillStyle = COLORS.text2; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillText(xLabel, m.l + pw, g.height - 1); }
  if (yLabel) { ctx.save(); ctx.fillStyle = COLORS.text2; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(yLabel, 4, 0); ctx.restore(); }
}

function scale(min, max, a, b) {
  const s = (b - a) / ((max - min) || 1);
  return { min, max, map: (v) => a + (v - min) * s, inv: (p) => min + (p - a) / s };
}

function bisect(points, x) {
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid][0] < x) lo = mid; else hi = mid; }
  return Math.abs(points[lo][0] - x) <= Math.abs(points[hi][0] - x) ? lo : hi;
}

/**
 * Line chart. series: [{name, color, points:[[x,y]], dash, step}]
 * opts: {height, xLabel, yLabel, yMin, yMax, xMin, xMax, hlines:[{y,label,color}], bands:[{x0,x1,color}], xFmt, yFmt, tipX}
 */
export function lineChart(container, series, opts = {}) {
  const g = setup(container, opts.height || 200, Object.assign(opts.yLabel ? { t: 22 } : {}, opts.margin));
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (const s of series) for (const [x, y] of s.points) {
    if (x < xmin) xmin = x; if (x > xmax) xmax = x;
    if (y !== null && isFinite(y)) { if (y < ymin) ymin = y; if (y > ymax) ymax = y; }
  }
  for (const h of opts.hlines || []) { if (h.y < ymin) ymin = h.y; if (h.y > ymax) ymax = h.y; }
  if (opts.yMin !== undefined) ymin = opts.yMin;
  if (opts.yMax !== undefined) ymax = opts.yMax;
  if (opts.xMin !== undefined) xmin = opts.xMin;
  if (opts.xMax !== undefined) xmax = opts.xMax;
  if (!isFinite(ymin)) { ymin = 0; ymax = 1; }
  if (ymin === ymax) { ymin -= 1; ymax += 1; }
  const pad = (ymax - ymin) * 0.05;
  if (opts.yMin === undefined) ymin -= pad;
  if (opts.yMax === undefined) ymax += pad;
  const xs = scale(xmin, xmax, g.m.l, g.m.l + g.pw);
  const ys = scale(ymin, ymax, g.m.t + g.ph, g.m.t);
  const { ctx } = g;
  for (const b of opts.bands || []) {
    ctx.fillStyle = b.color || 'rgba(220,60,61,0.10)';
    const x0 = Math.max(g.m.l, xs.map(b.x0)), x1 = Math.min(g.m.l + g.pw, xs.map(b.x1));
    if (x1 > x0) ctx.fillRect(x0, g.m.t, x1 - x0, g.ph);
  }
  axes(g, xs, ys, opts.xLabel, opts.yLabel, opts.xFmt, opts.yFmt, opts.yTicks);
  for (const v of opts.vlines || []) {
    const x = xs.map(v.x);
    if (x < g.m.l || x > g.m.l + g.pw) continue;
    ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = v.color || COLORS.text2; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, g.m.t); ctx.lineTo(x, g.m.t + g.ph); ctx.stroke(); ctx.restore();
    if (v.label) { ctx.fillStyle = COLORS.text2; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(v.label, x + 4, g.m.t + 2); }
  }
  const merged = [];
  for (const h of opts.hlines || []) {
    const m = merged.find((o) => Math.abs(o.y - h.y) < 1e-9);
    if (m) { m.label = [m.label, h.label].filter(Boolean).join(' / '); m.color = COLORS.text2; } else merged.push({ ...h });
  }
  for (const h of merged) {
    const y = ys.map(h.y);
    ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = h.color || COLORS.text2; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(g.m.l, y); ctx.lineTo(g.m.l + g.pw, y); ctx.stroke(); ctx.restore();
    if (h.label) { ctx.fillStyle = COLORS.text2; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillText(h.label, g.m.l + g.pw - 2, y - 2); }
  }
  ctx.save();
  ctx.beginPath(); ctx.rect(g.m.l, g.m.t, g.pw, g.ph); ctx.clip();
  for (const s of series) {
    ctx.strokeStyle = s.color; ctx.lineWidth = s.width || 2; ctx.lineJoin = 'round';
    ctx.setLineDash(s.dash ? [5, 4] : []);
    ctx.beginPath();
    let pen = false;
    for (const [x, y] of s.points) {
      if (y === null || !isFinite(y)) { pen = false; continue; }
      const px = xs.map(x), py = ys.map(y);
      if (!pen) { ctx.moveTo(px, py); pen = true; } else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
  ctx.restore();
  if (series.length > 1 || opts.legend) legend(container, series.map((s) => ({ name: s.name, color: s.color, dash: s.dash })));

  // hover: crosshair + tooltip
  const tip = tooltipEl(container);
  const base = g.ctx.getImageData(0, 0, g.canvas.width, g.canvas.height);
  g.canvas.onmousemove = (ev) => {
    const r = g.canvas.getBoundingClientRect();
    const mx = ev.clientX - r.left;
    if (mx < g.m.l || mx > g.m.l + g.pw) { g.canvas.onmouseleave(); return; }
    const x = xs.inv(mx);
    g.ctx.putImageData(base, 0, 0);
    g.ctx.strokeStyle = COLORS.axis; g.ctx.lineWidth = 1;
    g.ctx.beginPath(); g.ctx.moveTo(mx + 0.5, g.m.t); g.ctx.lineTo(mx + 0.5, g.m.t + g.ph); g.ctx.stroke();
    const rows = [];
    for (const s of series) {
      if (!s.points.length) continue;
      const k = bisect(s.points, x);
      const [px, py] = s.points[k];
      if (py === null || !isFinite(py)) continue;
      g.ctx.beginPath(); g.ctx.arc(xs.map(px), ys.map(py), 4, 0, 2 * Math.PI);
      g.ctx.fillStyle = s.color; g.ctx.fill(); g.ctx.strokeStyle = COLORS.surface; g.ctx.lineWidth = 2; g.ctx.stroke();
      rows.push(`<div><span class="lg-sw" style="--c:${s.color}"></span>${s.name}: <b>${(opts.yFmt || fmtNum)(py)}</b></div>`);
    }
    tip.innerHTML = `<div class="tip-h">${opts.tipX ? opts.tipX(x) : fmtNum(x)}</div>${rows.join('')}`;
    showTip(tip, container, ev);
  };
  g.canvas.onmouseleave = () => { g.ctx.putImageData(base, 0, 0); tip.style.display = 'none'; };
  return g;
}

function showTip(tip, container, ev) {
  tip.style.display = 'block';
  const cr = container.getBoundingClientRect();
  let x = ev.clientX - cr.left + 14, y = ev.clientY - cr.top + 10;
  if (x + tip.offsetWidth > cr.width) x = ev.clientX - cr.left - tip.offsetWidth - 14;
  if (y + tip.offsetHeight > cr.height) y = Math.max(0, cr.height - tip.offsetHeight);
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
}

/**
 * Gantt / state timeline. rows: [{label, segments:[[t0,t1,key]]}], colors: key->color, names: key->text
 */
export function gantt(container, rows, opts = {}) {
  const rowH = opts.rowH || 22, gap = 8;
  const height = 12 + rows.length * (rowH + gap) + 30;
  const g = setup(container, height, { l: opts.labelW || 130, t: 8, b: 30 });
  const xs = scale(opts.xMin || 0, opts.xMax, g.m.l, g.m.l + g.pw);
  const { ctx } = g;
  axes(g, xs, null, opts.xLabel, null, opts.xFmt);
  // remove horizontal grid drawn by axes for y: redraw background under rows
  rows.forEach((row, ri) => {
    const y = g.m.t + ri * (rowH + gap) + 4;
    ctx.fillStyle = '#f6f6f6'; ctx.fillRect(g.m.l, y, g.pw, rowH);
    ctx.fillStyle = COLORS.text; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText(row.label, g.m.l - 8, y + rowH / 2);
    for (const [t0, t1, key] of row.segments) {
      const x0 = xs.map(t0), x1 = xs.map(t1);
      const w = Math.max(1, x1 - x0 - (x1 - x0 > 4 ? 1 : 0));
      ctx.fillStyle = (row.colors || opts.colors)[key] || '#ccc';
      ctx.fillRect(x0, y, w, rowH);
      if (w > 60 && opts.inlineLabels !== false) {
        const name = (row.names || opts.names)[key] || '';
        ctx.fillStyle = key === 0 || key === 2 ? COLORS.text : '#ffffff';
        ctx.textAlign = 'left';
        const txt = name.length * 6.5 < w - 8 ? name : '';
        if (txt) ctx.fillText(txt, x0 + 4, y + rowH / 2);
      }
    }
  });
  const tip = tooltipEl(container);
  g.canvas.onmousemove = (ev) => {
    const r = g.canvas.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const ri = Math.floor((my - g.m.t - 4) / (rowH + gap));
    if (mx < g.m.l || ri < 0 || ri >= rows.length) { tip.style.display = 'none'; return; }
    const t = xs.inv(mx);
    const seg = rows[ri].segments.find((s) => t >= s[0] && t <= s[1]);
    if (!seg) { tip.style.display = 'none'; return; }
    const name = (rows[ri].names || opts.names)[seg[2]] || '';
    tip.innerHTML = `<div class="tip-h">${rows[ri].label}</div><div><span class="lg-sw" style="--c:${(rows[ri].colors || opts.colors)[seg[2]]}"></span><b>${name}</b></div>
      <div>${(opts.xFmt || fmtNum)(seg[0])} → ${(opts.xFmt || fmtNum)(seg[1])} (${fmtNum(seg[1] - seg[0])} s)</div>${opts.tipX ? `<div class="muted">cursor ${opts.tipX(t)}</div>` : ''}`;
    showTip(tip, container, ev);
  };
  g.canvas.onmouseleave = () => { tip.style.display = 'none'; };
  if (opts.legendItems) legend(container, opts.legendItems);
  return g;
}

/** Stacked area of probabilities. layers: [{name,color,values}] over x array. */
export function stackedArea(container, x, layers, opts = {}) {
  const g = setup(container, opts.height || 180, opts.margin);
  const xs = scale(x[0], x[x.length - 1], g.m.l, g.m.l + g.pw);
  const ys = scale(0, 1, g.m.t + g.ph, g.m.t);
  const { ctx } = g;
  const cum = new Float64Array(x.length);
  for (const layer of layers) {
    const lower = Float64Array.from(cum);
    for (let i = 0; i < x.length; i++) cum[i] += layer.values[i];
    if (!layer.values.some((v) => v > 0)) continue;
    ctx.beginPath();
    for (let i = 0; i < x.length; i++) ctx.lineTo(xs.map(x[i]), ys.map(cum[i]));
    for (let i = x.length - 1; i >= 0; i--) ctx.lineTo(xs.map(x[i]), ys.map(lower[i]));
    ctx.closePath(); ctx.fillStyle = layer.color; ctx.fill();
    ctx.strokeStyle = COLORS.surface; ctx.lineWidth = 1; ctx.stroke();
  }
  axes(g, xs, ys, opts.xLabel, opts.yLabel, opts.xFmt, (v) => `${Math.round(v * 100)}%`, [0, 0.25, 0.5, 0.75, 1]);
  legend(container, layers.filter((l) => l.values.some((v) => v > 0)).map((l) => ({ name: l.name, color: l.color })));
  const tip = tooltipEl(container);
  const base = ctx.getImageData(0, 0, g.canvas.width, g.canvas.height);
  g.canvas.onmousemove = (ev) => {
    const r = g.canvas.getBoundingClientRect();
    const mx = ev.clientX - r.left;
    if (mx < g.m.l || mx > g.m.l + g.pw) { g.canvas.onmouseleave(); return; }
    const t = xs.inv(mx);
    const i = Math.max(0, Math.min(x.length - 1, Math.round((t - x[0]) / ((x[x.length - 1] - x[0]) / (x.length - 1)))));
    ctx.putImageData(base, 0, 0);
    ctx.strokeStyle = COLORS.text; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(mx + 0.5, g.m.t); ctx.lineTo(mx + 0.5, g.m.t + g.ph); ctx.stroke();
    const rows = layers.filter((l) => l.values[i] > 0.0005)
      .map((l) => `<div><span class="lg-sw" style="--c:${l.color}"></span>${l.name}: <b>${(l.values[i] * 100).toFixed(1)}%</b></div>`);
    tip.innerHTML = `<div class="tip-h">${opts.tipX ? opts.tipX(x[i]) : fmtNum(x[i])}</div>${rows.join('')}`;
    showTip(tip, container, ev);
  };
  g.canvas.onmouseleave = () => { ctx.putImageData(base, 0, 0); tip.style.display = 'none'; };
  return g;
}

/** Horizontal bars: items [{label, value, color}] */
export function hbars(container, items, opts = {}) {
  if (!items.length) { container.innerHTML = '<p class="muted">No failed attempts.</p>'; return; }
  const rowH = 22;
  const g = setup(container, 20 + items.length * (rowH + 6) + 26, { l: opts.labelW || 170, t: 6, b: 28 });
  const max = arrMax(items, (i) => i.value);
  const xs = scale(0, max * 1.1, g.m.l, g.m.l + g.pw);
  const { ctx } = g;
  axes(g, xs, null, opts.xLabel, null, (v) => (Number.isInteger(v) ? v : ''));
  items.forEach((it, k) => {
    const y = g.m.t + k * (rowH + 6) + 4;
    const w = xs.map(it.value) - g.m.l;
    ctx.fillStyle = it.color || COLORS.s1;
    roundRight(ctx, g.m.l, y, Math.max(2, w), rowH, 4); ctx.fill();
    ctx.fillStyle = COLORS.text; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.fillText(it.label, g.m.l - 8, y + rowH / 2);
    ctx.textAlign = 'left'; ctx.fillText(String(it.value), g.m.l + w + 6, y + rowH / 2);
  });
}

function roundRight(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x, y + h); ctx.closePath();
}

/**
 * Sky plot (polar az/el). tracks: [{points:[[az,el,flag]], color, name}], opts.minEl, opts.maxEl, sun {az,el,excl}
 */
export function skyPlot(container, tracks, opts = {}) {
  const size = Math.min(container.clientWidth || 360, 380);
  const g = setup(container, size, { l: 0, r: 0, t: 0, b: 0 });
  const { ctx } = g;
  const cx = g.width / 2, cy = size / 2, R = size / 2 - 22;
  const rOf = (el) => R * (90 - el) / 90;
  const pt = (az, el) => [cx + rOf(el) * Math.sin(az * Math.PI / 180), cy - rOf(el) * Math.cos(az * Math.PI / 180)];
  ctx.strokeStyle = COLORS.grid; ctx.fillStyle = COLORS.text2; ctx.lineWidth = 1;
  for (const el of [0, 30, 60]) { ctx.beginPath(); ctx.arc(cx, cy, rOf(el), 0, 2 * Math.PI); ctx.stroke(); }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const [lab, az] of [['N', 0], ['E', 90], ['S', 180], ['W', 270]]) { const [x, y] = pt(az, -8); ctx.fillText(lab, x, y); }
  for (const el of [30, 60]) ctx.fillText(`${el}°`, cx + 12, cy - rOf(el) + 8);
  if (opts.minEl !== undefined) {
    ctx.save(); ctx.fillStyle = 'rgba(220,60,61,0.08)';
    ctx.beginPath(); ctx.arc(cx, cy, rOf(0), 0, 2 * Math.PI); ctx.arc(cx, cy, rOf(opts.minEl), 0, 2 * Math.PI, true); ctx.fill();
    ctx.setLineDash([4, 4]); ctx.strokeStyle = COLORS.critical; ctx.beginPath(); ctx.arc(cx, cy, rOf(opts.minEl), 0, 2 * Math.PI); ctx.stroke(); ctx.restore();
  }
  if (opts.maxEl !== undefined && opts.maxEl < 90) {
    ctx.save(); ctx.fillStyle = 'rgba(220,60,61,0.08)'; ctx.beginPath(); ctx.arc(cx, cy, rOf(opts.maxEl), 0, 2 * Math.PI); ctx.fill(); ctx.restore();
  }
  if (opts.sun && opts.sun.el > -opts.sun.excl) {
    const [sx, sy] = pt(opts.sun.az, Math.max(opts.sun.el, -5));
    const rr = R * opts.sun.excl / 90;
    ctx.save(); ctx.fillStyle = 'rgba(242,166,0,0.18)'; ctx.beginPath(); ctx.arc(sx, sy, rr, 0, 2 * Math.PI); ctx.fill();
    ctx.fillStyle = COLORS.s4; ctx.beginPath(); ctx.arc(sx, sy, 6, 0, 2 * Math.PI); ctx.fill(); ctx.restore();
  }
  const drawn = [];
  for (const tr of tracks) {
    ctx.lineWidth = 3; ctx.lineCap = 'round';
    for (let k = 1; k < tr.points.length; k++) {
      const [a0, e0, f0] = tr.points[k - 1];
      const [a1, e1] = tr.points[k];
      if (e0 < 0 || e1 < 0) continue;
      ctx.strokeStyle = f0 ? COLORS.critical : tr.color;
      const p0 = pt(a0, e0), p1 = pt(a1, e1);
      ctx.beginPath(); ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]); ctx.stroke();
      drawn.push([p1[0], p1[1], k, tr]);
    }
    if (tr.points.length) {
      const first = tr.points.find((p) => p[1] >= 0);
      if (first) { const [x, y] = pt(first[0], first[1]); ctx.fillStyle = tr.color; ctx.beginPath(); ctx.arc(x, y, 4, 0, 2 * Math.PI); ctx.fill(); ctx.fillStyle = COLORS.text2; ctx.fillText('AOS', x, y - 12); }
    }
  }
  const tip = tooltipEl(container);
  g.canvas.onmousemove = (ev) => {
    const r = g.canvas.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    let best = null, bd = 144;
    for (const d of drawn) { const dd = (d[0] - mx) ** 2 + (d[1] - my) ** 2; if (dd < bd) { bd = dd; best = d; } }
    if (!best) { tip.style.display = 'none'; return; }
    const p = best[3].points[best[2]];
    tip.innerHTML = `<div class="tip-h">${opts.tipX ? opts.tipX(best[2]) : ''}</div><div>Az ${p[0].toFixed(1)}°, El ${p[1].toFixed(1)}°</div>${p[2] ? `<div>${opts.violText ? opts.violText(p[2]) : 'constraint'}</div>` : ''}`;
    showTip(tip, container, ev);
  };
  g.canvas.onmouseleave = () => { tip.style.display = 'none'; };
}

/**
 * Scan plot: angle space around the true line of sight (origin = partner).
 * pts: [[t,state,x,y,scanning,ex,ey]], hits: [[x,y]], opts: {tuc, colors, names, maxT, fov}
 */
export function scanPlot(container, pts, opts = {}) {
  const cw = container.clientWidth || 360;
  const plot = Math.min(cw - 60, 380);
  const g = setup(container, plot + 22 + 34, { l: 50, r: Math.max(10, cw - 50 - plot), t: 22, b: 34 });
  let ext = opts.tuc * 1.3;
  if (opts.zoom === 'fit') {
    const mags = [];
    for (const p of pts) {
      if ((opts.maxT !== undefined && p[0] > opts.maxT) || (opts.minT !== undefined && p[0] < opts.minT)) continue;
      mags.push(p[4] ? Math.max(Math.abs(p[2]), Math.abs(p[3])) : Math.max(Math.abs(p[5]), Math.abs(p[6])));
    }
    mags.sort((a, b) => a - b);
    if (mags.length) ext = Math.max(40, mags[Math.floor(mags.length * 0.98)] * 1.15);
  }
  const xs = scale(-ext, ext, g.m.l, g.m.l + g.pw);
  const ys = scale(-ext, ext, g.m.t + g.ph, g.m.t);
  const { ctx } = g;
  axes(g, xs, ys, 'x [µrad] (along relative motion)', 'y [µrad]');
  const circle = (r, color, dash) => {
    ctx.save(); ctx.strokeStyle = color; ctx.setLineDash(dash ? [4, 4] : []); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.ellipse(xs.map(0), ys.map(0), xs.map(r) - xs.map(0), ys.map(0) - ys.map(r), 0, 0, 2 * Math.PI); ctx.stroke(); ctx.restore();
  };
  ctx.save(); ctx.beginPath(); ctx.rect(g.m.l, g.m.t, g.pw, g.ph); ctx.clip();
  let lastState = null;
  ctx.lineWidth = 1;
  let prev = null;
  for (const p of pts) {
    if (opts.maxT !== undefined && p[0] > opts.maxT) break;
    if (opts.minT !== undefined && p[0] < opts.minT) continue;
    if (!p[4]) {
      // receiver boresight error: small dots
      ctx.fillStyle = opts.colors[p[1]] || '#888';
      ctx.globalAlpha = 0.5;
      ctx.beginPath(); ctx.arc(xs.map(p[5]), ys.map(p[6]), 2.5, 0, 2 * Math.PI); ctx.fill();
      ctx.globalAlpha = 1;
      prev = null; continue;
    }
    const x = xs.map(p[2]), y = ys.map(p[3]);
    if (prev && lastState === p[1] && Math.abs(p[0] - prev[2]) < 0.05) {
      ctx.strokeStyle = opts.colors[p[1]] || '#888';
      ctx.beginPath(); ctx.moveTo(prev[0], prev[1]); ctx.lineTo(x, y); ctx.stroke();
    }
    prev = [x, y, p[0]]; lastState = p[1];
  }
  ctx.restore();
  circle(opts.tuc, COLORS.text2, true);
  for (const [rx, ry] of opts.rings || []) {
    ctx.strokeStyle = COLORS.text; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(xs.map(rx), ys.map(ry), 4, 0, 2 * Math.PI); ctx.stroke();
  }
  // origin = true direction to partner
  ctx.strokeStyle = COLORS.text; ctx.lineWidth = 2;
  const ox = xs.map(0), oy = ys.map(0);
  ctx.beginPath(); ctx.moveTo(ox - 7, oy); ctx.lineTo(ox + 7, oy); ctx.moveTo(ox, oy - 7); ctx.lineTo(ox, oy + 7); ctx.stroke();
  if (opts.legendItems) legend(container, opts.legendItems);
}

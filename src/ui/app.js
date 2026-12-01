// UI controller: configuration form, JSON load/save, TLE retrieval, simulation runs and result rendering.
import { DEFAULT_CONFIG, SCHEMA, normalizeConfig, getPath, setPath, deepClone, validateConfig, exportSpaceTerminal, exportGroundStation, importSpaceTerminal, importGroundStation } from '../sim/config.js';
import { PRESETS, applyTemplate } from '../sim/presets.js';
import { parseTleText, parseTleFile, tleEpoch, violText, computeGeometry, geometryToPlain, resolveStartTime, listPasses } from '../sim/geometry.js';
import { ST_NAME, ST_ORDER, tleErrorKm } from '../sim/pat.js';
import { linkBudgetTable } from '../sim/linkbudget.js';
import { tipFor } from '../sim/tips.js';
import { listSetups, getSetup, putSetup, deleteSetup, newId } from './store.js';
import { ATM_PROFILES, atmosphereAt } from '../sim/atmosphere.js';
import { WEATHER_MODELS, forecastUrl, parseEnsemble, snapshotCovers, snapshotRange, ensembleAt, weatherSeries, ensembleStation, ensembleMedian, hasPressureLevels, cloudProfile, weatherSource } from '../sim/weather.js';
import { autoAtmosphere, AUTO_FIELDS } from '../sim/atmoauto.js';
import * as C from './charts.js';

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'octpat.config.v1';
const openState = {};
let cfg = loadStored() || deepClone(DEFAULT_CONFIG);
let last = null; // { cfg, geom, result }
let worker = null;
let jobId = 0;
let lastCompare = null; // { A: {cfg,geom,result}, B: {...} }

function loadStored() {
  try { const s = localStorage.getItem(STORE_KEY); return s ? normalizeConfig(JSON.parse(s)) : null; } catch { return null; }
}
function store() {
  const str = JSON.stringify(cfg);
  try { localStorage.setItem(STORE_KEY, str); } catch { /* storage unavailable or full */ }
  const wasDirty = setupDirty;
  if (activeJson !== null) setupDirty = !!activeSetup && str !== activeJson;
  try { localStorage.setItem('octpat.activeDirty.v1', setupDirty ? '1' : ''); } catch { /* ignore */ }
  if (wasDirty !== setupDirty) renderSetupMenu();
}

// ---- configurations saved in the browser
const ACTIVE_KEY = 'octpat.activeSetup.v1';
let activeSetup = null; // { id, name }
let activeJson = null;  // configuration as last saved/loaded, to detect unsaved changes
let setupDirty = false;
let setupList = [];
try { activeSetup = JSON.parse(localStorage.getItem(ACTIVE_KEY) || 'null'); } catch { activeSetup = null; }

function setActive(rec) {
  activeSetup = rec ? { id: rec.id, name: rec.name } : null;
  try { localStorage.setItem(ACTIVE_KEY, JSON.stringify(activeSetup)); } catch { /* ignore */ }
}
function markClean() { activeJson = JSON.stringify(cfg); setupDirty = false; }

let fromExample = null; // label of the example the current (unsaved) configuration came from
async function renderSetupMenu() {
  const sel = $('savedSel');
  if (!sel) return;
  sel.innerHTML = '';
  const head = document.createElement('option');
  head.value = '';
  head.textContent = activeSetup ? '— Unsaved / other —' : fromExample ? `— Unsaved (from example: ${fromExample}) —` : '— Unsaved configuration —';
  sel.appendChild(head);
  const mine = document.createElement('optgroup');
  mine.label = setupList.length ? 'My setups' : 'My setups (none yet – use Save as…)';
  for (const s of setupList) {
    const o = document.createElement('option');
    o.value = s.id;
    const isActive = activeSetup && s.id === activeSetup.id;
    o.textContent = `${s.name}${isActive && setupDirty ? ' • (changed)' : ''}`;
    mine.appendChild(o);
  }
  sel.appendChild(mine);
  const ex = document.createElement('optgroup');
  ex.label = 'Examples (keep your orbit, pass & weather)';
  for (const [k, p] of Object.entries(PRESETS)) {
    const o = document.createElement('option'); o.value = `ex:${k}`; o.textContent = p.label; ex.appendChild(o);
  }
  sel.appendChild(ex);
  sel.value = activeSetup && setupList.some((s) => s.id === activeSetup.id) ? activeSetup.id : '';
  $('btnSaveSetup').disabled = !activeSetup || !setupDirty;
  $('btnRenameSetup').disabled = !activeSetup;
  $('btnDelSetup').disabled = !activeSetup;
}

async function refreshSetups() {
  try { setupList = await listSetups(); } catch { setupList = []; }
  if (activeSetup && !setupList.some((s) => s.id === activeSetup.id)) setActive(null);
  renderSetupMenu();
}

function setupErr(e) {
  const quota = e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message || ''));
  showErrors([quota ? 'The browser storage is full. Delete saved setups or clear the weather forecast (Atmosphere → Clear) before saving.' : `Could not save in the browser: ${e.message || e}`]);
}

async function saveSetup() {
  if (!activeSetup) return saveSetupAs();
  try {
    await putSetup({ id: activeSetup.id, name: activeSetup.name, cfg: deepClone(cfg) });
    markClean(); await refreshSetups();
    setStatus(`Saved "${escapeHtml(activeSetup.name)}" in this browser.`);
  } catch (e) { setupErr(e); }
}

async function saveSetupAs() {
  const name = (window.prompt('Name for this setup:', activeSetup ? `${activeSetup.name} (copy)` : cfg.name) || '').trim();
  if (!name) return;
  const existing = setupList.find((s) => s.name === name);
  if (existing && !window.confirm(`A setup named "${name}" exists. Replace it?`)) return;
  try {
    const rec = await putSetup({ id: existing ? existing.id : newId(), name, cfg: deepClone(cfg) });
    setActive(rec); fromExample = null; markClean(); await refreshSetups();
    setStatus(`Saved "${escapeHtml(name)}" in this browser. Pick it from the menu to switch back to it at any time.`);
  } catch (e) { setupErr(e); }
}

function applyExample(key) {
  if (setupDirty && !window.confirm(`"${activeSetup.name}" has unsaved changes. Apply the example anyway and discard them?`)) { renderSetupMenu(); return; }
  cfg = applyTemplate(key, cfg);
  // keyhole example: put the keyhole limit below the culmination of the selected pass so it is hit
  if (key === 's2g-keyhole') {
    const sp = selectedPass();
    if (sp) cfg.groundStation.maxElevationDeg = Math.max(cfg.groundStation.minElevationDeg + 5, Math.floor(sp.pass.maxEl - 8));
  }
  setActive(null); setupDirty = false; activeJson = null;
  fromExample = PRESETS[key].label;
  applyAutoAtmosphere();
  store(); buildForm(); showErrors([]);
  last = null; lastCompare = null;
  for (const cid of ['cardSummary', 'cardCompare', 'cardGeometry', 'cardTimeline', 'cardAcq', 'cardScan', 'cardRuns']) $(cid).hidden = true;
  setStatus(`Applied example "${escapeHtml(PRESETS[key].label)}" – your orbit, pass, ground-station site and weather were kept. Use <b>Save as…</b> to keep it.`);
  renderSetupMenu();
}

async function switchSetup(id) {
  if (id && id.startsWith('ex:')) { applyExample(id.slice(3)); return; }
  if (activeSetup && id === activeSetup.id) return;
  if (setupDirty && !window.confirm(`"${activeSetup.name}" has unsaved changes. Switch anyway and discard them?`)) { renderSetupMenu(); return; }
  if (!id) { setActive(null); setupDirty = false; renderSetupMenu(); return; }
  try {
    const rec = await getSetup(id);
    if (!rec) throw new Error('setup not found');
    cfg = normalizeConfig(rec.cfg);
    fromExample = null;
    setActive(rec);
    applyAutoAtmosphere();
    markClean();
    store(); buildForm(); showErrors([]);
    last = null; lastCompare = null;
    for (const cid of ['cardSummary', 'cardCompare', 'cardGeometry', 'cardTimeline', 'cardAcq', 'cardScan', 'cardRuns']) $(cid).hidden = true;
    setStatus(`Switched to "${escapeHtml(rec.name)}" (saved ${rec.savedUtc.slice(0, 16).replace('T', ' ')} UTC). Press <b>Run simulation</b>.`);
    renderSetupMenu();
  } catch (e) { showErrors([`Could not load the setup: ${e.message}`]); }
}

async function renameSetup() {
  if (!activeSetup) return;
  const name = (window.prompt('New name:', activeSetup.name) || '').trim();
  if (!name || name === activeSetup.name) return;
  try {
    const rec = await getSetup(activeSetup.id);
    const saved = await putSetup({ ...rec, name });
    setActive(saved); await refreshSetups();
  } catch (e) { setupErr(e); }
}

async function removeSetup() {
  if (!activeSetup || !window.confirm(`Delete the saved setup "${activeSetup.name}" from this browser? The current configuration stays open.`)) return;
  await deleteSetup(activeSetup.id);
  setActive(null); setupDirty = false; await refreshSetups();
  setStatus('Saved setup deleted.');
}

// ------------------------------------------------------------------ form
const AUTO_TRIGGERS = /^(atmosphere\.autoProfile|orbit\.tleA[12]|groundStation\.|scenario\.(startTimeUtc|assumedTleAgeDays|passSearchDays|passRiseUtc|geometryMode|linkType))/;
const PASS_INPUTS = /^(orbit\.tleA[12]|groundStation\.|scenario\.(startTimeUtc|assumedTleAgeDays|passSearchDays|geometryMode|linkType))/;
const VIS_PATHS = /^(scenario\.linkType|scenario\.geometryMode|orbit\.satBSource|pat\.leader|terminals\.[AB]\.name)$/;

function sectionTitle(sec) {
  if (sec.id === 'termA' || sec.id === 'termB') {
    const id = sec.id.slice(-1);
    const role = cfg.pat.leader === id ? 'leader' : 'follower';
    const kind = cfg.scenario.linkType === 'S2G' ? (id === 'A' ? 'space' : 'ground') : 'space';
    return `Terminal ${id} – ${cfg.terminals[id].name} (${kind}, ${role})`;
  }
  return sec.title;
}

function buildForm() {
  const panel = $('configPanel');
  panel.innerHTML = '';
  for (const sec of SCHEMA) {
    const d = document.createElement('details');
    d.className = 'sec';
    d.open = openState[sec.id] ?? !!sec.open;
    d.addEventListener('toggle', () => { openState[sec.id] = d.open; });
    d._show = sec.show; d._sec = sec;
    const sum = document.createElement('summary');
    sum.textContent = sectionTitle(sec);
    d.appendChild(sum);
    const body = document.createElement('div');
    body.className = 'body';
    const tb = partToolbar(sec.id);
    if (tb) body.appendChild(tb);
    for (const f of sec.fields) body.appendChild(f.group ? groupEl(f.group) : fieldEl(f));
    if (sec.id === 'orbit') {
      const b = document.createElement('div');
      b.className = 'field wide';
      b.innerHTML = '<button class="ghost" type="button">Find pass &amp; show geometry</button><div class="note" id="geoNote"></div>';
      b.querySelector('button').onclick = showGeometryOnly;
      body.appendChild(b);
    }
    d.appendChild(body);
    panel.appendChild(d);
  }
  refreshVisibility();
  refreshPassList();
}

// Populate the pass selector with all passes in the search window.
function refreshPassList() {
  const sel = document.getElementById('f_scenario_passRiseUtc');
  const note = document.getElementById('passNote');
  if (!sel || cfg.scenario.linkType !== 'S2G' || cfg.scenario.geometryMode !== 'tle') return;
  sel.innerHTML = '';
  let passes = [];
  try { passes = listPasses(cfg); } catch (e) {
    sel.innerHTML = '<option value="">– no passes –</option>';
    if (note) { note.className = 'note err'; note.textContent = e.message; }
    return;
  }
  const minEl = cfg.groundStation.minElevationDeg;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const short = (d) => `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.toISOString().slice(11, 16)}Z`;
  const snap = cfg.weather.snapshot;
  const wxOf = (p) => (snap && snapshotCovers(snap, p.tMax.getTime(), p.tMax.getTime()) ? ensembleAt(snap, p.tMax.getTime(), cfg.groundStation.altM) : null);
  const first = document.createElement('option');
  first.value = ''; first.textContent = passes.length ? 'First pass in the window' : '– no pass above the min elevation –';
  sel.appendChild(first);
  const info = passes.map((p) => ({ p, wx: wxOf(p) }));
  info.forEach(({ p, wx }, k) => {
    const o = document.createElement('option');
    o.value = p.rise.toISOString();
    // compact entry; full details are shown below the selector
    o.textContent = `#${k + 1} ${short(p.rise)} · ${p.maxEl.toFixed(0)}°${p.sunElDeg > 0 ? ' ☀' : ''}${wx ? ` · ☁${Math.round(wx.mean * 100)}%` : ''}`;
    sel.appendChild(o);
  });
  const cur = cfg.scenario.passRiseUtc;
  const match = passes.find((p) => cur && Math.abs(p.rise.getTime() - Date.parse(cur)) < 300e3);
  if (cur && !match) { cfg.scenario.passRiseUtc = ''; store(); }
  sel.value = match ? match.rise.toISOString() : '';
  if (note) {
    note.className = 'note';
    const start = resolveStartTime(cfg);
    const k = match ? passes.indexOf(match) : 0;
    const it = info[k];
    let detail = '';
    if (it) {
      const { p, wx } = it;
      detail = `Pass #${k + 1}${match ? '' : ' (first)'}: rise ${p.rise.toISOString().slice(0, 16).replace('T', ' ')}Z, max elevation ${p.maxEl.toFixed(1)}° at ${p.tMax.toISOString().slice(11, 16)}Z, ${(p.aboveMinS / 60).toFixed(1)} min above ${minEl}°${p.sunElDeg > 0 ? ', daylight ☀' : ', night'}.`;
      if (wx) detail += ` Cloud above the OGS ${Math.round(wx.mean * 100)}% (${Math.round(wx.p10 * 100)}–${Math.round(wx.p90 * 100)}%)${wx.totalMean != null ? `, all heights ${Math.round(wx.totalMean * 100)}%` : ''}${wx.high >= 0.05 ? `, cirrus ${Math.round(wx.high * 100)}%` : ''}.`;
    }
    note.textContent = `${detail} ${passes.length} pass${passes.length === 1 ? '' : 'es'} between ${start.toISOString().slice(0, 16).replace('T', ' ')}Z and +${cfg.scenario.passSearchDays} days.`.trim();
  }
}

// ---- calendar picker for the search start (values are UTC, the picker shows them as entered)
function dateTimePicker(f, textInput) {
  const row = document.createElement('div');
  row.className = 'row dtrow';
  const pick = document.createElement('input');
  pick.type = 'datetime-local';
  pick.step = 60;
  pick.setAttribute('aria-label', 'Search start date and time (UTC)');
  const toPicker = () => {
    const d = new Date((textInput.value || '').trim());
    pick.value = isNaN(d) ? '' : d.toISOString().slice(0, 16);
  };
  toPicker();
  pick.addEventListener('change', () => {
    if (!pick.value) return;
    textInput.value = `${pick.value}:00Z`; // interpret the picked wall time as UTC
    onFieldChange(f, textInput);
  });
  textInput.addEventListener('change', toPicker);
  textInput._syncPicker = toPicker;
  const quick = document.createElement('select');
  quick.className = 'mini';
  quick.innerHTML = '<option value="">Quick…</option><option value="0">Today 00:00</option><option value="1">Tomorrow 00:00</option><option value="2">In 2 days</option><option value="7">In 1 week</option><option value="14">In 2 weeks</option>';
  quick.addEventListener('change', () => {
    if (quick.value === '') return;
    const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + Number(quick.value));
    textInput.value = d.toISOString().slice(0, 19) + 'Z';
    onFieldChange(f, textInput); toPicker();
    quick.value = '';
  });
  const utc = document.createElement('span'); utc.className = 'unit'; utc.textContent = 'UTC';
  row.append(pick, utc, quick);
  return row;
}

// ---- automatic atmosphere from pass + forecast
function selectedPass() {
  if (cfg.scenario.linkType !== 'S2G' || cfg.scenario.geometryMode !== 'tle') return null;
  let passes;
  try { passes = listPasses(cfg); } catch { return null; }
  if (!passes.length) return null;
  const sel = Date.parse(cfg.scenario.passRiseUtc || '');
  const k = isFinite(sel) ? passes.findIndex((p) => Math.abs(p.rise.getTime() - sel) < 300e3) : -1;
  return { pass: passes[Math.max(0, k)], index: Math.max(0, k) };
}

// Recompute the automatic atmosphere values; returns true if something changed.
function applyAutoAtmosphere() {
  const a = cfg.atmosphere;
  if (!a.autoProfile || cfg.scenario.linkType !== 'S2G') return false;
  const sp = selectedPass();
  const ctx = { sunElDeg: sp ? sp.pass.sunElDeg : -90, wind10: null, wind200: null, rh: null };
  let src = sp ? `pass #${sp.index + 1} (${sp.pass.tMax.toISOString().slice(0, 16).replace('T', ' ')}Z)` : 'no pass found – night assumed';
  const snap = cfg.weather.snapshot;
  if (sp && snap && snapshotCovers(snap, sp.pass.tMax.getTime(), sp.pass.tMax.getTime())) {
    const t = sp.pass.tMax.getTime();
    const st = ensembleStation(snap, t, cfg.groundStation.altM);
    ctx.wind10 = st.wind;
    ctx.rh = st.rh;
    ctx.stationLevel = st.fromLevels;
    ctx.wind200 = ensembleMedian(snap, t, 'w200');
    src += ', ensemble-median forecast';
  }
  const { values, explain } = autoAtmosphere(cfg.groundStation, ctx);
  const info = `Auto for ${src}: ${explain.join('; ')}.`;
  const changed = AUTO_FIELDS.some((k) => a[k] !== values[k]) || a.autoInfo !== info;
  Object.assign(a, values);
  a.autoInfo = info;
  return changed;
}

function syncAutoInputs() {
  for (const k of AUTO_FIELDS) { const el = document.getElementById(`f_atmosphere_${k}`); if (el) el.value = cfg.atmosphere[k]; }
  const cb = document.getElementById('f_atmosphere_autoProfile');
  if (cb) cb.checked = !!cfg.atmosphere.autoProfile;
  const note = document.getElementById('autoInfoNote');
  if (note) note.textContent = cfg.atmosphere.autoInfo || '–';
  refreshVisibility();
}

// ---- weather forecast (Open-Meteo ensemble)
function updateWeatherNote(msg, isErr) {
  const note = document.getElementById('wxNote');
  if (!note) return;
  note.className = 'note' + (isErr ? ' err' : '');
  if (msg) { note.textContent = msg; return; }
  const snap = cfg.weather.snapshot;
  if (!snap) { note.textContent = 'No forecast loaded. Set "Search start" to Now (with a fresh TLE), then fetch.'; return; }
  const r = snapshotRange(snap);
  const lv = hasPressureLevels(snap)
    ? `Clouds counted only above the station (${cfg.groundStation.altM} m) using ${Object.keys(snap.gh).length} pressure levels.`
    : `No pressure-level clouds for this model: only the part of the low/mid layers above ${cfg.groundStation.altM} m is counted.`;
  const cell = snap.modelElevationM != null ? ` Grid point at ${Math.round(snap.modelElevationM)} m.` : '';
  const stale = snap.stationAltM != null && Math.abs(snap.stationAltM - cfg.groundStation.altM) > 50 ? ' Station altitude changed since the fetch – fetch again.' : '';
  const what = snap.kind === 'historical' ? 'Archived forecast (best available model, deterministic)' : (WEATHER_MODELS[snap.model]?.label || snap.model);
  note.textContent = `${what}: ${snap.members.length} member${snap.members.length === 1 ? '' : 's'}, ${new Date(r[0]).toISOString().slice(0, 16).replace('T', ' ')} → ${new Date(r[1]).toISOString().slice(0, 16).replace('T', ' ')} UTC, fetched ${snap.fetchedUtc.slice(0, 16).replace('T', ' ')} UTC. ${lv}${cell}${stale} Weather data by Open-Meteo.com (CC BY 4.0).`;
}

async function fetchWeatherFrom(source, start, end) {
  const url = forecastUrl(cfg.groundStation.latDeg, cfg.groundStation.lonDeg, cfg.weather.model, new Date(start.getTime() - 3600e3), end, cfg.groundStation.altM, source);
  const res = await fetch(url);
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(json && json.reason ? json.reason : `HTTP ${res.status}`);
  return parseEnsemble(json, cfg.weather.model, new Date(), cfg.groundStation.altM, source);
}

async function fetchWeather() {
  try {
    const start = resolveStartTime(cfg);
    const now = Date.now();
    let source = weatherSource(start.getTime(), now);
    if (!source) throw new Error(`Weather archives start in 2016; the search start ${start.toISOString().slice(0, 10)} is earlier.`);
    const model = WEATHER_MODELS[cfg.weather.model] || WEATHER_MODELS.ecmwf_ifs025;
    const days = cfg.scenario.passSearchDays || 2;
    if (source === 'ensemble' && start.getTime() > now + model.days * 86400e3) throw new Error(`The search start is beyond the ${model.days}-day range of this model.`);
    const endFor = (src) => new Date(Math.max(start.getTime(), Math.min(start.getTime() + (days + 1) * 86400e3,
      src === 'historical' ? now + 14 * 86400e3 : now + model.days * 86400e3)));
    // the first pass must be covered; otherwise the archive did not have the data
    const need = start.getTime() + 3600e3;
    let snap = null, firstErr = null;
    if (source === 'ensemble') {
      updateWeatherNote('Fetching the ensemble forecast from Open-Meteo…');
      try {
        snap = await fetchWeatherFrom('ensemble', start, endFor('ensemble'));
        if (snapshotRange(snap)[0] > need) { firstErr = new Error(`the ensemble archive starts only at ${new Date(snapshotRange(snap)[0]).toISOString().slice(0, 16)}Z`); snap = null; }
      } catch (e) { firstErr = e; }
      if (!snap && start.getTime() < now) source = 'historical'; // past period not in the ensemble archive
    }
    if (!snap && source === 'historical') {
      updateWeatherNote(`${firstErr ? 'No ensemble data for this period – ' : ''}fetching the archived (historical) forecast from Open-Meteo…`);
      snap = await fetchWeatherFrom('historical', start, endFor('historical'));
    }
    if (!snap) throw firstErr || new Error('no data');
    cfg.weather.snapshot = snap;
    if (!cfg.weather.enabled) cfg.weather.enabled = true;
    applyAutoAtmosphere();
    store();
    buildForm();
    setStatus(snap.kind === 'historical'
      ? `Archived weather loaded (deterministic forecast, one member – no ensemble spread)${firstErr ? ' because the ensemble archive has no data for this period' : ''}. Press <b>Run simulation</b>.`
      : 'Cloud forecast loaded – the pass list now shows the forecast cloud blockage (☁). Press <b>Run simulation</b>.');
    if (last) { last = null; showGeometryOnly(); } // refresh the geometry panel with the new forecast
  } catch (e) {
    updateWeatherNote(`Could not fetch the weather: ${e.message}`, true);
  }
}

// ---- separate JSON files for a space terminal / a ground station
function partToolbar(secId) {
  const s2g = cfg.scenario.linkType === 'S2G';
  let kind, id;
  if (secId === 'termA') { kind = 'space'; id = 'A'; }
  else if (secId === 'termB') { kind = s2g ? 'ground' : 'space'; id = 'B'; }
  else if (secId === 'gs') kind = 'ground';
  else if (secId === 'atm') return atmToolbar();
  else return null;
  const what = kind === 'ground' ? 'ground station' : 'space terminal';
  const el = document.createElement('div');
  el.className = 'parttools';
  el.innerHTML = `<span class="muted">${kind === 'ground' ? 'Ground station file (site, limits, atmosphere, ground terminal)' : 'Space terminal file'}</span>
    <button type="button" class="mini" data-act="imp">Import…</button><button type="button" class="mini" data-act="exp">Export</button>`;
  el.querySelector('[data-act=exp]').onclick = () => {
    const data = kind === 'ground' ? exportGroundStation(cfg) : exportSpaceTerminal(cfg, id);
    download(`${slug(data.name)}.${kind === 'ground' ? 'ground-station' : 'space-terminal'}.json`, JSON.stringify(data, null, 2));
  };
  el.querySelector('[data-act=imp]').onclick = () => pickJson((data, fileName) => {
    cfg = kind === 'ground' ? importGroundStation(cfg, data) : importSpaceTerminal(cfg, id, data);
    applyAutoAtmosphere();
    store(); buildForm(); refreshPassList();
    setStatus(`Imported ${what} "${escapeHtml(kind === 'ground' ? cfg.groundStation.name : cfg.terminals[id].name)}" from ${escapeHtml(fileName)}${id ? ` into terminal ${id}` : ''}.`);
  });
  return el;
}

function atmToolbar() {
  const el = document.createElement('div');
  el.className = 'parttools';
  el.innerHTML = `<span class="muted">Profile</span><select class="mini">${Object.entries(ATM_PROFILES).map(([k, p]) => `<option value="${k}">${p.label}</option>`).join('')}</select>
    <button type="button" class="mini">Apply</button>`;
  el.querySelector('button').onclick = () => {
    const k = el.querySelector('select').value;
    Object.assign(cfg.atmosphere, ATM_PROFILES[k].values);
    cfg.atmosphere.autoProfile = false;
    store(); buildForm();
    setStatus(`Applied atmosphere profile "${ATM_PROFILES[k].label}".`);
  };
  return el;
}

function pickJson(onData) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.json,application/json'; inp.hidden = true;
  document.body.appendChild(inp);
  inp.onchange = async () => {
    const file = inp.files[0];
    inp.remove();
    if (!file) return;
    try { onData(JSON.parse(await file.text()), file.name); showErrors([]); }
    catch (e) { showErrors([`Could not import ${file.name}: ${e.message}`]); }
  };
  inp.click();
}

// ---- parameter explanations (hover on desktop, tap on touch devices)
let tipOwner = null;
function tipPop() {
  let el = document.getElementById('tipPop');
  if (!el) {
    el = document.createElement('div');
    el.id = 'tipPop'; el.className = 'tip-pop'; el.setAttribute('role', 'tooltip');
    document.body.appendChild(el);
  }
  return el;
}
function showTipPop(anchor, text, title) {
  const el = tipPop();
  el.innerHTML = `<b>${escapeHtml(title)}</b>${escapeHtml(text).split('\n').map((l) => `<p>${l}</p>`).join('')}`;
  el.hidden = false;
  tipOwner = anchor;
  const r = anchor.getBoundingClientRect();
  const w = Math.min(340, window.innerWidth - 16);
  el.style.width = w + 'px';
  let left = Math.min(Math.max(8, r.left - 20), window.innerWidth - w - 8);
  el.style.left = left + window.scrollX + 'px';
  const below = r.bottom + 8;
  el.style.top = '0px';
  const h = el.offsetHeight;
  const top = below + h > window.innerHeight - 8 && r.top - h - 8 > 0 ? r.top - h - 8 : below;
  el.style.top = top + window.scrollY + 'px';
}
function hideTipPop() { const el = document.getElementById('tipPop'); if (el) el.hidden = true; tipOwner = null; }
function attachTip(btn, text, title) {
  btn.addEventListener('click', (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    if (tipOwner === btn && !tipPop().hidden) hideTipPop(); else showTipPop(btn, text, title);
  });
}
document.addEventListener('click', (ev) => { if (!ev.target.closest('.info')) hideTipPop(); });
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') hideTipPop(); });
document.addEventListener('scroll', () => { if (tipOwner && matchMedia('(hover: hover)').matches) hideTipPop(); }, true);

function groupEl(text) {
  const el = document.createElement('div');
  el.className = 'grouphdr';
  el.textContent = text;
  return el;
}

function fieldEl(f) {
  const wrap = document.createElement('div');
  wrap.className = 'field' + (f.mono || f.path === 'scenario.startTimeUtc' ? ' wide' : '');
  wrap._show = f.show;
  const id = 'f_' + f.path.replace(/\./g, '_');
  const label = document.createElement('label');
  label.htmlFor = id;
  label.innerHTML = `${f.label}${f.unit ? ` <span class="unit">[${f.unit}]</span>` : ''}`;
  const tip = tipFor(f.path);
  if (tip) {
    const info = document.createElement('button');
    info.type = 'button'; info.className = 'info'; info.textContent = 'i';
    info.setAttribute('aria-label', `About ${f.label}`);
    attachTip(info, tip, f.label);
    label.appendChild(info);
    if (matchMedia('(hover: hover)').matches) {
      label.addEventListener('mouseenter', () => showTipPop(info, tip, f.label));
      label.addEventListener('mouseleave', hideTipPop);
    }
  }
  wrap.appendChild(label);
  const val = getPath(cfg, f.path);
  let input;
  if (f.type === 'info') {
    wrap.classList.add('wide');
    const note = document.createElement('div');
    note.className = 'note autoinfo'; note.id = 'autoInfoNote';
    note.textContent = getPath(cfg, f.path) || '–';
    wrap.appendChild(note);
    return wrap;
  }
  if (f.type === 'weather') {
    wrap.classList.add('wide');
    const box = document.createElement('div');
    box.className = 'wxbox';
    box.innerHTML = `<div class="row"><button type="button" class="mini" data-act="fetch">Fetch forecast</button><button type="button" class="mini" data-act="clear">Clear</button></div><div class="note" id="wxNote"></div>`;
    box.querySelector('[data-act=fetch]').onclick = fetchWeather;
    box.querySelector('[data-act=clear]').onclick = () => { cfg.weather.snapshot = null; applyAutoAtmosphere(); store(); updateWeatherNote(); refreshPassList(); syncAutoInputs(); };
    wrap.appendChild(box);
    setTimeout(updateWeatherNote, 0);
    return wrap;
  }
  if (f.type === 'pass') {
    input = document.createElement('select');
    wrap.classList.add('wide');
  } else if (f.type === 'select') {
    input = document.createElement('select');
    for (const o of (typeof f.options === 'function' ? f.options(cfg) : f.options)) {
      const [v, l] = Array.isArray(o) ? o : [o, o];
      const opt = document.createElement('option'); opt.value = v; opt.textContent = l; input.appendChild(opt);
    }
    input.value = val;
  } else if (f.type === 'bool') {
    input = document.createElement('input'); input.type = 'checkbox'; input.checked = !!val;
  } else if (f.type === 'text') {
    input = document.createElement('input'); input.type = 'text'; input.value = val ?? ''; input.spellcheck = false;
  } else if (f.type === 'norad') {
    // catalogue number: plain numeric text field (no spinner), full row width with its buttons
    input = document.createElement('input'); input.type = 'text';
    input.inputMode = 'numeric'; input.pattern = '[0-9]*'; input.autocomplete = 'off'; input.spellcheck = false;
    input.className = 'norad'; input.value = val ?? '';
    wrap.classList.add('wide');
  } else {
    input = document.createElement('input'); input.type = 'number'; input.step = f.step ?? 'any';
    if (f.min !== undefined) input.min = f.min;
    input.value = val ?? '';
  }
  input.id = id;
  input.addEventListener('change', () => onFieldChange(f, input));
  if (f.type === 'pass') {
    const row = document.createElement('div'); row.className = 'row';
    row.appendChild(input);
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'mini'; btn.textContent = 'Show';
    btn.title = 'Show the geometry of the selected pass';
    btn.onclick = showGeometryOnly;
    row.appendChild(btn);
    wrap.appendChild(row);
    const note = document.createElement('div'); note.className = 'note'; note.id = 'passNote'; wrap.appendChild(note);
  } else if (f.swap) {
    const row = document.createElement('div'); row.className = 'row';
    row.appendChild(input);
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'mini'; btn.title = 'Swap leader and follower';
    btn.textContent = '⇄ Swap';
    btn.onclick = () => { input.value = input.value === 'A' ? 'B' : 'A'; onFieldChange(f, input); };
    row.appendChild(btn);
    wrap.appendChild(row);
    wrap.classList.add('wide');
  } else if (f.type === 'norad' || f.path === 'scenario.startTimeUtc') {
    const row = document.createElement('div'); row.className = 'row';
    row.appendChild(input);
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'mini';
    if (f.type === 'norad') {
      btn.textContent = 'Fetch TLE';
      btn.onclick = () => fetchTle(Number(input.value), f.target, wrap);
      const fileBtn = document.createElement('button');
      fileBtn.type = 'button'; fileBtn.className = 'mini'; fileBtn.textContent = 'File…';
      fileBtn.title = 'Import the TLE from a text file (.txt, .tle, .3le – one or many satellites)';
      fileBtn.onclick = () => importTleFile(f.target, wrap, Number(input.value));
      row.appendChild(btn);
      row.appendChild(fileBtn);
      wrap.appendChild(row);
      const note0 = document.createElement('div'); note0.className = 'note'; note0.textContent = tleNote(f.target); wrap.appendChild(note0);
      return finishField(wrap, f);
    } else {
      btn.textContent = 'Now';
      btn.onclick = () => { input.value = new Date().toISOString().slice(0, 19) + 'Z'; onFieldChange(f, input); if (input._syncPicker) input._syncPicker(); };
    }
    row.appendChild(btn);
    wrap.appendChild(row);
    if (f.path === 'scenario.startTimeUtc') wrap.appendChild(dateTimePicker(f, input));
    const note = document.createElement('div'); note.className = 'note'; wrap.appendChild(note);
    if (f.type === 'norad') note.textContent = tleNote(f.target);
  } else wrap.appendChild(input);
  return wrap;
}

function tleNote(target) {
  try {
    const l1 = target === 'A' ? cfg.orbit.tleA1 : cfg.orbit.tleB1;
    if (!l1) return '';
    const ep = tleEpoch(l1);
    const start = resolveStartTime(cfg);
    return `Epoch ${ep.toISOString().slice(0, 19)}Z · age at search start ${((start - ep) / 864e5).toFixed(2)} d`;
  } catch { return ''; }
}

function onFieldChange(f, input) {
  let v;
  if (f.type === 'bool') v = input.checked;
  else if (f.type === 'select' || f.type === 'text' || f.type === 'pass') v = input.value;
  else {
    if (input.value === '') { input.value = getPath(cfg, f.path); return; }
    v = Number(input.value);
  }
  if (f.type === 'select' && typeof getPath(DEFAULT_CONFIG, f.path) === 'number') v = Number(v);
  setPath(cfg, f.path, v);
  const autoKey = f.path.startsWith('atmosphere.') && AUTO_FIELDS.includes(f.path.slice(11));
  if (autoKey && cfg.atmosphere.autoProfile) {
    cfg.atmosphere.autoProfile = false;
    setStatus('Atmosphere switched to <b>manual</b> because you edited an automatically chosen value. Tick "Choose automatically" to recompute.');
    syncAutoInputs();
  }
  if (AUTO_TRIGGERS.test(f.path) && applyAutoAtmosphere()) syncAutoInputs();
  store();
  if (PASS_INPUTS.test(f.path)) refreshPassList();
  if (f.type === 'pass') { refreshPassList(); showGeometryOnly(); return; }
  if (f.path === 'scenario.linkType') buildForm();
  else if (VIS_PATHS.test(f.path)) refreshVisibility();
  if (f.path.startsWith('orbit.') || f.path.startsWith('scenario.')) document.querySelectorAll('.field .note').forEach((n) => {
    const fld = n.closest('.field');
    const inp = fld && fld.querySelector('input');
    if (inp && inp.id === 'f_orbit_noradIdA') n.textContent = tleNote('A');
    if (inp && inp.id === 'f_orbit_noradIdB') n.textContent = tleNote('B');
  });
  if (last) setStatus('Configuration changed – press <b>Run simulation</b> to update the results.');
}

function refreshVisibility() {
  for (const d of document.querySelectorAll('#configPanel details.sec')) {
    d.hidden = d._show ? !d._show(cfg) : false;
    d.querySelector('summary').textContent = sectionTitle(d._sec);
    for (const fe of d.querySelectorAll('.field')) fe.hidden = fe._show ? !fe._show(cfg) : false;
  }
}

const finishField = (w) => w;

// ---- TLE from a local text file (CelesTrak / Space-Track TLE or 3LE, one or many objects)
function pickTextFile(accept, onText) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = accept; inp.hidden = true;
  document.body.appendChild(inp);
  inp.onchange = async () => {
    const file = inp.files[0];
    inp.remove();
    if (file) onText(await file.text(), file.name);
  };
  inp.click();
}

function importTleFile(target, wrap, wantedId) {
  pickTextFile('.txt,.tle,.3le,.2le,text/plain', (text, fileName) => {
    const note = wrap.querySelector('.note');
    const sets = parseTleFile(text);
    if (!sets.length) { note.className = 'note err'; note.textContent = `No TLE found in ${fileName}. Expected two lines starting with "1 " and "2 " (optionally preceded by a name line).`; return; }
    const use = (t) => {
      const n = applyTle(Number.isFinite(t.catnr) ? t.catnr : wantedId, target, t);
      n.className = t.checksumOk ? 'note' : 'note err';
      n.textContent = `${t.name} imported from ${fileName}${t.checksumOk ? '' : ' – warning: TLE checksum does not match, check the lines'}. ${tleNote(target)}.`;
    };
    const match = sets.find((t) => t.catnr === wantedId);
    if (sets.length === 1) { use(sets[0]); return; }
    if (match) { use(match); return; }
    // several objects and none matches the NORAD ID: let the user choose
    note.className = 'note';
    note.innerHTML = `${sets.length} satellites in ${escapeHtml(fileName)} – choose one: `;
    const sel = document.createElement('select');
    sel.className = 'mini';
    sel.innerHTML = '<option value="">Select…</option>' + sets.map((t, k) => `<option value="${k}">${escapeHtml(t.name)} (${t.catnr}) · epoch ${t.epoch ? t.epoch.slice(0, 16).replace('T', ' ') : '?'}</option>`).join('');
    sel.onchange = () => { if (sel.value !== '') use(sets[+sel.value]); };
    note.appendChild(sel);
  });
}

// TLEs fetched from CelesTrak are cached in the browser. CelesTrak updates its data about every
// 2 hours and answers repeated downloads inside that window with HTTP 403; its usage policy asks
// clients to stop on any non-200 answer. So: reuse a recent download and never retry automatically.
const TLE_CACHE_KEY = 'octpat.tleCache.v1';
const TLE_REFRESH_MS = 2 * 3600e3;
const tleCache = () => { try { return JSON.parse(localStorage.getItem(TLE_CACHE_KEY) || '{}'); } catch { return {}; } };
function tleCachePut(id, tle) {
  const c = tleCache();
  c[id] = { ...tle, fetchedUtc: new Date().toISOString() };
  try { localStorage.setItem(TLE_CACHE_KEY, JSON.stringify(c)); } catch { /* ignore */ }
}

function applyTle(id, target, tle) {
  if (target === 'A') { cfg.orbit.noradIdA = id; cfg.orbit.tleA1 = tle.line1; cfg.orbit.tleA2 = tle.line2; }
  else { cfg.orbit.noradIdB = id; cfg.orbit.tleB1 = tle.line1; cfg.orbit.tleB2 = tle.line2; }
  if (applyAutoAtmosphere()) { /* pass list may change with a new orbit */ }
  store();
  buildForm();
  return document.querySelector(`#f_orbit_noradId${target}`).closest('.field').querySelector('.note');
}

const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 90 ? `${m} min` : `${(m / 60).toFixed(1)} h`; };

async function fetchTle(id, target, wrap) {
  const note = wrap.querySelector('.note');
  if (!(id > 0)) { note.textContent = 'Enter a NORAD catalogue number first.'; note.className = 'note err'; return; }
  const cached = tleCache()[id];
  if (cached && Date.now() - Date.parse(cached.fetchedUtc) < TLE_REFRESH_MS) {
    const n = applyTle(id, target, cached);
    n.className = 'note';
    n.textContent = `${cached.name || 'TLE'} from the download ${ago(cached.fetchedUtc)} ago (CelesTrak updates about every 2 h, so this is still current). ${tleNote(target)}.`;
    return;
  }
  note.className = 'note'; note.textContent = 'Fetching TLE from CelesTrak…';
  try {
    const res = await fetch(`https://celestrak.org/NORAD/elements/gp.php?CATNR=${encodeURIComponent(id)}&FORMAT=TLE`);
    const txt = await res.text().catch(() => '');
    if (!res.ok) {
      const why = txt && txt.length < 200 ? ` – "${txt.trim()}"` : '';
      const err = new Error(`HTTP ${res.status}${why}`);
      err.status = res.status;
      throw err;
    }
    if (/no gp data/i.test(txt)) throw new Error('CelesTrak has no TLE for this NORAD ID');
    const tle = parseTleText(txt);
    tleCachePut(id, tle);
    const n = applyTle(id, target, tle);
    n.textContent = `${tle.name || 'TLE'} loaded. ${tleNote(target)}. Tip: press "Now" at the search start to simulate the next pass.`;
  } catch (e) {
    if (cached) {
      const n = applyTle(id, target, cached);
      n.className = 'note';
      n.textContent = `CelesTrak refused a new download (${e.message}); using the TLE downloaded ${ago(cached.fetchedUtc)} ago. ${tleNote(target)}.`;
      return;
    }
    note.className = 'note err';
    note.textContent = e.status === 403
      ? `CelesTrak refused the download (${e.message}). It allows a new download of the same data only after its next update (about every 2 hours) and blocks repeated requests. Try again later, or paste the two TLE lines below (e.g. from celestrak.org or space-track.org).`
      : `Could not fetch the TLE (${e.message}). Paste the two TLE lines below instead.`;
  }
}

// ------------------------------------------------------------------ status
function setStatus(html) { $('status').innerHTML = html; }
function showErrors(list) {
  const el = $('errors');
  el.hidden = !list.length;
  el.innerHTML = list.map((e) => `<div>${escapeHtml(e)}</div>`).join('');
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ------------------------------------------------------------------ run
function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('../sim/worker.js', import.meta.url), { type: 'module' });
    worker.onerror = (e) => { showErrors([`Worker error: ${e.message || 'failed to start'}`]); setBusy(false); };
  }
  return worker;
}

function runJob(c, label) {
  return new Promise((resolve, reject) => {
    const id = ++jobId;
    const w = getWorker();
    w.onmessage = (ev) => {
      const m = ev.data;
      if (m.id !== id) return;
      if (m.type === 'progress') setStatus(`${label}: run ${m.k} of ${m.n} <progress max="1" value="${m.k / m.n}"></progress>`);
      else if (m.type === 'error') reject(new Error(m.message));
      else if (m.type === 'done') resolve({ cfg: c, geom: m.geom, result: m.result });
    };
    w.postMessage({ id, cfg: c });
  });
}

async function run() {
  if (applyAutoAtmosphere()) { store(); syncAutoInputs(); }
  const errs = validateConfig(cfg);
  showErrors(errs);
  if (errs.length) return;
  const snapshot = deepClone(cfg);
  setBusy(true);
  try {
    last = await runJob(snapshot, `Running ${snapshot.scenario.runs} Monte Carlo runs`);
    lastCompare = null;
    setStatus(`Done: ${snapshot.scenario.runs} runs in ${(last.result.stats.elapsedMs / 1000).toFixed(1)} s. Detailed run #${last.result.trace.run}.`);
  } catch (e) { setStatus('Simulation failed.'); showErrors([e.message]); setBusy(false); return; }
  try { renderAll(); } catch (e) { setStatus('The simulation finished, but the results could not be displayed.'); showErrors([`Display error: ${e.message}`]); }
  setBusy(false);
}

// Run the same configuration twice, once with each terminal as leader.
async function compareLeaders() {
  if (applyAutoAtmosphere()) { store(); syncAutoInputs(); }
  const errs = validateConfig(cfg);
  showErrors(errs);
  if (errs.length) return;
  const base = deepClone(cfg);
  setBusy(true);
  try {
    const out = {};
    for (const id of ['A', 'B']) {
      const c = deepClone(base);
      c.pat.leader = id;
      out[id] = await runJob(c, `Comparing – ${leaderName(c, id)} leads`);
    }
    lastCompare = out;
    last = out[base.pat.leader];
    setStatus(`Done: compared both leader choices with ${base.scenario.runs} runs each (same random seed). Details below are for the configured leader: ${leaderName(base, base.pat.leader)}.`);
  } catch (e) { setStatus('Simulation failed.'); showErrors([e.message]); setBusy(false); return; }
  try { renderAll(); } catch (e) { setStatus('The simulation finished, but the results could not be displayed.'); showErrors([`Display error: ${e.message}`]); }
  setBusy(false);
}

function setBusy(b) { $('btnRun').disabled = b; $('btnCompare').disabled = b; }

function showGeometryOnly() {
  const note = $('geoNote');
  try {
    const errs = validateConfig(cfg);
    if (errs.length) throw new Error(errs.join('; '));
    const geom = geometryToPlain(computeGeometry(deepClone(cfg)));
    last = { cfg: deepClone(cfg), geom, result: null };
    note.className = 'note';
    note.textContent = geom.pass ? `Pass ${geom.pass.rise.slice(0, 19)}Z, max el ${geom.pass.maxEl.toFixed(1)}°` : `Window from ${geom.t0.slice(0, 19)}Z`;
    showErrors([]);
    renderAll();
  } catch (e) {
    note.className = 'note err'; note.textContent = e.message;
  }
}

// ------------------------------------------------------------------ rendering
const tAbs = (g, t) => new Date(Date.parse(g.t0) + t * 1000).toISOString().slice(11, 19) + 'Z';
const tipT = (g) => (t) => `t = ${(+t).toFixed(1)} s · ${tAbs(g, t)}`;
const pct = (x) => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(1)}%`);
const roleOf = (c, id) => (c.pat.leader === id ? 'Leader' : 'Follower');
const termLabel = (c, id) => `${id} · ${roleOf(c, id)}`;

// Re-render without moving what the user is looking at (Safari has no scroll anchoring).
// The card at the top of the viewport and its offset are remembered while scrolling, so the position
// can be restored even when the layout above it reflowed before the redraw (e.g. on rotation).
let viewAnchor = null;
let resizing = false;
function rememberAnchor() {
  if (resizing) return; // keep the position from before the resize
  const cards = [...document.querySelectorAll('#results .card, #results .status')].filter((c) => !c.hidden);
  const el = cards.find((c) => c.getBoundingClientRect().bottom > 0);
  viewAnchor = el && window.scrollY > 0 ? { el, top: el.getBoundingClientRect().top } : null;
}
let anchorRaf = 0;
window.addEventListener('scroll', () => { if (!anchorRaf) anchorRaf = requestAnimationFrame(() => { anchorRaf = 0; rememberAnchor(); }); }, { passive: true });

function renderAllKeepScroll() {
  const a = viewAnchor;
  resizing = false;
  const cards = [...document.querySelectorAll('#results .card')].filter((c) => !c.hidden);
  for (const c of cards) c.style.minHeight = `${c.offsetHeight}px`;
  try { renderAll(); } finally {
    for (const c of cards) c.style.minHeight = '';
    if (a && a.el.isConnected) { const d = a.el.getBoundingClientRect().top - a.top; if (Math.abs(d) > 1) window.scrollBy(0, d); }
    rememberAnchor();
  }
}

function renderAll() {
  if (!last) return;
  const { cfg: c, geom: g, result: r } = last;
  for (const id of ['cardSummary', 'cardGeometry']) $(id).hidden = false;
  for (const id of ['cardTimeline', 'cardAcq', 'cardScan', 'cardRuns']) $(id).hidden = !r;
  renderSummary(c, g, r);
  renderCompare();
  renderGeometry(c, g);
  if (r) { renderTimeline(c, g, r); renderAcq(c, g, r); renderScan(c, g, r); renderRuns(c, r); }
}

function leaderName(c, id) {
  if (c.scenario.linkType === 'S2G') return id === 'A' ? 'Satellite' : 'Ground station';
  return `Sat ${id}`;
}

function renderCompare() {
  const card = $('cardCompare');
  card.hidden = !lastCompare;
  if (!lastCompare) return;
  const { A, B } = lastCompare;
  const c = A.cfg;
  const sA = A.result.stats, sB = B.result.stats;
  const p = (x) => pct(x);
  const sec = (x) => (x === null ? '–' : `${x.toFixed(1)} s`);
  const ci = (v) => `<span class="muted"> (${(v[0] * 100).toFixed(0)}–${(v[1] * 100).toFixed(0)}%)</span>`;
  const rows = [
    ['Link established at all', p(sA.pLink) + ci(sA.pLinkCI), p(sB.pLink) + ci(sB.pLinkCI), sA.pLink, sB.pLink, true],
    [`Acquired within ${c.pat.acqTimeRequirementS} s`, p(sA.pWithinReq) + ci(sA.pWithinReqCI), p(sB.pWithinReq) + ci(sB.pWithinReqCI), sA.pWithinReq, sB.pWithinReq, true],
    ['First attempt succeeds', p(sA.pFirstAttempt) + ci(sA.pFirstAttemptCI), p(sB.pFirstAttempt) + ci(sB.pFirstAttemptCI), sA.pFirstAttempt, sB.pFirstAttempt, true],
    ['Median acquisition time', sec(sA.acqMedian), sec(sB.acqMedian), sA.acqMedian, sB.acqMedian, false],
    ['90th percentile acquisition time', sec(sA.acqP90), sec(sB.acqP90), sA.acqP90, sB.acqP90, false],
    ['Mean link availability', p(sA.meanAvailability), p(sB.meanAvailability), sA.meanAvailability, sB.meanAvailability, true],
    ['Mean reacquisitions', sA.meanReacq?.toFixed(2) ?? '–', sB.meanReacq?.toFixed(2) ?? '–', null, null, true],
    ['Failed attempts', Object.values(sA.failReasons).reduce((a, b) => a + b, 0), Object.values(sB.failReasons).reduce((a, b) => a + b, 0), null, null, true],
  ];
  const better = (a, b, higher) => {
    if (a === null || b === null || a === undefined || b === undefined || Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(a), Math.abs(b))) return ['', ''];
    const aWins = higher ? a > b : a < b;
    return aWins ? [' class="win"', ''] : ['', ' class="win"'];
  };
  $('compareTable').innerHTML = `<thead><tr><th>Metric</th><th></th><th>${leaderName(c, 'A')} leads (A)</th><th>${leaderName(c, 'B')} leads (B)</th></tr></thead><tbody>${rows.map(([m, a, b, va, vb, hi]) => {
    const [ca, cb] = better(va, vb, hi);
    return `<tr><td>${m}</td><td></td><td${ca}>${a}</td><td${cb}>${b}</td></tr>`;
  }).join('')}</tbody>`;
  const cdfPts = (s) => {
    const pts = [[0, 0]];
    for (const [t, q] of s.cdf) { pts.push([t, pts[pts.length - 1][1]]); pts.push([t, q]); }
    return pts;
  };
  const xMax = Math.max(c.pat.acqTimeRequirementS * 1.3, sA.acqMax || 0, sB.acqMax || 0) * 1.05;
  const a = cdfPts(sA), b = cdfPts(sB);
  a.push([xMax, a[a.length - 1][1]]); b.push([xMax, b[b.length - 1][1]]);
  C.lineChart($('compareCdf'), [
    { name: `${leaderName(c, 'A')} leads`, color: C.COLORS.s1, points: a },
    { name: `${leaderName(c, 'B')} leads`, color: C.COLORS.s2, points: b, dash: true },
  ], {
    height: 220, yMin: 0, yMax: 1, xMin: 0, xMax, yFmt: (v) => `${Math.round(v * 100)}%`, xLabel: 'time since t_START [s]',
    vlines: [{ x: c.pat.acqTimeRequirementS, label: `requirement ${c.pat.acqTimeRequirementS} s`, color: C.COLORS.critical }],
    tipX: (t) => `t_START + ${(+t).toFixed(1)} s`,
  });
  const diff = sA.pLink - sB.pLink;
  const ciOverlap = !(sA.pLinkCI[1] < sB.pLinkCI[0] || sB.pLinkCI[1] < sA.pLinkCI[0]);
  $('compareNote').textContent = Math.abs(diff) < 1e-9
    ? 'Both choices reach the link equally often in this test.'
    : `${leaderName(c, diff > 0 ? 'A' : 'B')} as leader establishes the link more often (${(Math.abs(diff) * 100).toFixed(1)} percentage points)${ciOverlap ? ', but the 95% intervals overlap – increase the number of runs to be sure' : ''}.`;
}

function kpi(label, value, ci) {
  return `<div class="kpi"><div class="v">${value}</div><div class="l">${label}</div>${ci ? `<div class="ci">${ci}</div>` : ''}</div>`;
}
const ciTxt = (ci) => `95% CI ${(ci[0] * 100).toFixed(0)}–${(ci[1] * 100).toFixed(0)}%`;

function renderSummary(c, g, r) {
  const k = $('kpis');
  if (r) {
    const s = r.stats;
    k.innerHTML = [
      kpi('Link established at all', pct(s.pLink), ciTxt(s.pLinkCI)),
      kpi(`Acquired within ${c.pat.acqTimeRequirementS} s of t_START`, pct(s.pWithinReq), ciTxt(s.pWithinReqCI)),
      kpi('First attempt succeeds', pct(s.pFirstAttempt), ciTxt(s.pFirstAttemptCI)),
      kpi('Median acquisition time', s.acqMedian === null ? '–' : `${s.acqMedian.toFixed(1)} s`, s.acqP90 === null ? '' : `90th percentile ${s.acqP90.toFixed(1)} s`),
      kpi('Mean link availability', pct(s.meanAvailability), 'of the time both terminals are unconstrained'),
      kpi('Mean reacquisitions', s.meanReacq === null ? '–' : s.meanReacq.toFixed(2), `${s.attemptsTotal} attempts in ${s.runs} runs`),
    ].join('');
    if (s.tStart === null) k.innerHTML += `<div class="kpi"><div class="v neg">No window</div><div class="l">The constraints of A and B never clear at the same time.</div></div>`;
  } else k.innerHTML = '<p class="muted">Geometry only – run the simulation for probabilities.</p>';

  const facts = [];
  const add = (a, b) => facts.push(`<dt>${a}</dt><dd>${b}</dd>`);
  const end = new Date(Date.parse(g.t0) + (g.n - 1) * 1000).toISOString();
  add('Link type', c.scenario.linkType === 'S2G' ? 'Space to ground' : 'Space to space');
  add('Window', g.mode === 'fixed' ? `${g.n - 1} s (fixed geometry)` : `${g.t0.slice(0, 19)}Z → ${end.slice(11, 19)}Z (${g.n - 1} s)`);
  if (g.pass) add('Pass', `${g.pass.count ? `#${g.pass.index + 1} of ${g.pass.count} · ` : ''}max elevation ${g.pass.maxEl.toFixed(1)}° at ${g.pass.tMax.slice(11, 19)}Z${g.pass.warning ? ` <span class="neg">${escapeHtml(g.pass.warning)}</span>` : ''}`);
  let firstOk = -1;
  for (let i = 0; i < g.n; i++) if (!g.violA[i] && !g.violB[i]) { firstOk = i; break; }
  add('t_START (commanded)', firstOk < 0 ? '<span class="neg">never – no common window</span>' : `t = ${firstOk + c.pat.startDelayS} s (${tAbs(g, firstOk + c.pat.startDelayS)})`);
  if (g.mode === 'tle') add('TLE epoch A', `${g.tleEpochA.slice(0, 19)}Z (age ${g.tleAgeDaysA.toFixed(2)} d)`);
  for (const id of ['A', 'B']) {
    const T = c.terminals[id];
    const age = id === 'A' ? g.tleAgeDaysB : g.tleAgeDaysA;
    const e = T.usesTleForPartner ? tleErrorKm(c.ephemeris, age) : T.preciseEphemErrKm;
    add(`${id}'s knowledge of partner`, `${e.toFixed(2)} km 1σ along-track (${T.usesTleForPartner ? 'TLE' : 'precise'})`);
  }
  if (c.scenario.linkType === 'S2G') {
    if (r && r.stats.weather) add('Clouds', `${r.stats.weather.label}, ${r.stats.weather.members} member${r.stats.weather.members === 1 ? '' : 's'} (fetched ${r.stats.weather.fetchedUtc.slice(0, 16).replace('T', ' ')} UTC): mean ${(r.stats.weather.meanBlocked * 100).toFixed(0)}% of the pass blocked`);
    else if (c.weather.enabled) add('Clouds', 'forecast enabled');
    else add('Clouds', c.atmosphere.cloudCoverFraction > 0 ? `manual: ${(c.atmosphere.cloudCoverFraction * 100).toFixed(0)}% blocked, mean ${c.atmosphere.cloudMeanBlockS} s` : 'clear sky (manual setting)');
  }
  const mn = (a) => C.arrMin(a), mx = (a) => C.arrMax(a);
  add('Range', `${mn(g.rangeKm).toFixed(0)} – ${mx(g.rangeKm).toFixed(0)} km`);
  add('LOS angular rate', `max ${fmtUrad(mx(g.rateUradS))}/s (1 ms clock error ≙ ${(mx(g.rateUradS) / 1000).toFixed(1)} µrad)`);
  add('Point-ahead angle', `max ${mx(g.paaUrad).toFixed(1)} µrad`);
  $('facts').innerHTML = facts.join('');

  const rows = linkBudgetTable(c, g);
  $('budget').innerHTML = `<table><thead><tr><th>Direction</th><th>Mode</th><th>P near</th><th>P far</th><th>Threshold</th><th>Margin far</th></tr></thead><tbody>${rows.map((x) =>
    `<tr><td>${x.dir}</td><td>${x.mode}</td><td>${x.pNear.toFixed(1)} dBm</td><td>${x.pFar.toFixed(1)} dBm</td><td>${x.sens} dBm</td><td class="${x.marginFar < 3 ? 'neg' : ''}">${x.marginFar.toFixed(1)} dB</td></tr>`).join('')}</tbody></table>
    <p class="muted small">Near/far = min/max range while both terminals are unconstrained${c.scenario.linkType === 'S2G' ? ', with elevation-dependent atmospheric loss' : ''}.</p>`;
}

function fmtUrad(v) { return v >= 1000 ? `${(v / 1000).toFixed(2)} mrad` : `${v.toFixed(0)} µrad`; }

function violBands(g) {
  const bands = [];
  let s = null;
  for (let i = 0; i < g.n; i++) {
    const bad = g.violA[i] || g.violB[i];
    if (bad && s === null) s = i;
    if (!bad && s !== null) { bands.push({ x0: s, x1: i }); s = null; }
  }
  if (s !== null) bands.push({ x0: s, x1: g.n - 1 });
  return bands;
}

let map = null, mapLayer = null;
function renderGeometry(c, g) {
  const s2g = c.scenario.linkType === 'S2G';
  const tle = g.mode === 'tle';
  // map
  const mapEl = $('map');
  if (!tle) mapEl.innerHTML = '<p class="muted small" style="padding:12px">Fixed geometry – no orbit to draw.</p>';
  else if (!window.L) mapEl.innerHTML = '<p class="muted small" style="padding:12px">Map library could not be loaded (offline?).</p>';
  else {
    if (!map) {
      map = L.map(mapEl, { worldCopyJump: true }).setView([20, 0], 2);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 8, attribution: '© OpenStreetMap contributors' }).addTo(map);
    }
    if (mapLayer) mapLayer.remove();
    mapLayer = L.layerGroup().addTo(map);
    const drawTrack = (pts, color, viol) => {
      let seg = [], segBad = null;
      const flush = () => { if (seg.length > 1) L.polyline(seg, { color: segBad ? C.COLORS.critical : color, weight: segBad ? 2 : 4, opacity: 0.9 }).addTo(mapLayer); };
      pts.forEach((p, i) => {
        const bad = !!viol[i];
        const prev = seg[seg.length - 1];
        if (segBad === null) segBad = bad;
        if (bad !== segBad || (prev && Math.abs(prev[1] - p.lon) > 180)) { if (bad !== segBad && prev) seg.push([p.lat, p.lon]); flush(); seg = []; segBad = bad; }
        seg.push([p.lat, p.lon]);
      });
      flush();
    };
    const vA = g.violA.map((v, i) => v || g.violB[i]);
    drawTrack(g.subA, C.COLORS.s1, vA);
    const bounds = g.subA.map((p) => [p.lat, p.lon]);
    if (s2g) {
      L.circleMarker([c.groundStation.latDeg, c.groundStation.lonDeg], { radius: 7, color: '#000', weight: 2, fillColor: C.COLORS.s2, fillOpacity: 1 })
        .bindTooltip(c.groundStation.name).addTo(mapLayer);
      bounds.push([c.groundStation.latDeg, c.groundStation.lonDeg]);
    } else {
      drawTrack(g.subB, C.COLORS.s2, vA);
      bounds.push(...g.subB.map((p) => [p.lat, p.lon]));
    }
    L.circleMarker([g.subA[0].lat, g.subA[0].lon], { radius: 5, color: C.COLORS.s1, fillOpacity: 1 }).bindTooltip('A at window start').addTo(mapLayer);
    setTimeout(() => { map.invalidateSize(); if (bounds.length && Math.abs(bounds[0][1] - bounds[bounds.length - 1][1]) < 180) map.fitBounds(bounds, { padding: [20, 20], maxZoom: 6 }); }, 50);
  }
  // sky plot
  $('skyWrap').hidden = !(s2g && tle);
  mapEl.parentElement.style.gridColumn = s2g && tle ? '' : '1 / -1';
  if (s2g && tle) {
    const pts = g.azDeg.map((az, i) => [az, g.elevDeg[i], g.violB[i] | g.violA[i]]);
    C.skyPlot($('sky'), [{ name: 'Satellite A', color: C.COLORS.s1, points: pts }], {
      minEl: c.groundStation.minElevationDeg, maxEl: c.groundStation.maxElevationDeg,
      sun: { az: g.sunAz[0], el: g.sunElevDeg[0], excl: c.terminals.B.sunExclusionDeg },
      tipX: (i) => tipT(g)(i), violText,
    });
  }
  // constraint charts
  const box = $('constraintCharts');
  box.innerHTML = '';
  const bands = violBands(g);
  const x = (arr) => Array.from(arr, (v, i) => [i, v]);
  const chart = (title, series, opts) => {
    const d = document.createElement('div');
    d.innerHTML = `<h4>${title}</h4><div></div>`;
    box.appendChild(d);
    C.lineChart(d.lastChild, series, { height: 170, bands, tipX: tipT(g), xLabel: 't [s]', ...opts });
  };
  const A = c.terminals.A, B = c.terminals.B;
  if (s2g) chart('Elevation at the ground station [deg]', [{ name: 'Elevation', color: C.COLORS.s1, points: x(g.elevDeg) }], {
    hlines: [{ y: c.groundStation.minElevationDeg, label: `min ${c.groundStation.minElevationDeg}°`, color: C.COLORS.critical }, { y: c.groundStation.maxElevationDeg, label: `max ${c.groundStation.maxElevationDeg}°`, color: C.COLORS.critical }], yMin: 0, yMax: 90, yTicks: [0, 30, 60, 90],
  });
  else chart('Line-of-sight grazing altitude [km]', [{ name: 'Grazing altitude', color: C.COLORS.s1, points: x(g.grazingKm) }], {
    hlines: [{ y: c.constraints.earthGrazingAltKm, label: 'min', color: C.COLORS.critical }],
  });
  if (tle) {
    chart('Sun separation from line of sight [deg]', [
      { name: `A (${A.name})`, color: C.COLORS.s1, points: x(g.sunSepA) },
      { name: `B (${B.name})${s2g ? ' – Sun above horizon only' : ''}`, color: C.COLORS.s2, points: s2g ? x(g.sunSepB.map((v, i) => (g.sunElevDeg[i] < 0 ? null : v))) : x(g.sunSepB) },
    ], { hlines: [{ y: A.sunExclusionDeg, label: 'A excl.', color: C.COLORS.s1 }, { y: B.sunExclusionDeg, label: 'B excl.', color: C.COLORS.s2 }], yMin: 0 });
    chart('Angle from field-of-regard axis [deg]', [
      { name: `A (${A.mountAxis})`, color: C.COLORS.s1, points: x(g.forA) },
      { name: `B (${s2g ? 'zenith angle' : B.mountAxis})`, color: C.COLORS.s2, points: x(g.forB) },
    ], { hlines: [{ y: A.forHalfAngleDeg, label: 'A limit', color: C.COLORS.s1 }, { y: B.forHalfAngleDeg, label: 'B limit', color: C.COLORS.s2 }], yMin: 0 });
    chart(`Required tracking rate [deg/s]${s2g ? ' (B: az/el gimbal axis rate)' : ''}`, [
      { name: 'A', color: C.COLORS.s1, points: x(g.mechRateA) }, { name: 'B', color: C.COLORS.s2, points: x(g.mechRateB) },
    ], { hlines: [{ y: A.maxTrackRateDegS, label: 'A max', color: C.COLORS.s1 }, { y: B.maxTrackRateDegS, label: 'B max', color: C.COLORS.s2 }], yMin: 0 });
  }
  if (s2g) {
    const aq = Array.from({ length: g.n }, (_, i) => (g.elevDeg[i] > 0 ? atmosphereAt(c.atmosphere, g.elevDeg[i], B, g.paaUrad[i]) : null));
    const pick = (fn) => aq.map((a, i) => [i, a ? fn(a) : null]);
    const lam = c.atmosphere.wavelengthNm;
    chart(`Fried parameter r0 at ${lam} nm [cm]`, [{ name: 'r0', color: C.COLORS.s1, points: pick((a) => a.r0Cm) }], { yMin: 0 });
    chart(`Greenwood fG and tilt (Tyler) fT at ${lam} nm [Hz]`, [
      { name: 'Greenwood fG', color: C.COLORS.s1, points: pick((a) => a.fG) },
      { name: 'Tyler fT (ground rx)', color: C.COLORS.s2, points: pick((a) => a.fT) },
    ], { yMin: 0, hlines: [{ y: aq.find(Boolean)?.fc ?? 0, label: 'tracking loop bandwidth B', color: C.COLORS.s2 }] });
    chart('Uplink beam wander & downlink tilt, 1σ per axis [µrad]', [
      { name: 'Uplink wander (acquisition)', color: C.COLORS.s1, points: pick((a) => a.wanderFull) },
      { name: 'Uplink wander (tracking, pre-compensated)', color: C.COLORS.s1, dash: true, points: pick((a) => a.wanderTracked) },
      { name: 'Downlink tilt residual at B', color: C.COLORS.s2, points: pick((a) => a.aoaResidual) },
    ], { yMin: 0 });
    chart('Point-ahead angle vs isoplanatic angle [µrad]', [
      { name: 'Point-ahead angle', color: C.COLORS.s1, points: x(g.paaUrad) },
      { name: `Isoplanatic angle θ0 at ${lam} nm`, color: C.COLORS.s2, points: pick((a) => a.theta0) },
    ], { yMin: 0 });
    const snap = c.weather.snapshot;
    if (c.weather.enabled && snap && g.mode === 'tle' && snapshotCovers(snap, Date.parse(g.t0), Date.parse(g.t0) + (g.n - 1) * 1000)) {
      const series = snap.members.map((_, m) => weatherSeries(c, g, snap, m));
      const q = (i, p) => { const v = series.map((w) => w.fBlock[i]).sort((a, b) => a - b); return v[Math.round(p * (v.length - 1))]; };
      const pts = (fn) => Array.from({ length: g.n }, (_, i) => [i, fn(i)]);
      chart(`Forecast thick-cloud blockage along the pass (${snap.members.length} members)`, [
        { name: 'Ensemble mean', color: C.COLORS.s1, points: pts((i) => series.reduce((a, w) => a + w.fBlock[i], 0) / series.length) },
        { name: '10th percentile of members', color: C.COLORS.s1, dash: true, points: pts((i) => q(i, 0.1)) },
        { name: '90th percentile', color: C.COLORS.s1, dash: true, points: pts((i) => q(i, 0.9)) },
        { name: 'Cirrus (mean)', color: C.COLORS.s2, points: pts((i) => series.reduce((a, w) => a + w.fHigh[i], 0) / series.length) },
      ], { yMin: 0, yMax: 1, yFmt: (v) => `${Math.round(v * 100)}%` });
      const prof = cloudProfile(snap, Date.parse(g.pass ? g.pass.tMax : g.t0));
      if (prof && prof.length) {
        const d = document.createElement('div');
        d.innerHTML = '<h4>Forecast cloud profile at culmination (cloud cover vs height) [%]</h4><div></div>';
        box.appendChild(d);
        C.lineChart(d.lastChild, [
          { name: 'Ensemble mean', color: C.COLORS.s1, points: prof.map((r) => [r.heightM / 1000, r.mean]) },
          { name: '90th percentile', color: C.COLORS.s1, dash: true, points: prof.map((r) => [r.heightM / 1000, r.p90]) },
        ], {
          height: 170, yMin: 0, yMax: 100, xMin: 0, xLabel: 'height above sea level [km]', yFmt: (v) => `${Math.round(v)}%`,
          vlines: [{ x: c.groundStation.altM / 1000, label: `OGS ${c.groundStation.altM} m`, color: C.COLORS.critical }],
          tipX: (x) => { const r = prof.reduce((b, q) => (Math.abs(q.heightM / 1000 - x) < Math.abs(b.heightM / 1000 - x) ? q : b)); return `${r.level} hPa ≈ ${(r.heightM / 1000).toFixed(1)} km`; },
        });
      }
    }
    chart('Scintillation index σI²', [
      { name: 'Uplink', color: C.COLORS.s1, points: pick((a) => a.sI2Up) },
      { name: 'Downlink', color: C.COLORS.s2, points: pick((a) => a.sI2Down) },
    ], { yMin: 0 });
  }
  chart('Range [km]', [{ name: 'Range', color: C.COLORS.s1, points: x(g.rangeKm) }], {});
  chart('Line-of-sight angular rate [µrad/s]', [{ name: 'LOS rate', color: C.COLORS.s1, points: x(g.rateUradS) }], { yMin: 0 });
}

function segmentsFrom(arr, keyFn = (v) => v) {
  const segs = [];
  let s = 0;
  for (let i = 1; i <= arr.length; i++) {
    if (i === arr.length || keyFn(arr[i]) !== keyFn(arr[s])) { segs.push([s, Math.min(i, arr.length - 1), keyFn(arr[s])]); s = i; }
  }
  return segs;
}

function stateLegend() {
  return ST_ORDER.map((s) => ({ name: ST_NAME[s], color: C.STATE_COLORS[s] }));
}

function renderTimeline(c, g, r) {
  const tr = r.trace;
  const xMax = g.n - 1;
  const constraintColors = { 0: '#eeeeee' };
  const constraintNames = { 0: 'No constraint' };
  const violSegs = (arr) => segmentsFrom(Array.from(arr)).map((s) => {
    constraintColors[s[2]] = s[2] ? C.COLORS.critical : '#eeeeee';
    constraintNames[s[2]] = s[2] ? violText(s[2]) : 'No constraint';
    return s;
  });
  const linkSegs = segmentsFrom(tr.linkUp);
  const rows = [
    { label: `${termLabel(c, 'A')}`, segments: tr.seg.A },
    { label: `${termLabel(c, 'B')}`, segments: tr.seg.B },
    { label: 'Link up', segments: linkSegs, colors: { 0: '#eeeeee', 1: C.COLORS.good }, names: { 0: 'Link down', 1: 'Link up (both in Communication)' } },
    ...(tr.clouds && c.scenario.linkType === 'S2G' && ((c.atmosphere.cloudCoverFraction || 0) > 0 || c.weather.enabled) ? [{
      label: 'Clouds', segments: tr.clouds.map((cl, k) => [cl[0], k + 1 < tr.clouds.length ? tr.clouds[k + 1][0] : xMax, cl[1]]).filter((sg) => sg[0] <= xMax).map((sg) => [sg[0], Math.min(sg[1], xMax), sg[2]]),
      colors: { 0: '#eeeeee', 1: '#7d8796', 2: '#c3cad4' }, names: { 0: 'Clear', 1: 'Blocked by thick cloud', 2: 'Thin cirrus' },
    }] : []),
    { label: 'Constraints A', segments: violSegs(g.violA), colors: constraintColors, names: constraintNames },
    { label: 'Constraints B', segments: violSegs(g.violB), colors: constraintColors, names: constraintNames },
  ];
  C.gantt($('gantt'), rows, {
    xMax, colors: C.STATE_COLORS, names: ST_NAME, xLabel: 't [s] since window start', tipX: tipT(g), legendItems: stateLegend(), labelW: 120,
  });
  const att = tr.attempts.map((a, k) => `#${k + 1} ${a.warm ? 'warm' : 'cold'} start at t=${a.tStart.toFixed(1)} s: ${a.success ? `link after ${a.acqTime.toFixed(1)} s` : `failed (${a.reason})`}`);
  $('timelineNote').innerHTML = `Detailed run #${tr.run}. Attempts by the leader: ${att.length ? att.join(' · ') : 'none'}.
    Each terminal runs the state machine on its own clock (offset A ${(tr.clock.A * 1000).toFixed(2)} ms, B ${(tr.clock.B * 1000).toFixed(2)} ms).`;

  const xs = Array.from({ length: g.n }, (_, i) => i);
  for (const id of ['A', 'B']) {
    $(`occTitle${id}`).textContent = `Terminal ${termLabel(c, id)} – ${c.terminals[id].name}`;
    const layers = [7, 6, 5, 4, 3, 9, 2, 10, 8].map((s) => ({ name: ST_NAME[s], color: C.STATE_COLORS[s], values: r.stats.occupancy[id][s] || [] }));
    C.stackedArea($(`occ${id}`), xs, layers, { height: 170, tipX: tipT(g), xLabel: 't [s]' });
  }
  C.lineChart($('linkProb'), [{ name: 'P(link up)', color: C.COLORS.good, points: r.stats.linkProb.map((v, i) => [i, v]) }], {
    height: 150, yMin: 0, yMax: 1, yFmt: (v) => `${Math.round(v * 100)}%`, tipX: tipT(g), xLabel: 't [s]', bands: violBands(g),
  });
}

function renderAcq(c, g, r) {
  const s = r.stats;
  const pts = [[0, 0]];
  for (const [t, p] of s.cdf) { pts.push([t, pts[pts.length - 1][1]]); pts.push([t, p]); }
  const xMax = Math.max(c.pat.acqTimeRequirementS * 1.3, s.acqMax || 0) * 1.05;
  pts.push([xMax, pts[pts.length - 1][1]]);
  C.lineChart($('cdf'), [{ name: 'P(acquired by t)', color: C.COLORS.s1, points: pts }], {
    height: 220, yMin: 0, yMax: 1, xMin: 0, xMax, yFmt: (v) => `${Math.round(v * 100)}%`, xLabel: 'time since t_START [s]',
    vlines: [{ x: c.pat.acqTimeRequirementS, label: `requirement ${c.pat.acqTimeRequirementS} s`, color: C.COLORS.critical }],
    tipX: (t) => `t_START + ${(+t).toFixed(1)} s`,
  });
  const items = Object.entries(s.failReasons).sort((a, b) => b[1] - a[1]).map(([label, value], k) => ({ label, value, color: [C.COLORS.s1, C.COLORS.s2, C.COLORS.s3, C.COLORS.s5][k % 4] }));
  C.hbars($('fails'), items, { xLabel: 'attempts' });
  $('attemptStats').innerHTML = `<p>Cold-start attempts: ${s.nCold} (success ${pct(s.pAttemptCold)}) · Warm-start attempts: ${s.nWarm} (success ${pct(s.pAttemptWarm)}).</p>
    <p class="muted">An attempt starts when the leader enters Phase 1A (or Phase 2 on a warm start) and ends when it falls back to Prepare, Inhibit or Stop.</p>`;
}

function renderScan(c, g, r) {
  const tr = r.trace;
  const nScan = tr.scan.A.length + tr.scan.B.length;
  const slider = $('scanSlider');
  if (!nScan) {
    for (const id of ['A', 'B']) $(`scan${id}`).innerHTML = '<p class="muted small">No acquisition activity in this run.</p>';
  } else {
    const tmin = Math.min(C.arrMin(tr.scan.A, (p) => p[0]), C.arrMin(tr.scan.B, (p) => p[0])), tmax = Math.max(C.arrMax(tr.scan.A, (p) => p[0]), C.arrMax(tr.scan.B, (p) => p[0]));
    const firstEnd = tr.attempts[0] && tr.attempts[0].end ? Math.min(tr.attempts[0].end, tmax) : tmax;
    slider.min = tmin; slider.max = tmax; slider.step = 0.05;
    if (!slider.dataset.touched || +slider.value > tmax || +slider.value < tmin) slider.value = firstEnd;
    const draw = () => {
      const maxT = +slider.value;
      const att = [...tr.attempts].reverse().find((a) => a.tStart <= maxT + 1e-6);
      const minT = att ? att.tStart - 1 : tmin;
      $('scanT').textContent = `${maxT.toFixed(1)} s (${tAbs(g, maxT)}), from attempt start ${minT.toFixed(1)} s`;
      for (const id of ['A', 'B']) {
        const pts = tr.scan[id];
        const other = id === 'A' ? 'B' : 'A';
        const rings = [];
        for (const h of tr.hits) {
          if (h[1] !== other || h[0] > maxT || h[0] < minT) continue;
          const p = nearest(pts, h[0]);
          if (p && p[4] && Math.abs(p[0] - h[0]) < 0.01) rings.push([p[2], p[3]]);
        }
        $(`scanTitle${id}`).textContent = `Terminal ${termLabel(c, id)} – ${c.terminals[id].name}`;
        C.scanPlot($(`scan${id}`), pts, {
          tuc: c.pat.tucUrad, colors: C.STATE_COLORS, minT, maxT, rings, zoom: $('scanZoom').value,
          legendItems: [3, 4, 5, 6].map((s) => ({ name: ST_NAME[s], color: C.STATE_COLORS[s] })),
        });
      }
    };
    slider.oninput = () => { slider.dataset.touched = '1'; draw(); };
    $('scanZoom').onchange = draw;
    draw();
  }
  // received power
  const A = c.terminals.A, B = c.terminals.B;
  const prx = (id) => tr.prx[id].map(([t, p]) => [t, p]);
  C.lineChart($('prxChart'), [
    { name: `Received at A (${A.name})`, color: C.COLORS.s1, points: prx('A') },
    { name: `Received at B (${B.name})`, color: C.COLORS.s2, points: prx('B') },
  ], {
    height: 220, xLabel: 't [s]', yLabel: 'dBm', tipX: tipT(g), legend: true,
    yMin: Math.min(A.acqSensitivityDbm, B.acqSensitivityDbm) - 20,
    hlines: [{ y: A.trackSensitivityDbm, label: 'A track thr.', color: C.COLORS.s1 }, { y: B.trackSensitivityDbm, label: 'B track thr.', color: C.COLORS.s2 },
      { y: A.acqSensitivityDbm, label: 'A acq thr.', color: C.COLORS.s1 }],
  });
  C.lineChart($('perrChart'), [
    { name: 'A pointing error (slow part)', color: C.COLORS.s1, points: tr.perr.A },
    { name: 'B pointing error (slow part)', color: C.COLORS.s2, points: tr.perr.B },
  ], { height: 220, xLabel: 't [s]', yLabel: 'µrad', tipX: tipT(g), yMin: 0, legend: true });
  const f = (v) => v.map((x) => x.toFixed(2)).join(', ');
  $('draws').textContent = [
    `Clock offset    A ${(tr.clock.A * 1e3).toFixed(3)} ms   B ${(tr.clock.B * 1e3).toFixed(3)} ms`,
    `Ephemeris error A→B [along, cross] km: ${f(tr.ephErrKm.A)}   B→A: ${f(tr.ephErrKm.B)}`,
    `Pointing bias   A [x, y] µrad: ${f(tr.bias.A)}   B: ${f(tr.bias.B)}`,
    `Hits detected   ${tr.hits.length} in total`,
  ].join('\n');
}

function nearest(pts, t) {
  if (!pts.length) return null;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m][0] < t) lo = m; else hi = m; }
  return Math.abs(pts[lo][0] - t) < Math.abs(pts[hi][0] - t) ? pts[lo] : pts[hi];
}

function renderRuns(c, r) {
  const rows = r.perRun.map((p) => `<tr><td>${p.run}</td><td>${p.firstAttemptSuccess ? 'yes' : '<span class="neg">no</span>'}</td><td>${p.acqTime === null ? '–' : p.acqTime.toFixed(2)}</td>
    <td>${p.attempts}</td><td>${p.linkUps}</td><td>${(p.availability * 100).toFixed(1)}%</td><td>${p.hits.A}</td><td>${p.hits.B}</td><td>${p.wxMember ?? '–'}</td><td>${p.cloudTime ? p.cloudTime.toFixed(0) : 0}</td></tr>`);
  $('runTable').innerHTML = `<thead><tr><th>Run</th><th>1st attempt OK</th><th>Acq. time [s]</th><th>Attempts</th><th>Link-ups</th><th>Availability</th><th>Hits at A</th><th>Hits at B</th><th>Weather member</th><th>Cloud-blocked [s]</th></tr></thead><tbody>${rows.join('')}</tbody>`;
}

// ------------------------------------------------------------------ files
function download(name, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const slug = (s) => (s || 'config').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

// Keep the sticky offsets in sync with the (wrapping) top bar height.
function trackTopbar() {
  const bar = document.querySelector('.topbar');
  const set = () => document.documentElement.style.setProperty('--topbar-h', `${bar.offsetHeight}px`);
  set();
  if (window.ResizeObserver) new ResizeObserver(set).observe(bar);
  else window.addEventListener('resize', set);
}

function init() {
  trackTopbar();
  if (applyAutoAtmosphere()) store();
  (async () => {
    await refreshSetups();
    if (activeSetup) {
      // remember across reloads whether the working copy had unsaved changes
      let wasDirty = false;
      try { wasDirty = localStorage.getItem('octpat.activeDirty.v1') === '1'; } catch { /* ignore */ }
      const rec = wasDirty ? await getSetup(activeSetup.id).catch(() => null) : null;
      activeJson = wasDirty && rec ? JSON.stringify(normalizeConfig(rec.cfg)) : JSON.stringify(cfg);
      setupDirty = wasDirty;
      renderSetupMenu();
    }
  })();
  $('btnSave').onclick = () => download(`${slug(cfg.name)}.json`, JSON.stringify(cfg, null, 2));
  $('btnOpen').onclick = () => $('fileInput').click();
  $('fileInput').onchange = async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    try {
      cfg = normalizeConfig(JSON.parse(await file.text()));
      setActive(null); fromExample = null; store(); renderSetupMenu(); buildForm(); showErrors([]);
      setStatus(`Loaded configuration "${escapeHtml(cfg.name)}" from ${escapeHtml(file.name)}.`);
    } catch (e) { showErrors([`Could not read ${file.name}: ${e.message}`]); }
    ev.target.value = '';
  };
  $('btnRun').onclick = run;
  $('savedSel').onchange = (ev) => switchSetup(ev.target.value);
  $('btnSaveSetup').onclick = saveSetup;
  $('btnSaveAs').onclick = saveSetupAs;
  $('btnRenameSetup').onclick = renameSetup;
  $('btnDelSetup').onclick = removeSetup;
  $('btnCompare').onclick = compareLeaders;
  $('btnExport').onclick = () => {
    if (!last || !last.result) return;
    const { stats, perRun } = last.result;
    const s = { ...stats }; delete s.occupancy;
    download(`${slug(last.cfg.name)}-results.json`, JSON.stringify({ config: last.cfg, stats: s, perRun }, null, 2));
  };
  let rt = null;
  // Re-render only when the width changes: on iOS the toolbars collapse while scrolling, which fires
  // height-only resize events – redrawing then made the page jump.
  let lastW = window.innerWidth;
  window.addEventListener('resize', () => {
    if (Math.abs(window.innerWidth - lastW) < 2) return;
    lastW = window.innerWidth;
    resizing = true;
    clearTimeout(rt); rt = setTimeout(() => { resizing = false; renderAllKeepScroll(); }, 200);
  });
  buildForm();
}

init();

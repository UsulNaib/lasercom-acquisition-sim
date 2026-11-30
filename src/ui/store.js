// Named configurations kept in the browser (IndexedDB; falls back to localStorage).
// IndexedDB is used because a configuration with a weather forecast can be several hundred kB,
// and localStorage is limited to about 5 MB in total.

const DB = 'octpat', STORE = 'setups', LS_KEY = 'octpat.setups.v1';

function openDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('no IndexedDB')); return; }
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const st = t.objectStore(STORE);
    let out;
    Promise.resolve(fn(st)).then((r) => { out = r; });
    t.oncomplete = () => { db.close(); resolve(out); };
    t.onerror = () => { db.close(); reject(t.error); };
    t.onabort = () => { db.close(); reject(t.error || new Error('Storage transaction aborted')); };
  });
}

const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// ---- localStorage fallback
const lsAll = () => { try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch { return []; } };
const lsSet = (arr) => localStorage.setItem(LS_KEY, JSON.stringify(arr));

let useLs = false;

export async function listSetups() {
  if (!useLs) {
    try {
      const all = await tx('readonly', (st) => reqP(st.getAll()));
      return (await all).map(({ id, name, savedUtc }) => ({ id, name, savedUtc })).sort((a, b) => a.name.localeCompare(b.name));
    } catch { useLs = true; }
  }
  return lsAll().map(({ id, name, savedUtc }) => ({ id, name, savedUtc })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function getSetup(id) {
  if (!useLs) {
    try { return await (await tx('readonly', (st) => reqP(st.get(id)))); } catch { useLs = true; }
  }
  return lsAll().find((s) => s.id === id) || null;
}

export async function putSetup(setup) {
  const rec = { ...setup, savedUtc: new Date().toISOString() };
  if (!useLs) {
    try { await tx('readwrite', (st) => st.put(rec)); return rec; } catch { useLs = true; }
  }
  const all = lsAll().filter((s) => s.id !== rec.id);
  all.push(rec);
  lsSet(all); // may throw QuotaExceededError – the caller reports it
  return rec;
}

export async function deleteSetup(id) {
  if (!useLs) {
    try { await tx('readwrite', (st) => st.delete(id)); return; } catch { useLs = true; }
  }
  lsSet(lsAll().filter((s) => s.id !== id));
}

export const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

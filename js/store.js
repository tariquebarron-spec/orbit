// store.js — everything persists locally in IndexedDB. No server, no account.
// Your data never leaves the device except as context in a Claude API call.

const DB_NAME = 'orbit';
const DB_VERSION = 1;

// Object stores and their indexes.
const SCHEMA = {
  settings:  { keyPath: 'key' },
  messages:  { keyPath: 'id', autoIncrement: true, indexes: [['at', 'at']] },
  memories:  { keyPath: 'id', autoIncrement: true, indexes: [['at', 'at'], ['kind', 'kind'], ['subject', 'subject']] },
  people:    { keyPath: 'id', autoIncrement: true, indexes: [['name', 'name'], ['tier', 'tier']] },
  touches:   { keyPath: 'id', autoIncrement: true, indexes: [['personId', 'personId'], ['at', 'at']] },
  deals:     { keyPath: 'id', autoIncrement: true, indexes: [['stage', 'stage'], ['personId', 'personId']] },
  tasks:     { keyPath: 'id', autoIncrement: true, indexes: [['done', 'done'], ['due', 'due']] },
  habits:    { keyPath: 'id', autoIncrement: true },
  checkins:  { keyPath: 'id', autoIncrement: true, indexes: [['habitId', 'habitId'], ['day', 'day']] },
  goals:     { keyPath: 'id', autoIncrement: true, indexes: [['status', 'status']] },
  journal:   { keyPath: 'id', autoIncrement: true, indexes: [['day', 'day']] },
  insights:  { keyPath: 'id', autoIncrement: true, indexes: [['at', 'at']] },
};

let _db = null;

export function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      for (const [name, def] of Object.entries(SCHEMA)) {
        if (db.objectStoreNames.contains(name)) continue;
        const os = db.createObjectStore(name, {
          keyPath: def.keyPath,
          autoIncrement: !!def.autoIncrement,
        });
        for (const [idxName, idxKey] of def.indexes || []) {
          os.createIndex(idxName, idxKey, { unique: false });
        }
      }
    };
    req.onsuccess = () => { _db = req.result; resolve(_db); };
    req.onerror = () => reject(req.error);
  });
}

function tx(store, mode = 'readonly') {
  return openDB().then((db) => db.transaction(store, mode).objectStore(store));
}

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// --- generic CRUD -----------------------------------------------------------

export async function put(store, value) {
  const os = await tx(store, 'readwrite');
  const key = await wrap(os.put(value));
  return { ...value, [SCHEMA[store].keyPath]: value[SCHEMA[store].keyPath] ?? key };
}

export async function add(store, value) {
  const os = await tx(store, 'readwrite');
  const key = await wrap(os.add(value));
  return { ...value, id: key };
}

export async function get(store, key) {
  const os = await tx(store);
  return wrap(os.get(key));
}

export async function all(store) {
  const os = await tx(store);
  return wrap(os.getAll());
}

export async function del(store, key) {
  const os = await tx(store, 'readwrite');
  return wrap(os.delete(key));
}

export async function clear(store) {
  const os = await tx(store, 'readwrite');
  return wrap(os.clear());
}

export async function byIndex(store, index, value) {
  const os = await tx(store);
  return wrap(os.index(index).getAll(value));
}

/** Most recent N records from a store with an `at` index, newest first. */
export async function recent(store, n = 20, index = 'at') {
  const os = await tx(store);
  const out = [];
  return new Promise((resolve, reject) => {
    const req = os.index(index).openCursor(null, 'prev');
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur || out.length >= n) return resolve(out);
      out.push(cur.value);
      cur.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

// --- settings ---------------------------------------------------------------

export async function getSetting(key, fallback = null) {
  const row = await get('settings', key);
  return row ? row.value : fallback;
}

export async function setSetting(key, value) {
  return put('settings', { key, value });
}

export async function allSettings() {
  const rows = await all('settings');
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

// --- helpers used across the app -------------------------------------------

export const todayKey = (d = new Date()) => {
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
};

export const daysBetween = (a, b) =>
  Math.floor((new Date(b) - new Date(a)) / 86400000);

export const daysAgo = (ts) =>
  ts ? Math.floor((Date.now() - new Date(ts).getTime()) / 86400000) : null;

/** Everything, as one JSON object — for the Export button in Settings. */
export async function exportAll() {
  const out = { _app: 'orbit', _exportedAt: new Date().toISOString() };
  for (const name of Object.keys(SCHEMA)) out[name] = await all(name);
  return out;
}

/** Restore from an export. Replaces current contents of each named store. */
export async function importAll(data) {
  for (const name of Object.keys(SCHEMA)) {
    if (!Array.isArray(data[name])) continue;
    await clear(name);
    for (const row of data[name]) {
      const os = await tx(name, 'readwrite');
      await wrap(os.put(row));
    }
  }
}

/** Rough storage footprint, for Settings. */
export async function usage() {
  if (!navigator.storage?.estimate) return null;
  const { usage: u, quota } = await navigator.storage.estimate();
  return { used: u, quota };
}

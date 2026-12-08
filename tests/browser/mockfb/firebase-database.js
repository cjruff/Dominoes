// Fake Realtime Database shared by tabs of one browser (localStorage + BroadcastChannel).
// Like the real one: drops empty values, rejects room takeovers, onDisconnect actions run
// when a tab closes or "loses connection", and missed messages arrive after reconnecting.
// Test hooks on window: __mockDrop() / __mockRestore() simulate losing the connection.
const KEY = 'mockdb';
const bc = new BroadcastChannel('mockdb');
const childListeners = [];
const valueListeners = [];
const mirror = new Map();            // path -> value, for value listeners (kept in sync by broadcasts)
let counter = 0;
let connected = true;
let outbox = [];                     // writes made while "offline"
const onDisc = [];                   // paths to remove when this tab disconnects
const load = () => JSON.parse(localStorage.getItem(KEY) || '{}');
const save = (t) => localStorage.setItem(KEY, JSON.stringify(t));
const parts = (p) => p.split('/').filter(Boolean);
function getAt(tree, p) { let n = tree; for (const k of parts(p)) { if (n == null || typeof n !== 'object') return undefined; n = n[k]; } return n; }
function prune(v) {
  if (v === null || v === undefined) return undefined;
  if (Array.isArray(v)) v = Object.fromEntries(v.map((x, i) => [i, x]));
  if (typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) { const y = prune(x); if (y !== undefined) o[k] = y; } return Object.keys(o).length ? o : undefined; }
  return v;
}
function setAt(tree, p, v) { const ks = parts(p); let n = tree; for (const k of ks.slice(0, -1)) { if (typeof n[k] !== 'object' || n[k] === null) n[k] = {}; n = n[k]; } const last = ks[ks.length - 1]; const pv = prune(v); if (pv === undefined) delete n[last]; else n[last] = pv; }
const delay = () => new Promise((r) => setTimeout(r, 30 + Math.random() * 60));
const uid = () => sessionStorage.getItem('mockUid');

// ---- applying writes (locally, then to other tabs) ----
function applyWrite(op) {
  // op: { kind: 'set' | 'remove' | 'push', path, v, parent, key }
  const t = load();
  if (op.kind === 'remove') setAt(t, op.path, null); else setAt(t, op.path, op.v);
  save(t);
  bc.postMessage(op);
  receive(op);
}
function receive(op) {
  if (op.kind === 'remove') { for (const k of [...mirror.keys()]) if (k.startsWith(op.path + '/')) mirror.delete(k); mirror.set(op.path, null); } // remember the removal
  else mirror.set(op.path, op.v);
  if (!connected) return;
  if (op.kind === 'push') deliverChild(op.parent, op.key, op.v);
  for (const l of valueListeners) if (l.path === op.path || l.path.startsWith(op.path + '/') || op.path.startsWith(l.path + '/')) fireValue(l);
}
bc.onmessage = (e) => receive(e.data);
function deliverChild(parent, key, v) {
  for (const l of childListeners) if (l.path === parent && key >= l.start && key > l.last) { l.last = key; l.cb({ key, val: () => v }); }
}
function valueAt(path) {
  if (path === '.info/connected') return connected;
  if (mirror.has(path)) return mirror.get(path);
  for (const k of mirror.keys()) if (path.startsWith(k + '/') && mirror.get(k) === null) return null;
  // not mirrored yet: removed if any ancestor was removed after load; else read storage
  return getAt(load(), path);
}
function fireValue(l) {
  const v = valueAt(l.path);
  const key = JSON.stringify(v ?? null);
  if (key === l.lastKey) return;
  l.lastKey = key;
  l.cb({ exists: () => v !== undefined && v !== null && v !== false || l.path === '.info/connected', val: () => v ?? null });
}
function write(op) { if (!connected) { outbox.push(op); return; } applyWrite(op); }

// ---- the API the game uses ----
export const getDatabase = (app) => ({ app });
export const ref = (db, path) => ({ path, key: parts(path).pop() });
export const child = (r, p) => ref(null, `${r.path}/${p}`);
export const serverTimestamp = () => Date.now();
export async function set(r, v) {
  await delay();
  const ps = parts(r.path);
  if (ps[0] === 'rooms' && ps.length === 2) {
    const cur = getAt(load(), r.path);
    if (cur && cur.owner && cur.owner !== uid()) { const e = new Error('PERMISSION_DENIED'); e.code = 'PERMISSION_DENIED'; throw e; }
  }
  write({ kind: 'set', path: r.path, v: prune(v) });
}
export async function get(r) { await delay(); const v = getAt(load(), r.path); return { exists: () => v !== undefined, val: () => v ?? null }; }
export async function remove(r) { await delay(); write({ kind: 'remove', path: r.path }); }
function newKey() { return Date.now().toString().padStart(15, '0') + (counter++).toString().padStart(6, '0') + Math.random().toString(36).slice(2, 6); }
export function push(r, v) {
  const key = newKey();
  const c = ref(null, `${r.path}/${key}`);
  if (v === undefined) return c;
  const ps = parts(r.path);
  let p;
  if (ps[0] === 'rooms' && !getAt(load(), `rooms/${ps[1]}/owner`)) { const e = new Error('PERMISSION_DENIED'); e.code = 'PERMISSION_DENIED'; p = Promise.reject(e); }
  else {
    const op = { kind: 'push', path: c.path, parent: r.path, key, v: prune(v) };
    // A closing page gets its last message out right away (the real SDK sends it before the socket closes);
    // otherwise write a moment later (writing to storage inside another tab's message locks Chrome up).
    if (document.visibilityState === 'hidden' || (window.event && window.event.type === 'pagehide')) { write(op); p = Promise.resolve(c); }
    else p = new Promise((res) => setTimeout(() => { write(op); res(c); }, 5));
  }
  c.then = p.then.bind(p); c.catch = p.catch.bind(p);
  return c;
}
export const orderByKey = () => ({ type: 'orderByKey' });
export const startAt = (k) => ({ type: 'startAt', k });
export const query = (r, ...cs) => ({ path: r.path, start: (cs.find((c) => c.type === 'startAt') || { k: '' }).k });
export function onChildAdded(q, cb) {
  const l = { path: q.path, start: q.start, cb, last: '' };
  childListeners.push(l);
  const existing = getAt(load(), q.path) || {};
  for (const k of Object.keys(existing).sort()) if (k >= q.start) { l.last = k; cb({ key: k, val: () => existing[k] }); }
  return () => { const i = childListeners.indexOf(l); if (i >= 0) childListeners.splice(i, 1); };
}
export function onValue(r, cb) {
  const l = { path: r.path, cb, lastKey: undefined };
  valueListeners.push(l);
  setTimeout(() => fireValue(l), 10);
  return () => { const i = valueListeners.indexOf(l); if (i >= 0) valueListeners.splice(i, 1); };
}
export function onDisconnect(r) {
  return { remove: async () => { if (!onDisc.includes(r.path)) onDisc.push(r.path); } };
}

// ---- losing and regaining the connection ----
function serverSeesDisconnect() { for (const path of onDisc.splice(0)) applyWrite({ kind: 'remove', path }); }
addEventListener('pagehide', serverSeesDisconnect);
window.__mockDrop = () => {
  if (!connected) return;
  connected = false;
  serverSeesDisconnect();
  for (const l of valueListeners) if (l.path === '.info/connected') fireValue(l);
};
window.__mockRestore = () => {
  if (connected) return;
  connected = true;
  for (const op of outbox.splice(0)) applyWrite(op);
  // catch up on messages that arrived while offline
  const t = load();
  for (const l of childListeners) {
    const kids = getAt(t, l.path) || {};
    for (const k of Object.keys(kids).sort()) if (k >= l.start && k > l.last) { l.last = k; l.cb({ key: k, val: () => kids[k] }); }
  }
  for (const l of valueListeners) { l.lastKey = undefined; fireValue(l); }
};

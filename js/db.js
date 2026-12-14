// 資料庫存取層：正式模式用 Firebase Realtime Database，
// 沒填設定時改用「示範模式」（存在瀏覽器 localStorage，只能同一台電腦不同分頁測試）。
import { firebaseConfig, isFirebaseConfigured } from "./config.js?v=202612140746";

const FIREBASE_VERSION = "13.5.0";

export const isDemo = !isFirebaseConfigured;

export async function initDb() {
  return isDemo ? createLocalDb() : createFirebaseDb();
}

// 產生不容易被猜到的隨機 ID
export function randomId(len = 20) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

// ---------------- Firebase ----------------
async function createFirebaseDb() {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const { initializeApp } = await import(`${base}/firebase-app.js`);
  const fb = await import(`${base}/firebase-database.js`);
  const app = initializeApp(firebaseConfig);
  const database = fb.getDatabase(app);
  const r = (p) => fb.ref(database, p);

  let offset = 0;
  fb.onValue(r(".info/serverTimeOffset"), (s) => { offset = s.val() || 0; });

  return {
    demo: false,
    on(path, cb) {
      return fb.onValue(r(path), (snap) => cb(snap.val()));
    },
    async get(path) {
      return (await fb.get(r(path))).val();
    },
    set: (path, v) => fb.set(r(path), v),
    update: (path, v) => fb.update(r(path), v),
    remove: (path) => fb.remove(r(path)),
    onDisconnectUpdate: (path, v) => fb.onDisconnect(r(path)).update(v),
    cancelOnDisconnect: (path) => fb.onDisconnect(r(path)).cancel(),
    onConnected(cb) {
      return fb.onValue(r(".info/connected"), (s) => cb(!!s.val()));
    },
    now: () => Date.now() + offset,
  };
}

// ---------------- 示範模式（localStorage） ----------------
function createLocalDb() {
  const KEY = "karaoke-demo-db";
  const listeners = new Set();
  const load = () => {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
  };
  const split = (p) => p.split("/").filter(Boolean);
  const read = (tree, path) => split(path).reduce((o, k) => (o == null ? null : o[k] ?? null), tree);
  const write = (tree, path, v) => {
    const parts = split(path);
    let o = tree;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof o[parts[i]] !== "object" || o[parts[i]] === null) o[parts[i]] = {};
      o = o[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (v === null || v === undefined) delete o[last];
    else o[last] = JSON.parse(JSON.stringify(v));
  };
  const emit = () => {
    const tree = load();
    for (const l of listeners) {
      const v = read(tree, l.path);
      const s = JSON.stringify(v);
      if (s !== l.last) { l.last = s; l.cb(v); }
    }
  };
  const commit = (fn) => {
    const tree = load();
    fn(tree);
    localStorage.setItem(KEY, JSON.stringify(tree));
    setTimeout(emit, 0);
  };
  window.addEventListener("storage", (e) => { if (e.key === KEY) emit(); });

  return {
    demo: true,
    on(path, cb) {
      const l = { path, cb, last: undefined };
      listeners.add(l);
      setTimeout(emit, 0);
      return () => listeners.delete(l);
    },
    async get(path) { return read(load(), path); },
    async set(path, v) { commit((t) => write(t, path, v)); },
    async update(path, obj) {
      commit((t) => { for (const [k, v] of Object.entries(obj)) write(t, `${path}/${k}`, v); });
    },
    async remove(path) { commit((t) => write(t, path, null)); },
    async onDisconnectUpdate() {},
    async cancelOnDisconnect() {},
    onConnected(cb) { setTimeout(() => cb(true), 0); return () => {}; },
    now: () => Date.now(),
  };
}

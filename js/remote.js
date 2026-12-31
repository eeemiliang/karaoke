// 手機遙控頁
import { initDb, isDemo, randomId } from "./db.js?v=202612311214";
import { sortQueue, escapeHtml, avatarHtml, formatDuration, parseVideoTitle, MODES } from "./queue.js?v=202612311214";
import { searchSongs, searchYouTube, findVersions, findOriginal, findKaraoke, findLyricsCandidates } from "./search.js?v=202612311214";
import { icons } from "./icons.js?v=202612311214";

const $ = (id) => document.getElementById(id);
const fillIcons = (root = document) =>
  root.querySelectorAll("[data-icon]").forEach((el) => (el.innerHTML = icons[el.dataset.icon]));
fillIcons();

let toastTimer;
function toast(msg) {
  let el = document.querySelector(".toast");
  if (!el) { el = document.createElement("div"); el.className = "toast"; document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}

// ---------- 畫面切換（支援手機的返回鍵） ----------
const VIEWS = ["vLoading", "vInvalid", "vLeft", "vJoin", "vCrop", "vHome", "vSearch", "vSettings"];
let current = "vLoading";
function show(v) {
  closeSheets();
  for (const id of VIEWS) $(id).hidden = id !== v;
  current = v;
  window.scrollTo(0, 0);
}
function go(v) {
  history.pushState({ v }, "");
  show(v);
}
addEventListener("popstate", (e) => {
  if (!$("vSheet").hidden || !$("vItemSheet").hidden) { closeSheets(); return; }
  const v = e.state?.v || (memberId ? "vHome" : "vJoin");
  show(v);
});

// ---------- 連線 ----------
const params = new URLSearchParams(location.search);
const roomId = params.get("room");
const room = `rooms/${roomId}`;
const db = await initDb();
if (isDemo) {
  const b = document.createElement("div");
  b.className = "demo-banner";
  b.textContent = "示範模式（尚未設定 Firebase）";
  document.body.appendChild(b);
}

const memberKey = `karaoke-member-${roomId}`;
let memberId = localStorage.getItem(memberKey);
let me = null;
let queue = [];
let nowPlaying = null;
let page = 0;
const PAGE_SIZE = 10;

async function boot() {
  if (!roomId) return show("vInvalid");
  const meta = await db.get(`${room}/meta`);
  if (!meta || meta.expiresAt < db.now()) return show("vInvalid");
  if (memberId) {
    me = await db.get(`${room}/members/${memberId}`);
    if (me && !me.left) return enterHome();
    memberId = null;
    localStorage.removeItem(memberKey);
  }
  openJoin(false);
}

// ---------- P-0 加入 ----------
let avatarData = null;
let editing = false;

function openJoin(isEdit) {
  editing = isEdit;
  avatarData = isEdit ? me?.avatar || null : null;
  $("nickname").value = isEdit ? me?.name || "" : localStorage.getItem("karaoke-last-name") || "";
  $("joinTitle").textContent = isEdit ? "更改我的資料" : "歡迎來唱歌！";
  $("btnJoin").textContent = isEdit ? "儲存" : "開始點歌";
  renderAvatarPreview();
  updateJoinBtn();
  isEdit ? go("vJoin") : show("vJoin");
}

function renderAvatarPreview() {
  const p = $("avatarPreview");
  p.classList.toggle("has-img", !!avatarData);
  p.innerHTML = avatarData ? `<img src="${avatarData}" alt="">` : icons.camera;
}
function updateJoinBtn() {
  $("btnJoin").disabled = !$("nickname").value.trim();
}
$("nickname").addEventListener("input", updateJoinBtn);
$("avatarPreview").addEventListener("click", () => $("fileAlbum").click());
for (const id of ["fileCamera", "fileAlbum"]) {
  $(id).addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) openCrop(f);
  });
}

$("btnJoin").addEventListener("click", async () => {
  const name = Array.from($("nickname").value.trim()).slice(0, 8).join("");
  if (!name) return;
  $("btnJoin").disabled = true;
  localStorage.setItem("karaoke-last-name", name);
  try {
    if (editing && memberId) {
      await db.update(`${room}/members/${memberId}`, { name, avatar: avatarData || null });
      me = { ...me, name, avatar: avatarData };
      renderMe();
      history.back();
      return;
    }
    memberId = randomId(12);
    me = { name, avatar: avatarData || null, joinedAt: db.now(), online: true, lastSeen: db.now() };
    await db.set(`${room}/members/${memberId}`, me);
    localStorage.setItem(memberKey, memberId);
    enterHome();
  } catch (e) {
    console.error(e);
    toast("加入失敗，請再試一次");
  } finally {
    updateJoinBtn();
  }
});

// ---------- P-0b 頭像裁切 ----------
const crop = { img: null, zoom: 1, x: 0, y: 0, base: 1 };
const CIRCLE = 280;

function openCrop(file) {
  const img = new Image();
  img.onload = () => {
    crop.img = img;
    crop.zoom = 1;
    crop.x = 0;
    crop.y = 0;
    crop.base = CIRCLE / Math.min(img.width, img.height);
    $("zoom").value = 1;
    go("vCrop");
    requestAnimationFrame(drawCrop);
  };
  img.onerror = () => toast("這張照片讀不出來，換一張試試");
  img.src = URL.createObjectURL(file);
}

function clampCrop() {
  const s = crop.base * crop.zoom;
  const maxX = Math.max(0, (crop.img.width * s - CIRCLE) / 2);
  const maxY = Math.max(0, (crop.img.height * s - CIRCLE) / 2);
  crop.x = Math.max(-maxX, Math.min(maxX, crop.x));
  crop.y = Math.max(-maxY, Math.min(maxY, crop.y));
}

function drawCrop() {
  const cv = $("cropCanvas");
  const area = $("cropArea");
  const dpr = devicePixelRatio || 1;
  const w = area.clientWidth;
  const h = area.clientHeight;
  cv.width = w * dpr;
  cv.height = h * dpr;
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!crop.img) return;
  clampCrop();
  const s = crop.base * crop.zoom;
  const iw = crop.img.width * s;
  const ih = crop.img.height * s;
  ctx.drawImage(crop.img, w / 2 - iw / 2 + crop.x, h / 2 - ih / 2 + crop.y, iw, ih);
}

const pointers = new Map();
let pinch = null;
$("cropArea").addEventListener("pointerdown", (e) => {
  $("cropArea").setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: crop.zoom };
  }
});
$("cropArea").addEventListener("pointermove", (e) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  const cur = { x: e.clientX, y: e.clientY };
  pointers.set(e.pointerId, cur);
  if (pointers.size === 2 && pinch) {
    const [a, b] = [...pointers.values()];
    setZoom(pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
  } else if (pointers.size === 1) {
    crop.x += cur.x - prev.x;
    crop.y += cur.y - prev.y;
    drawCrop();
  }
});
const endPointer = (e) => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; };
$("cropArea").addEventListener("pointerup", endPointer);
$("cropArea").addEventListener("pointercancel", endPointer);
$("cropArea").addEventListener("wheel", (e) => { e.preventDefault(); setZoom(crop.zoom * (e.deltaY < 0 ? 1.08 : 0.92)); }, { passive: false });

function setZoom(z) {
  crop.zoom = Math.max(1, Math.min(4, z));
  $("zoom").value = crop.zoom;
  drawCrop();
}
$("zoom").addEventListener("input", (e) => setZoom(+e.target.value));

function finishCrop() {
  const out = document.createElement("canvas");
  out.width = out.height = 128;
  const ctx = out.getContext("2d");
  const s = crop.base * crop.zoom;
  // 圓框中心對應到原圖的座標
  const cx = crop.img.width / 2 - crop.x / s;
  const cy = crop.img.height / 2 - crop.y / s;
  const r = CIRCLE / 2 / s;
  ctx.drawImage(crop.img, cx - r, cy - r, r * 2, r * 2, 0, 0, 128, 128);
  avatarData = out.toDataURL("image/jpeg", 0.82);
  URL.revokeObjectURL(crop.img.src);
  renderAvatarPreview();
  history.back();
}
$("cropDone").addEventListener("click", finishCrop);
$("cropUse").addEventListener("click", finishCrop);
$("cropCancel").addEventListener("click", () => history.back());

// ---------- P-1 首頁 ----------
let homeStarted = false;
function enterHome() {
  history.replaceState({ v: "vHome" }, "");
  show("vHome");
  renderMe();
  watchMe();
  if (homeStarted) return;
  homeStarted = true;

  db.onConnected((ok) => {
    if (!ok || !memberId) return;
    db.update(`${room}/members/${memberId}`, { online: true, lastSeen: db.now(), left: null });
    db.onDisconnectUpdate(`${room}/members/${memberId}`, { online: false, lastSeen: Date.now() });
  });
  db.on(`${room}/meta`, (m) => { if (!m || m.expiresAt < db.now()) show("vInvalid"); });
  db.on(`${room}/queue`, (v) => { queue = sortQueue(v); renderQueue(); });
  db.on(`${room}/nowPlaying`, (v) => { nowPlaying = v; renderQueue(); renderSync(); });
  db.on(`${room}/state`, (s) => { renderToggle(!!s?.paused); renderVocal({ running: !!s?.vocalEngine }); });
  db.on(`${room}/tv`, (t) => { $("tvOffline").hidden = !t || t.online !== false; });
  db.on(`${room}/settings`, (s) => { renderDelay(s?.lyricsDelay || 0); renderVocal({ on: s?.vocalOn !== false, guide: s?.vocalGuide || 0 }); });
}

let meUnsub = null;
function watchMe() {
  if (meUnsub) meUnsub();
  const id = memberId;
  meUnsub = db.on(`${room}/members/${id}`, (m) => {
    if (id !== memberId) return;
    if (m) { me = { ...me, ...m }; renderMe(); return; }
    if (current !== "vLeft") { // 資料被清掉了，請他重新加入
      memberId = null;
      localStorage.removeItem(memberKey);
      openJoin(false);
    }
  });
}

function renderMe() {
  $("meAvatar").innerHTML = avatarHtml(me, 32);
  $("hello").textContent = `嗨，${me?.name || ""}`;
  $("setAvatar").innerHTML = avatarHtml(me, 32);
  $("setName").textContent = me?.name || "";
}

let membersCache = {};
db.on(`${room}/members`, (m) => { membersCache = m || {}; renderQueue(); });

function renderQueue() {
  $("queueCount").textContent = `共 ${queue.length} 首`;
  if (typeof renderTabs === "function" && $("homeTabs") && !$("homeTabs").hidden) renderTabs();
  const pages = Math.max(1, Math.ceil(queue.length / PAGE_SIZE));
  page = Math.min(page, pages - 1);
  const slice = queue.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
  $("queueList").innerHTML = slice.length
    ? slice.map((q, i) => {
        const m = membersCache[q.requester] || { name: q.requesterName };
        const mode = MODES[q.mode] ? q.mode : "normal";
        return `<button class="q-item" data-id="${escapeHtml(q.id)}">
          <span class="q-num">${page * PAGE_SIZE + i + 1}</span>
          ${avatarHtml(m, 32)}
          <span class="q-text"><b>${escapeHtml(q.title)}</b><small>${escapeHtml(q.artist || q.channel || "")} · ${escapeHtml(m.name || "")}</small></span>
          <span class="tag ${mode}">${MODES[mode].label}</span>
        </button>`;
      }).join("")
    : `<div class="empty">${nowPlaying ? "沒有下一首了，快去點歌吧！" : "還沒有人點歌，搜尋一首開始吧！"}</div>`;
  $("pager").hidden = pages <= 1;
  $("pgInfo").textContent = `${page + 1} / ${pages}`;
  $("pgPrev").disabled = page === 0;
  $("pgNext").disabled = page >= pages - 1;
}
$("pgPrev").addEventListener("click", () => { page--; renderQueue(); });
$("pgNext").addEventListener("click", () => { page++; renderQueue(); });

function renderToggle(paused) {
  $("toggleIcon").innerHTML = paused ? icons.play : icons.pause;
  $("toggleLabel").textContent = paused ? "播放" : "暫停";
}

function sendControl(type) {
  if (!nowPlaying) return toast("目前沒有在播放的歌");
  db.set(`${room}/control`, { type, id: randomId(8), by: memberId, at: db.now() });
  if (navigator.vibrate) navigator.vibrate(15);
}
$("btnToggle").addEventListener("click", () => sendControl("toggle"));

// 字幕對不上時的微調（有找到同步歌詞的歌才出現）
let homeTab = "queue";
let autoTabSong = null; // 每首歌第一次出現歌詞時，自動切到「歌詞對齊」
function renderTabs() {
  const hasLyrics = !!(nowPlaying && nowPlaying.hasLyrics);
  if (!hasLyrics) homeTab = "queue";
  else if (autoTabSong !== nowPlaying.queueId) { autoTabSong = nowPlaying.queueId; homeTab = "lyrics"; }
  $("homeTabs").hidden = !hasLyrics;
  for (const b of $("homeTabs").children) {
    b.classList.toggle("on", b.dataset.tab === homeTab);
    if (b.dataset.tab === "queue") b.textContent = `待唱清單（${queue.length}）`;
  }
  $("tabQueue").hidden = homeTab !== "queue";
  $("syncCard").hidden = homeTab !== "lyrics";
  if (homeTab === "lyrics") renderLyricList(false);
}
$("homeTabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-tab]");
  if (!b) return;
  homeTab = b.dataset.tab;
  renderTabs();
});

function renderSync() {
  renderTabs();
  const show = !!(nowPlaying && nowPlaying.hasLyrics);
  if (!show) return;
  const o = nowPlaying.lyricsOffset || 0;
  $("syncVal").textContent = o ? `目前調整 ${o > 0 ? "+" : ""}${o.toFixed(1)} 秒（會記住，下次同一首自動套用）` : "還沒調整";
}
let lyricsData = null;
let curLine = -1;
db.on(`${room}/lyrics`, (v) => { lyricsData = v; renderLyricList(true); });
db.on(`${room}/state/line`, (v) => { curLine = v ?? -1; renderLyricList(false); });

function renderLyricList(rebuild) {
  const box = $("lyricList");
  const lines = lyricsData?.lines || [];
  if (rebuild) {
    box.innerHTML = lines.map((l) => `<button data-line="${l.i}">${escapeHtml(l.text)}</button>`).join("");
  }
  // 目前這句＝清單中最後一個「已開始」的句子
  const curIdx = lines.filter((l) => l.i <= curLine).pop()?.i;
  let curEl = null;
  for (const el of box.children) {
    const i = +el.dataset.line;
    el.classList.toggle("cur", i === curIdx);
    el.classList.toggle("done", curIdx != null && i < curIdx);
    if (i === curIdx) curEl = el;
  }
  // 目前這句捲到清單第二行的位置
  if (curEl && !userScrolling) box.scrollTop = curEl.offsetTop - box.offsetTop - curEl.offsetHeight;
}
let userScrolling = false;
let scrollTimer;
$("lyricList").addEventListener("touchstart", () => { userScrolling = true; clearTimeout(scrollTimer); }, { passive: true });
$("lyricList").addEventListener("touchend", () => { scrollTimer = setTimeout(() => { userScrolling = false; }, 3000); }, { passive: true });
$("lyricList").addEventListener("click", (e) => {
  const b = e.target.closest("[data-line]");
  if (!b || !nowPlaying) return;
  db.set(`${room}/control`, { type: "lyricsJump", line: +b.dataset.line, id: randomId(8), by: memberId, at: db.now() });
  curLine = +b.dataset.line;
  renderLyricList(false);
  if (navigator.vibrate) navigator.vibrate(15);
});
for (const b of document.querySelectorAll("[data-shift]")) {
  b.addEventListener("click", () => {
    if (!nowPlaying) return;
    db.set(`${room}/control`, { type: "lyricsShift", delta: +b.dataset.shift, id: randomId(8), by: memberId, at: db.now() });
  });
}
$("btnSkip").addEventListener("click", () => sendControl("skip"));
$("btnRestart").addEventListener("click", () => sendControl("restart"));
$("btnSearch").addEventListener("click", () => { go("vSearch"); setTimeout(() => $("searchInput").focus(), 50); });
$("btnSettings").addEventListener("click", () => go("vSettings"));

// 點清單裡的歌 → 插播／置頂／刪除
let itemTarget = null;
$("queueList").addEventListener("click", (e) => {
  const b = e.target.closest(".q-item");
  if (!b) return;
  itemTarget = queue.find((q) => q.id === b.dataset.id);
  if (!itemTarget) return;
  $("itemTitle").textContent = itemTarget.title;
  $("itemSub").textContent = itemTarget.artist || itemTarget.channel || "";
  openSheet("vItemSheet");
});
$("vItemSheet").addEventListener("click", async (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act || !itemTarget) return;
  const path = `${room}/queue/${itemTarget.id}`;
  if (act === "delete") { await db.remove(path); toast("已從清單刪除"); }
  else { await db.update(path, { mode: act, modeAt: db.now() }); toast(act === "top" ? "已置頂" : "已插播"); }
  closeSheets();
});

// ---------- P-2 搜尋 ----------
let searchMode = "lyrics";
let searchSeq = 0;
$("searchBack").addEventListener("click", () => history.back());
$("searchClear").addEventListener("click", () => { $("searchInput").value = ""; $("searchInput").focus(); });
$("seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-mode]");
  if (!b) return;
  searchMode = b.dataset.mode;
  for (const x of $("seg").children) x.classList.toggle("on", x === b);
  $("searchTip").hidden = searchMode !== "lyrics";
  $("searchInput").placeholder = searchMode === "lyrics" ? "歌名、歌手或兩者" : "輸入關鍵字搜尋 YouTube";
  if ($("searchInput").value.trim()) runSearch();
});
$("searchForm").addEventListener("submit", (e) => { e.preventDefault(); $("searchInput").blur(); runSearch(); });

let results = [];
async function runSearch() {
  const q = $("searchInput").value.trim();
  if (!q) return;
  const seq = ++searchSeq;
  $("results").innerHTML = `<div class="empty">搜尋中…</div>`;
  try {
    const list = searchMode === "lyrics" ? await searchSongs(q) : await searchYouTube(q, db, 15);
    if (seq !== searchSeq) return;
    results = list;
    renderResults();
  } catch (e) {
    if (seq !== searchSeq) return;
    $("results").innerHTML = `<div class="empty">${escapeHtml(e.message || "搜尋失敗")}</div>`;
  }
}

function renderResults() {
  if (!results.length) {
    $("results").innerHTML = `<div class="empty">找不到結果${searchMode === "lyrics" ? "，試試「YouTube 直接搜尋」" : ""}</div>`;
    return;
  }
  $("results").innerHTML = results.map((r, i) => searchMode === "lyrics"
    ? `<button class="r-item" data-i="${i}">
        <span class="q-text"><b>${escapeHtml(r.title)}</b><small>${escapeHtml(r.artist)}${r.album ? " · " + escapeHtml(r.album) : ""}</small></span>
        <span class="dur">${r.hasSynced ? "" : '<span class="tag normal">無字幕</span> '}${formatDuration(r.duration)}</span></button>`
    : `<button class="r-item" data-i="${i}">
        <img class="thumb" src="${escapeHtml(r.thumb)}" alt="" loading="lazy">
        <span class="q-text"><b>${escapeHtml(r.videoTitle)}</b><small>${escapeHtml(r.channel)}</small></span></button>`
  ).join("");
}

$("results").addEventListener("click", (e) => {
  const b = e.target.closest(".r-item");
  if (!b) return;
  const r = results[+b.dataset.i];
  if (searchMode === "lyrics") openVersionSheet(r);
  else {
    const parsed = parseVideoTitle(r.videoTitle, r.channel);
    openVersionSheet({ title: parsed.title, artist: parsed.artist, duration: 0 }, { karaoke: r.isKaraoke ? r : null, original: r.isKaraoke ? null : r, direct: true });
  }
});

// ---------- P-3 選擇版本＋點歌方式 ----------
let sheetSong = null;
let versions = { karaoke: null, original: null };
let chosen = null;

async function openVersionSheet(song, preset) {
  sheetSong = song;
  $("sheetTitle").textContent = song.title;
  $("sheetSub").textContent = [song.artist, formatDuration(song.duration)].filter(Boolean).join(" · ");
  openSheet("vSheet");
  $("lyricPick").hidden = true;
  lyricChoice = null;
  if (preset) {
    versions = preset;
    chosen = preset.karaoke ? "karaoke" : "original";
    $("versionLabel").textContent = "影片";
    renderVersions();
    pickLyrics(song, (preset.karaoke || preset.original)?.duration || 0);
    return;
  }
  $("versionLabel").textContent = "選擇版本";
  versions = { karaoke: null, original: null, loading: true };
  chosen = null;
  renderVersions();
  try {
    const v = await findVersions(song, db);
    if (sheetSong !== song) return;
    // 找不到原唱時，自動改找伴唱版
    if (!v.original && !v.karaoke) v.karaoke = await findKaraoke(song, db).catch(() => null);
    if (sheetSong !== song) return;
    versions = v;
    chosen = v.original ? "original" : v.karaoke ? "karaoke" : null;
  } catch (e) {
    if (sheetSong !== song) return;
    versions = { karaoke: null, original: null, error: e.message };
  }
  renderVersions();
}

function verHtml(kind, v) {
  const on = chosen === kind ? " on" : "";
  const thumb = v?.thumb ? `<img class="thumb" src="${escapeHtml(v.thumb)}" alt="">` : `<span class="thumb">${icons.yt}</span>`;
  const meta = (label) => v ? escapeHtml(`${v.videoTitle} · ${v.channel}`) : versions.searching === kind ? "搜尋中…" : `點一下搜尋${label}`;
  if (kind === "karaoke") {
    return `<button class="ver${on}" data-kind="karaoke">${thumb}
      <span class="v-text"><span class="v-name">伴唱版</span>
      <span class="v-meta">${meta("伴唱版")}</span>
      <span class="v-note blue">消音伴唱，電視上疊加同步歌詞</span></span>
      <span class="radio">${on ? icons.check : ""}</span></button>`;
  }
  return `<button class="ver${on}" data-kind="original">${thumb}
    <span class="v-text"><span class="v-name">原唱 MV <span class="tag rec">推薦</span></span>
    <span class="v-meta">${meta("原唱 MV")}</span>
    <span class="v-note yellow">會在電視上疊加同步歌詞</span></span>
    <span class="radio">${on ? icons.check : ""}</span></button>`;
}

// YouTube 直接搜尋：用歌名＋歌手去歌詞庫找，讓點歌的人確認是不是這首
let lyricCands = [];
let lyricChoice = null; // null＝不用字幕，否則是候選的 index
async function pickLyrics(song, videoDuration) {
  $("lyricPick").hidden = false;
  $("lyricCands").innerHTML = `<div class="empty" style="padding:12px 0">正在找歌詞…</div>`;
  lyricCands = [];
  try { lyricCands = await findLyricsCandidates(song, videoDuration); } catch { /* 找不到就算了 */ }
  if (sheetSong !== song) return;
  lyricChoice = lyricCands.length ? 0 : null;
  renderLyricCands();
}
function renderLyricCands() {
  const items = lyricCands.map((c, i) => `<button class="${lyricChoice === i ? "on" : ""}" data-i="${i}">
      <span class="q-text"><b>${escapeHtml(c.title)}</b><small>${escapeHtml(c.artist)} · ${formatDuration(c.duration)}</small></span>
      <span class="radio">${lyricChoice === i ? icons.check : ""}</span></button>`);
  items.push(`<button class="${lyricChoice === null ? "on" : ""}" data-i="none">
      <span class="q-text"><b>${lyricCands.length ? "都不是，不要字幕" : "歌詞庫找不到這首，不會有字幕"}</b></span>
      <span class="radio">${lyricChoice === null ? icons.check : ""}</span></button>`);
  $("lyricCands").innerHTML = items.join("");
}
$("lyricCands").addEventListener("click", (e) => {
  const b = e.target.closest("[data-i]");
  if (!b) return;
  lyricChoice = b.dataset.i === "none" ? null : +b.dataset.i;
  renderLyricCands();
});

function renderVersions() {
  const box = $("versions");
  if (versions.loading) { box.innerHTML = `<div class="empty">正在找 YouTube 影片…</div>`; }
  else if (versions.error) { box.innerHTML = `<div class="empty">${escapeHtml(versions.error)}</div>`; }
  else if (versions.direct) { box.innerHTML = verHtml(versions.karaoke ? "karaoke" : "original", versions.karaoke || versions.original); }
  else { box.innerHTML = verHtml("original", versions.original) + verHtml("karaoke", versions.karaoke); }
  for (const b of $("vSheet").querySelectorAll("[data-mode]")) b.disabled = !chosen;
}

$("versions").addEventListener("click", async (e) => {
  const b = e.target.closest(".ver");
  if (!b || b.disabled || versions.direct) return;
  const kind = b.dataset.kind;
  if (!versions[kind]) {
    if (versions.searching) return;
    versions.searching = kind;
    renderVersions();
    const song = sheetSong;
    try {
      const v = await (kind === "original" ? findOriginal : findKaraoke)(song, db);
      if (sheetSong !== song) return;
      versions[kind] = v;
      if (!v) toast(kind === "original" ? "找不到原唱 MV" : "找不到伴唱版");
    } catch (err) { toast(err.message); }
    versions.searching = null;
    if (!versions[kind]) return renderVersions();
  }
  chosen = kind;
  renderVersions();
});

$("vSheet").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-mode]");
  if (!b || !chosen) return;
  const v = versions[chosen];
  if (!v) return;
  const mode = b.dataset.mode;
  const id = randomId(12);
  const now = db.now();
  b.disabled = true;
  try {
    await db.set(`${room}/queue/${id}`, {
      ...songFields(v),
      videoId: v.videoId,
      videoTitle: v.videoTitle,
      videoDuration: v.duration || 0,
      channel: v.channel,
      isKaraoke: chosen === "karaoke",
      requester: memberId,
      requesterName: me?.name || "",
      mode,
      addedAt: now,
      modeAt: now,
    });
    toast(`已${MODES[mode].label}「${sheetSong.title}」`);
    closeSheets();
  } catch (err) {
    console.error(err);
    toast("點歌失敗，請再試一次");
  } finally {
    b.disabled = false;
  }
});

// 點歌要存的歌名／歌手／歌詞：直接搜尋時用確認過的歌詞版本
function songFields(v) {
  if (versions.direct) {
    const c = lyricChoice === null ? null : lyricCands[lyricChoice];
    return {
      title: c?.title || sheetSong.title || v.videoTitle,
      artist: c?.artist || sheetSong.artist || "",
      duration: c?.duration || 0,
      lrclibId: c?.lrclibId || null,
      noLyrics: !c,
    };
  }
  return { title: sheetSong.title || v.videoTitle, artist: sheetSong.artist || "", duration: sheetSong.duration || 0, lrclibId: sheetSong.lrclibId || null };
}

// ---------- 底部面板 ----------
function openSheet(id) {
  $("sheetBackdrop").hidden = false;
  $(id).hidden = false;
  history.pushState({ v: current, sheet: true }, "");
}
function closeSheets() {
  const wasOpen = !$("vSheet").hidden || !$("vItemSheet").hidden;
  $("sheetBackdrop").hidden = true;
  $("vSheet").hidden = true;
  $("vItemSheet").hidden = true;
  sheetSong = null;
  if (wasOpen && history.state?.sheet) history.back();
}
$("sheetBackdrop").addEventListener("click", closeSheets);

// ---------- P-4 設定 ----------
let delay = 0;
function renderDelay(d) {
  delay = Math.round(d * 10) / 10;
  $("delayVal").textContent = `${delay > 0 ? "+" : ""}${delay.toFixed(1)} 秒`;
}
const setDelay = (d) => db.update(`${room}/settings`, { lyricsDelay: Math.round(Math.max(-5, Math.min(5, d)) * 10) / 10 });
$("delayMinus").addEventListener("click", () => setDelay(delay - 0.1));
$("delayPlus").addEventListener("click", () => setDelay(delay + 0.1));
$("delayReset").addEventListener("click", () => setDelay(0));
// 去人聲（實驗）
const vocal = { running: false, on: true, guide: 0 };
function renderVocal(v) {
  Object.assign(vocal, v);
  $("vocalState").textContent = !vocal.running ? "電視還沒啟動" : vocal.on ? "去人聲：開" : "去人聲：關";
  $("vocalToggle").textContent = vocal.on ? "關閉" : "開啟";
  $("vocalHint").hidden = vocal.running;
  if (document.activeElement !== $("guideRange")) $("guideRange").value = Math.round(vocal.guide * 100);
  $("guideVal").textContent = `${Math.round(vocal.guide * 100)}%`;
  // 遙控上的人聲開關
  const b = $("btnVocal");
  b.classList.toggle("off", !vocal.running);
  b.classList.toggle("on", vocal.running && vocal.on);
  $("vocalIcon").innerHTML = vocal.running && vocal.on ? icons.micOff : icons.mic;
  $("vocalLabel").textContent = vocal.running && vocal.on ? "伴奏" : "原聲";
}
$("btnVocal").addEventListener("click", () => {
  if (!vocal.running) { toast("請先在電腦的電視畫面按「去人聲」並分享音訊"); return; }
  db.update(`${room}/settings`, { vocalOn: !vocal.on });
});
$("vocalToggle").addEventListener("click", () => db.update(`${room}/settings`, { vocalOn: !vocal.on }));
$("guideRange").addEventListener("input", (e) => { $("guideVal").textContent = `${e.target.value}%`; });
$("guideRange").addEventListener("change", (e) => db.update(`${room}/settings`, { vocalGuide: Number(e.target.value) / 100 }));
$("settingsBack").addEventListener("click", () => history.back());
$("btnEditProfile").addEventListener("click", () => openJoin(true));
$("btnLeave").addEventListener("click", async () => {
  if (!confirm("確定要離開點歌嗎？你點的歌還是會唱完。")) return;
  const id = memberId;
  memberId = null;
  localStorage.removeItem(memberKey);
  await db.cancelOnDisconnect(`${room}/members/${id}`);
  await db.update(`${room}/members/${id}`, { left: true, online: false, lastSeen: db.now() });
  history.replaceState({ v: "vLeft" }, "");
  show("vLeft");
});
$("btnRejoin").addEventListener("click", () => openJoin(false));

boot();

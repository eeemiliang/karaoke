// 電視／播放頁
import { initDb, isDemo, randomId } from "./db.js";
import { ROOM_TTL_HOURS } from "./config.js";
import { sortQueue, escapeHtml, avatarHtml } from "./queue.js";
import { fetchLyrics, parseLrc } from "./search.js";
import { icons } from "./icons.js";
import qrcode from "./vendor/qrcode.mjs";

const $ = (id) => document.getElementById(id);
document.querySelectorAll("[data-icon]").forEach((el) => (el.innerHTML = icons[el.dataset.icon]));

// ---------- 畫面縮放 ----------
function fit() {
  const s = Math.min(innerWidth / 1920, innerHeight / 1080);
  document.documentElement.style.setProperty("--scale", s);
}
addEventListener("resize", fit);
fit();

let toastTimer;
function toast(msg) {
  let el = document.querySelector(".toast");
  if (!el) { el = document.createElement("div"); el.className = "toast"; document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 4000);
}

// ---------- 狀態 ----------
const db = await initDb();
if (isDemo) {
  const b = document.createElement("div");
  b.className = "demo-banner";
  b.textContent = "示範模式：尚未設定 Firebase，只能在這台電腦另開分頁測試手機頁";
  document.body.appendChild(b);
}

let roomId = null;
let room = `rooms/none`;
let queue = [];
let members = {};
let nowPlaying = null;
let settings = { lyricsDelay: 0 };
let lastControlId = null;
let unsubs = [];
let activated = false;
let advancing = null;
let npLoaded = false; // 已讀到目前播放中的歌（避免重新整理時蓋掉）

// ---------- 包廂 ----------
async function createRoom() {
  // 清掉這台電腦以前開過的包廂（舊 QR Code 失效）
  const old = JSON.parse(localStorage.getItem("karaoke-tv-rooms") || "[]");
  for (const id of old) db.remove(`rooms/${id}`).catch(() => {});
  const id = randomId();
  const now = db.now();
  await db.set(`rooms/${id}`, {
    meta: { createdAt: now, expiresAt: now + ROOM_TTL_HOURS * 3600e3 },
    tv: { online: true, lastSeen: now },
    settings: { lyricsDelay: 0 },
  });
  localStorage.setItem("karaoke-tv-rooms", JSON.stringify([id]));
  sessionStorage.setItem("karaoke-tv-room", id);
  return id;
}

async function openRoom() {
  // 同一個分頁重新整理時沿用原本的包廂（不會斷掉大家的連線）；關掉分頁再開才會換新的
  let id = sessionStorage.getItem("karaoke-tv-room");
  const meta = id ? await db.get(`rooms/${id}/meta`) : null;
  if (!meta || meta.expiresAt < db.now()) id = await createRoom();
  attachRoom(id);
}

function attachRoom(id) {
  unsubs.forEach((u) => u && u());
  unsubs = [];
  roomId = id;
  room = `rooms/${id}`;
  npLoaded = false;
  nowPlaying = null;
  lastControlId = null;
  renderQr();

  unsubs.push(db.onConnected((ok) => {
    if (!ok) return;
    db.update(`${room}/tv`, { online: true, lastSeen: db.now() });
    db.onDisconnectUpdate(`${room}/tv`, { online: false, lastSeen: Date.now() });
  }));
  unsubs.push(db.on(`${room}/queue`, (v) => { queue = sortQueue(v); maybeAdvance(); }));
  unsubs.push(db.on(`${room}/members`, (v) => { members = v || {}; renderRequester(); }));
  unsubs.push(db.on(`${room}/settings`, (v) => { settings = { lyricsDelay: 0, ...(v || {}) }; }));
  unsubs.push(db.on(`${room}/nowPlaying`, (v) => onNowPlaying(v)));
  unsubs.push(db.on(`${room}/control`, (v) => onControl(v)));
}

function remoteUrl() {
  const base = location.href.split(/[?#]/)[0].replace(/index\.html$/, "");
  return `${base}remote.html?room=${roomId}`;
}

function renderQr() {
  const qr = qrcode(0, "M");
  qr.addData(remoteUrl());
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  $("qrBig").innerHTML = svg;
  $("qrSmall").innerHTML = svg;
}

// 包廂過期：在沒有歌的時候自動換一個新的 QR Code
setInterval(async () => {
  const meta = await db.get(`${room}/meta`);
  if ((!meta || meta.expiresAt < db.now()) && !nowPlaying && !queue.length) {
    attachRoom(await createRoom());
  }
}, 60e3);

// ---------- 播放流程 ----------
async function maybeAdvance() {
  // advancing：已經送出「換下一首」但還沒收到回應時，不要再送一次
  if (!npLoaded || nowPlaying || advancing || !queue.length || !roomId) return;
  const { id, ...song } = queue[0];
  advancing = id;
  const timer = setTimeout(() => { if (advancing === id) { advancing = null; maybeAdvance(); } }, 5000);
  try {
    await db.update(room, {
      nowPlaying: { ...song, queueId: id, startedAt: db.now() },
      [`queue/${id}`]: null,
    });
  } catch (e) {
    console.error(e);
    clearTimeout(timer);
    advancing = null;
  }
}

async function finishSong(expectedId) {
  const finished = nowPlaying;
  if (!finished || (expectedId && finished.queueId !== expectedId)) return;
  stopLyrics();
  await db.remove(`${room}/nowPlaying`);
  cleanupMembers();
}

// 已經離開的人，等他點的歌都唱完，就刪掉名字和頭像
function cleanupMembers() {
  const now = db.now();
  for (const [mid, m] of Object.entries(members)) {
    const gone = m.left || (!m.online && now - (m.lastSeen || 0) > 30 * 60e3);
    if (!gone) continue;
    const hasSongs = queue.some((q) => q.requester === mid) || nowPlaying?.requester === mid;
    if (!hasSongs) db.remove(`${room}/members/${mid}`);
  }
}

function onNowPlaying(v) {
  const prevId = nowPlaying?.queueId;
  nowPlaying = v;
  npLoaded = true;
  if (v && v.queueId === advancing) advancing = null;
  showScreen(!!v);
  renderRequester();
  if (!v) {
    if (player) player.stopVideo?.();
    maybeAdvance();
    return;
  }
  if (v.queueId !== prevId) startSong(v);
}

function showScreen(playing) {
  $("idle").hidden = playing;
  $("playing").hidden = !playing;
  $("playerWrap").hidden = !playing;
  document.body.classList.toggle("is-idle", !playing);
}

function renderRequester() {
  if (!nowPlaying) return;
  const m = members[nowPlaying.requester] || { name: nowPlaying.requesterName };
  $("requester").innerHTML = `${avatarHtml(m, 60)}<span class="name">${escapeHtml(m.name || "")}</span><span class="sub">點了這首歌</span>`;
}

// ---------- YouTube 播放器 ----------
let player = null;
let playerReady = null;

function loadYouTube() {
  if (playerReady) return playerReady;
  playerReady = new Promise((resolve) => {
    window.onYouTubeIframeAPIReady = () => {
      player = new YT.Player("player", {
        width: "100%", height: "100%",
        playerVars: { autoplay: 1, controls: 0, disablekb: 1, rel: 0, iv_load_policy: 3, playsinline: 1, fs: 0, modestbranding: 1 },
        events: {
          onReady: () => resolve(player),
          onStateChange: onPlayerState,
          onError: onPlayerError,
        },
      });
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    document.head.appendChild(s);
  });
  return playerReady;
}

let startCheck;
let pausedByUser = false;
async function startSong(song) {
  stopLyrics();
  pausedByUser = false;
  setPaused(false);
  await loadYouTube();
  player.loadVideoById(song.videoId);
  if (!song.isKaraoke) startLyrics(song);
  // 瀏覽器擋自動播放時，提示點一下
  clearTimeout(startCheck);
  startCheck = setTimeout(() => {
    const st = player.getPlayerState?.();
    if (st !== YT.PlayerState.PLAYING && st !== YT.PlayerState.BUFFERING && !pausedByUser) $("clickToStart").hidden = false;
  }, 2500);
}

function onPlayerState(e) {
  if (e.data === YT.PlayerState.ENDED) {
    finishSong(nowPlaying?.queueId);
  } else if (e.data === YT.PlayerState.PLAYING) {
    $("clickToStart").hidden = true;
    setPaused(false);
  } else if (e.data === YT.PlayerState.PAUSED) {
    setPaused(true);
  }
}

function setPaused(p) {
  $("pausedBadge").hidden = !p;
  if (roomId) db.update(`${room}/state`, { paused: p });
}

function onPlayerError(e) {
  console.warn("YouTube error", e.data);
  toast("這部影片不能在這裡播放，自動換下一首");
  const id = nowPlaying?.queueId;
  setTimeout(() => finishSong(id), 1500);
}

// ---------- 遙控指令 ----------
function onControl(c) {
  if (!c) return;
  if (lastControlId === null) { lastControlId = c.id; return; } // 開頁前的舊指令不執行
  if (c.id === lastControlId) return;
  lastControlId = c.id;
  if (!nowPlaying || !player) return;
  if (c.type === "toggle") {
    const st = player.getPlayerState();
    if (st === YT.PlayerState.PLAYING || st === YT.PlayerState.BUFFERING) { pausedByUser = true; player.pauseVideo(); }
    else { pausedByUser = false; player.playVideo(); }
  } else if (c.type === "skip") {
    finishSong();
  } else if (c.type === "restart") {
    player.seekTo(0, true);
    player.playVideo();
  }
}

// ---------- 歌詞（KTV 兩行） ----------
let lyricLines = [];
let lyricRaf = 0;
let lyricToken = 0;

async function startLyrics(song) {
  const token = ++lyricToken;
  const lrc = await fetchLyrics(song);
  if (token !== lyricToken) return;
  lyricLines = parseLrc(lrc);
  if (!lyricLines.length) return;
  lyricsOn = lyricsEnabled;
  $("lyrics").hidden = !lyricsOn;
  $("playing").classList.toggle("with-lyrics", lyricsOn);
  lastRender = "";
  tickLyrics();
}

function stopLyrics() {
  lyricToken++;
  lyricLines = [];
  cancelAnimationFrame(lyricRaf);
  $("lyrics").hidden = true;
  $("playing").classList.remove("with-lyrics");
  $("lyricA").innerHTML = $("lyricB").innerHTML = "";
}

let lyricsEnabled = true;
let lyricsOn = true;
let lastRender = "";

function lineHtml(text, p) {
  const t = escapeHtml(text);
  return `<span class="txt">${t}<span class="fill" style="--p:${p}%">${t}</span></span>`;
}

function tickLyrics() {
  lyricRaf = requestAnimationFrame(tickLyrics);
  if (!player?.getCurrentTime || !lyricLines.length) return;
  const t = player.getCurrentTime() - (settings.lyricsDelay || 0);
  let i = -1;
  for (let k = 0; k < lyricLines.length; k++) { if (lyricLines[k].t <= t) i = k; else break; }
  // 第一句還沒開始：先顯示第一、二句（不上色）
  const cur = Math.max(i, 0);
  const curLine = lyricLines[cur];
  const next = lyricLines[cur + 1];
  let p = 0;
  if (i >= 0 && curLine.text) {
    const end = next ? next.t : curLine.t + 5;
    const dur = Math.min(end - curLine.t, Math.max(2, curLine.text.length * 0.45)); // 長間奏不要拖太慢
    p = Math.min(100, ((t - curLine.t) / dur) * 100);
  }
  const top = cur % 2 === 0 ? cur : cur + 1;
  const bottom = cur % 2 === 0 ? cur + 1 : cur;
  const a = lyricLines[top];
  const b = lyricLines[bottom];
  const pa = top === cur ? p : 0;
  const pb = bottom === cur ? p : 0;
  const key = `${top}|${bottom}|${Math.round(pa)}|${Math.round(pb)}`;
  if (key === lastRender) return;
  lastRender = key;
  $("lyricA").innerHTML = a ? lineHtml(a.text, pa) : "";
  $("lyricB").innerHTML = b ? lineHtml(b.text, pb) : "";
  $("lyricA").classList.toggle("dim", top !== cur);
  $("lyricB").classList.toggle("dim", bottom !== cur);
}

// ---------- 進度條 ----------
setInterval(() => {
  if (!nowPlaying || !player?.getDuration) return;
  const d = player.getDuration();
  const c = player.getCurrentTime();
  $("progressBar").style.width = d ? `${(c / d) * 100}%` : "0";
}, 500);

// ---------- 點擊：全螢幕＋允許聲音 ----------
document.addEventListener("click", async () => {
  if (!activated) {
    activated = true;
    $("activateHint").hidden = true;
    document.documentElement.requestFullscreen?.().catch(() => {});
    loadYouTube();
  }
  if (!$("clickToStart").hidden && player) {
    $("clickToStart").hidden = true;
    player.playVideo();
  }
});

// 鍵盤：空白鍵 暫停／播放、N 切歌、R 重唱、L 字幕開關、F 全螢幕
document.addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if (k === "f") document.documentElement.requestFullscreen?.().catch(() => {});
  if (!nowPlaying || !player) return;
  if (k === " ") { e.preventDefault(); onControl({ id: Math.random(), type: "toggle" }); }
  if (k === "n") onControl({ id: Math.random(), type: "skip" });
  if (k === "r") onControl({ id: Math.random(), type: "restart" });
  if (k === "l" && lyricLines.length) {
    lyricsEnabled = !lyricsEnabled;
    lyricsOn = lyricsEnabled;
    $("lyrics").hidden = !lyricsOn;
    $("playing").classList.toggle("with-lyrics", lyricsOn);
    toast(lyricsOn ? "字幕：開" : "字幕：關");
  }
});

// 滑鼠不動 3 秒就隱藏游標
let cursorTimer;
document.addEventListener("mousemove", () => {
  document.body.classList.remove("hide-cursor");
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => document.body.classList.add("hide-cursor"), 3000);
});

// ---------- 保持螢幕常亮 ----------
let wakeLock = null;
async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* 不支援就算了 */ }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") keepAwake(); });
keepAwake();

showScreen(false);
await openRoom();

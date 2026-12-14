// 電視／播放頁
import { initDb, isDemo, randomId } from "./db.js?v=202612140746";
import { ROOM_TTL_HOURS } from "./config.js?v=202612140746";
import { sortQueue, escapeHtml, avatarHtml, formatDuration } from "./queue.js?v=202612140746";
import { fetchLyrics, parseLrc, toTraditional } from "./search.js?v=202612140746";
import { icons } from "./icons.js?v=202612140746";
import qrcode from "./vendor/qrcode.mjs?v=202612140746";

const $ = (id) => document.getElementById(id);
document.querySelectorAll("[data-icon]").forEach((el) => (el.innerHTML = icons[el.dataset.icon]));

// ---------- 畫面縮放 ----------
// 以 1920×1080 為基準等比縮放；螢幕比例不同時，畫布會延伸到整個螢幕（元素貼齊四邊）
function fit() {
  const s = Math.min(innerWidth / 1920, innerHeight / 1080);
  const st = document.documentElement.style;
  st.setProperty("--scale", s);
  st.setProperty("--stage-w", `${innerWidth / s}px`);
  st.setProperty("--stage-h", `${innerHeight / s}px`);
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
  unsubs.push(db.on(`${room}/settings`, (v) => { settings = { lyricsDelay: 0, ...(v || {}) }; sendVocalSettings(); renderVocalBtn(); }));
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
    document.body.classList.remove("show-controls", "paused");
    $("clickToStart").hidden = true;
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
  $("requester").innerHTML = `${avatarHtml(m, 88)}<span class="name">${escapeHtml(m.name || "")}</span><span class="sub">點了這首歌</span>`;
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
  // 還沒點過畫面時，瀏覽器只允許「靜音」自動播放：先靜音播放，提示點一下開聲音
  if (!activated) {
    player.mute();
    showClickPrompt("點一下畫面開啟聲音");
  } else {
    player.unMute();
  }
  player.loadVideoById(song.videoId);
  if (!song.noLyrics) startLyrics(song); // 伴唱版也疊字幕（底部模糊會蓋掉影片內原本的字幕）
  clearTimeout(startCheck);
  startCheck = setTimeout(() => {
    const st = player.getPlayerState?.();
    if (st !== YT.PlayerState.PLAYING && st !== YT.PlayerState.BUFFERING && !pausedByUser) showClickPrompt("點一下畫面開始播放");
  }, 3000);
}

function showClickPrompt(text) {
  $("ctsTitle").textContent = text;
  $("clickToStart").hidden = false;
}

function onPlayerState(e) {
  if (e.data === YT.PlayerState.ENDED) {
    finishSong(nowPlaying?.queueId);
  } else if (e.data === YT.PlayerState.PLAYING) {
    if (activated) $("clickToStart").hidden = true;
    setPaused(false);
  } else if (e.data === YT.PlayerState.PAUSED) {
    setPaused(true);
  }
}

function setPaused(p) {
  $("pausedBadge").hidden = !p;
  $("cPlay").innerHTML = p ? icons.play : icons.pause;
  document.body.classList.toggle("paused", p);
  if (p) showControls();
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
  if (lastControlId === null) { lastControlId = c?.id || "none"; return; } // 開頁前的舊指令不執行
  if (!c) return;
  if (c.id === lastControlId) return;
  lastControlId = c.id;
  if (!nowPlaying || !player) return;
  if (c.type === "toggle") {
    const st = player.getPlayerState();
    if (st === YT.PlayerState.PLAYING || st === YT.PlayerState.BUFFERING) { pausedByUser = true; player.pauseVideo(); }
    else { pausedByUser = false; player.playVideo(); }
  } else if (c.type === "skip") {
    finishSong();
  } else if (c.type === "lyricsShift") {
    setSongOffset(songOffset + (+c.delta || 0));
  } else if (c.type === "lyricsJump") {
    alignLine(+c.line);
  } else if (c.type === "lyricsAlign") {
    alignFirstLine();
  } else if (c.type === "restart") {
    player.seekTo(0, true);
    player.playVideo();
  }
}

// ---------- 歌詞（KTV 兩行） ----------
let lyricLines = [];
let lyricRaf = 0;
let lyricToken = 0;

let songOffset = 0; // 這首歌的字幕微調（秒，正數＝字幕往後）

async function startLyrics(song) {
  const token = ++lyricToken;
  songOffset = song.lyricsOffset ?? 0;
  // 影片長度：點歌時有存就用，沒有就等播放器讀到
  let vd = song.videoDuration || 0;
  for (let i = 0; !vd && i < 20; i++) {
    await new Promise((r) => setTimeout(r, 250));
    vd = player?.getDuration?.() || 0;
  }
  const [res, saved] = await Promise.all([
    fetchLyrics(song, vd),
    db.get(`ytcache/sync_${song.videoId}`).catch(() => null),
  ]);
  if (token !== lyricToken) return;
  const hasSaved = song.lyricsOffset != null || (saved && typeof saved.offset === "number");
  if (song.lyricsOffset == null) {
    if (saved && typeof saved.offset === "number") songOffset = saved.offset;
    // 伴唱版常在開頭多一段歌名畫面：影片比歌詞版本長幾秒時，先把字幕往後推那麼多秒
    else if (song.isKaraoke && res?.duration && vd - res.duration > 1 && vd - res.duration <= 15) songOffset = Math.round((vd - res.duration) * 10) / 10;
  }
  lyricLines = parseLrc(await toTraditional(res?.lrc));
  if (token !== lyricToken) return;
  if (!lyricLines.length) { toast("這首歌在歌詞庫找不到同步歌詞，這首沒有字幕"); return; }
  lyricsOn = lyricsEnabled;
  $("lyrics").hidden = !lyricsOn;
  $("playing").classList.toggle("with-lyrics", lyricsOn);
  $("cLyrics").hidden = false;
  $("cLyrics").textContent = lyricsOn ? "字幕：開" : "字幕：關";
  document.body.classList.add("has-lyrics");
  if (nowPlaying?.queueId === song.queueId) {
    db.update(`${room}/nowPlaying`, { hasLyrics: true, lyricsOffset: songOffset });
    // 把歌詞傳給手機，讓大家點「現在唱到的那一句」來對齊
    db.set(`${room}/lyrics`, { queueId: song.queueId, lines: lyricLines.map((l, i) => ({ i, text: l.text })).filter((l) => l.text) });
  }
  // 這首歌還沒對齊過 → 有分享音訊的話自動對齊第一句
  autoAlign = null;
  const firstLine = lyricLines.find((l) => l.text);
  if (!hasSaved && firstLine) startAutoAlign(song, firstLine.t);
  lastRender = "";
  tickLyrics();
}

// 調整這首歌的字幕時間，並記住（下次點同一部影片會自動套用）
function setSongOffset(v, label = "字幕調整") {
  if (!nowPlaying) return;
  autoAlign = null; // 手動調過就不再自動對齊
  songOffset = Math.round(Math.max(-60, Math.min(60, v)) * 10) / 10;
  lastRender = "";
  db.update(`${room}/nowPlaying`, { lyricsOffset: songOffset });
  db.set(`ytcache/sync_${nowPlaying.videoId}`, { exp: Date.now() + 3650 * 864e5, offset: songOffset }).catch(() => {});
  toast(`${label}：${songOffset > 0 ? "+" : ""}${songOffset.toFixed(1)} 秒`);
}

let lastLineSent = null;

// 手機點了某一句：讓那一句「現在」開始（扣掉約 0.3 秒反應時間）
function alignLine(idx) {
  const line = lyricLines[idx];
  if (!line || !player) return;
  setSongOffset(player.getCurrentTime() - 0.3 - (settings.lyricsDelay || 0) - line.t);
}

// 「歌手開始唱第一句時按」：把第一句對到現在這個時間點（扣掉約 0.3 秒反應時間）
function alignFirstLine() {
  const first = lyricLines.find((l) => l.text);
  if (!first || !player) return;
  setSongOffset(player.getCurrentTime() - 0.3 - (settings.lyricsDelay || 0) - first.t);
}

function stopLyrics() {
  lyricToken++;
  lastLineSent = null;
  if (roomId) db.remove(`${room}/lyrics`);
  lyricLines = [];
  cancelAnimationFrame(lyricRaf);
  $("lyrics").hidden = true;
  $("playing").classList.remove("with-lyrics");
  $("lyricA").innerHTML = $("lyricB").innerHTML = "";
  $("countdown").innerHTML = "";
  lastDots = -1;
  $("cLyrics").hidden = true;
  document.body.classList.remove("has-lyrics");
}

let lyricsEnabled = true;
let lyricsOn = true;
let lastRender = "";

function lineHtml(text, p) {
  const t = escapeHtml(text);
  return `<span class="txt">${t}<span class="fill" style="--p:${p}%">${t}</span></span>`;
}

// 歌詞太長（超過 1400px，常見於英文歌）時自動縮小字級，整句塞得下
const LYRIC_MAX_W = 1400;
const LYRIC_FONT = 80;
function fitLine(el) {
  const txt = el.querySelector(".txt");
  if (!txt) return;
  txt.style.fontSize = "";
  const w = txt.offsetWidth; // 未縮放前的寬度（舞台座標，不受整體縮放影響）
  if (w > LYRIC_MAX_W) txt.style.fontSize = `${Math.max(36, Math.floor((LYRIC_FONT * LYRIC_MAX_W) / w))}px`;
}

function tickLyrics() {
  lyricRaf = requestAnimationFrame(tickLyrics);
  if (!player?.getCurrentTime || !lyricLines.length) return;
  const t = player.getCurrentTime() - (settings.lyricsDelay || 0) - songOffset;
  let i = -1;
  for (let k = 0; k < lyricLines.length; k++) { if (lyricLines[k].t <= t) i = k; else break; }
  if (i !== lastLineSent) { lastLineSent = i; db.update(`${room}/state`, { line: i }); }
  // 第一句還沒開始：先顯示第一、二句（不上色）
  const cur = Math.max(i, 0);
  const curLine = lyricLines[cur];
  const next = lyricLines[cur + 1];
  let p = 0;
  // 正在唱的那一句整句變黃（不做逐字推算，避免速度跟歌聲不一致）
  if (i >= 0 && curLine.text) p = 100;
  renderCountdown(t, i);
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
  fitLine($("lyricA"));
  fitLine($("lyricB"));
  $("lyricA").classList.toggle("dim", top !== cur);
  $("lyricB").classList.toggle("dim", bottom !== cur);
}

// 開唱前倒數：第一句前、或間奏超過 8 秒後，下一句開始前約 4 拍（每拍約 0.7 秒）顯示 4 個點，逐一消失
const BEAT = 0.7;
let lastDots = -1;
function renderCountdown(t, i) {
  const nextIdx = lyricLines.findIndex((l, k) => k > i && l.text);
  const next = lyricLines[nextIdx];
  let dots = 0;
  if (next) {
    const prevText = [...lyricLines.slice(0, nextIdx)].reverse().find((l) => l.text);
    const gapStart = i < 0 || !prevText ? 0 : (lyricLines[i].text ? lyricLines[i].t + 4 : lyricLines[i].t);
    const longGap = !prevText || next.t - prevText.t > 8;
    const left = next.t - t;
    if (longGap && left > 0 && left <= BEAT * 4 && t >= gapStart - 1) dots = Math.ceil(left / BEAT);
  }
  if (dots === lastDots) return;
  lastDots = dots;
  $("countdown").innerHTML = "<i></i>".repeat(dots);
}

// ---------- 進度條 ----------
setInterval(() => {
  if (!nowPlaying || !player?.getDuration) return;
  const d = player.getDuration();
  const c = player.getCurrentTime();
  $("progressBar").style.width = d ? `${(c / d) * 100}%` : "0";
  if (!seeking) $("seekFill").style.width = d ? `${(c / d) * 100}%` : "0";
  $("cTime").textContent = `${formatDuration(c)} / ${formatDuration(d)}`;
  detectAd(c);
}, 250);

// ---------- 廣告偵測 ----------
// YouTube 不會告訴網頁「現在是廣告」，也不讓網頁按「略過」。
// 廣告播放時，歌曲本身的時間會停住不動，所以：該在播卻停住超過 1 秒 → 當作廣告，
// 把字幕、底部模糊和感應層全部收起來，讓 YouTube 自己的「略過」按鈕看得到、點得到。
let adLastC = -1, adStuckSince = 0;
function detectAd(c) {
  const st = player.getPlayerState?.();
  const shouldRun = !pausedByUser && (st === YT.PlayerState.PLAYING || st === YT.PlayerState.BUFFERING || st === -1);
  const now = performance.now();
  if (!shouldRun || Math.abs(c - adLastC) > 0.05) {
    adLastC = c; adStuckSince = now;
    if (document.body.classList.contains("ad")) document.body.classList.remove("ad");
    return;
  }
  if (now - adStuckSince > 1000 && !document.body.classList.contains("ad")) {
    document.body.classList.add("ad");
    document.body.classList.remove("show-controls");
  }
}

// ---------- 點擊：全螢幕＋允許聲音 ----------
document.addEventListener("click", () => {
  if (!activated) {
    activated = true;
    $("activateHint").hidden = true;
    enterFullscreen();
    loadYouTube();
  }
  if (!$("clickToStart").hidden) {
    $("clickToStart").hidden = true;
    if (player) { player.unMute(); player.playVideo(); }
  }
});

function enterFullscreen() {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
}
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else enterFullscreen();
}
function renderFullBtn() {
  $("cFull").innerHTML = document.fullscreenElement ? icons.minimize : icons.maximize;
}
document.addEventListener("fullscreenchange", () => {
  renderFullBtn();
  // 分頁正在分享音訊（去人聲）時，Chrome 只會讓畫面填滿「分頁」而不是整個螢幕，
  // 這是 Chrome 的規定，網頁改不了；按鍵盤 F11 讓整個瀏覽器全螢幕就可以了。
  setTimeout(() => {
    if (document.fullscreenElement && vocalRunning && window.innerHeight < screen.height - 40) {
      toast("分享音訊時 Chrome 只能在分頁內全螢幕，請按鍵盤 F11 讓整個畫面全螢幕");
    }
  }, 400);
});
renderFullBtn();

// ---------- 螢幕上的控制列 ----------
function cmd(type) { onControl({ id: Math.random(), type }); }
$("cPlay").innerHTML = icons.pause;
$("cPlay").addEventListener("click", () => cmd("toggle"));
$("cRestart").addEventListener("click", () => cmd("restart"));
$("cSkip").addEventListener("click", () => cmd("skip"));
$("cFull").addEventListener("click", (e) => { e.stopPropagation(); toggleFullscreen(); });
$("cLyrics").addEventListener("click", () => toggleLyrics());
$("cEarly").addEventListener("click", () => setSongOffset(songOffset + 0.5));
$("cLate").addEventListener("click", () => setSongOffset(songOffset - 0.5));
$("cAlign").addEventListener("click", () => alignFirstLine());

let controlsTimer;
function showControls() {
  if (!nowPlaying) return;
  document.body.classList.add("show-controls");
  clearTimeout(controlsTimer);
  controlsTimer = setTimeout(() => {
    if (document.body.classList.contains("paused") || seeking) return;
    document.body.classList.remove("show-controls");
  }, 3000);
}

let seeking = false;
function seekFromEvent(e) {
  const r = $("seek").getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  const d = player?.getDuration?.() || 0;
  $("seekFill").style.width = `${f * 100}%`;
  return f * d;
}
$("seek").addEventListener("pointerdown", (e) => {
  if (!player) return;
  seeking = true;
  $("seek").setPointerCapture(e.pointerId);
  seekFromEvent(e);
});
$("seek").addEventListener("pointermove", (e) => { if (seeking) seekFromEvent(e); });
$("seek").addEventListener("pointerup", (e) => {
  if (!seeking) return;
  seeking = false;
  player.seekTo(seekFromEvent(e), true);
  lastRender = "";
  showControls();
});

// 鍵盤：空白鍵 暫停／播放、N 切歌、R 重唱、L 字幕開關、F 全螢幕、←/→ 倒退／快轉 5 秒
document.addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if (k === "f") toggleFullscreen();
  if (k === "v") onVocalButton();
  if (!nowPlaying || !player) return;
  if (k === " ") { e.preventDefault(); cmd("toggle"); }
  if (k === "n") cmd("skip");
  if (k === "r") cmd("restart");
  if (k === "l") toggleLyrics();
  if (k === "[" && lyricLines.length) setSongOffset(songOffset - 0.5);
  if (k === "]" && lyricLines.length) setSongOffset(songOffset + 0.5);
  if (k === "a" && lyricLines.length) alignFirstLine();
  if (k === "arrowleft" || k === "arrowright") {
    player.seekTo(Math.max(0, player.getCurrentTime() + (k === "arrowleft" ? -5 : 5)), true);
    lastRender = "";
    showControls();
  }
});

function toggleLyrics() {
  if (!lyricLines.length) return;
  lyricsEnabled = !lyricsEnabled;
  lyricsOn = lyricsEnabled;
  $("lyrics").hidden = !lyricsOn;
  $("playing").classList.toggle("with-lyrics", lyricsOn);
  $("cLyrics").textContent = lyricsOn ? "字幕：開" : "字幕：關";
}

// 滑鼠不動 3 秒就隱藏游標
let cursorTimer;
document.addEventListener("mousemove", () => {
  showControls();
  document.body.classList.remove("hide-cursor");
  clearTimeout(cursorTimer);
  cursorTimer = setTimeout(() => document.body.classList.add("hide-cursor"), 3000);
});

// 滑鼠移進影片（右下角留空處）時立刻收起控制列，才點得到「略過廣告」
document.addEventListener("mouseover", (e) => {
  if (e.target.tagName !== "IFRAME") return;
  if (document.body.classList.contains("paused") || seeking) return;
  clearTimeout(controlsTimer);
  document.body.classList.remove("show-controls");
});
// 點了影片後把鍵盤焦點拿回來，空白鍵、方向鍵等快捷鍵才繼續有效
window.addEventListener("blur", () => {
  setTimeout(() => {
    if (document.activeElement?.tagName === "IFRAME") { document.activeElement.blur(); window.focus(); }
  }, 300);
});

// ---------- 去人聲（實驗）：另開一個小視窗擷取這個分頁的聲音來處理 ----------
const vocalBc = "BroadcastChannel" in window ? new BroadcastChannel("karaoke-vocal") : null;
let vocalRunning = false, vocalSeen = 0, vocalWin = null;
function sendVocalSettings() {
  vocalBc?.postMessage({ type: "settings", settings: { on: settings.vocalOn !== false, guide: settings.vocalGuide || 0 } });
}
function renderVocalBtn() {
  $("cVocal").textContent = !vocalRunning ? "去人聲" : settings.vocalOn !== false ? "人聲：已消除" : "人聲：原聲";
}
function setVocalRunning(r) {
  if (r === vocalRunning) return;
  vocalRunning = r;
  renderVocalBtn();
  if (roomId) db.update(`${room}/state`, { vocalEngine: r });
}
if (vocalBc) {
  vocalBc.onmessage = (e) => {
    const m = e.data;
    if (m?.type === "hello") sendVocalSettings();
    if (m?.type === "status") { vocalSeen = Date.now(); setVocalRunning(!!m.running); }
    if (m?.type === "feat") onAudioFeat(m);
  };
  setInterval(() => { if (vocalRunning && Date.now() - vocalSeen > 6000) setVocalRunning(false); }, 2000);
}
const vocalSupported = !!(navigator.userAgentData?.brands?.some((b) => /Chrom|Edge/i.test(b.brand)) && navigator.mediaDevices?.getDisplayMedia);
// 按「去人聲」：已經在分享音訊 → 直接切換人聲開關；還沒 → 先跳出教學
function onVocalButton() {
  if (!vocalSupported) { toast("去人聲需要電腦版 Chrome 或 Edge"); return; }
  if (vocalRunning) {
    const on = settings.vocalOn === false;
    db.update(`${room}/settings`, { vocalOn: on });
    toast(on ? "人聲：已消除" : "人聲：原聲");
    return;
  }
  $("vocalTutorial").hidden = false;
}
function openVocalEngine() {
  if (vocalWin && !vocalWin.closed) { vocalWin.focus(); return; }
  vocalWin = window.open("vocal.html?v=202612140746", "karaoke-vocal", "popup,width=520,height=620");
  if (!vocalWin) toast("瀏覽器擋住了彈出視窗，請允許這個網站開啟彈出式視窗");
}
$("vocalTutorialOk").addEventListener("click", (e) => {
  e.stopPropagation();
  $("vocalTutorial").hidden = true;
  openVocalEngine();
});
// 不支援的瀏覽器（Safari、手機、電視內建瀏覽器）直接不顯示按鈕
$("cVocal").hidden = !vocalSupported;
$("cVocal").addEventListener("click", (e) => { e.stopPropagation(); onVocalButton(); });

// ---------- 用分享的音訊自動對齊第一句 ----------
// 小視窗每 0.05 秒回報一次「中間聲道」和「兩側聲道」在人聲頻段（300–3400Hz）的音量。
// 原唱：人聲在中間，開唱時「中間比兩側大聲」會突然變明顯。
// 伴唱：只有導唱放在單一聲道的影片，「兩側」才會在開唱時突然變大聲；沒有導唱就對不到，維持原本的時間。
let autoAlign = null; // { queueId, first, karaoke, feats: [] }
function startAutoAlign(song, firstT) {
  autoAlign = { queueId: song.queueId, first: firstT, karaoke: !!song.isKaraoke, feats: [] };
}
function onAudioFeat(m) {
  const a = autoAlign;
  if (!a || !player?.getCurrentTime || nowPlaying?.queueId !== a.queueId) return;
  if (document.body.classList.contains("ad") || player.getPlayerState?.() !== YT.PlayerState.PLAYING) return;
  const cur = player.getCurrentTime() - 0.12; // 扣掉擷取和傳送的延遲
  a.feats.push({ t: cur, s: a.karaoke ? m.side : m.mid - m.side });
  const p = a.first + songOffset;
  if (cur > p + 7) { autoAlign = null; analyzeAutoAlign(a, p); }
}
function analyzeAutoAlign(a, p) {
  const feats = a.feats.sort((x, y) => x.t - y.t);
  const mean = (from, to) => {
    let sum = 0, n = 0;
    for (const f of feats) if (f.t >= from && f.t < to) { sum += f.s; n++; }
    return n >= 6 ? sum / n : null;
  };
  const span = a.karaoke ? 5 : 8;
  let best = null;
  for (let t = Math.max(0.5, p - span); t <= p + 5; t += 0.1) {
    const pre = mean(t - 1.5, t), post = mean(t, t + 1);
    if (pre == null || post == null) continue;
    const jump = post - pre;
    if (!best || jump > best.jump) best = { t, jump };
  }
  const need = a.karaoke ? 8 : 4; // 伴唱比較容易誤判，門檻拉高
  if (!best || best.jump < need) return;
  const next = best.t - a.first;
  if (Math.abs(next - songOffset) < 0.3) return;
  setSongOffset(next, "已用音訊自動對齊第一句");
}

// ---------- 保持螢幕常亮 ----------
let wakeLock = null;
async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* 不支援就算了 */ }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") keepAwake(); });
keepAwake();

showScreen(false);
await openRoom();

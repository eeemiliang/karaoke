// 搜尋：LRCLIB（歌詞庫）＋ YouTube Data API
import { YOUTUBE_API_KEY, isYouTubeConfigured, KARAOKE_KEYWORDS, SEARCH_CACHE_DAYS } from "./config.js?v=202612311214";
import { isKaraokeVideo } from "./queue.js?v=202612311214";

const LRCLIB = "https://lrclib.net/api";

// 簡體轉繁體（台灣用字）。字典檔約 1MB，第一次用到才下載。
let converterPromise = null;
export async function toTraditional(text) {
  if (!text) return text;
  try {
    converterPromise ||= import("./vendor/opencc/cn2t.js?v=202612311214").then((m) => m.Converter({ from: "cn", to: "tw" }));
    return (await converterPromise)(text);
  } catch (e) {
    console.warn("簡轉繁失敗", e);
    return text;
  }
}

// ---------- LRCLIB ----------
export async function searchSongs(q) {
  const res = await fetch(`${LRCLIB}/search?q=${encodeURIComponent(q)}`);
  if (!res.ok) throw new Error("歌詞庫暫時無法連線");
  const list = await res.json();
  // 同一首歌常有很多筆，依「歌名＋歌手」去重；優先保留有同步歌詞的
  const seen = new Map();
  for (const s of list) {
    const key = `${s.trackName}|${s.artistName}`.toLowerCase();
    const prev = seen.get(key);
    if (!prev || (!prev.syncedLyrics && s.syncedLyrics)) seen.set(key, s);
  }
  const conv = await converterPromiseOrLoad();
  const uniq = [...seen.values()];
  uniq.sort((a, b) => (b.syncedLyrics ? 1 : 0) - (a.syncedLyrics ? 1 : 0)); // 有同步歌詞的排前面
  return uniq.slice(0, 30).map((s) => ({
    lrclibId: s.id,
    title: conv(s.trackName || ""),
    artist: conv(s.artistName || ""),
    album: conv(s.albumName || ""),
    duration: s.duration || 0,
    hasSynced: !!s.syncedLyrics,
  }));
}

let simplifiedPromise = null;
async function simplifiedConverter() {
  try {
    simplifiedPromise ||= import("./vendor/opencc/t2cn.js?v=202612311214").then((m) => m.Converter({ from: "tw", to: "cn" }));
    return await simplifiedPromise;
  } catch { return (x) => x; }
}

async function converterPromiseOrLoad() {
  await toTraditional("載");
  try { return await converterPromise; } catch { return (x) => x; }
}

// 取得同步歌詞（LRC 格式文字）
// videoDuration：影片長度（秒）。歌詞庫常有同一首歌的好幾個版本，挑長度最接近影片的那一個，時間才對得上。
export async function fetchLyrics({ lrclibId, title, artist, duration }, videoDuration = 0) {
  const target = videoDuration || duration || 0;
  try {
    let chosen = null;
    if (lrclibId) {
      const r = await fetch(`${LRCLIB}/get/${lrclibId}`);
      if (r.ok) {
        const j = await r.json();
        if (j.syncedLyrics) chosen = j;
      }
    }
    // 沒有同步歌詞、或長度跟影片差太多（>4 秒）時，換幾種關鍵字再找：
    // 歌名＋歌手 → 只有歌名 → 簡體版的歌名＋歌手 → 簡體版的歌名（歌詞庫很多中文歌是簡體）
    if (title && (!chosen || (target && Math.abs((chosen.duration || 0) - target) > 4))) {
      const conv = await converterPromiseOrLoad();
      const toS = await simplifiedConverter();
      const key = norm(conv(cjkOnly(title)));
      const ct = cjkOnly(title), ca = cjkOnly(artist || "");
      const queries = [...new Set([
        `${title} ${artist || ""}`.trim(), title, `${ct} ${ca}`.trim(), ct,
        `${toS(ct)} ${toS(ca)}`.trim(), toS(ct),
      ])];
      for (const q of queries) {
        const r = await fetch(`${LRCLIB}/search?q=${encodeURIComponent(q)}`);
        if (!r.ok) continue;
        const list = (await r.json()).filter((x) => {
          if (!x.syncedLyrics) return false;
          const n = norm(conv(x.trackName || ""));
          return n && (n.includes(key) || key.includes(n));
        });
        if (target) list.sort((x, y) => Math.abs(x.duration - target) - Math.abs(y.duration - target));
        const best = list[0];
        if (best && (!chosen || Math.abs(best.duration - target) < Math.abs((chosen.duration || 0) - target))) chosen = best;
        if (chosen && (!target || Math.abs((chosen.duration || 0) - target) <= 4)) break;
      }
    }
    return chosen ? { lrc: chosen.syncedLyrics, duration: chosen.duration || 0 } : null;
  } catch (e) {
    console.warn("歌詞讀取失敗", e);
  }
  return null;
}

// 去掉英文，只留中文部分：「別戀 Detached」→「別戀」、「派偉俊 Patrick Brasca」→「派偉俊」
export function cjkOnly(s = "") {
  if (!/[\u3400-\u9fff]/.test(s)) return s.trim();
  return s.replace(/[A-Za-z][A-Za-z0-9'’.&\-]*/g, " ").replace(/\s+/g, " ").trim();
}

// 找出可能的歌詞版本（YouTube 直接搜尋時讓使用者確認用），只回傳有同步歌詞的
export async function findLyricsCandidates({ title, artist }, videoDuration = 0) {
  const conv = await converterPromiseOrLoad();
  const toS = await simplifiedConverter();
  const t = title || "", a = artist || "";
  const ct = cjkOnly(t), ca = cjkOnly(a);
  const queries = [...new Set([`${t} ${a}`, `${ct} ${ca}`, ct, `${toS(ct)} ${toS(ca)}`, toS(ct)].map((q) => q.trim()).filter(Boolean))];
  const keys = [norm(conv(t)), norm(conv(ct))].filter(Boolean);
  const artistKey = norm(conv(ca || a));
  const seen = new Map();
  for (const q of queries) {
    try {
      const r = await fetch(`${LRCLIB}/search?q=${encodeURIComponent(q)}`);
      if (!r.ok) continue;
      for (const x of await r.json()) {
        if (!x.syncedLyrics || seen.has(x.id)) continue;
        const n = norm(conv(x.trackName || ""));
        const titleOk = keys.some((k) => n && (n.includes(k) || k.includes(n)));
        if (!titleOk) continue;
        const artistOk = artistKey && norm(conv(x.artistName || "")).includes(artistKey.slice(0, 2));
        const dd = videoDuration && x.duration ? Math.abs(x.duration - videoDuration) : 99;
        seen.set(x.id, {
          lrclibId: x.id, title: conv(x.trackName), artist: conv(x.artistName || ""), duration: x.duration || 0,
          score: (artistOk ? 0 : 100) + Math.min(dd, 60),
        });
      }
    } catch { /* 換下一個關鍵字 */ }
    if ([...seen.values()].some((c) => c.score < 5)) break; // 已找到歌手對、長度也對的版本
  }
  return [...seen.values()].sort((x, y) => x.score - y.score).slice(0, 5);
}

// 解析 LRC → [{ t: 秒, text }]
export function parseLrc(lrc) {
  const lines = [];
  for (const raw of (lrc || "").split(/\r?\n/)) {
    const tags = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!tags.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    for (const m of tags) lines.push({ t: +m[1] * 60 + +m[2], text });
  }
  lines.sort((a, b) => a.t - b.t);
  return lines.filter((l, i) => l.text || (lines[i + 1] && lines[i + 1].t - l.t > 4));
}

// ---------- YouTube ----------
// db：用 Firebase 當共用快取，省每日搜尋額度（每次搜尋扣 100 點，一天約 100 次）
export async function searchYouTube(q, db, max = 10) {
  if (!isYouTubeConfigured) throw new Error("還沒設定 YouTube API 金鑰（見 SETUP.md）");
  const key = cacheKey(q);
  const cached = db ? await db.get(`ytcache/${key}`).catch(() => null) : null;
  if (cached && cached.exp > Date.now()) return cached.items || [];

  const params = new URLSearchParams({
    part: "snippet", type: "video", videoEmbeddable: "true", maxResults: String(max),
    q, key: YOUTUBE_API_KEY, regionCode: "TW", relevanceLanguage: "zh-Hant", safeSearch: "none",
  });
  const res = await fetch(`https://www.googleapis.com/youtube/v3/search?${params}`);
  const j = await res.json();
  if (!res.ok) {
    const reason = j?.error?.errors?.[0]?.reason || "";
    if (reason.includes("quota")) throw new Error("今天的 YouTube 搜尋次數用完了，明天下午 3 點後恢復");
    throw new Error("YouTube 搜尋失敗：" + (j?.error?.message || res.status));
  }
  const items = (j.items || []).map((it) => ({
    videoId: it.id.videoId,
    videoTitle: decode(it.snippet.title),
    channel: decode(it.snippet.channelTitle),
    thumb: it.snippet.thumbnails?.medium?.url || it.snippet.thumbnails?.default?.url || "",
  })).map((v) => ({ ...v, isKaraoke: isKaraokeVideo(v.videoTitle, v.channel, KARAOKE_KEYWORDS) }));
  const conv = await converterPromiseOrLoad();
  for (const v of items) { v.videoTitle = conv(v.videoTitle); v.channel = conv(v.channel); }
  await addDurations(items);
  if (db) db.set(`ytcache/${key}`, { exp: Date.now() + SEARCH_CACHE_DAYS * 864e5, items }).catch(() => {});
  return items;
}

// 查影片長度（每次只扣 1 點額度）
async function addDurations(items) {
  if (!items.length) return;
  try {
    const params = new URLSearchParams({ part: "contentDetails", id: items.map((v) => v.videoId).join(","), key: YOUTUBE_API_KEY });
    const res = await fetch(`https://www.googleapis.com/youtube/v3/videos?${params}`);
    if (!res.ok) return;
    const j = await res.json();
    const map = Object.fromEntries((j.items || []).map((it) => [it.id, isoToSec(it.contentDetails?.duration)]));
    for (const v of items) v.duration = map[v.videoId] || 0;
  } catch { /* 拿不到長度也沒關係 */ }
}

function isoToSec(iso = "") {
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}

// 原唱影片：優先挑長度跟歌詞庫版本最接近的（例如官方音檔、動態歌詞版），字幕時間最準
function pickOriginal(list, song) {
  const key = norm(song.title);
  const cands = list.filter((v) => !v.isKaraoke && norm(v.videoTitle).includes(key));
  if (!cands.length) return null;
  if (song.duration) {
    const close = cands.filter((v) => v.duration && Math.abs(v.duration - song.duration) <= 4);
    if (close.length) return close.sort((a, b) => Math.abs(a.duration - song.duration) - Math.abs(b.duration - song.duration))[0];
  }
  return cands[0];
}

// 從歌詞庫選好歌之後，先找「原唱 MV」（推薦）；伴唱版等使用者點了再搜尋，省 YouTube 額度
export async function findVersions(song, db) {
  const base = `${song.title} ${song.artist}`;
  const list = await searchYouTube(base, db);
  const titleKey = norm(song.title);
  const matches = (v) => norm(v.videoTitle).includes(titleKey);
  const original = pickOriginal(list, song);
  const karaoke = list.find((v) => v.isKaraoke && matches(v)) || null;
  return { karaoke, original };
}

export async function findKaraoke(song, db) {
  const list = await searchYouTube(`${song.title} ${song.artist} 伴唱 KTV`, db);
  const titleKey = norm(song.title);
  return list.find((v) => v.isKaraoke && norm(v.videoTitle).includes(titleKey)) || list.find((v) => v.isKaraoke) || null;
}

export async function findOriginal(song, db) {
  const list = await searchYouTube(`${song.title} ${song.artist} 歌詞`, db);
  return pickOriginal(list, song) || list.find((v) => !v.isKaraoke) || null;
}

function norm(s = "") {
  return s.toLowerCase().replace(/[\s\-_.,'"()（）【】\[\]《》「」]/g, "");
}

function cacheKey(q) {
  // Firebase 的 key 不能有 . # $ [ ] /
  return encodeURIComponent(q.trim().toLowerCase()).replace(/\./g, "%2E").slice(0, 700);
}

function decode(s = "") {
  const el = document.createElement("textarea");
  el.innerHTML = s;
  return el.value;
}

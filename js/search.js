// 搜尋：LRCLIB（歌詞庫）＋ YouTube Data API
import { YOUTUBE_API_KEY, isYouTubeConfigured, KARAOKE_KEYWORDS, SEARCH_CACHE_DAYS } from "./config.js";
import { isKaraokeVideo } from "./queue.js";

const LRCLIB = "https://lrclib.net/api";

// 簡體轉繁體（台灣用字）。字典檔約 1MB，第一次用到才下載。
let converterPromise = null;
export async function toTraditional(text) {
  if (!text) return text;
  try {
    converterPromise ||= import("./vendor/opencc/cn2t.js").then((m) => m.Converter({ from: "cn", to: "tw" }));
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
  return [...seen.values()].slice(0, 30).map((s) => ({
    lrclibId: s.id,
    title: conv(s.trackName || ""),
    artist: conv(s.artistName || ""),
    album: conv(s.albumName || ""),
    duration: s.duration || 0,
    hasSynced: !!s.syncedLyrics,
  }));
}

async function converterPromiseOrLoad() {
  await toTraditional("載");
  try { return await converterPromise; } catch { return (x) => x; }
}

// 取得同步歌詞（LRC 格式文字）
export async function fetchLyrics({ lrclibId, title, artist, duration }) {
  try {
    if (lrclibId) {
      const r = await fetch(`${LRCLIB}/get/${lrclibId}`);
      if (r.ok) {
        const j = await r.json();
        if (j.syncedLyrics) return j.syncedLyrics;
      }
    }
    if (!title) return null;
    const params = new URLSearchParams({ track_name: title, artist_name: artist || "" });
    if (duration) params.set("duration", Math.round(duration));
    let r = await fetch(`${LRCLIB}/get?${params}`);
    if (r.ok) {
      const j = await r.json();
      if (j.syncedLyrics) return j.syncedLyrics;
    }
    r = await fetch(`${LRCLIB}/search?q=${encodeURIComponent(`${title} ${artist || ""}`.trim())}`);
    if (r.ok) {
      const list = await r.json();
      const hit = list.find((s) => s.syncedLyrics);
      if (hit) return hit.syncedLyrics;
    }
  } catch (e) {
    console.warn("歌詞讀取失敗", e);
  }
  return null;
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
  if (db) db.set(`ytcache/${key}`, { exp: Date.now() + SEARCH_CACHE_DAYS * 864e5, items }).catch(() => {});
  return items;
}

// 從歌詞庫選好歌之後，自動找「伴唱版」和「原唱 MV」
export async function findVersions(song, db) {
  const base = `${song.title} ${song.artist}`;
  const list = await searchYouTube(`${base} 伴唱 KTV`, db);
  const titleKey = norm(song.title);
  const matches = (v) => norm(v.videoTitle).includes(titleKey);
  const karaoke = list.find((v) => v.isKaraoke && matches(v)) || list.find((v) => v.isKaraoke) || null;
  const original = list.find((v) => !v.isKaraoke && matches(v)) || null;
  return { karaoke, original };
}

export async function findOriginal(song, db) {
  const list = await searchYouTube(`${song.title} ${song.artist} MV`, db);
  const titleKey = norm(song.title);
  return list.find((v) => !v.isKaraoke && norm(v.videoTitle).includes(titleKey))
    || list.find((v) => !v.isKaraoke) || null;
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

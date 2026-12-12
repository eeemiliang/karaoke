// 待唱清單排序規則：
//   置頂 (top)    ：永遠排最前面，越新置頂的越前面
//   插播 (insert) ：排在置頂之後，先插播的先唱
//   點播 (normal) ：排在最後，先點的先唱
export const MODES = {
  top: { label: "置頂", rank: 0 },
  insert: { label: "插播", rank: 1 },
  normal: { label: "點播", rank: 2 },
};

// queueObj: Firebase 裡的 { id: item } 物件；回傳排序好的陣列（每個元素多一個 id）
export function sortQueue(queueObj) {
  const items = Object.entries(queueObj || {}).map(([id, v]) => ({ ...v, id }));
  return items.sort((a, b) => {
    const ra = (MODES[a.mode] || MODES.normal).rank;
    const rb = (MODES[b.mode] || MODES.normal).rank;
    if (ra !== rb) return ra - rb;
    const ta = a.modeAt || a.addedAt || 0;
    const tb = b.modeAt || b.addedAt || 0;
    if (a.mode === "top") return tb - ta || (a.id < b.id ? 1 : -1); // 新的置頂在上面
    return ta - tb || (a.id < b.id ? -1 : 1);
  });
}

// 判斷是不是伴唱版
export function isKaraokeVideo(title = "", channel = "", keywords = []) {
  const text = `${title} ${channel}`.toLowerCase();
  return keywords.some((k) => text.includes(k.toLowerCase()));
}

// 從 YouTube 影片標題猜歌名與歌手，例如
// 「周杰倫 Jay Chou【晴天 Sunny Day】Official MV」→ { artist: "周杰倫 Jay Chou", title: "晴天 Sunny Day" }
export function parseVideoTitle(raw = "", channel = "") {
  let t = raw.replace(/&amp;/g, "&").replace(/&#39;|&quot;/g, "'");
  const noise = /(official\s*(music\s*)?(video|mv|audio)?|官方(完整)?(版)?\s*mv|高清|hd|4k|lyrics?\s*video|動態歌詞|歌詞版?|完整版|ktv|伴唱|伴奏|消音|karaoke|卡拉ok|導唱|純音樂|mv)/gi;
  let bracket = null;
  const m = t.match(/[【《「『\[]([^】》」』\]]+)[】》」』\]]/);
  if (m) bracket = m[1].replace(noise, "").trim();
  t = t.replace(/[【《「『\[(（][^】》」』\])）]*[】》」』\])）]/g, " ").replace(noise, " ");
  const parts = t.split(/\s[-–—|｜]\s|[-–—|｜]/).map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
  let artist = "";
  let title = "";
  if (bracket && parts.length) { artist = parts[0]; title = bracket; }
  else if (bracket) { title = bracket; artist = channel.replace(/\s*-\s*topic$/i, "").replace(noise, "").trim(); }
  else if (parts.length >= 2) { artist = parts[0]; title = parts[1]; }
  else { title = parts[0] || raw; artist = channel.replace(/\s*-\s*topic$/i, "").trim(); }
  return { title: title.trim(), artist: artist.trim() };
}

export function formatDuration(sec) {
  if (!sec && sec !== 0) return "";
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function escapeHtml(s = "") {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// 頭像：有照片用照片，沒有就用名字第一個字＋漸層
export function avatarHtml(member, size = 32) {
  const name = member?.name || "?";
  const style = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.45)}px`;
  if (member?.avatar) {
    return `<span class="avatar" style="${style}"><img src="${escapeHtml(member.avatar)}" alt=""></span>`;
  }
  return `<span class="avatar" style="${style}">${escapeHtml(Array.from(name).slice(-1)[0] || "?")}</span>`;
}

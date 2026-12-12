// ============================================================
//  ★ 設定檔：只要改這一個檔案就好 ★
//  照著 SETUP.md 的步驟，把下面「請填入」的地方換成你自己的資料。
//  （這些資料放在公開網站上是正常的，安全性靠 Firebase 規則和
//    Google Cloud 的「網站限制」保護，請一定要照 SETUP.md 設定。）
// ============================================================

// 1) Firebase 設定（SETUP.md 第 1 步）
//    在 Firebase 控制台複製的那一段 firebaseConfig，整段貼過來取代下面這段。
export const firebaseConfig = {
  apiKey: "AIzaSyDvolA0sFl2P4nNdUI_kr1FE41grbdXxiA",
  authDomain: "karaoke-1ce43.firebaseapp.com",
  databaseURL: "https://karaoke-1ce43-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "karaoke-1ce43",
  storageBucket: "karaoke-1ce43.firebasestorage.app",
  messagingSenderId: "39107002558",
  appId: "1:39107002558:web:a226c7681408bf544bdeef",
};

// 2) YouTube API 金鑰（SETUP.md 第 2 步）
export const YOUTUBE_API_KEY = "AIzaSyDLStYmIOgdvNS7p4lm5sPw1Rj0vYiy9-s";

// ------------------------------------------------------------
// 以下是進階選項，一般不用改
// ------------------------------------------------------------

// QR Code 有效時間（小時）
export const ROOM_TTL_HOURS = 24;

// 視為「伴唱版」的關鍵字（影片標題或頻道名稱含有其中一個就算）
export const KARAOKE_KEYWORDS = ["伴唱", "KTV", "伴奏", "消音", "karaoke", "卡拉OK", "卡拉ok"];

// YouTube 搜尋結果快取天數（省每日搜尋額度）
export const SEARCH_CACHE_DAYS = 7;

// 是否已填好 Firebase 設定。沒填的話網站會進入「示範模式」，
// 只能在同一台電腦的兩個分頁之間測試。
export const isFirebaseConfigured = !String(firebaseConfig.databaseURL).includes("請填入");
export const isYouTubeConfigured = !String(YOUTUBE_API_KEY).includes("請填入");

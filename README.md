# 點歌平台

和朋友一起唱歌用的網頁點歌系統：電腦／平板開網頁接電視，朋友用手機掃 QR Code 就能點歌、切歌、暫停。

- 歌曲來源：YouTube（優先找 KTV 伴唱版，找不到就播原唱 MV），電視上疊加 [LRCLIB](https://lrclib.net) 的同步歌詞，底部模糊蓋掉影片內原本的字幕
- 即時連動：Firebase Realtime Database（免費方案）
- 網站：GitHub Pages（純靜態網頁，不用架伺服器）

**第一次使用請看 [SETUP.md](SETUP.md)。**

## 頁面

| 檔案 | 用途 |
| --- | --- |
| `index.html` | 電視／播放頁：待機時顯示 QR Code，有歌就全螢幕播放 |
| `remote.html` | 手機遙控頁：加入（頭像＋暱稱）、搜尋點歌、播放控制、待唱清單、設定 |

## 點歌規則

- **點播**：排到清單最後
- **插播**：排在置頂歌曲之後，多首插播依先後順序
- **置頂**：直接排第一首，最新置頂的永遠在最上面
- **切歌**：立刻停掉目前的歌，播下一首
- 點清單裡的歌可以再改成插播／置頂，或刪除

## 程式結構

| 檔案 | 說明 |
| --- | --- |
| `js/config.js` | ★ 唯一需要修改的設定檔（Firebase、YouTube 金鑰） |
| `js/tv.js` | 播放頁邏輯：包廂、YouTube 播放器、KTV 兩行歌詞 |
| `js/remote.js` | 手機頁邏輯 |
| `js/queue.js` | 排序規則、伴唱判斷、影片標題解析 |
| `js/search.js` | LRCLIB 與 YouTube 搜尋（含快取） |
| `js/db.js` | 資料庫存取（Firebase／示範模式） |
| `database.rules.json` | Firebase 安全規則，貼到 Firebase 控制台 |

UI 依照 Figma 檔「點歌平台 UI」實作。

## 更新網站時

改完程式後執行 `sh tools/bump-version.sh`，更新 CSS／JS 網址後面的版本號，手機和電腦才會下載新版，不會卡在舊的快取。GitHub Pages 本身最多快取 10 分鐘，合併後等幾分鐘再重新整理。

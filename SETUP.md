# 設定教學（第一次使用）

照順序做完下面 4 步，就能開始用。每一步都只要用瀏覽器點一點，不用安裝任何程式。
做完第 1、2 步後，**也可以直接把複製到的內容貼給 Claude，請 Claude 幫你填進設定檔**，就不用自己改檔案。

---

## 第 1 步：建立 Firebase（讓手機和電視即時連動）

1. 打開 <https://console.firebase.google.com/>，用你的 Google 帳號登入。
2. 按「**建立專案**」（或「新增專案」）。
   - 專案名稱隨便取，例如 `karaoke`，按「繼續」。
   - 「Google Analytics」**關掉**，按「建立專案」，等它跑完按「繼續」。
3. 左邊選單點「**建構**」→「**Realtime Database**」→ 按「**建立資料庫**」。
   - 位置選「**新加坡 (asia-southeast1)**」（離台灣最近），按「下一步」。
   - 選「**以鎖定模式啟動**」，按「啟用」。
4. 在 Realtime Database 頁面上方點「**規則**」分頁：
   - 把框框裡原本的內容全部刪掉。
   - 打開本專案的 [`database.rules.json`](database.rules.json)，把裡面全部內容複製貼上。
   - 按「**發布**」。
5. 左上角「專案總覽」旁邊的 **齒輪** →「**專案設定**」→ 往下捲到「你的應用程式」→ 點 **`</>`**（網頁）圖示。
   - 應用程式暱稱隨便取，例如 `karaoke-web`。**不要**勾選 Firebase Hosting。按「註冊應用程式」。
   - 畫面會出現一段程式碼，找到 `const firebaseConfig = { ... };` 這段，**把大括號 `{ }` 裡的內容整段複製起來**（裡面要有 `databaseURL` 這一行）。

## 第 2 步：申請 YouTube 搜尋金鑰

1. 打開 <https://console.cloud.google.com/>，上方的專案選單選剛剛建立的 Firebase 專案（同一個名字）。
2. 打開 <https://console.cloud.google.com/apis/library/youtube.googleapis.com>，按「**啟用**」。
3. 打開 <https://console.cloud.google.com/apis/credentials>，按上方「**＋ 建立憑證**」→「**API 金鑰**」，會跳出一串金鑰，先複製起來。
4. **一定要做的保護設定**（避免別人盜用你的額度）：在剛建立的金鑰按「編輯 API 金鑰」：
   - 「應用程式限制」選「**網站**」，按「新增」，填入 `https://eeemiliang.github.io/*`
   - 「API 限制」選「**限制金鑰**」，勾選「**YouTube Data API v3**」
   - 按「儲存」。

> 免費額度：每天約可搜尋 100 次（同樣的搜尋 7 天內會用快取，不重複扣）。每天台灣時間下午 3 點重置。

## 第 3 步：填入設定檔

**最簡單：** 把第 1 步複製的 firebaseConfig 和第 2 步的金鑰貼給 Claude，請它幫你填。

**自己填：**
1. 在 GitHub 打開 [`js/config.js`](js/config.js)，按右上角的 **鉛筆圖示**（Edit）。
2. 把 `firebaseConfig = { ... }` 裡「請填入」的那幾行，換成第 1 步複製的內容。
3. 把 `YOUTUBE_API_KEY = "請填入"` 的「請填入」換成第 2 步的金鑰（保留前後的引號）。
4. 按右上角綠色的「**Commit changes…**」→ 再按一次「Commit changes」。

## 第 4 步：開啟 GitHub Pages（網站上線）

1. 打開 <https://github.com/eeemiliang/karaoke/settings/pages>
2. 「Build and deployment」→「Source」選 **Deploy from a branch**。
3. 「Branch」選 **main**，旁邊資料夾選 **/ (root)**，按「**Save**」。
4. 等 1～2 分鐘，重新整理頁面，上方會出現網址：<https://eeemiliang.github.io/karaoke/>

---

# 怎麼使用

1. 電腦（或平板）用 Chrome 打開 <https://eeemiliang.github.io/karaoke/>，用 HDMI 接到電視，聲音接藍牙喇叭。
2. **先用滑鼠點一下畫面**：會切到全螢幕，也讓瀏覽器允許播放聲音。
3. 朋友用手機掃電視上的 QR Code → 選頭像、取暱稱 → 搜尋點歌。
4. 第一首歌點下去，電視就會自動開始播放。

### 不想每次都要點一下才有聲音？
瀏覽器預設不讓網頁自動播放聲音（沒點過畫面時，歌會先靜音播放）。在播放用的電腦設定一次就好：
1. 在 Chrome 打開點歌網站，按網址列最左邊的 **圖示**（像兩條滑桿）→「**網站設定**」。
2. 找到「**音訊**」（或「聲音」），改成「**允許**」。
3. 回到網站重新整理。以後歌一來就會直接有聲音播放。

### 小技巧
- **免廣告**：播放用的電腦登入有 YouTube Premium 的帳號。
- **字幕比歌聲快？** 手機遙控器 → 右上角齒輪 →「歌詞延遲」往 ＋ 調（只影響原唱 MV＋歌詞的歌）。
- **電視畫面上的控制列**：移動滑鼠就會出現，可以暫停／播放、拖曳時間軸、重唱、切歌、字幕開關、全螢幕。
- **鍵盤**：空白鍵＝暫停／播放、←/→＝倒退／快轉 5 秒、N＝切歌、R＝重唱、L＝字幕開關、F＝全螢幕。
- **去人聲**：YouTube 影片的聲音網頁拿不到，沒辦法自己消音；請選「伴唱版」（預設推薦）。
- 電視頁面**重新整理**不會換 QR Code；**關掉分頁再打開**才會產生新的 QR Code（舊的失效）。
- QR Code 24 小時後失效，沒有歌在播時會自動換新的。

### 還沒設定就想先看看？
沒填 Firebase 設定時，網站會進入「**示範模式**」：在同一台電腦打開電視頁，再另開一個分頁打開手機頁（網址列把 `index.html` 換成 `remote.html?room=...`），就能自己測試。但手機無法連進來，要做完上面的設定才行。

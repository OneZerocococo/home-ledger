# 家用帳本(LINE + Google 試算表)

全部使用免費資源:LINE 官方帳號(Messaging API)、LINE Login / LIFF、Google Apps Script、Google 試算表、GitHub Pages。

```
LINE Rich Menu ─▶ LIFF 網頁(GitHub Pages)─▶ Apps Script Web App ─▶ Google 試算表
LINE 聊天訊息 ─▶ Webhook ──────────────────▶ Apps Script Web App ─▶ Google 試算表
```

## 目錄

```
gas/                 Apps Script 後端(貼進 Apps Script 編輯器)
index.html 等根目錄檔  LIFF 前端(GitHub Pages 直接從根目錄發布)
```

## 權限模型

| 角色 | 可做的事 |
|---|---|
| editor | 新增、修改、刪除、核銷(網頁與聊天指令皆可) |
| contributor | 檢視、新增;只能編輯**自己新增**的項目。不能改別人的、不能刪除、不能核銷/退回待撥 |
| viewer | 看月清單、看待撥款(網頁與聊天指令皆可),不能修改 |

名單放在試算表「設定」工作表,欄位:`userId`、`名稱`、`角色`、`請款通知`。

- `角色` 填 `editor`(含「editor」或「編輯」即可)、`contributor`(含「contributor」「記帳」或「新增」即可)、`viewer`;其他值一律視為 viewer。
- `請款通知` 填「是」的人,在有人新增請款時會收到 LINE 推播(自己記的不會通知自己)。對方必須已加官方帳號為好友。

### 請款推播與免費額度

推播使用 Messaging API 的 Push / Multicast,會計入官方帳號免費方案每月 200 則的額度(每位收件人每次算 1 則)。只通知 1 位會計,等於每月 200 筆請款以內都免費。額度用完時推播會失敗(只記 log),記帳本身不受影響。用量可在 LINE Official Account Manager → 分析 查看。

---

## 安裝步驟

### 第 1 步:Google 試算表 + Apps Script

1. 到 <https://sheets.new> 建一個新試算表,命名為「家用帳本」。
2. 上方選單 **擴充功能 → Apps Script**。
3. 把 `gas/` 裡的四個 `.gs` 檔案內容貼進去(左側「+」新增檔案,檔名與這裡相同即可,副檔名不用打)。預設的 `程式碼.gs` 可以改名為 `Code` 貼上 `Code.gs` 的內容。
4. 左側齒輪 **專案設定** → 勾選「在編輯器中顯示 appsscript.json 資訊清單檔案」→ 回到編輯器把 `gas/appsscript.json` 內容貼上(主要是把時區設為 Asia/Taipei)。
5. 回到編輯器,上方選擇函式 `setup` → 按 **執行**。第一次會要求授權,選自己的 Google 帳號 → 進階 → 前往(不安全)→ 允許。
   執行完試算表會多出「記錄」「類別」「設定」三個工作表。
6. **專案設定 → 指令碼屬性** 新增三個屬性(值等第 2 步拿到後再填也可以):

   | 屬性 | 值 |
   |---|---|
   | `CHANNEL_ACCESS_TOKEN` | Messaging API channel 的長期存取權杖 |
   | `LOGIN_CHANNEL_ID` | LINE Login channel 的 Channel ID |
   | `WEBHOOK_TOKEN` | 自己亂打一串 20 字以上的英數字,例如 `k8Hs2mPq9ZxLw4VbN7cT` |

7. 右上 **部署 → 新增部署作業** → 類型選「網頁應用程式」:
   - 執行身分:**我**
   - 誰可以存取:**所有人**
   - 按部署,複製產生的網址(結尾 `/exec`),這是 **API_URL**。

   > 之後每次修改程式碼都要 **部署 → 管理部署作業 → 編輯 → 版本選「新版本」→ 部署**,網址不會變。

### 第 2 步:LINE Developers

到 <https://developers.line.biz/console/> 用自己的 LINE 帳號登入。

**2-1 建立 Provider**:名稱隨意,例如「家用帳本」。同一個 Provider 下的所有 channel 看到的 userId 是一樣的,所以下面兩個 channel 一定要建在同一個 Provider。

**2-2 Messaging API channel(聊天機器人)**

1. 在 Provider 下 **Create a Messaging API channel**(過程會順便建立一個 LINE 官方帳號)。
2. **Messaging API** 分頁:
   - Webhook URL 填 `API_URL?token=WEBHOOK_TOKEN`,例如
     `https://script.google.com/macros/s/xxxx/exec?token=k8Hs2mPq9ZxLw4VbN7cT`
   - **Use webhook** 打開。
   - 按 Verify 會顯示錯誤,這是正常的(Apps Script 回應時會先轉址,LINE 的驗證工具不接受,但實際訊息都收得到)。
   - 最下方 **Channel access token (long-lived)** 按 Issue,複製到指令碼屬性 `CHANNEL_ACCESS_TOKEN`。
3. 點 **LINE Official Account Manager** 連結 → 設定 → 回應設定:
   - 回應模式:**聊天機器人**
   - 自動回應訊息:**關閉**
   - 加入好友的歡迎訊息:**關閉**(機器人自己會回)
   - Webhook:**開啟**

**2-3 LINE Login channel(LIFF 用)**

1. 同一個 Provider 下 **Create a LINE Login channel**,App types 勾 **Web app**。
2. **Basic settings** 分頁的 **Channel ID** 複製到指令碼屬性 `LOGIN_CHANNEL_ID`。
3. **LIFF** 分頁 → **Add**:
   - LIFF app name:家用帳本
   - Size:**Full**
   - Endpoint URL:先隨便填 `https://example.com`,第 3 步拿到 GitHub Pages 網址後再回來改
   - Scopes:勾 **profile** 與 **openid**
   - Bot link feature:**On (Aggressive)**,並選剛才的官方帳號
   - 建好後複製 **LIFF ID**(格式 `1234567890-AbCdEfGh`)。
4. **重要**:channel 左上角狀態從 **Developing** 改成 **Published**。沒有公開的話,只有你自己能登入,家人會被擋。

### 第 3 步:GitHub Pages(LIFF 前端)

1. 編輯根目錄的 `config.js`,填入 `LIFF_ID` 與 `API_URL`。
2. 把這個專案 push 到 GitHub 的 **public** repo(例如 `home-ledger`)。前端四個檔案(`index.html`、`style.css`、`app.js`、`config.js`)就在根目錄,`gas/` 不影響網頁。
3. Repo **Settings → Pages** → Source 選 **Deploy from a branch**,Branch 選 `main` / `(root)` → Save。
4. 幾分鐘後網址會是 `https://<你的帳號>.github.io/home-ledger/`。
5. 回到 LINE Developers → LINE Login channel → LIFF → 把 **Endpoint URL** 改成這個網址。

### 第 4 步:加入使用者

1. 每位家人用 LINE 加官方帳號為好友,隨便傳一句話。
2. 機器人會回覆對方的 **userId**(`U` 開頭 33 字)。
3. 打開試算表「設定」工作表,一列一人填 `userId`、`名稱`、`角色`(`editor`、`contributor` 或 `viewer`),會計那一列的 `請款通知` 填「是」,把範例列刪掉。
4. 對方再傳一次訊息或打開 LIFF 頁面就能用了。

### 第 5 步:Rich Menu(LINE 下方的按鈕)

到 **LINE Official Account Manager → 聊天室相關 → 圖文選單 → 建立**:

- 版型選 **大型 / 三格**,上傳一張 2500×843 的圖(或用內建範本)。
- 三格動作都選 **連結**,網址分別填:

  | 格子 | 網址 |
  |---|---|
  | 記一筆 | `https://liff.line.me/<LIFF_ID>?page=add` |
  | 清單 | `https://liff.line.me/<LIFF_ID>?page=list` |
  | 請款 | `https://liff.line.me/<LIFF_ID>?page=pending` |
  | 統計 | `https://liff.line.me/<LIFF_ID>?page=stats` |

- 顯示期間設長一點,預設顯示「開啟」,儲存。

---

## 聊天指令

| 輸入 | 效果 |
|---|---|
| `餐飲 120 午餐` | 支出 120,類別餐飲,說明午餐 |
| `120 咖啡` | 類別不在清單就歸「其他」 |
| `收入 薪資 50000` 或 `+50000 薪資` | 收入 |
| `請款 水電 1200 10月電費` | 支出並標記需請款(待撥款),墊付人為記錄者 |
| `餐飲 300 聚餐 10/20` | 補記某天的帳 |
| `本月` / `本月 2026-09` | 月份收支總覽、累計結餘與最近 10 筆 |
| `結餘` | 全部記錄的累計結餘 |
| `待撥款` | 列出待核銷項目,依墊付人分組 |
| `核銷 23` | 將 #23 標記已撥款(僅 editor) |
| `刪除 23` | 刪除 #23(僅 editor) |
| `類別` | 顯示可用類別 |
| `幫助` | 指令說明 |

類別直接在試算表「類別」工作表增減即可,不用改程式。

## 試算表欄位

「記錄」工作表:

| 欄 | 說明 |
|---|---|
| id | 流水號,聊天指令用它指定項目 |
| 日期 | 消費/收入日期 |
| 類型 | 收入 / 支出 |
| 類別 | 對應「類別」工作表 |
| 金額 | |
| 說明 | |
| 記錄者 | 誰記的(名稱) |
| 需請款 | 是 / 否 |
| 墊付人 | 需請款時,錢先由誰出 |
| 請款狀態 | 待撥款 / 已撥款 |
| 撥款日期 | 核銷時自動填 |
| 建立時間 | 自動填 |
| 記錄者ID | 記錄者的 LINE userId,判斷 contributor 能否編輯用(自動填,舊資料空白時改用名稱比對) |

可以直接在試算表手動修改資料,程式每次都讀最新內容。

## 已知限制與注意事項

- **Webhook 無法驗證 LINE 簽章**:Apps Script 拿不到 HTTP header。改用 Webhook 網址帶 `?token=` 做保護,請不要把網址貼給別人。
- **LINE Verify 按鈕會失敗**:Apps Script 回 302 轉址,LINE 的驗證工具不接受,但實際事件都會送達。
- **免費額度**:Messaging API 的「回覆」不限量;每月主動推播 200 則(本專案只用在請款通知)。Apps Script 每天 20,000 次對外請求、90 分鐘執行時間,家用遠遠用不完。
- **LIFF 必須在 LINE Login channel 下**,而且 channel 要 Published,否則家人登入會被拒。
- **ID Token 驗證有 10 分鐘快取**;在「設定」改角色後,最多 10 分鐘生效(或請對方重新開啟頁面)。
- 若之後資料量很大(數萬筆以上)讀取變慢,再考慮把資料層換成 Supabase 等免費資料庫,前端與 LINE 的部分都不用動。

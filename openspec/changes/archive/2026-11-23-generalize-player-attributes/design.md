# Design

## Context

性別欄位目前散在這些地方（2026-11-23 讀程式碼）：

- 資料庫：`users.gender`（目前設定）、`match_seats.gender`（開局快照），migration `0002_gender`。
- 身分：`identity.setGender`、`gendersOf`；`MeResponse.user.gender`。
- API：`PATCH /api/me` 的 `gender`（`male`／`female`／`null`，其他值回 400）；重播回應的 `seatInit: [{ gender }]`。
- 開局：房間開始時 `lobby` 讀出所有真人座位的性別，對局 actor 存進 `match_seats.gender`，並以 `{ gender }` 陣列呼叫 `GameModule.setup` 的第 5 個參數；恢復與重播讀 `match_seats.gender`。
- SDK：`SeatInit = { gender: Gender | null }`。
- 前端：`GenderField`（個人頁與等待中的房間）。
- 驗證遊戲：`games/sample` 的規則讀 `seats[i].gender`。

行為與隱私規則本身是對的（P-ID-11、P-REC-06），問題只是「性別」被寫死。所以這個變更**保留所有既有行為**，只把「性別」換成「遊戲宣告的欄位」。

## Goals / Non-Goals

**Goals:**

- 遊戲能宣告任意數量的單選欄位，平台不認識任何具體欄位。
- 既有的隱私、快照、恢復與重播保證原封不動地套用到所有欄位。
- 驗證遊戲用一個欄位證明整條路徑（設定 → 快照 → setup → 重播）。

**Non-Goals:**

- 非單選的欄位型別（布林、字串、數字）：等有遊戲需要再加（見 Open Questions 1）。
- 跨遊戲共用的平台層玩家資料（例如國籍、慣用語言）：這是另一個問題（見 Open Questions 2）。
- 讓玩家設定「對誰可見」的細項隱私：沿用現有規則，遊戲自己在畫面與事件遮蔽決定公開什麼。
- 欄位值影響配對。

## Decisions

### 1. 欄位宣告放在遊戲模組，只支援單選

`GameModule` 多一個選用的 `playerFields`：每個欄位有 `key`、`options`（字串列表）、說明文字的 i18n key（標題、用途與可見範圍的說明）。沒有宣告就是沒有欄位。選項以字串存放；「未設定」是沒有值，不是一個選項。

- 宣告放在模組而不是套件的 manifest：模組是遊戲規則與平台對話的唯一對象，且前端的 `GameClientModule` 本來就提供字串。manifest 只負責套件載入，不放遊戲語意。
- 只支援單選是為了讓驗證簡單（值必須在選項內）；之後要加型別，是對 SDK 的加法。

### 2. 按遊戲分開保存

資料表 `user_game_attributes(user_id, game_id, key, value)`，主鍵（user_id、game_id、key）。同一個使用者在 A 遊戲與 B 遊戲各有自己的一組，互不影響；清除就是刪列。訪客升級為會員時 user id 不變，所以資料自然保留（與現行 `users.gender` 相同）。

### 3. 座位快照改成 `{ attributes }`

`SeatInit` 從 `{ gender }` 改成 `{ attributes: Record<string, string> }`，只含「該遊戲宣告過、且玩家有設定」的欄位；電腦座位與未設定的欄位不出現（取代原本的 `null`）。對局紀錄存成 JSON（`match_seats.attributes`，取代 `gender` 欄），重播 API 的 `seatInit` 回傳同一份。快照寫入時只保留宣告過的鍵，所以遊戲之後改掉宣告也不會讓舊快照在重播時出現未知鍵。

這是破壞性變更：`SDK_VERSION` 1 → 2，遊戲套件 `format` 隨之遞增，平台只載入 `format` 等於 2 的套件（現有機制）。不留 `gender` 相容欄位：這個 repo 沒有線上遊戲，唯一要搬的霧港由它自己改。

### 4. 資料遷移

migration `0003_player_attributes`：

- 建立 `user_game_attributes`、在 `match_seats` 新增 `attributes`（JSON 文字，預設 `{}`）。
- 把既有 `users.gender` 複製成（game_id＝`fogport`、key＝`gender`）的列；把既有 `match_seats.gender` 轉成 `attributes = {"gender": …}`（`null` 轉成 `{}`），再刪除舊欄位。
- 這個 repo 沒有部署過，所以這只是給「把霧港的資料庫搬過來」的情境用；平台不依賴 `fogport` 這個 id 存在（沒有這款遊戲時列照樣保留，只是沒有人讀）。

遷移要用既有 migration 測試的模式（建立舊結構的資料，升級後比對）。

### 5. API 形狀

- `PATCH /api/me`：`{ name?, attributes? }`，`attributes` 是 `{ [gameId]: { [key]: value | null } }`，`null` 清除；遊戲或欄位不存在、值不在選項內都回 400 `bad-request`；沒給的欄位維持原值；任何一項不合法整個請求失敗，其他欄位也不變（沿用現行暱稱與性別的語意）。
- `MeResponse.user.attributes`：`{ [gameId]: { [key]: value } }`，只有本人看得到。
- 公開設定（`PublicConfig` 的遊戲資訊）帶出每款遊戲的欄位宣告，前端據此產生表單；欄位的標題與說明字串在遊戲的前端 `messages` 裡。

### 6. 隱私規則逐字沿用

`UserPublic`、`/api/users/:id`、排行榜、房間座位、對局的公開座位資訊都不含任何玩家資料欄位。快照裡的欄位會交給遊戲，是否公開由遊戲在畫面與事件遮蔽決定；賽後重播會帶出快照（視為可接受，與 P-ID-11 一致），說明文字要寫清楚。

## Risks / Trade-offs

- [SDK 破壞性變更，所有遊戲要重新建置] → 目前只有驗證遊戲；`format` 檢查會讓舊套件被跳過並記 log，而不是載入後出錯。
- [資料遷移出錯會弄丟性別資料] → migration 測試涵蓋「有值、未設定、電腦座位」三種資料；down 遷移還原舊欄位（只對 `fogport` 的 `gender` 有意義，其餘欄位會被丟棄，文件註明）。
- [遊戲改掉欄位宣告後，玩家已存的值變成孤兒] → 讀取時只看目前宣告的欄位與選項，不在宣告內的列忽略、不刪除。
- [`fogport` 這個寫死的 id 出現在 migration] → 只出現在 migration 的資料搬移，程式碼其他處不認識它。

## Open Questions

審查 spec 時請決定（括號是我的預設，已寫進 spec）：

1. **欄位型別**：只做單選（預設）。katan 或之後的遊戲若需要布林或字串，再另開變更。
2. **範圍**：每款遊戲各自一組（預設）。若你想要「平台層的玩家資料」（所有遊戲共用，例如國籍），需要另一套設定與隱私規則，建議另開變更，不在這裡做。
3. **SDK 相容**：直接 `format` 2、不留 `gender` 相容欄位（預設）。若要讓霧港在 SDK 2 上線前還能跑，需要保留 `gender` 一個版本。
4. **既有資料**：migration 把 `users.gender` 搬成 `fogport` 的屬性（預設）。若霧港搬過來時由你手動處理，可以刪掉這段、少一個寫死的 id。

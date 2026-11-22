# Proposal

## Why

平台帳號目前內建「性別」欄位（Fogport P-ID-11）：`users.gender`、`PATCH /api/me` 的 `gender`、開局座位快照的 `gender`、SDK 的 `SeatInit.gender`、個人頁的 `GenderField`。這是霧港一款遊戲的需求，卻長在平台核心上；每多一款遊戲需要別的玩家資料（慣用顏色、陣營偏好……），就要再改一次平台與 SDK。要讓多款遊戲共用平台，這個欄位必須一般化成「遊戲宣告它需要哪些玩家資料，平台負責保存、設定介面、開局快照與隱私」。

## What Changes

- 遊戲在模組中宣告玩家資料欄位（鍵、單選選項、說明文字）；平台在個人頁與等待中的房間依宣告產生設定介面，沒有宣告欄位的遊戲不顯示任何設定。
- 玩家資料按遊戲分開保存；訪客與會員都能設定、隨時修改或清除，只能選遊戲宣告的選項。
- 開局時把每個座位的玩家資料快照進對局紀錄，並以同一份快照呼叫遊戲的開局；恢復、重播、重算只用快照（遷移 Fogport P-REC-06 並一般化）。
- 隱私規則沿用 P-ID-11：只有本人看得到自己的設定，不出現在公開個人頁、排行榜、房間座位、對局的公開座位資訊，也不影響配對。
- **SDK 契約破壞性變更**：座位快照從 `{ gender }` 改成 `{ attributes }`，`SDK_VERSION`（遊戲套件 `format`）1 → 2，所有遊戲要重新建置。驗證遊戲跟著改。
- **API 變更**：`PATCH /api/me` 的 `gender` 改成 `attributes`；`MeResponse.user.gender` 改成 `user.attributes`；重播的 `seatInit` 形狀改變。
- **資料遷移**：`users.gender`、`match_seats.gender` 改存成通用的欄位（見 design 第 4 點）。
- 遷移 Fogport P-ID-11 與 P-REC-06 成 `id` 與 `rec` spec（ID-11、REC-06），並在 `sdk` spec 新增 SDK-06。

## Capabilities

### New Capabilities

- `id`：身分與玩家資料。這次只納入玩家資料欄位（ID-11 系列）；其他 P-ID 條目之後改到時再遷移。
- `rec`：對局紀錄。這次只納入開局座位快照（REC-06 系列）；變更 4 之後會再加入其他條目。

### Modified Capabilities

（無。`sdk` 是變更 9 建立的，在它 archive 之前，這裡以 ADDED 新增 SDK-06，不修改既有條目；SDK-01a 當初就寫成通用的座位快照，不需要改。）

## Impact

- 協定：`MeResponse`、`PATCH /api/me`、重播回應、公開設定（遊戲的欄位宣告）。
- SDK：`GameModule` 多一個選用的欄位宣告、`SeatInit` 改形狀、`SDK_VERSION` 遞增；契約檔（`contracts/`）重新產生。
- 平台程式碼：身分模組、開局流程（房間 → 對局）、對局紀錄與重播、資料庫 migration。
- 前端：個人頁與等待中房間的 `GenderField` 換成依宣告產生的通用表單，繁中與英文字串由遊戲提供。
- 驗證遊戲：宣告一個欄位（取代性別），規則改讀 `attributes`。
- 依賴變更 9（`sdk` spec 要先存在，SDK-06 才有地方合併）；變更 9 archive 之前，這個變更只能提案，不能 archive。
- 沒有部署過這個 repo 的資料庫；既有資料只存在於 Fogport 的資料庫，遷移方式見 design 第 4 點。

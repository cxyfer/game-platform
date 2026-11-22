# Proposal

## Why

戰績、積分與（之後的）成就現在各自從不同地方寫入：對局 actor 在指令 commit 的 tx 裡直接讀遊戲的 `outcome`，寫 `match_seats`、再呼叫積分計算；對局作廢時（所有真人離線）什麼紀錄都沒有；個人戰績把霧港的「陣營」「人物」兩個統計鍵寫死在平台裡；積分用「結算當下的賽季」決定天梯，換季與結算的先後沒有任何紀錄，所以積分無法重算。ADR-0003 決定讓**結算報告成為唯一的出口**：戰績、積分、成就都只從報告算出，寫在同一個交易裡，可以從歷史報告重算。這個變更把報告與結算流程建立起來，為成就（變更 5）與外接遊戲伺服器（變更 6）鋪路。

## What Changes

- 新增**結算報告**：每場由平台執行的對局結束時產生一份報告（內容見 `report` spec）；正常結束依遊戲結果產生，所有真人離線而中止時產生「作廢」報告，每個座位的結果是「無結果」。報告是有版本的契約（`format` 從 1 起，獨立於 `SDK_VERSION`），由 zod 定義，**本變更建立 `contracts/` 目錄與產生腳本**，並在 CI 加上「重新產生後 diff 為空」的檢查。
- 新增**結算流程**：同一個交易內寫報告、戰績投影與積分；同一場對局只接受一份報告（相同內容重送回傳原結果、不同內容拒絕）；每份報告取得全平台遞增的結算序號與結算時間；積分變化保存結算前後的積分。
- 積分局的**天梯與賽季在開局時決定**並寫進報告（REPORT-02a），結算不再看「當下的賽季」。換季記錄成「換季紀錄」，與報告共用同一個結算序號；平台可以依序號從歷史報告與換季紀錄重算積分（管理員操作，預設只比對不寫入）。
- 遊戲在模組中**宣告統計鍵**（鍵、種類：類別或數值、說明文字）。報告裡出現未宣告的鍵或種類不符的值時，結算入口整份拒絕；平台自己組報告時（託管模組）改為丟棄並記錄錯誤，不讓遊戲的 bug 卡住對局。**SDK 契約變更**：`SDK_VERSION` 2 → 3。
- 個人戰績改從報告算出，並把寫死的「陣營／人物」一般化成「遊戲宣告的類別統計鍵」；作廢的對局只出現在最近對局清單，不計入總局數與勝率。**API 變更**：`ProfileResponse` 的 `byFaction`、`byCharacter` 改成 `byStat`，`recent[].faction` 移除。
- 報告永久保存，不受休閒局 90 天清除的影響（遷移 Fogport P-REC-05 並修改）；對局分類（真人對戰或其他）依開局的座位組成記在報告裡，供成就分開累計。
- 遷移 Fogport P-RATE-01～08 與 P-REC-05，成為新的 `rate` spec 與 `rec` spec 的條目。
- **不在這個變更**：外接遊戲伺服器的報告送入、簽署與座位名單比對（ROADMAP 草稿的 REPORT-11，以及 REPORT-01 的外接半句）移到變更 6；成就（變更 5）；舊資料回填（見 design Open Questions 2）。

## Capabilities

### New Capabilities

- `report`：結算報告的內容、契約版本、結算入口（驗證、冪等、原子性、序號）、作廢報告、對局分類、積分重算。
- `rate`：積分與排行榜（遷移 P-RATE）。

### Modified Capabilities

（無 MODIFIED。`rec` 與 `sdk` 以 ADDED 新增條目：`rec` 新增 REC-05、REC-05a；`sdk` 新增 SDK-07 系列。）

## Impact

- 協定：新增 `MatchReport` 契約（`@platform/protocol`）與 `contracts/match-report.schema.json`；`ProfileResponse` 改形狀；公開設定（遊戲資訊）帶出統計宣告；`match.end` 的訊息不變。
- SDK：`GameModule` 多一個選用的 `statKeys`；`SDK_VERSION` 遞增為 3；測試工具多一項統計檢查；驗證遊戲宣告 `score`（數值）。
- 資料庫：migration `0004_match_reports`：新增 `match_reports`、`report_seats`、`season_changes`、`platform_counters`；`matches` 加 `ladder_id`；`rating_events` 加 `seq`、`games_after`。`match_seats.result`、`team`、`stats` 不再寫入（保留欄位，不刪除；見 design 第 8 點）。
- 平台程式碼：對局 actor 的結束與作廢流程、`rating.ts`（拆成純計算與資料庫寫入）、`records.ts`（個人戰績、保存期限）、管理員 API。
- 前端：個人頁的「各陣營／各人物」換成依統計宣告產生的分項；對局結果對話框不變。
- CI：新增契約檔重新產生後 diff 為空的檢查。
- 沒有部署過這個 repo 的資料庫；舊資料處理見 design Open Questions 2。

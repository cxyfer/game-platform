# Proposal

## Why

戰績、積分都已經從結算報告算出（變更 4），成就是 ADR-0003 說好的第三個產出，也是平台的必備功能：遊戲成就（遊戲宣告）與跨遊戲的平台成就，包含累計型。Fogport 沒有成就，這是全新的領域，沒有舊章節要遷移。

## What Changes

- 新領域 `ach`：成就由「計數器、累計方式、分級門檻」定義；累計方式有累計、單局最佳、次數、連續，平台成就另有去重計數（玩過的遊戲數、活躍天數）。成就只在對局結算時計算，與結算同一個交易，同一場對局重複結算不會重複累計。
- 計數器依對局分類（`versus`／`other`，REPORT-07）分開累計：每個成就宣告它看哪些分類。
- 解鎖紀錄另外保存（級別、觸發的對局、解鎖時間＝結算時間）；成就定義改變後可以從歷史報告重算，結果與既有解鎖取聯集，不撤銷。啟動時若成就定義與上次不同，先完成重算再接受結算。
- 個人頁顯示成就與進度；對局結束時只通知該玩家自己本局解鎖的成就（`match.end` 多一個欄位）。
- 遊戲模組可以宣告成就（`GameModule.achievements`）；載入時檢查宣告的合法性；**`SDK_VERSION` 3→4**。
- 平台宣告五個成就：總局數、勝場數、真人對戰勝場數、玩過的遊戲數、活躍天數；範例遊戲宣告兩個。

## Capabilities

### New Capabilities

- `ach`：成就的定義、計算、解鎖紀錄、重算、個人頁與結算通知。

### Modified Capabilities

（無 MODIFIED。`sdk` 以 ADDED 新增 SDK-08、SDK-08a、SDK-08b。）

## Impact

- 契約：`GameModule` 多一個選填欄位（SDK 契約，`SDK_VERSION` 遞增為 4）；WebSocket 的 `match.end` 與 `ProfileResponse` 各多一個欄位。報告契約不變（`format` 仍是 1）。
- 資料庫：新增 `achievement_progress`、`achievement_unlocks`、`achievement_meta` 三張表（migration 0005）。
- 平台程式碼：新模組 `achievements`；`settleReport` 的第 7 步；`MatchActor` 的結束通知；伺服器啟動流程。
- 既有的 SDK-07b 寫的是「遞增為 3」，那是歷史上那次變更的結果，不需要修改（舊格式 2 的套件在平台支援 4 時仍然被跳過）；測試裡把「目前是 3」的斷言改成大於等於 3。
- 不在範圍內：變更 4 之前沒有報告的歷史不計入成就（與 RATE-08 一致）；換季紀錄不產生成就（ADR-0003）；遊戲宣告的成就不開放去重計數（見 design）。

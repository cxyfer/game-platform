# Proposal

## Why

ADR-0002 第 5 點：由平台執行的對局（託管模組）要有存檔續玩，分成多種層級，遊戲宣告支援哪一種。katan 這類打得久的遊戲需要「停下來、以後接著打」。現在對局只有打完或「所有真人離線 10 分鐘後作廢」兩種結局。

## What Changes

- 遊戲在模組裡宣告續玩層級：不支援（預設）或暫存續玩；「補位續玩」是保留的名稱，宣告它的套件被拒絕。遊戲套件格式版本與 `SDK_VERSION` 遞增為 5。
- 暫存：支援暫存的遊戲的**休閒局**，所有沒離開房間的真人在線並同意後可以暫存；所有真人離線超時改為自動暫存（原本作廢）。積分局不能暫存。暫存時停止計時、保存狀態、關閉房間，不產生報告，也不算進行中的對局。
- 續玩：座位上的真人從個人頁看到暫存中的對局並發起續玩，所有人進到同一間續玩房、準備後開始；從暫存時的狀態繼續（同一個對局 id、時間銀行不補滿）。
- 保存期限：預設 30 天（可設定），到期結算作廢報告。
- 紀錄：標記暫存與續玩的時間與原因，重播呈現為同一場對局；暫存中不提供 seed 與重播。
- **遷移舊章節**（`CLAUDE.md` 開發流程第 6 點）：`match` 的 MATCH-01～06（對局 actor）、MATCH-20～24（斷線與代打），新領域 `pkg` 的 PKG-01～05（遊戲套件）。遷移時補上缺少的測試，舊文件該章標註已遷移。

## Capabilities

### New Capabilities

- `pkg`：遊戲套件的發佈與載入（從 Fogport `sdk/GAME_MODULE.md` §9 遷移）。

### Modified Capabilities

（無 MODIFIED：MATCH-01～06、20～24 原本不在主 spec，以 ADDED 帶新行為遷移。）

- `match`：ADDED 遷移的 MATCH-01～06、20～24，與新的 MATCH-30～38。
- `sdk`：ADDED SDK-09、09a、09b。
- `rec`：ADDED REC-07。

## Impact

- 資料庫：migration 0007（`matches.suspended_at`、`match_suspensions`）。
- 契約：`SDK_VERSION` 4→5；訊息協定新增 `match.suspend`、`match.suspend.state`、`match.suspended`；新增 `POST /api/matches/:id/resume`、`GET /api/me/suspended`；重播回應多 `suspensions`。報告 `format` 與外接協定不變。
- 平台程式碼：對局 actor 的暫存與表決、`MatchManager` 的續玩、房間的續玩房、定期到期作廢、前端（暫存提案、個人頁的暫存清單與續玩）。
- 不在範圍內：補位續玩（katan 接入時決定）、遠端規則服務（變更 8）、外接遊戲（沒有平台 actor）。

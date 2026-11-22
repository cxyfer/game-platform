# Proposal

## Why

平台目前強制每個待決行動都有截止時間（Fogport P-MATCH-10），時間到就替玩家送出逾時指令。這適合積分局與隱藏資訊遊戲，但 katan 這類朋友間輕鬆玩的桌遊需要「慢慢想」的選項。這也是第一個走完整 SDD 流程的行為變更，用來驗證中文 spec、需求編號與追溯檢查是否順手。

## What Changes

- 計時檔位新增「不計時」，與快速、標準、從容並列，只能用在休閒房。
- 不計時對局中，待決行動沒有截止時間、不使用時間銀行，系統不會因為時間替玩家送出逾時指令。
- 不計時對局的回應窗口沒有截止時間，等到所有有資格的座位都提交才關閉；最短持續時間仍然適用，避免洩漏「沒人能回應」。
- 積分房不能設成不計時。
- 斷線代打（Fogport P-MATCH-20～24）不變：不計時對局中斷線的玩家，過了寬限期一樣由電腦代打。
- 把 Fogport 平台 SPEC §5.2「計時與回應窗口」遷移成 `match` spec，編號保留數字（P-MATCH-10 → MATCH-10）。
- **API 變更**：房間設定的計時檔位多一個值 `untimed`。不保證部署前已開啟的舊分頁能正確顯示這個值，處理方式見 design 第 5 點。

## Capabilities

### New Capabilities

- `match`：對局進行中的行為。這次先納入計時與回應窗口（MATCH-10～18）；對局 actor（§5.1）與斷線代打（§5.3）等之後改到時再遷移進同一個 spec。

### Modified Capabilities

（無，`openspec/specs/` 目前是空的）

## Impact

- 平台程式碼：房間設定的驗證、對局 actor 的計時與回應窗口、推播的 `deadlines`／`banks`。
- 協定：`RoomSettings.timing` 的列舉新增 `untimed`。這是平台與瀏覽器之間的 API，不影響遊戲 SDK 的 `GameModule` 介面；遊戲仍要實作 `onTimeout`，因為電腦代打與斷線代打會用到。
- 前端：房間設定表單多一個選項，以及繁中、英文字串；不計時對局不顯示倒數。
- 依賴變更 1（`extract-platform-from-fogport`）：要先有平台程式碼與驗證遊戲。

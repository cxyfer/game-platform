# Tasks

## 1. 測試工具與統計檢查

- [x] 1.1 先寫失敗的測試：[SDK-07d] 空的隊伍代號、65 字元的隊伍代號、65 字元的類別統計值都被 `fuzz` 抓到並回報 seed；再在 `@platform/game-sdk` 加上常數 `REPORT_TEXT_MAX`，把類別值長度納入 `statProblems`（違規種類 `length`），`fuzz` 加上隊伍代號檢查；另加測試確認 `REPORT_TEXT_MAX` 與報告契約的上限相同；用 `pnpm test` 確認通過

## 2. 載入檢查

- [x] 2.1 先寫失敗的測試：[SDK-07c] 過長的統計鍵名稱、重複的統計鍵、過長的規則版本、空的規則組 id 的套件都被跳過並記錄錯誤、其他遊戲照常上架；再改 `checkServerEntry`；用 `pnpm test` 確認通過

## 3. 報告組裝

- [x] 3.1 先寫失敗的測試：[REPORT-04b] 用結果帶空隊伍代號與 65 字元類別值的遊戲，確認對局目前卡住（終局 commit 失敗），再修正為對局結束、報告正規化、有錯誤 log；[REPORT-04c] 病態的規則組家族退回作廢報告且通過結算；再改 `buildReport`（正規化與自檢）；用 `pnpm test` 確認通過

## 4. 收尾

- [x] 4.1 跑 `pnpm typecheck && pnpm test && pnpm build && pnpm e2e && pnpm contracts:check`、`openspec validate --all --strict`、`pnpm trace`，全部通過；archive 後確認 `report` 多了 REPORT-04b、04c，`sdk` 多了 SDK-07c、07d

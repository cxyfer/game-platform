# CLAUDE.md

本檔記開發流程的方式與 spec 規則。全域規則見 `~/.claude/CLAUDE.md`。

## 開發流程

採 SDD（spec-driven development），用 OpenSpec 管理 spec。

1. **spec 先行**：行為變更先改 spec，再寫程式；spec 是需求的唯一來源。
2. **一個變更走完整流程**：explore（可選）→ propose → 使用者審 spec 差異 → apply（測試先行）→ 驗證 → 合併後 archive。
3. **審查關卡**：使用者審過 spec 差異與契約變更前，不寫實作程式碼。
4. **測試對應 spec**：測試要能追溯到 spec 的需求，由 CI 檢查（見「追溯」）。
5. **契約單一來源**：平台與遊戲之間的契約由程式內的 schema 產生（見「契約」）。
6. **舊文件只當素材**：Fogport 的舊 spec 不整批轉換，只遷移要動的領域，並在舊文件該章標註已遷移，避免兩份來源並存。
7. **不假設未建立的東西存在**：缺少的目錄、腳本、CI 先回報，不當作已存在。

## Spec 規則

### 格式

- 需求與情境寫在 `openspec/specs/<domain>/spec.md`，變更寫在 `openspec/changes/<name>/`；情境用 Given/When/Then，不另外維護 `.feature`。
- 繁體中文敘述；`### Requirement:`、`#### Scenario:` 標題、`SHALL`／`MUST`、`GIVEN`／`WHEN`／`THEN` 保持英文（OpenSpec 驗證依賴英文結構）。
- 一條需求一個 `SHALL`；有多個子句就拆開，編號加字母（`MATCH-20a`）。
- 只寫可觀察的行為，不寫函式庫、類別名稱、實作步驟（放 `design.md`、`tasks.md`）；每條需求至少一個能寫成自動化測試的情境。
- 涉及 API、契約、跨 repo 的變更用完整 spec，其餘用輕量 spec。

### 編號

- 需求標題以編號開頭：`### Requirement: ROOM-04 房主離開時移交`。
- 格式 `<領域>-<兩位數>`，領域代號對應 `openspec/specs/` 的資料夾；舊文件的編號（如 P-ROOM-04）遷移時保留數字。
- 實測（變更 2 `make-turn-timer-optional`，2026-11-22）：標題帶編號的 ADDED 需求，archive 時正常合併成 `openspec/specs/match/spec.md`（20 條，標題原樣保留，`openspec validate --all --strict` 與 `pnpm trace` 都通過）。
- 實測（變更 3 `generalize-player-attributes`，2026-11-23）：對已存在的 `sdk` spec 用 ADDED 新增帶編號的需求，archive 合併正常（`sdk` 由 10 條變 13 條）；delta 裡的 `## Purpose` 在 spec 已存在時會被忽略並警告，要改 Purpose 直接改主 spec。
- 實測（變更 4 `add-match-report`，2026-11-23）：ADDED 建立新 spec（`report` 17 條、`rate` 11 條）正常；對既有的 `rec`、`sdk` 用 ADDED 新增帶編號的需求，archive 合併正常（`rec` 由 3 條變 5 條、`sdk` 由 13 條變 16 條）；delta 的 `## Purpose` 在新 spec 會被採用。這個變更沒有 MODIFIED。
- 實測（變更 `harden-hosted-report`，2026-11-23）：對既有的 `report`、`sdk` 用 ADDED 各新增 2 條帶編號的需求，archive 合併正常（`report` 由 17 條變 19 條、`sdk` 由 16 條變 18 條）；一樣沒有 MODIFIED。
- 實測（變更 5 `add-achievements`，2026-11-23）：ADDED 建立新 spec（`ach` 24 條）正常；對既有的 `sdk` 用 ADDED 新增 3 條帶編號的需求，archive 合併正常（`sdk` 由 18 條變 21 條）；這個變更也沒有 MODIFIED（SDK-07b 寫的「遞增為 3」是歷史上那次變更的結果，不改）。
- 實測（變更 6 `add-external-game-servers`，2026-11-23）：ADDED 建立新 spec（`ext` 17 條）正常；對既有的 `report` 用 ADDED 新增 4 條帶編號的需求（REPORT-11、11a、11b、11c），archive 合併正常（`report` 由 19 條變 23 條）；這個變更也沒有 MODIFIED。
- 實測（變更 7 `add-suspend-resume`，2026-11-23）：ADDED 建立新 spec（`pkg` 5 條，delta 的 `## Purpose` 被採用）正常；對既有的 `match` 用 ADDED 新增 24 條帶編號的需求（舊文件遷移的 MATCH-01～06、20～24，加上新的 30～38），對 `sdk` 新增 3 條（SDK-09、09a、09b）、對 `rec` 新增 1 條（REC-07），archive 合併正常（`match` 由 20 條變 44 條、`sdk` 由 21 條變 24 條、`rec` 由 5 條變 6 條）；這個變更也沒有 MODIFIED。
- 實測（變更 `harden-login`，2026-12-01）：對既有的 `id` 用 ADDED 新增 54 條帶編號的需求（舊文件遷移的 ID-01～10 系列與 ID-12 系列，含新的 03b、04b～04t、07c、07d、08b、09b～09g、12a、12b），archive 合併正常（`id` 由 4 條變 58 條）；Purpose 先在主 spec 直接改寫，archive 時保留，但 `## Purpose` 與 `## Requirements` 之間的空行被吃掉，手動補回；這個變更也沒有 MODIFIED。
- 實測（變更 `sdk-v6-hosted-extensions`，2026-12-04）：ADDED 建立新 spec（`bot` 6 條，delta 的 `## Purpose` 被採用）正常；對既有的 `sdk`、`match` 用 ADDED 新增帶編號的需求，archive 合併正常（`sdk` 由 24 條變 35 條、`match` 由 44 條變 53 條，總計 +26 條），`## Purpose` 與 `## Requirements` 之間空行完整保留；這個變更沒有 MODIFIED。
- 實測（變更 `platform-multi-game-shell`，2026-12-04）：ADDED 建立新 spec（`room` 18 條、`chat` 4 條，delta 的 `## Purpose` 被採用）正常；對既有的 `pkg`、`rate` 用 ADDED 新增帶編號的需求，archive 合併正常（`pkg` 由 5 條變 9 條、`rate` 由 11 條變 14 條，總計 +29 條），`## Purpose` 與 `## Requirements` 之間空行完整保留；這個變更沒有 MODIFIED。
- 實測（變更 `bot-recheck-attempt`，2026-12-04）：首次使用帶編號標題的 MODIFIED（`SDK-12a`），archive 比對精準就地更新需求本文並附加上新增情境（無重複條目），`sdk` 條數維持 35 條不變，`## Purpose` 與 `## Requirements` 之間空行完整保留（`openspec validate --all --strict` 通過）。
- 實測（變更 `add-card-game-template`，2026-12-09）：ADDED 建立新 spec（`cardkit` 24 條，delta 的 `## Purpose` 被採用）正常；對既有的 `pkg` 用 ADDED 新增 1 條帶編號的需求（`PKG-06d`，`pkg` 由 9 條變 10 條），總計 +25 條，`## Purpose` 與 `## Requirements` 之間空行完整保留（`openspec validate --all --strict` 13/13 與 `pnpm trace --base origin/main` 292/292 皆通過）；這個變更沒有 MODIFIED。

### 追溯

- 測試標題帶需求編號：`[ROOM-04] 房主離開時移交給最早入座的真人`。
- CI 檢查（`pnpm trace`，見 `scripts/traceability/`）：spec 裡每個編號至少有一個測試引用；測試引用的編號必須存在於 spec。
- 規則與計算類（積分、成就）用 vitest 加 `fast-check`；跨頁面流程用 Playwright。

### 契約

- zod schema 是單一來源；JSON Schema、OpenAPI、AsyncAPI 由腳本產生，不手改；CI 以「重新產生後 `git diff` 為空」檢查。
- 契約有版本，和 SDK 的 `format`／`SDK_VERSION` 對應；改動契約要遞增版本並走完整 spec。
- 遊戲 repo 依賴有版本的 SDK 與契約，不直接 import 平台內部程式碼。

## Git

- 一個變更對應一個 worktree、一個 PR；變更資料夾與程式碼放在同一個 PR。
- 其餘沿用全域規則；本專案尚未授權自動 merge，須使用者明確授權。

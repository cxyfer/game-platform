# Proposal

## Why

平台目前雖已將《霧港》抽離為驗證遊戲（`sample`），但多處外殼介面、樣式載入、設定驗證與套件發佈流程仍隱含「單一遊戲」或「霧港專屬」假設，阻礙外部遊戲 repo（如預定於 `0.5.0` 接入的 `katan` 託管模組）在獨立開發與正式部署時順暢掛載：

1. **套件無法跨 repo 消費**：`@platform/game-sdk`、`@platform/ui-kit` 與 `@platform/game-build` 皆為 `"private": true`、無 SemVer 版本且只透過 `workspace:*` 引用原始碼。
2. **全站樣式表注入造成跨遊戲／平台污染**：伺服器在 `index.html` 開機將所有已安裝遊戲的 CSS 注入 `<head>`，一旦接載樣式複雜的 3D/SVG 遊戲（如 `katan`），會覆蓋平台頁樣式或互相干擾。
3. **房間設定與快速配對缺口**：房間設定表單僅支援扁平規則組與布林開關（無法呈現多規則組分組、`setupMode`／`orderMode` 等單選列舉，亦不隨規則組切換重設選項或過濾可用電腦等級）；大廳快速配對前端與後端均漏檢規則組是否允許積分局，且未限制快速配對資格時將導致規則組碎池。
4. **結算、對局工具列與快捷短語殘留霧港假設**：結算對話框硬編碼「身分／人物」欄位與霧港陣營色彩而忽略遊戲宣告的 `statKeys`；對局畫面無條件顯示「自動略過所有回應」開關；聊天快捷短語寫死霧港狼人殺用語，無法由遊戲自訂。
5. **純休閒遊戲賽季與排行榜錯亂**：平台啟動時對全休閒遊戲仍建立空白賽季，公開設定未依遊戲分開回報賽季，排行榜對無積分遊戲直接回 404。

## What Changes

- **跨 repo 套件發佈**：為 `@platform/game-sdk`、`@platform/ui-kit`、`@platform/game-build` 補齊 SemVer 版本、建置產物與型別宣告，支援發佈至 GitHub Packages 供外部遊戲 repo（含 `katan` `0.5.0`）依版本消費。
- **按遊戲生命週期載入樣式表**：改為只把遊戲資產清單寫入頁面，僅在進入該遊戲對局或重播畫面時掛載其樣式表、離開時卸載（與遊戲端 `.katan-table-root` 封裝雙管齊下）。
- **多遊戲外殼與設定一般化**：
  - 規則組依遊戲宣告之分組歸類顯示；
  - 房間設定支援單選列舉型選項、依規則組過濾與切換重設、依規則組過濾電腦難度、採用規則組預設計時檔位與預設選項；
  - 快速配對前後端強制檢核積分與配對資格；
  - 結算畫面移除霧港硬編碼，改依遊戲宣告之統計鍵動態呈現並支援遊戲自訂結算摘要插槽；
  - 對局畫面依遊戲宣告決定是否顯示自動略過開關；
  - 聊天預設快捷短語收斂為通用中性用語並支援遊戲專屬快捷短語清單。
- **無積分局遊戲的賽季與排行榜隔離**：純休閒遊戲啟動時不建空白賽季、公開設定依遊戲回報進行中賽季、排行榜與管理頁隱藏或標示無積分局遊戲。
- **遷移舊章節**（依 `CLAUDE.md` 開發流程第 6 點）：遷移 `docs/legacy/fogport/platform/SPEC.md` §4（`P-ROOM-01～10` → `ROOM-01～10`）與 §10（`P-CHAT-01～03` → `CHAT-01～03`），補齊追溯測試並標註舊文件已遷移。

## Capabilities

### New Capabilities

- `room`：房間管理、規則組設定、電腦補位與快速配對（遷移自 `P-ROOM-01～10` 並新增 `ROOM-11` 系列）。
- `chat`：房間文字聊天、頻率限制、靜音、通用與遊戲專屬快捷短語、檢舉與停權（遷移自 `P-CHAT-01～03` 並新增 `CHAT-02a`）。

### Modified Capabilities

（僅使用 `ADDED` 增量需求，不使用 `MODIFIED`。）

- `pkg`：ADDED `PKG-06` 系列（按遊戲掛載／卸載樣式表、開發套件發佈格式、動態統計結算與自訂摘要插槽、自動略過開關顯示控制）。
- `rate`：ADDED `RATE-03a` 系列（無積分遊戲不建空白賽季、公開設定依遊戲回報賽季、排行榜與管理頁處理無積分遊戲）。

## Impact

- **前置依賴**：依賴 `sdk-v6-hosted-extensions` 變更所擴充的 `RulesetDef` 欄位（`groupKey`、`botLevels`、`defaultTiming`、`quickMatchEligible`）與 `SDK_VERSION = 6`。
- **平台程式範圍**：`packages/game-sdk`、`packages/ui-kit`、`packages/game-build`、`packages/protocol`、`packages/platform-core`、`apps/server`、`apps/web` 與發佈／建置腳本。
- **契約與相容性**：新增 `PublicConfig`、`GameClientModule` 選用欄位與通用預設快捷短語；對既有的 `games/sample` 維持向後相容（更新對應 i18n 與測試）。
- **目標對接遊戲**：`katan` **`0.5.0`**（於獨立 repo 消費發佈版 `@platform/*` 套件並實作 `<KatanTable />` 與 `packages/platform-bundle`）。
- **不在範圍內**：補位續玩（`substitute`）、線上玩家投票即時 `abandon`、遠端規則服務（變更 8）、`katan` 初版基本版以外的擴充規則組。

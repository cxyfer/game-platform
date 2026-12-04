# Design

## Context

本變更配合 `sdk-v6-hosted-extensions`（`SDK_VERSION` 5→6），補齊平台前端外殼、房間／配對／聊天契約與跨 repo 套件發佈管線，讓平台能在不引入遊戲程式碼（維持雙 repo 與 `PolyForm-Noncommercial-1.0.0` 授權邊界）的前提下，同時託管 `sample`、`katan`（目標版本 **`0.5.0`**）與後續遊戲。

**遷移的舊章節**（`CLAUDE.md` 開發流程第 6 點）：
- `docs/legacy/fogport/platform/SPEC.md` §4（`P-ROOM-01～10` → `ROOM-01～10`）
- `docs/legacy/fogport/platform/SPEC.md` §10（`P-CHAT-01～03` → `CHAT-01～03`）

遷移時保留原編號並去掉 `P-` 前綴，一律採新領域 `ADDED` 帶編號需求（不使用 `MODIFIED`，避免踩 `CLAUDE.md:39` 尚未驗證的 `MODIFIED` 歸檔比對）。

**契約版本**：本變更在 `sdk-v6-hosted-extensions` 所定義之 `SDK_VERSION = 6` 基礎上擴充選用前端宣告與公開設定欄位，不額外遞增套件格式版本號（兩份變更合計為 SDK v6）。

## Decisions

### 1. `@platform/game-sdk`、`@platform/ui-kit`、`@platform/game-build` 發佈至 GitHub Packages（含 Scope 映射與隔離式消費）

現況三個套件均標記 `"private": true`、無 `"version"`、且 `exports` 直接指向 `./src/*.ts` 並以 `workspace:*` 互賴。因 `cxyfer/game-platform` 為 **PRIVATE** 倉庫，GitHub Packages（`npm.pkg.github.com`）強制發佈套件的 npm scope 必須等於倉庫擁有者 `@cxyfer/*`（直接發佈 `@platform/*` 會回 403），而 `cxyfer/katan` 為 **PUBLIC** 倉庫。

- **平台 monorepo 與發佈期 scope 映射**：
  - 平台 repo 內部維持 `@platform/game-sdk`、`@platform/ui-kit`、`@platform/game-build` 套件名與 `workspace:*` 開發連結，不改動平台內部匯入路徑。
  - 為三個套件建立標準建置輸出（`dist/` 含編譯後 ESM JS、`.d.ts` 型別與 CSS exports）與 SemVer `version`；發佈腳本於產生發佈產物時將套件名稱映射為 `@cxyfer/platform-game-sdk`、`@cxyfer/platform-ui-kit`、`@cxyfer/platform-game-build`，同步將內部互依 `@platform/game-sdk` 改寫為 `"@platform/game-sdk": "npm:@cxyfer/platform-game-sdk@^<version>"`（或直接對齊 `@cxyfer/platform-game-sdk`），並設定 `publishConfig` 指向 `https://npm.pkg.github.com`。
- **外部遊戲以 alias 消費（維持執行期鍵名相容）**：
  - 外部遊戲在 `package.json` 透過 npm alias 消費：
    - `"@platform/game-sdk": "npm:@cxyfer/platform-game-sdk@^6.0.0"`
    - `"@platform/ui-kit": "npm:@cxyfer/platform-ui-kit@^6.0.0"`
    - `"@platform/game-build": "npm:@cxyfer/platform-game-build@^6.0.0"`
  - 藉此讓遊戲端原始碼匯入路徑與 `SHARED_MODULES`（`'@platform/ui-kit'`，`packages/game-sdk/src/package.ts` 與 `packages/game-build/src/index.ts`）執行期鍵名維持不變。
- **公開倉庫隔離式消費原則**：
  - `katan`（目標版本 **`0.5.0`**）等公開倉庫**不得**將私有 GitHub Packages 寫入根 `pnpm-workspace.yaml`、根 `pnpm-lock.yaml` 或根 `Dockerfile`（公開 Docker 建置不應依賴私有 registry token）。
  - 外部託管套件建置必須放在獨立隔離子目錄（例如 `integrations/game-platform/`，具備獨立 `package.json`、獨立 `pnpm-lock.yaml` 與 `.npmrc`/認證環境）；SDK v6 共演聯調期間，開發機可在該隔離子目錄內以 `pnpm.overrides` 暫指本機 `pnpm pack` tarball 驗證，不將本機路徑或 `.tgz` 寫入 git。

### 2. 遊戲樣式表生命週期隔離（雙管齊下）

目前 `apps/server/src/app.ts` 的 `gameHeadTags` 與 `apps/web/src/games.ts` 的 `ensureStyle` 會在啟動時把所有已安裝遊戲的 CSS 注入全站 `<head>`。

- **平台端**：
  - `gameHeadTags` 不再輸出遊戲的 `<link rel="stylesheet">`，僅保留 `#platform-games` JSON（含各遊戲 `styles[]` 路徑）與 `modulepreload`。
  - `loadGames()` 只在開機載入各遊戲的 JS 入口並呼叫 `registerGame()`，把樣式 URL 記於註冊表，不預先掛入 `<head>`。
  - 僅在進入對應遊戲的對局畫面（`MatchView`）或重播畫面（`Replay`）時動態掛載該遊戲的 `<link rel="stylesheet">`（並於確認載入或隨渲染呈現）；離開該對局／重播或切換至其他遊戲時立即移除該遊戲樣式標籤。
- **遊戲端搭配**：由 `katan` `0.5.0` 同步將牌桌 CSS 與 CSS 變數封裝於 `.katan-table-root` 並將 `createPortal`（含 3D R3F 畫面上的浮層、對話框與 Tooltip）收斂至 `.katan-table-root` 舞台容器，徹底消除多遊戲共存或全螢幕模式下的樣式污染。

### 3. 房間設定表單、規則組分組與電腦難度過濾

- `PublicConfig.games[].rulesets[]` 透傳 `RulesetDef` 新增的選用欄位：`groupKey?: string`、`botLevels?: BotLevel[]`、`defaultTiming?: TimingPreset`、`timeBankMs?: number`、`quickMatchEligible?: boolean`。
- `RoomSettingsForm.tsx`：
  - 若該遊戲至少有一個規則組提供 `groupKey`，規則組選單依 `groupKey` 使用 `<optgroup label={t(groupKey)}>` 分組顯示（否則維持扁平列表）。
  - `GameClientModule.optionFields` 擴充為支援：`type?: 'boolean' | 'select'`（省略時預設 `'boolean'` 保持相容）、`default: boolean | string`、`rulesets?: readonly string[]`（欄位層過濾），以及 `options?: Array<{ value: string; labelKey: string; rulesets?: readonly string[] }>`（選項值層過濾）。切換 `rulesetId` 時，依新規則組過濾可見欄位與合法選項值；若原值不再合法（例如選項值被新規則組排除），優先重設為該規則組對應的合法預設值或首個合法選項值（`ROOM-11b`）。
  - `botFill` 選單（以及 `Room.tsx` 單座加電腦選單、`Home.tsx` 練習選單）依當前 `ruleset.botLevels` 過濾；切換規則組若使已選電腦等級失效，自動改為該規則組允許的預設等級或清除。
  - `defaultSettings()` 採用 `ruleset.defaultTiming ?? 'standard'`、合法範圍內的預設座位數與規則組選項預設值。
- 後端 `Lobby`（`packages/platform-core/src/lobby.ts`）於 `create`、`updateSettings`、`setBot` 同步驗證 `botFill` 與各座位 `bot` 等級是否被目標規則組允許；特別在 `updateSettings` 切換 `rulesetId` 時，除了調整／清除 `botFill`，亦須一併清除或降級已入座電腦座位 `r.seats[i].bot` 中不為新規則組允許的等級。

### 4. 快速配對防呆（`rankedEligible` 與 `quickMatchEligible`）

- 前端 `Home.tsx`：
  - 快速配對切換至 `ranked` 的按鈕補上 `!selectedRuleset.rankedEligible` 停用條件，切換 `qRuleset` 時若新規則組不支援積分則自動切回 `casual`；若該遊戲全部規則組皆為 `rankedEligible: false`，直接隱藏或停用積分切換並顯示說明。
  - 快速配對規則組選單只列出 `quickMatchEligible !== false` 的規則組；若該遊戲沒有任何規則組開放快速配對，隱藏或停用整個快速配對面板。
- 後端 `Lobby.QuickMatch`：
  - `join()` 在進入佇列前即驗證 `ruleset.rankedEligible`（`ranked: true` 時拒絕 `ranked-ruleset`）與 `ruleset.quickMatchEligible !== false`，以及 `botLevels`（休閒超時補電腦優先選用規則組允許的 `normal` 或首個可用等級）；不合法請求立即回報錯誤而非等到 `form()` 成桌時靜默失敗。
  - `form()` 成桌改用該規則組的 `defaultTiming ?? 'standard'` 與規則組預設 `gameOptions`（透過 `ruleset.options.parse({})` 或宣告預設）。

### 5. 結算畫面一般化、`autopass` 顯示控制與通用快捷短語

- **`ResultsDialog.tsx`**：
  - 移除霧港專屬的 `faction`（`tide`/`amber`/`drifter` 徽章）與 `character` 硬編碼欄位。
  - 改依 `PublicConfig.games[].statKeys` 動態產生欄位表頭與各座位數值（字串類別以 `client.formatStat(k.key, val, locale)` 格式化，數字依語系格式化）。
  - 在 `GameClientModule` 新增選用 `ResultsSummary?: ComponentType<{ outcome: Outcome; seats: TableSeat[]; locale: Locale; t: TableProps['t']; view?: unknown }>`，供遊戲於 `ResultsDialog` 上方顯示自訂結算摘要（例如勝者徽章、目標分與擴充統計面板）；省略時維持顯示 `t(outcome.summaryKey)`。
- **`Match.tsx`**：
  - 在 `GameClientModule` 新增 `supportsAutopass?: boolean`（預設 `false`，或由既有驗證遊戲明確設為 `true`）。`MatchView` 僅在 `seated && client.supportsAutopass` 時顯示「自動略過所有回應」開關。
- **`ChatPanel.tsx` 與 `Lobby.chat`**：
  - 將 `packages/protocol/src/phrases.ts` 的 `QUICK_PHRASES` 替換為跨遊戲通用中性預設短語（例如 `['hello', 'thanks', 'sorry', 'goodMove', 'gg', 'hurry', 'wait', 'brb']`，更新 `apps/web/src/i18n/messages.ts` 對應字串並移除 `'我相信你'`／`'我懷疑你'`）。
  - 在 `GameModule`／`PublicConfig`／`GameClientModule` 支援選用 `quickPhrases?: readonly string[]`；`apps/server/src/games.ts` 載入時檢核 `quickPhrases`（若宣告則須為非空陣列、無重複項目、每項長度 1～32 字元以對齊 `packages/protocol/src/index.ts` 的 `phrase` 上限），`i18n.test.ts` 亦檢查 `${gameId}.phrase.${p}` 雙語鍵。
  - 前端 `ChatPanel` 接收 `gameId`（來自房間／對局狀態）；若該遊戲宣告了 `quickPhrases`，顯示遊戲清單並以 `t(`${gameId}.phrase.${p}`)` 翻譯（接收聊天訊息時先查 `${gameId}.phrase.${m.phrase}` 再回退 `chat.phrase.${m.phrase}`），未宣告時顯示平台預設 `QUICK_PHRASES`（`chat.phrase.${p}`）；後端 `Lobby.chat` 依房間所屬遊戲的合法清單驗證 `phrase`。

### 6. 無積分局遊戲的賽季與排行榜隔離

- **啟動賽季建立（`app.ts`、`rating.ts`）**：僅當遊戲至少有一個 `rankedEligible: true` 規則組時才呼叫 `ensureSeason`；全休閒遊戲不建立空白賽季。
- **公開設定賽季查詢（`app.ts`、`PublicConfig`）**：`GET /api/config` 在每個 `config.games[i]` 下回報該遊戲自己的 `season: { id: string; name: string } | null`（不再用未過濾 `game_id` 的單一全域 `seasons` 查詢混用多款遊戲），同步更新測試固件（如 `apps/web/src/components/playerFields.test.ts` 等建構 `PublicConfig['games'][number]` 的測試）。
- **排行榜與管理頁（`App.tsx`、`Leaderboard.tsx`、`Admin.tsx`）**：
  - 排行榜遊戲選單只列出有至少一個 `rankedEligible: true` 規則組的遊戲；當全平台沒有任何可計分遊戲時，導覽列不顯示無效排行榜或進入頁顯示「目前沒有開放積分的遊戲」，不打必然 404 的請求。
  - 管理員 `Admin.tsx` 的「賽季／下一季」面板改讀取所選遊戲自身的 `game.season`（不再讀取全域 `config.season`），並僅對有積分規則組的遊戲開放操作與顯示賽季狀態。

## Risks / Trade-offs

- **R3F 與 `sharedModulesPlugin()` 的 CJS/ESM interop**：`katan` 的 `@react-three/fiber@9.8.2` 同時含具名與 default 匯入 `react`；所有測試與建置（包含在 `katan` 側實測 `@platform/game-build` 打包 R3F 元件與 CSS 隔離）將統一在 **GitHub Codespace** 環境執行驗證。
- **動態載入／卸載 CSS 的閃爍（FOUC）**：進入對局時動態掛載 `<link rel="stylesheet">` 可能有短暫未套用樣式的瞬間；應於掛載該遊戲 `<link>` 時監聽 `load` 或先保留載入中狀態，待樣式表就緒（或與 preload 併用）再顯示牌桌。
- **平台預設 `QUICK_PHRASES` 更動對 `sample` 與測試的影響**：替換 `QUICK_PHRASES` 時須同步更新 `apps/web/src/i18n/messages.ts`、`i18n.test.ts` 與現有聊天整合測試。
- **`Contracts` 與 `Trace` 檢查**：本變更改動 `PublicConfig`（純 TypeScript 型別於 `packages/protocol/src/index.ts`），若牽涉產生檔需確認 `pnpm contracts:check`；所有新增與遷移需求編號均須對應測試標題 `[ID]` 並通過 `pnpm trace` 與 `openspec validate --all --strict`。

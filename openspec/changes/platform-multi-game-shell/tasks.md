# Tasks

> **執行與審查規範**：
> - 本提案對接目標遊戲版本為 **Katan `0.5.0`**（依賴前置變更 `sdk-v6-hosted-extensions` 所定義之 `SDK_VERSION = 6`）。
> - **所有測試、型別檢查與建置（含 R3F / CSS 隔離與跨 repo `@platform/*` tarball / GitHub Packages 驗證）一律於 GitHub Codespace 執行**，不在本機執行任何測試或編譯實驗。
> - **PR 與合併流程**：每個實作變更於獨立 worktree 開立 PR → 執行 Codex 審查迴圈（`@codex review`，最多 3～5 輪）→ 修正並 resolve 所有審查 threads → squash merge → 開立 archive PR（合併後執行 `openspec archive`）。

## A. 舊文件遷移與跨 Repo 套件發佈基礎

- [x] A1 先補齊並標註舊文件遷移測試：[ROOM-01][ROOM-02][ROOM-03][ROOM-04][ROOM-05][ROOM-06][ROOM-07][ROOM-08][ROOM-08a][ROOM-09][ROOM-10][CHAT-01][CHAT-02][CHAT-03] 將現有房間、快速配對與聊天測試補齊並加上對應需求編號標籤
- [x] A2 標註已遷移章節：於 `docs/legacy/fogport/platform/SPEC.md` §4（`P-ROOM-01～10`）、§10（`P-CHAT-01～03`）與 `docs/legacy/fogport/README.md` 標註已遷移至 `openspec/specs/room/spec.md` 與 `openspec/specs/chat/spec.md`
- [x] A3 先寫驗證測試：[PKG-06a] 檢查 `@platform/game-sdk`、`@platform/ui-kit`、`@platform/game-build` 建置與發佈產物具備有效 SemVer 版本、正確映射為 `@cxyfer/platform-*` scope、含 ESM JS 與 `.d.ts` 且內部互依已改寫為已解析發佈依賴（不含 `workspace:*`），並於獨立隔離暫存目錄透過 `npm:@cxyfer/platform-*` alias 驗證安裝與 `SHARED_MODULES` 鍵名相容性；實作三套件 build／publish 打包腳本與 GitHub Packages 發佈工作流程（`.github/workflows/`）

## B. 房間、快速配對、賽季與聊天契約及後端

- [x] B1 先寫失敗的測試：[ROOM-11c][ROOM-11d][ROOM-11e][ROOM-11f] 後端驗證房間電腦等級與規則組 `botLevels` 一致（切換 `rulesetId` 時一併清除或降級 `r.seats[i].bot` 與 `botFill`）、快速配對拒絕非積分規則組排積分佇列、拒絕無快速配對資格的規則組，並於開房／快速配對套用規則組預設計時檔位與預設選項；再實作 `packages/protocol` 與 `packages/platform-core/src/lobby.ts`
- [x] B2 先寫失敗的測試：[CHAT-02a] 平台預設快捷短語不含特定遊戲專用語，`games.ts` 載入檢核 `quickPhrases`（非空、無重複、長度 ≤ 32）與 `i18n.test.ts` 檢核 `${gameId}.phrase.*`，且後端依房間所屬遊戲宣告的快捷短語清單驗證聊天訊息；再實作 `packages/protocol`、`GameModule`／`PublicConfig`、`games.ts` 與 `lobby.ts`
- [x] B3 先寫失敗的測試：[RATE-03a][RATE-03b][RATE-03c] 全休閒遊戲啟動時不建立空白賽季、公開設定依各遊戲各自回報進行中賽季（含 `timeBankMs?` 等擴充欄位透傳，多遊戲不混用）、無積分局遊戲於排行榜端點與管理端點正確隔離；再實作 `apps/server/src/app.ts` 與 `packages/platform-core/src/rating.ts`

## C. 平台前端外殼一般化與樣式生命週期

- [x] C1 先寫失敗的測試：[PKG-06] 伺服器 `index.html` 不再預先注入遊戲 `<link rel="stylesheet">`，前端只在進入該遊戲對局或重播時掛載其樣式表、離開時卸載；再實作 `apps/server/src/app.ts`、`apps/web/src/games.ts` 與 `Match.tsx`／`Replay.tsx`
- [x] C2 先寫失敗的測試：[ROOM-11][ROOM-11a][ROOM-11b][ROOM-11c][ROOM-11d][ROOM-11e][ROOM-11f] 房間設定表單依 `groupKey` 分組、支援 `select` 單選列舉選項（含選項值層 `options[].rulesets` 過濾與切換規則組重設）、依 `botLevels` 過濾電腦難度、首頁快速配對正確停用或隱藏不支援積分／配對的規則組；再實作 `RoomSettingsForm.tsx`、`Room.tsx` 與 `Home.tsx`
- [x] C3 先寫失敗的測試：[PKG-06b][PKG-06c][CHAT-02a][RATE-03b][RATE-03c] 結算對話框移除霧港硬編碼改依 `statKeys` 動態呈現並渲染自訂 `ResultsSummary` 插槽、對局畫面依 `supportsAutopass` 控制自動略過開關、聊天面板依 `gameId` 顯示與翻譯 `${gameId}.phrase.*` 快捷短語、排行榜與管理頁 `Admin.tsx` 改讀 `game.season` 並隱藏／隔離無積分局遊戲；再實作 `ResultsDialog.tsx`、`Match.tsx`、`ChatPanel.tsx`、`Leaderboard.tsx`、`Admin.tsx`、`App.tsx`，並同步更新 `games/sample` 的 `supportsAutopass: true` 宣告與 `PublicConfig` 測試固件（含 `playerFields.test.ts`）

## D. GitHub Codespace 驗證、PR 審查與歸檔

- [x] D1 於 **GitHub Codespace** 執行完整驗證：`pnpm typecheck && pnpm test && pnpm build && pnpm e2e && pnpm contracts:check`、`openspec validate --all --strict`、`pnpm trace`，以及在 Codespace 以 `@platform/game-build` 實測包含 3D R3F 與 `.katan-table-root` CSS 隔離的打包與 `sharedModulesPlugin()` interop（對接 Katan `0.5.0`）
- [ ] D2 發送 PR 後執行 Codex 審查迴圈（`@codex review`，最多 3～5 輪），處理所有評論並 resolve threads 後以 squash merge 合併；接著開立並合併 archive PR 完成 `openspec archive platform-multi-game-shell`

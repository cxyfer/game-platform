# Tasks

Workflow Gate（`CLAUDE.md`）：本變更為 OpenSpec 規格與契約設計，**須先經使用者審閱通過 spec 差異後，才可建立實作 worktree／branch 並開始動手改寫程式碼**。

執行環境與 PR 紀律：
- **所有測試、型別檢查、契約檢查、建置與瀏覽器／整合驗證一律於 GitHub Codespace 執行，禁止在本機跑測試或實驗。**
- 實作完成並於 Codespace 驗證全數通過後發送 PR（目標納入 Katan `0.5.0` 整合管線中的平台 PR1），依 Codex 審查迴圈（`@codex review`，最多 3～5 輪）修正並 resolve review threads 後採 squash merge，隨即接續開立 `openspec archive` PR（同步更新 `CLAUDE.md` 實測紀錄與確認 `pnpm contracts:check` diff 為空）。

## A. 舊文件遷移標註與 SDK v6 型別／不變式

- [x] A1 先寫失敗測試並更新型別定義（`packages/game-sdk`、`packages/platform-core/src/match/timing.ts`）：涵蓋 `[SDK-10][SDK-10a][SDK-11][SDK-12][SDK-12a][SDK-13][SDK-13a][SDK-14]`，擴充 `GameModule`（`legal?`、`sampleCommand?`）、`Pending`（`optional?: true`）、`BotInput<V, C, E = unknown>` / `BotPolicy<V, C, E = unknown>` / `BotProvider<V, C, E = unknown>`（`events?` 與延遲重查決策）、統一 `TimedPreset` / `TimingPreset`（含 `'untimed'`）、`RulesetDef`（`botLevels?`、`groupKey?`、`quickMatchEligible?`、`defaultTiming?`、`timeBankMs?`、`graceMs?`）並遞增 `SDK_VERSION = 6`；更新 `games/sample/manifest.json` 與所有測試固件為 `format: 6`
- [x] A2 擴充並測試非枚舉指令空間與選答不變式檢查（`packages/game-sdk/src/testing/fuzz.ts`、`scenario.ts`、`packages/game-sdk/src/testing/sdk.test.ts`）：涵蓋 `[SDK-10b][SDK-11a]`，實作無 `legal` 時使用 `sampleCommand` 抽樣、`optional: true` 跳過 `onTimeout` 與非空檢查、未終局無必答待決時回報 `SDK-INV-07`
- [x] A3 擴充模組載入驗證測試與實作（`apps/server/src/games.ts`、`apps/server/test/games.test.ts`、`packages/platform-core/src/match/sdk-contract.test.ts`）：涵蓋 `[SDK-10a][SDK-13b][SDK-14]`，檢查 `legal || sampleCommand`、拒絕不合法 `RulesetDef` 擴充欄位（空/重複 `botLevels`、非法 `groupKey`、非正數 `timeBankMs`/`graceMs`）、拒絕 `format !== 6` 的套件
- [x] A4 標註已遷移的舊文件章節：在 `docs/legacy/fogport/platform/SPEC.md` §7（`P-BOT-01～05` → `openspec/specs/bot/spec.md`）與 `docs/legacy/fogport/README.md` 標註已遷移並停用維護，對應測試補齊 `[BOT-01][BOT-02][BOT-03][BOT-03a][BOT-04][BOT-05]`

## B. 對局執行引擎與電腦工作執行緒池

- [x] B1 先寫失敗測試並實作選答待決行動、一般指令格式預檢與無 `legal` 回應窗口處理（`packages/platform-core/src/match/actor.ts`、`actor.test.ts`、`timing.test.ts`）：涵蓋 `[SDK-10][MATCH-39][MATCH-39a][MATCH-40]`，確認 `optional: true` 允許送指令但不啟動計時、不扣銀行、不觸發 `onTimeout`；確認所有一般與選答指令於進 `apply()` 前皆先通過 `commandSchema.safeParse`；確認省略 `legal` 且開啟 `window: 'response'` 時 `openWindow` 不自動略過且 `input` 以 `apply` 預檢
- [x] B2 先寫失敗測試並實作電腦事件紀錄傳遞與快照恢復降級（`actor.ts`、`bots.ts`、`apps/server/src/bot-pool.ts`、`bot-worker.ts` 及對應測試）：涵蓋 `[SDK-12][MATCH-41][MATCH-41a][BOT-01][BOT-02][BOT-03]`，確保記憶體收集事件於主執行緒依座位遮蔽後經 `BotRequest.events?` 與 worker thread 傳入（不進 WebSocket `view`），並驗證自快照重啟／續玩後不因缺少快照前事件而錯誤
- [x] B3 先寫失敗測試並實作電腦延遲重查排程與難度／加速行為（`actor.ts`、`bots.ts`、`timing.test.ts`、`actor.test.ts`）：涵蓋 `[SDK-12a][MATCH-42][BOT-03a][BOT-04][BOT-05]`，驗證 `recheckAfterMs` 定時喚醒、必答座位回 `{ cmd: null }` 且無正數 `recheckAfterMs` 時退回 `onTimeout`、版本推進或暫存／中止時失效清理、規則組可用 `botLevels` 與無真人對局加速
- [x] B4 先寫失敗測試並實作規則組時間銀行、寬限期、預設計時行為與 `timeBankMs` 協定欄位（`actor.ts`、`packages/protocol/src/index.ts`、`packages/records` 重播資訊、`timing.test.ts`、`session.test.ts`）：涵蓋 `[MATCH-43][MATCH-43a][MATCH-43b]`，驗證如 300 秒時間銀行、120 秒斷線寬限期與預設不計時行為，並於 `ServerMsg` `view`（及重播對局資訊）透傳對局 `timeBankMs?`

## C. 前端調適與 Codespace 驗證／合併／歸檔

- [x] C1 先寫失敗測試並更新前端對局、重播與計時環（`packages/ui-kit/src/game-client.ts`、`packages/ui-kit/src/timer.tsx`、`apps/web/src/pages/Match.tsx`、`apps/web/src/pages/Replay.tsx`、`games/sample/client/src/Table.tsx`、E2E 與單元測試）：涵蓋 `[MATCH-43]` 與無 `legal` 遊戲前端渲染，為 `TableProps` 新增 `timeBankMs?`，確保 `Match.tsx` 對省略 `legal` 的模組安全退回空陣列、`Match.tsx` 與 `Replay.tsx` 皆傳遞 `timeBankMs` 給 `<Table />`，且 `games/sample/client/src/Table.tsx` 將 `props.timeBankMs` 傳入 `<TimerRing bankTotal={props.timeBankMs} />` 依實際上限計算計時環比例
- [x] C2 更新契約產生產物與既有文件（若影響 schema 則重新產生 `contracts/` 並確認無手改漂移）；銜接後續 PR2（`platform-multi-game-shell`）於 GitHub Packages 發佈 `@platform/*` v6 供 Katan `0.5.0` 消費
- [x] C3 於 GitHub Codespace 執行完整驗證：`pnpm typecheck && pnpm test && pnpm build && pnpm e2e && pnpm contracts:check`、`/home/usaya/.local/bin/openspec validate --all --strict` 與 `pnpm trace`，確認全數通過後發送 PR（已於 PR #7 Codespace 驗證通過）
- [x] C4 PR Codex 審查迴圈（`@codex review`，最多 3～5 輪）修正並 resolve 所有 threads → 使用者確認後 squash merge → 開立 `openspec archive sdk-v6-hosted-extensions` PR（更新 `CLAUDE.md` 實測紀錄與驗證歸檔後 `sdk`、`match`、`bot` 條數一致；PR #7 已 squash merge 至 `main`，進行歸檔）

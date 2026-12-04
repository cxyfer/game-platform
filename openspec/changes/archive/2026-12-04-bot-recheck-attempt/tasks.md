# Tasks

- [x] 建立 `openspec/changes/bot-recheck-attempt/`（`proposal.md`、`tasks.md`、`specs/sdk/spec.md`），修改 `SDK-12a` 定義 `BotInput.recheckAttempt?: number` 契約並補充情境
- [x] 更新 `packages/game-sdk/src/types.ts` 的 `BotInput`，新增 `recheckAttempt?: number` 與說明註解
- [x] 更新 `packages/platform-core/src/bots.ts` 的 `BotRequest` 與 `runBot`，透傳 `recheckAttempt: req.recheckAttempt ?? 0`
- [x] 更新 `packages/platform-core/src/match/actor.ts`，於 `this.deps.bots.decide({...})` 傳入 `recheckAttempt: attempt`
- [x] 更新 `scripts/build-sdk-packages.mjs` 的 `DEFAULT_VERSION` 為 `'6.0.1'`
- [x] 在 `packages/platform-core/src/match/sdk-v6.test.ts` 補齊 `[SDK-12a]` 單元測試：驗證連續延遲重查跨無狀態 runner 實例收到 `0 -> 1 -> 2`，以及選答待決座位推進 `version` 後重設回 `0`
- [x] 執行 `openspec validate --all --strict` 驗證規格結構（13 passed, 0 failed）
- [x] 於 GitHub Codespace 執行完整型別檢查、建置、追溯檢查與測試驗證（PR #11 已驗證並合併）

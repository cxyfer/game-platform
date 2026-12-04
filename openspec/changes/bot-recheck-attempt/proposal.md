# Proposal

## Why

在多工作執行緒（`WorkerBotPool`）環境下，`BotPolicy.decide` 可能於每次延遲重查（`recheckAfterMs`）時被派發至不同的無狀態 worker 實例。現行 `BotInput` 未包含連續延遲重查次數，導致需要依重查階段調整行為（例如蒐集交易回覆 → 耐心重查 → 撤回報價）的電腦策略無法在不依賴 worker 本地快取狀態下做出一致決策。

## What Changes

- **SDK v6.0.1 向後相容擴充（`sdk`）**：
  - `BotInput` 新增選用欄位 `recheckAttempt?: number`，於同一 `(version, window)` 世代初次評估為 `0`，未經歷狀態版本推進的連續定時重查每次遞增 `1`，當狀態版本推進（含選答待決座位提交指令）時重設為 `0`。
  - 平台工作執行緒請求（`BotRequest`）、`runBot`（預設值為 `0`）與對局執行引擎（`MatchActor`）將已追蹤的重查次數 `attempt` 透傳給 `BotPolicy.decide`。
  - SDK 封裝腳本預設發佈版本 `DEFAULT_VERSION` 由 `'6.0.0'` 遞增為 `'6.0.1'`。

## Capabilities

### New Capabilities

- 無

### Modified Capabilities

- `sdk`：MODIFIED `SDK-12a`，補齊 `BotInput.recheckAttempt?: number` 的計算與重設契約，使跨 worker 無狀態電腦策略對同一 `(version, window)` 延遲重查產生一致決策。

## Impact

- **SDK 型別與發佈版本**：`packages/game-sdk/src/types.ts`、`scripts/build-sdk-packages.mjs`。
- **平台核心與測試**：`packages/platform-core/src/bots.ts`、`packages/platform-core/src/match/actor.ts`、`packages/platform-core/src/match/sdk-v6.test.ts`。
- **相容性**：僅新增選用欄位並於 `runBot` 預設為 `0`，對既有 SDK v6 遊戲模組與不讀取 `recheckAttempt` 的策略完全向後相容；`SDK_VERSION` 維持 `6`。

# Design

## Context

為將獨立開發的 `katan`（目標版本 `0.5.0`）接上 `game-platform` 託管模組環境（MVP 先行上線基本版兩個規則組 `base-2025` 與 `base-paired-2025`，初版設 `rankedEligible: false`、`resume: 'suspend'`、預設 `untimed` 並配置 `300s` 時間銀行與 `120s` 寬限期），需要補齊平台 SDK 與對局執行引擎的結構限制。

- **遷移的舊章節**（`CLAUDE.md` 開發流程第 6 點）：`docs/legacy/fogport/platform/SPEC.md` §7（`P-BOT-01～05`）遷入新領域 `openspec/specs/bot/spec.md`（保留原數字編為 `BOT-01～05`，並新增 `BOT-03a` 涵蓋延遲重查）。
- **契約版本遞增**：`packages/game-sdk/src/package.ts` 的 `SDK_VERSION` 由 `5` 遞增為 `6`。所有套件的 `manifest.json`（含 `games/sample/manifest.json` 與伺服器／測試固件）須升為 `format: 6`；格式版本 `5` 及更舊套件啟動時跳過拒絕。對局報告 `format` 與外接遊戲協定版本皆不變。
- **為何全部採用 `ADDED` 而不使用 `MODIFIED`**：依 `CLAUDE.md` 編號規範實測紀錄，目前尚未驗證標題帶編號時 `MODIFIED` 在 `openspec archive` 的比對行為（先前 `SDK-06b`、`SDK-07b`、`SDK-08b`、`SDK-09b` 與 `MATCH-17` 皆採 `ADDED` 帶新編號擴充並保留歷史條目）。本變更延續此安全慣例，於 `sdk` 新增 `SDK-10～14`、於 `match` 新增 `MATCH-39～43b`。
- **與姊妹變更 `platform-multi-game-shell` 的邊界**：本變更專注於 SDK v6 型別定義、伺服器載入檢核、`MatchActor`、電腦執行環境、`fuzz.ts` 與 `Match.tsx` / `TimerRing` 對局運行契約；大廳開房介面（`RoomSettingsForm`）、結算介面（`ResultsDialog`）、快速配對資格防呆（`Home.tsx`、`Lobby`）、CSS 動態載入、跨遊戲賽季修正與 `@platform/*` 發佈管線由 `platform-multi-game-shell` 負責，兩者領域與需求編號零碰撞。

## Decisions

### 1. 非枚舉指令空間（`GameModule.legal?` + `sampleCommand?`）與一般指令格式預檢

現況有四條實際依賴 `legal(v, seat)` 的路徑：`apps/server/src/games.ts`（`MODULE_FNS` 強制檢核）、`MatchActor`（`input()` 回應窗口檢查、`openWindow()`、`scheduleBot()`）、`apps/web/src/pages/Match.tsx`（前端 `useMemo` 直接執行 `rulesModule.legal(match.view, seat)`）與 `packages/game-sdk/src/testing/fuzz.ts`（`SDK-INV-04/05/07`）。同時，`MatchActor.input()` 目前僅在 `window === 'response'` 分支執行 `this.m.commandSchema.safeParse(cmd)`，一般指令未經 schema 驗證就直接進入 `m.apply()`。

- **介面設計（`packages/game-sdk/src/types.ts`）**：
  - `legal?(v: V, seat: SeatId): C[]` 改為選用；
  - 新增 `sampleCommand?(v: V, seat: SeatId, rng: Rng): C | null`，供 `fuzz.ts` 於缺乏 `legal` 時抽樣合法指令（對 `optional` 待決座位若當下不欲動作可回傳 `null`）。
- **模組載入檢核（`apps/server/src/games.ts`）**：
  - `'legal'` 從固定 `MODULE_FNS` 移除，改檢核 `typeof module.legal === 'function' || typeof module.sampleCommand === 'function'`。
- **`MatchActor`（`packages/platform-core/src/match/actor.ts`）**：
  - `input()` 將 `this.m.commandSchema.safeParse(cmd)` 移至進入 `window === 'response'` 分支**之前**，確保一般指令、選答指令與回應窗口指令統一先通過 Zod schema 驗證（失敗立即回 `bad-command`），不再依賴 `apply()` 自行兜底未經解析的任意 JSON。
  - **省略 `legal` 時的 `openWindow()` 與 `input()` 回應窗口語意**：Katan 國內交易採 Decision 2 的 `Pending.optional` 而不進入 `window: 'response'`；但若未來有省略 `legal` 的模組開啟 `window === 'response'`，為維持引擎契約自洽：
    - `openWindow()` 在 `!this.m.legal` 時不執行 `legal.length <= 1` 的自動略過判斷（`MATCH-12a` 僅於 `legal` 可枚舉時適用），並保守認定窗口內所有座位皆可能有回應（`anyResponse = true`）；
    - `input()` 在 `w && pend.window === 'response'` 且 `!this.m.legal` 時，改以 `this.m.apply(this.s, seat, parsed.data)` 預檢合法性（失敗即依結果回傳 `{ kind: 'reject', code: r.code, messageKey: r.messageKey, resync: false }`，不佔用窗口提交名額），成功才排入 `w.subs`。
  - `scheduleBot()` 先檢查 `const legal = this.m.legal ? (this.m.legal(view, seat) as unknown[]) : [];`，僅在 `this.m.legal && legal.length === 1` 時短路直接回傳 `legal[0]`；`BotInput.legal` 型別保持 `C[]`（未實作 `legal` 時傳 `[]`），避免破壞 `games/sample/bots` 對 `legal.filter` 的既有呼叫。
- **瀏覽器端（`apps/web/src/pages/Match.tsx`）**：
  - 改為 `rulesModule.legal ? (rulesModule.legal(match.view, seat) as unknown[]) : []`，既讓 `games/sample` 牌桌正常運作，也讓使用 `view.hints` 的 Katan 不必在瀏覽器枚舉組合指令。
- **測試工具（`packages/game-sdk/src/testing/fuzz.ts`、`scenario.ts`）**：
  - 有 `m.legal` 時走原路徑；省略 `m.legal` 時透過 `m.sampleCommand(view, p.seat, rng)` 抽樣並驗證 `commandSchema.safeParse(c).success` 與 `m.apply(s, p.seat, c).ok`，對 `!p.optional` 驗證 `onTimeout(s, p)` 通過 `commandSchema` 與 `apply`，並保留非待決座位的反向非法拒絕測試（亦支援選用突變輔助測試非法輸入）。`scenario.ts` 失敗診斷訊息加上 `if (m.legal)` 保護。

### 2. 選答型待決行動（`Pending.optional?: true`）與同時多個一般 Pending

實證已確認現行 `MatchActor` 在同時存在多個非 `window: 'response'` 的一般 `Pending` 時（如 Katan `pending.discard`、C&K `pillage`/`progressDiscard`/`sabotage`/`wedding`、T&B `wagonAssign`），已會為每個座位建立獨立 `SeatClock`、於部分座位提交後保持未提交座位的原截止時間不重置，並在個別時計到期時只對該座位呼叫 `onTimeout`。唯一缺口在於 `Pending` 缺少「可送指令但不可計時／不可逾時」的語意，導致 Katan 國內交易無法讓非回合玩家於行動階段出價回應。

- **型別擴充（`packages/game-sdk/src/types.ts`、`packages/protocol/src/index.ts`）**：
  - `Pending` 與 `PendingPublic` 新增 `optional?: true`（省略等同 `false`，完整向下相容）。
- **`MatchActor` 行為語意（`actor.ts`）**：
  - `input()` 的 `pend` 存在檢查對 `optional: true` 座位同樣放行，使國內交易對手得以提交回應或反報價（並先經過 Decision 1 的 `commandSchema.safeParse`）。
  - `reconcile()` 若發現 `p.optional === true`，不呼叫 `startClock(p)`（若該座位先前記錄過必答時鐘則取消），`deadlines()` 不為其輸出截止時間、不扣時間銀行、`clockExpired()` 與 `onTimeout()` 永不觸發。
  - `reconcile()` 對 `optional: true` 的電腦座位照常排程決策，讓電腦能自動回應寄給自己的 open 報價（配合 Decision 4 允許回傳 `null` 不動作）。
- **`fuzz.ts` 不變式語意**：
  - `SDK-INV-07`：未終局時要求 `pend.length > 0 && pend.some((p) => !p.optional)`，防止全桌只剩選答座位而死鎖；僅對 `!p.optional` 要求 `legal` 非空或 `sampleCommand` 不回傳 `null`。
  - `SDK-INV-05`：跳過 `p.optional === true` 座位的 `onTimeout` 檢查。

### 3. `BotInput.events?` 經背景工作緒傳遞與快照恢復降級

實測顯示 Katan 單局 500 筆事件會讓 `projectGame` 膨脹至 63–68 KB，觸及 `apps/server/src/app.ts`（`WebSocketServer({ maxPayload: 64 * 1024 })`）的 64 KB 上限，因此**禁止**把完整事件歷史塞進 `GameModule.view()`。

- **型別與傳遞架構（`packages/game-sdk/src/types.ts`、`packages/platform-core/src/bots.ts`）**：
  - `packages/game-sdk/src/types.ts` 為 `BotInput<V, C, E = unknown>`、`BotPolicy<V, C, E = unknown>`、`BotProvider<V, C, E = unknown>` 加上預設第三型別參數 `E = unknown`，並於 `BotInput` 新增 `events?: readonly E[]`（既有二參數寫法完全向下相容）。
  - `packages/platform-core/src/bots.ts` 的 `BotRequest` 新增 `events?: readonly unknown[]`，並在 `runBot()` 呼叫 `policy.decide({ view: req.view, seat: req.seat, legal: req.legal, budgetMs: req.budgetMs, rng, ...(req.events ? { events: req.events } : {}) })` 轉傳。
  - `MatchActor` 在記憶體中保存該局事件歷史（`create()` 起每次 `commit()` 追加 `r.events`，`load()` 從最新快照之後重播的指令一併收集事件），於 `scheduleBot()` 派送 `BotRunner`（`WorkerBotPool` → `bot-worker.ts` → `runBot`）之前依 `seatViewer(seat)` 逐筆呼叫 `m.redact(e, seatViewer(seat))` 過濾 `null` 後放入 `BotRequest.events`。該資料只經 `node:worker_threads` `postMessage` 傳送，完全不走 WebSocket 通道，亦不影響觀戰者與真人用戶端流量。
- **快照恢復與開局起始事件**：
  - `MatchActor.load()` 從最新 `match_snapshots`（每 50 步一張）往後重播以保持重啟與續玩效率，不為事件歷史強制從版次 0 全部重跑；因此伺服器重啟或 `suspend` → `resume` 後，記憶體僅保有自快照版本起累積的事件，規則層／策略層（如 Katan `trackTable` 的 `complete = false` 先驗降級）須容忍快照前事件缺口而不報錯。同時 Katan adapter/策略須處理 `GameModule.setup()` 不回傳開局事件（第一筆事件自 `apply()` 產生）的起始對齊。

### 4. 電腦策略延遲重查決策（`{ cmd: C | null; recheckAfterMs?: number }`）

`MatchActor.scheduleBot()` 原本僅在 `reconcile()`（`version` 推進時）觸發。若電腦回合行動者在國內交易期間提出報價、想等待人類回應（6s 蒐集期／20s 耐心期）而回傳 `null`，因人類尚未動作導致 `version` 不再推進，電腦將永遠不再被喚醒而卡死回合。

- **型別擴充（`packages/game-sdk/src/types.ts`、`packages/platform-core/src/bots.ts`）**：
  - `BotDecision<C> = C | { cmd: C | null; recheckAfterMs?: number }`，使 `BotPolicy.decide` 可回傳結構化決策物件，同時與舊版直接回傳 `C` 完全相容。
- **排程、退避與失效控制（`actor.ts`）**：
  - 檢查是否為延遲重查決策且 `cmd === null`（或回傳 `null`）：
    - 若為**選答（`p.optional === true`）**座位且未帶有效正數 `recheckAfterMs`：視為本輪不動作，安靜結束本次排程直到下次盤面變動（`version` 推進）再重新評估，不觸發 `onTimeout`。
    - 若帶有有限正數 `recheckAfterMs`（`typeof ms === 'number' && Number.isFinite(ms) && ms > 0`，平台設合理上下限防濫用）：`MatchActor` 不提交指令亦不轉 `onTimeout`，在原 `gen = "${version}:${windowId}"` 下設定重查定時器，到期時若仍在同一 `gen` 且該座位仍為待決則再次呼叫 `scheduleBot()`。
    - 若為**必答（`!p.optional`）**座位回傳 `null`／`{ cmd: null }` 且沒有有效的正數 `recheckAfterMs`：立即依 `SDK-04a` 改送 `this.m.onTimeout(this.s, p)`，確保必答對局絕不卡死。
  - 若期間任何玩家的指令推進了 `version`、開新回應窗口、或對局 `suspend`/`stop`/`abort`，舊重查計時器隨 `gen` 失效並清理。
  - 純電腦加速模式（`BOT-05`）：無真人參與的對局中可縮短或壓縮 `recheckAfterMs` 延遲（或直接略過人類等待期），維持快速跑局能力。

### 5. `RulesetDef` 擴充、統一 `TimingPreset` 與時間銀行／`TimerRing` 完整傳遞鏈

- **統一計時型別命名（`packages/game-sdk/src/types.ts`、`packages/platform-core/src/match/timing.ts`）**：
  - `timing.ts` 既有的 `TimedPreset = 'fast' | 'standard' | 'relaxed'` 與 `TimingPreset = TimedPreset | 'untimed'`（已包含 `'untimed'`）提升至 `@platform/game-sdk` 定義並由 `platform-core` 共用，避免雙邊定義分歧。
- **`RulesetDef`（`packages/game-sdk/src/types.ts`）**：
  - `botLevels?: readonly BotLevel[]`：該規則組允許選擇的電腦等級（省略代表支援全部 `['easy', 'normal', 'hard']`）；供 Katan 區分基本版（3 級）與後續擴充（僅 `easy`/`normal`）。
  - `groupKey?: string` 與 `quickMatchEligible?: boolean`：提供分組鍵與快速配對開關 metadata 給公開設定與 `platform-multi-game-shell` 介面使用。
  - `defaultTiming?: TimingPreset`：允許長局規則組（如 Katan）宣告預設開房／開局計時為 `'untimed'`。
  - `timeBankMs?: number`、`graceMs?: number`：覆寫該規則組對局的開局時間銀行上限（平台預設 `TIME_BANK_MS = 60_000`）與斷線寬限期（平台預設 `DEFAULT_PACING.graceMs = 30_000`）。
- **載入檢核（`apps/server/src/games.ts`）**：
  - 拒絕 `botLevels` 為空、重複或含非法等級；拒絕 `groupKey` 為空字串或超過 64 字元；拒絕 `timeBankMs` 或 `graceMs` 為非有限數或 `<= 0`。
- **明確拍板 `timeBankMs` 完整傳遞鏈（`actor.ts` → `protocol` → `ui-kit` → `Match.tsx` / `Replay.tsx` → `Table.tsx` → `TimerRing`）**：
  1. `MatchActor` 開局從對應 `ruleset` 讀取 `timeBankMs ?? TIME_BANK_MS` 與 `graceMs ?? pacing.graceMs`，初始化 `banks` 與計時寬限期。
  2. `packages/protocol/src/index.ts` 的 `ServerMsg` `'view'` 訊息新增選用欄位 `timeBankMs?: number`（由 `MatchActor.viewMsg()` 填入該場對局實際時間銀行上限；重播回應或依 `PublicConfig.games[].rulesets[].timeBankMs?` 對照亦提供相同預設值）。
  3. `packages/ui-kit/src/game-client.ts` 的 `TableProps` 新增選用欄位 `timeBankMs?: number`。
  4. 前端 `apps/web/src/pages/Match.tsx`（由 `match.timeBankMs` 傳入）與 `apps/web/src/pages/Replay.tsx`（由重播對局資訊或對應規則組 `timeBankMs` 傳入）**兩處皆將 `timeBankMs` 傳給遊戲 `<Table />`**。
  5. `packages/ui-kit/src/timer.tsx` 的 `TimerRing` 擴充為接收 `bankTotal?: number`（預設 `60_000`），以 `(bank ?? 0) / Math.max(1, bankTotal ?? 60_000)` 計算比例；`games/sample/client/src/Table.tsx`（並列入遊戲前端規範）將 `props.timeBankMs` 傳給 `<TimerRing bankTotal={props.timeBankMs} />`，確保如 Katan `300_000` ms 時間銀行的倒數環顯示精確比例。

## Risks / Trade-offs

- **[`BotInput.events` 記憶體與序列化開銷]** → 長局 430–1,000 筆原始事件約佔每桌 60–120 KB 記憶體與 worker `postMessage` 拷貝成本；由於完全不走 WebSocket 廣播且 `scheduleBot` 僅於電腦回合執行，單節點 200 桌下負擔遠低於網路頻寬與 64 KB payload 限制。
- **[快照恢復後缺失早於快照的事件]** → `MatchActor.load()` 不從版次 0 重跑以維持重啟速度；改要求採用事件歷史的遊戲電腦策略具備冷啟動／不完整歷史的平滑降級（Katan `trackTable` 已原生支援）。
- **[延遲重查定時器殘留與純電腦卡死]** → 以 `gen` 比對及 `stop()`/`suspend()` 統一清理所有重查定時器防洩漏；且電腦若多次重查仍無合法推進動作，仍受計時局時間銀行／`onTimeout` 保護。
- **[遊戲套件升版破壞既有測試固件]** → `SDK_VERSION` 5→6 要求同步更新 `games/sample/manifest.json` 與所有測試套件固件的 `format: 6`，需在測試先行的同時整批更新固件。

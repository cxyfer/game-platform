# Proposal

## Why

整合獨立遊戲倉庫 `katan`（目標版本 `0.5.0`）作為平台託管模組時，現有的 SDK v5 與對局執行引擎存在幾項結構性缺口：

1. **非枚舉指令空間**：Katan 的交易報價／反報價與多人棄牌屬於組合空間，無法像簡易遊戲一樣在伺服器端、瀏覽器端與隨機測試工具中每次完整枚舉所有合法指令；同時 `MatchActor.input()` 目前只在回應窗口跑 `commandSchema.safeParse`，一般指令缺格式預檢。
2. **選答型待決行動（`Pending.optional`）**：Katan 國內交易允許非回合玩家在行動階段主動回覆或反報價，但現行待決清單皆為必答且必開計時鐘，無法表達「可操作但不計時、不逾時」的座位。
3. **電腦策略的事件紀錄與延遲重查**：Katan 的困難電腦需要自開局起的座位遮蔽後事件紀錄才能運作（不能塞進每次透過 WebSocket 推送的 `view`，否則會在約 500 筆事件時觸及 64 KB `maxPayload` 上限），且在國內交易等待回應期間需要暫時回傳延遲重查，否則版本不推進將造成永遠不再被喚醒的死鎖。
4. **長局與多規則組宣告**：Katan 初版先以基本版兩個規則組（`base-2025`、`base-paired-2025`）上架、忽略積分局（`rankedEligible: false`）並啟用 `resume: 'suspend'`，預設計時檔位應為 `untimed`，且在玩家手動開啟計時模式時需要更長的遊戲預設時間銀行（如 300 秒，連同前端計時環比例）與斷線寬限期（如 120 秒），並需宣告規則組可用電腦等級（擴充不開放 `hard`）、分組鍵與快速配對資格。
5. **舊規格遷移**：將 `docs/legacy/fogport/platform/SPEC.md` §7 的電腦玩家執行環境（`P-BOT-01～05`）正式遷入 `openspec/specs/bot/spec.md`。

## What Changes

- **SDK v6 契約擴充（`sdk`）**：
  - `GameModule.legal` 改為選用，新增選用的 `sampleCommand(v, seat, rng)` 支援非枚舉指令空間，載入時要求至少提供其一，並更新 `fuzz.ts` 雙軌檢查；
  - `Pending` 新增選用 `optional?: true`，標示可行動但不設截止時間、不扣時間銀行、不觸發逾時的選答座位；
  - `BotInput` 新增選用的座位遮蔽事件紀錄 `events?`，`BotPolicy.decide` 支援回傳 `{ cmd, recheckAfterMs? }` 延遲重查；
  - `RulesetDef` 新增選用 `botLevels?`、`groupKey?`、`quickMatchEligible?`、`defaultTiming?`、`timeBankMs?`、`graceMs?` 及載入期合法性檢查；
  - `SDK_VERSION` 與套件格式版本遞增為 `6`。
- **對局執行引擎補齊（`match`）**：
  - 支援 `optional` 待決座位的輸入受理、跳過計時鐘與不觸發逾時；
  - 補齊所有非回應窗口一般指令進入規則運算前的格式驗證；
  - 在對局執行器記憶體維護並依座位遮蔽後於背景工作緒輸入傳遞事件歷史（含從快照恢復時的降級定義），並實作電腦延遲重查排程與版本推進失效機制；
  - 支援依規則組覆寫時間銀行上限（含前端計時環比例）、斷線寬限期與預設計時行為。
- **新領域 `bot`（遷移 §7 `P-BOT-01～05` → `BOT-01～05` + `BOT-03a`）**：
  - 正式納管電腦工作執行緒池隔離、座位可見資訊與事件遮蔽邊界、逾時／錯誤退避與延遲重查語意、電腦等級分派，以及純電腦對局加速執行。

## Capabilities

### New Capabilities

- `bot`：電腦玩家執行環境、可見資訊與事件邊界、逾時退避與延遲重查、難度分派及純電腦加速（從 Fogport `platform/SPEC.md` §7 遷移並擴充）。

### Modified Capabilities

（依 `CLAUDE.md` 實測慣例，本變更對既有領域僅採 `ADDED` 帶編號需求，不使用 `MODIFIED`，待日後與實作一併安全 archive。）

- `sdk`：ADDED `SDK-10`～`SDK-14` 系列，定義 SDK v6 託管模組擴充與格式版本 6。
- `match`：ADDED `MATCH-39`～`MATCH-43b` 系列，定義選答待決行動、一般指令格式驗證、電腦事件紀錄與延遲重查、以及時間銀行／寬限期／預設計時覆寫行為。

## Impact

- **契約與 SDK**：`packages/game-sdk`（型別、`SDK_VERSION = 6`、`testing/fuzz.ts`、`testing/scenario.ts`）、`packages/protocol`（`PendingPublic`、`ServerMsg` `view` 與重播對局資訊攜帶 `timeBankMs?`）、`packages/ui-kit`（`TableProps` 新增 `timeBankMs?`、`TimerRing` 新增 `bankTotal?`）。
- **平台核心與伺服器**：`packages/platform-core/src/match/actor.ts`、`packages/platform-core/src/match/timing.ts`、`packages/platform-core/src/bots.ts`、`packages/platform-core/src/registry.ts`、`apps/server/src/games.ts`、`apps/server/src/bot-pool.ts`、`apps/server/src/bot-worker.ts`。
- **平台前端與範例套件介面**：`apps/web/src/pages/Match.tsx`（`rulesModule.legal` 選用防呆、傳入 `timeBankMs`）、`apps/web/src/pages/Replay.tsx`（傳入 `timeBankMs` 給 `<Table />`）、`games/sample/client/src/Table.tsx`（將 `props.timeBankMs` 傳給 `<TimerRing bankTotal={props.timeBankMs} />`）。
- **既有範例套件**：`games/sample/manifest.json` 與測試用套件描述檔的 `format` 須配合升為 `6`（`games/sample` 規則／Bot／牌桌程式邏輯保持零破壞）。
- **分工邊界與流程約束**：大廳外觀、動態房間表單、動態結算介面、快速配對漏洞修補、CSS 隔離與 GitHub Packages 發佈屬於姊妹變更 `platform-multi-game-shell`；依 `CLAUDE.md`，本提案須先由使用者審閱 spec 差異後才進入實作，且所有測試、建置與驗證一律於 GitHub Codespace 執行。

# 遊戲模組合約（GameModule）

- 狀態：v1（2026-11-22 使用者定稿；已實作）
- 更新：2026-11-22
- 相關文件：`docs/platform/SPEC.md`、ADR-0002

## 1. 責任分工

| 遊戲模組負責 | 平台負責 |
|---|---|
| 規則、合法性判斷、結算 | 身分、房間、計時、持久化 |
| 每位觀看者的 view 與事件過濾 | 傳輸、重連、版本控制 |
| 電腦策略 | 在 worker 中執行策略、控制時間預算 |
| 遊戲畫面元件 | 外框：大廳、計時條、聊天、結算頁 |
| 結果與統計欄位 | 積分計算、排行榜 |

## 2. 基本型別

```ts
type SeatId = number;                        // 0..n-1，依座位順序

type Viewer =
  | { kind: 'seat'; seat: SeatId }
  | { kind: 'spectator' }
  | { kind: 'omniscient' };                  // 只用於賽後重播和測試

type Gender = 'male' | 'female';

interface SeatInit {                         // 開局時每個座位的初始資訊（P-REC-06）
  gender: Gender | null;                     // 玩家選填的性別；電腦座位與未填為 null
}

interface RulesetDef {
  id: string;                                // 例如 'fogport/brisk@1'
  family: string;                            // 排行榜的分榜依據，例如 'fogport/brisk'
  nameKey: string;                           // i18n key
  seats: { min: number; max: number };
  options: ZodType;                          // 房主可以調整的選項
  rankedEligible: boolean;
}

interface Pending {
  seat: SeatId;
  kind: string;                              // 例如 'main' | 'respond' | 'receive'
  window?: 'response';                       // 平台依此套用 P-MATCH-12～16
  windowId?: string;                         // 同一個回應窗口共用（D-SDK-02）
  timeoutClass: 'turn' | 'decision' | 'response';  // 平台依計時檔位換算成秒數
}

interface HiddenFact {                       // D-SDK-01
  id: string;                                // 例如 'hand:3:c17'
  token: string;                             // 會出現在 view／事件 JSON 中的唯一字串值
  visibleTo: SeatId[];                       // 觀戰者一律不可見，全知一律可見
}

interface Outcome {
  seats: Array<{ seat: SeatId; result: 'win' | 'loss' | 'draw'; team: string }>;
  stats?: Record<SeatId, Record<string, string | number>>;  // 例如陣營、人物
  summaryKey: string;
}

type ApplyResult<S, E> =
  | { ok: true; state: S; events: E[] }
  | { ok: false; code: string; messageKey: string };
```

## 3. 介面

> 已遷移至 `openspec/specs/sdk/spec.md`（變更 specify-hosted-module），本節不再維護。

```ts
interface GameModule<S, C, V, E> {
  id: string;
  rulesVersion: string;
  rulesets: RulesetDef[];
  commandSchema: ZodType<C>;

  setup(rulesetId: string, options: unknown, seatCount: number, seed: Uint8Array, seats?: SeatInit[]): S;
  pending(s: S): Pending[];
  apply(s: S, seat: SeatId, cmd: C): ApplyResult<S, E>;
  view(s: S, viewer: Viewer): V;
  redact(e: E, viewer: Viewer): E | null;
  legal(v: V, seat: SeatId): C[];            // 只吃行動者自己的 view
  onTimeout(s: S, p: Pending): C;
  outcome(s: S): Outcome | null;

  hiddenFacts(s: S): HiddenFact[];           // 測試用：列出每項隱藏資訊，以及哪些 viewer 可以看
  sampleWorld?(v: V, seat: SeatId, rng: Rng): S;  // 選用：依 view 抽一個一致的世界，給高級電腦用
}
```

- `setup` 的第 5 個參數 `seats` 是**選用**的，長度等於 `seatCount`，`seats[i]` 對應座位 `i`。平台在開局時把玩家的性別（P-ID-11）快照下來傳入；伺服器恢復、賽後重播與測試重算也必須傳入**同一份**快照，所以它和 `seed` 一樣屬於 SDK-INV-02 的輸入：`setup` 的結果只能由（規則組、選項、座位數、seed、seats）決定。
  - 不需要性別的遊戲不用改：忽略第 5 個參數即可，既有模組與測試照常運作；沒有傳入（舊呼叫端、測試）時當作全部座位未填。
  - 性別只供「部分人物技能的判定」之類的規則使用。哪些資訊要公開、對誰公開由遊戲自己在 `view`／`redact` 決定，平台不會把性別放進任何訊息，公開座位資訊（`TableSeat`、`MatchSeatPublic`）也沒有這個欄位。
  - 要把性別當作隱藏資訊時，用 `hiddenFacts` 列出，測試工具會比對 `view` 與 `redact`（SDK-INV-06）。
- `legal` 刻意只吃 view：合法動作只能根據行動者看得到的資訊決定，這樣從結構上就不可能因為合法性判斷洩漏隱藏資訊，電腦和前端也能直接用同一個函式。
- `pending(s)` 在回應窗口期間讓所有相關待回應項目共用同一個 `windowId`（`D-SDK-02`），平台藉此區分同一窗口與新窗口並套用最短持續時間。
- `hiddenFacts(s)` 回傳 `HiddenFact[]`（`{ id, token, visibleTo }`，`D-SDK-01`），供測試工具比對 `view` 與 `redact` 輸出。
- 平台透過 WebSocket `view` 訊息附帶對局開局時的 `rulesVersion`（`D-PLAT-35`），前端依此從 `GameClientEntry.rules` 選取對應版本的 `GameModule` 計算 `legal(view, seat)` 與重播。

## 4. 不變式（測試工具自動檢查）

> 已遷移至 `openspec/specs/sdk/spec.md`（變更 specify-hosted-module），本節不再維護。

| ID | 不變式 |
|---|---|
| SDK-INV-01 | 純函式：`apply`、`view`、`redact`、`pending`、`legal` 不讀時間、亂數、I/O，也不修改輸入（`D-SDK-05`） |
| SDK-INV-02 | 確定性：相同的（規則組、選項、座位數、seed、座位快照 `seats`、指令序列）一定得到相同的 state hash |
| SDK-INV-03 | 可序列化：state 只能由 plain object、陣列、字串、有限數字、布林、null 組成，經過 JSON 往返後內容不變（`D-SDK-06`） |
| SDK-INV-04 | `legal(view(s, seat), seat)` 裡的每個指令，`apply` 都必定成功；隨機產生的非法指令，`apply` 都必定失敗 |
| SDK-INV-05 | `onTimeout` 產生的指令一定在 `legal` 裡 |
| SDK-INV-06 | 隱藏資訊：`view` 和 `redact` 的輸出，不含 `hiddenFacts` 中不允許該 viewer 看到的內容（同一批事件中已出現在觀戰者事件裡的 token 視為當下公開，`D-SDK-03`） |
| SDK-INV-07 | 不卡死：用隨機合法指令進行的全電腦對局，一定在步數上限內結束；只要還沒終局，`pending` 就不會是空的 |
| SDK-INV-08 | 終局：`outcome` 不是 null 時，`pending` 一定是空的 |

## 5. 電腦策略

> 已遷移至 `openspec/specs/sdk/spec.md`（變更 specify-hosted-module），本節不再維護。

```ts
interface BotPolicy<V, C> {
  level: 'easy' | 'normal' | 'hard';
  decide(input: { view: V; seat: SeatId; legal: C[]; budgetMs: number; rng: Rng }): C;
}
```

- 初級：簡單規則加隨機
- 中級：從公開行為推估每位玩家的陣營機率
- 高級：在資訊集上做蒙地卡羅樹搜尋（ISMCTS），需要模組提供 `sampleWorld`

## 6. 前端模組（`packages/ui-kit/src/game-client.ts`）

```ts
type Locale = 'zh-TW' | 'en';
type Messages = Record<string, string>;

interface TableSeat {
  seat: SeatId;
  name: string;
  userId: string | null;
  bot: 'easy' | 'normal' | 'hard' | null;
  connected: boolean;
  autopilot: boolean;
  left: boolean;
}

type SendResult = { ok: true; queued?: boolean } | { ok: false; messageKey: string };

interface GameClientModule<V = unknown, C = unknown, E = unknown> {
  id: string;
  nameKey: string;                              // 遊戲名稱的 i18n key（平台首頁、遊戲大廳）
  taglineKey?: string;                          // 一句話介紹的 i18n key
  Table: ComponentType<TableProps<V, C, E>>;
  RulesHelp: ComponentType<{ locale: Locale; t: TableProps['t'] }>;
  messages: Record<Locale, Messages>;           // 遊戲專屬的 i18n 字串
  preload(): Promise<void>;                     // 預先載入字型與圖像
  optionFields?: Array<{ key: string; labelKey: string; default: boolean }>;      // 房主規則組選項（D-UI-01）
  formatStat?(key: string, value: string | number, locale: Locale): string;       // 結算頁／個人頁翻譯統計值（D-UI-01）
  summary?(view: V, t: TableProps['t']): { title: string; detail: string };       // 頂欄摘要（D-UI-01）
  AssetGallery?: ComponentType<{ locale: Locale }>;                               // /dev/assets 素材總覽（D-UI-11）
}

interface TableProps<V = unknown, C = unknown, E = unknown> {
  view: V;
  viewer: Viewer;
  legal: C[];
  pending: Pending[];                           // 只包含跟此觀看者有關的項目
  deadlines: Record<SeatId, number>;            // 各座位的截止時間（伺服器 epoch ms，不含時間庫）
  banks: Record<SeatId, number>;                // 各座位剩下的時間庫（ms）（D-UI-02）
  events: E[];                                  // live：本次更新的新事件；replay：開局至目前步驟的完整歷史（D-UI-07）
  eventSeq: number;                             // 事件流水號，每次有新事件就遞增
  queued: C | null;                             // 自己在目前回應窗口已提交、尚未結算的指令
  seats: TableSeat[];                           // 座位上的玩家與連線／代打狀態
  locale: Locale;
  t: (key: string, params?: Record<string, string | number>) => string;  // 平台＋遊戲字串翻譯
  serverNow: () => number;                      // 換算成伺服器時間的現在時刻
  send(cmd: C): Promise<SendResult>;
  mode: 'live' | 'replay';                      // live：線上對局；replay：重播（不能操作）
}
```

- 畫面以 `view` 為準；`events` 只用來播動畫與寫日誌（`replay` 模式下會傳入開局至今的完整歷史以供跳步重建，`D-UI-07`），動畫播完要和 `view` 一致
- 平台外殼負責頂欄、計時、聊天抽屜、設定、結算頁；`Table` 負責外框以內的所有內容
- `optionFields`、`formatStat`、`summary`（`D-UI-01`）與 `AssetGallery`（`D-UI-11`）讓平台頁面不需 import 遊戲內部型別即可顯示房間選項、統計譯名、頂欄摘要與 `/dev/assets` 素材總覽

## 7. 測試工具（`packages/game-sdk/testing`）

| 工具 | 用途 |
|---|---|
| `runScenario` | 規則 fixture：給定規則組、seed、可選的座位快照 `seats`、可選的初始牌序、指令序列，比對事件與 view |
| `fuzz` | 大量隨機對局，自動檢查 SDK-INV-01～08；選項 `seats: ({ seatCount, rng }) => SeatInit[]` 可以讓每局隨機指定性別，`setup` 與重播（SDK-INV-02）用同一份 |
| `checkRedaction` | 針對單一 state 檢查所有 viewer 的輸出 |
| `replay` | 用 seed、座位快照 `seats` 和指令日誌重建任一版本的 state（`MatchSpec.seats`，省略時不傳給 `setup`） |

Fixture 編號格式為 `R-<領域>-<序號>`，對應 RULES.md 的條目。

## 8. 版本與相容

> 已遷移至 `openspec/specs/sdk/spec.md`（變更 specify-hosted-module），本節不再維護。

- 只要規則行為改變，就遞增 `rulesVersion`
- 進行中的對局固定在開局版本（P-MATCH-06）
- 預設做法：遊戲套件裡保留已凍結的舊版引擎（例如 `rules/v1`、`rules/v2`），GameRegistry 以 `(id, rulesVersion)` 查找；view 的 schema 也帶版本，前端為舊版 view 保留轉換層

| ID | 待決 | 預設 |
|---|---|---|
| SDK-Q1 | 舊版引擎要保留多久 | 只要還有紀錄需要重播就一直保留；改為只保留最終快照的話，就犧牲舊局的逐步重播 |

## 9. 遊戲套件（ADR-0005）

> 已遷移至 openspec/specs/pkg/spec.md（變更 add-suspend-resume）：載入、格式版本、不合法套件、id 撞名、前端共用模組分別是 PKG-01～05，本節不再維護（套件目錄結構與描述檔欄位的說明以程式為準：`packages/game-sdk/src/manifest.ts`）。

遊戲以「遊戲套件」發佈給平台：`GAMES_DIR` 底下的一個子目錄。平台啟動時載入，不必重建平台。

```
fogport/
  manifest.json
  server/server-<hash>.js     伺服器入口：已打包的 ESM，平台用 import() 載入，不對外提供
  client/client-<hash>.js     前端入口：已打包的 ESM，平台以 /games/<id>/… 提供給瀏覽器
  client/client-<hash>.css
  client/…                    其他素材與 .br／.gz 預先壓縮檔
```

```ts
interface GameManifest {
  format: 1;                                  // 套件格式版本，必須等於平台的 SDK_VERSION
  id: string;                                 // 與 GameModule.id 相同，同時是目錄名稱與網址路徑 /<id>
  version: string;                            // 套件版本，只用於顯示與記錄
  server: string;                             // server/ 底下的入口檔名
  client: { script: string; styles: string[] };  // client/ 底下的入口與樣式檔名
  reservedNames?: string[];                   // 不給玩家使用的暱稱，例如遊戲名稱
}

// 伺服器入口的 default export；依規則版本由舊到新，最後一個是新對局用的版本
interface GameServerEntry {
  modules: Array<{ module: GameModule; bots: BotProvider }>;
}

// 前端入口的 default export；rules 給前端算 legal 與重播（D-PLAT-14），同樣由舊到新
interface GameClientEntry {
  client: GameClientModule;
  rules: GameModule[];
}
```

- 前端共用模組：`react`、`react-dom`、`react/jsx-runtime`、`@platform/ui-kit` 一律由平台提供，遊戲不能自己打包一份，否則 hooks 會失效、ui-kit 的 context 也接不起來。用 `@platform/game-build` 的 `buildGamePackage()` 建置時會自動處理。
- 其他相依（包括 `@platform/game-sdk` 的純函式）由遊戲各自打包。
- `format` 的大版本綁定共用模組的大版本（目前是 React 19 與 ui-kit v1）。這兩者的介面一改，`format` 就遞增，所有遊戲重新建置。
- 遊戲大廳在 `/<id>`，所以 id 不能跟平台的頂層路徑撞名（`api`、`room`、`admin`……完整清單在 `@platform/protocol/routes` 的 `PLATFORM_PATHS`）。
- 平台遇到不合法的套件（manifest 格式錯、`format` 不符、目錄名稱與 id 不符、id 跟平台路徑撞名、缺檔、入口匯出不對）會跳過並記錄 error，其他遊戲照常載入。
- 開發時（workspace 內、沒有設定 `GAMES_DIR`）：平台直接引用遊戲入口的原始碼，不必先建置。

## 10. 與 katan 的對照（未來接入時參考）

| katan（`packages/rules`） | 本合約 |
|---|---|
| `profiles.ts` | `rulesets` |
| `project.ts` | `view` |
| `pending.ts` | `pending` |
| `rng.ts` | state 內的 seeded RNG |
| `packages/bots` 的等級 | `BotPolicy.level` |

接入前要確認：交易協商（多人同時出價、回應）能用多個同時存在的 `pending` 表達。

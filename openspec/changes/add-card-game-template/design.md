# Design

## Context

本變更在現有 `game-platform`（SDK v6、多遊戲外殼一般化完成）之上，新增一套面向撲克、紙牌與麻將等牌桌遊戲的可複用開發套組、起步範本與三款可玩範例遊戲。動機詳見 `proposal.md`。

**遷移的舊章節**：無（本變更為全新能力，不涉及 `docs/legacy/fogport/` 舊文件遷移）。

**契約與 SDK 版本**：**不遞增**。`SDK_VERSION` 維持 `6`；`contracts/` 內機器可讀契約不變；`SHARED_MODULES`（`react`、`react-dom`、`react/jsx-runtime`、`@platform/ui-kit`）維持不變。既有 `@platform/game-sdk` v6 的隱藏資訊檢查（`view`/`redact`/`hiddenFacts`）、確定性 `sfc32` RNG（`RngState` 可序列化）、`Pending` 同時回應窗口（`window: 'response'`、`windowId`、`optional`）、計時檔位、暫存續玩（`resume: 'suspend'`）、`optionFields`（`boolean`/`select`）、`supportsAutopass`、`ResultsSummary`、`statKeys`、`BotInput.events` 已完整覆蓋牌桌類遊戲所需能力。

**平台約束查核結果**：
- `PLATFORM_PATHS`（`packages/protocol/src/routes.ts`）包含：`api`、`ws`、`games`、`assets`、`healthz`、`room`、`join`、`leaderboard`、`u`、`profile`、`replay`、`login`、`register`、`forgot`、`reset`、`verify`、`rules`、`admin`、`dev`。三款新遊戲 ID `big-two`、`mini-bridge`、`mahjong` 均符合 `/^[a-z][a-z0-9-]{1,31}$/` 且**不與任何保留路徑碰撞**。
- `SDK-INV-07` 步數上限（`packages/game-sdk/src/testing/fuzz.ts`）：預設 `maxSteps = 5000`。136 張麻將單局最壞步數估算：
  - `mahjong/tw16@1`：136 - 65（開局四家 16×4+1）- 16（鐵八墩）= 55 次摸牌，加最多 4 次槓補牌共 ≤ 59 回合；每回合至多 1 次槓／棄牌＋3 家回應窗口 ≈ 4～5 步，全場最壞約 **≤ 300 步**。
  - `mahjong/jp13@1`：136 - 53（開局四家 13×4+1）- 14（王牌）= 69 次摸牌，加最多 4 次槓補牌共 ≤ 73 回合；每回合至多 1 次立直或槓／棄牌＋3 家回應窗口 ≈ 4～5 步，全場最壞約 **≤ 365 步**。
  兩者皆低於 `maxSteps = 5000` 超過 10 倍，且透過「每局總槓數上限 4 次且僅在活牌堆有可補牌時允許開槓」保證嚴格單調終止。

## Goals / Non-Goals

**Goals:**
- 以零破壞性契約變更的方式，提供同時服務 monorepo 內範例遊戲與未來外部獨立遊戲 repo（遵循 `CLAUDE.md` 契約邊界與 `PKG-06a` 發佈管線）的共用牌桌套組。
- 確保伺服器端規則與電腦策略純淨無 React／DOM 相依，且原生相容 `SDK-INV-01`～`08`（包含同面多張麻將牌實體唯一識別與公開寶牌指示牌邊界）。
- 以三款機制截然不同的可玩範例遊戲（大老二、迷你橋牌、台灣 16 張／日本 13 張立直麻將）實測驗證套組的抽象邊界與平台多遊戲共存能力。

**Non-Goals:**
- 不將 `@platform/card-game-kit` 加入 `SHARED_MODULES`（避免擴大平台前端執行期常駐包體與版本耦合）。
- 不改動 `RoomSettingsForm` 支援數值輸入欄位（範例遊戲選項一律使用既有 `boolean` 與 `select`）。
- 迷你橋牌不實作完整 35 階段叫牌競標系統。
- 台灣 16 張麻將（`mahjong/tw16@1`）初版規則組**不含花牌（春夏秋冬／梅蘭竹菊）與多局莊家連莊**（單局東風東局制，便於標準化單局結算與積分對戰；花牌與連莊可於後續規則版本擴充）。
- 日本 13 張立直麻將（`mahjong/jp13@1`）初版規則組採單局制、1 張公開寶牌指示牌與核心標準役種，**不含半莊連莊、裡寶牌／槓寶牌、特殊途中流局（四風連打／九種九牌／四家立直／四槓散了）與特殊役滿（國士無雙／十三么等）**。

## Decisions

### 1. 雙層架構：共用套件（`packages/card-game-kit`）＋ 起步範本（`templates/card-game/`）

**選擇**：拆分為兩層：
- **Tier A：`packages/card-game-kit`（`@platform/card-game-kit`）** — 版本化函式庫套件，編譯時由 `@platform/game-build` 依各遊戲實際引用打包（支援 tree-shaking 與每遊戲獨立 CSS 抽取，自然遵守 `PKG-06`），並隨 `scripts/build-sdk-packages.mjs` 發佈為 `@cxyfer/platform-card-game-kit`。
- **Tier B：`templates/card-game/` ＋ `scripts/create-card-game.mjs`（`pnpm new:card-game <id>`）** — 置於 `games/` 之外的最小四套件起步範本與腳手架腳本。

**替代方案與取捨**：
- *不把範本放在 `games/_template`*：`pnpm-workspace.yaml` 使用 `games/*/*`，且 `pnpm build:games` 與 `scripts/collect-games.mjs` 會自動建置並蒐集 `games/*` 下每個目錄；放在 `templates/card-game/` 可避免誤把範本打包上架。
- *不把 `@platform/card-game-kit` 加入 `SHARED_MODULES`*：非牌桌遊戲不需承擔紙牌元件體積；由 `buildGamePackage` 打包進各牌桌遊戲 bundle（搭配 Vite CSS 抽取）即可兼顧體積與 `PKG-06` 樣式隔離。

### 2. `@platform/card-game-kit` 嚴格前後端分離的子路徑匯出

| 子路徑 | 相依 | 內容 |
|---|---|---|
| `@platform/card-game-kit` | `@platform/game-sdk`、`zod`（零 React／DOM） | 撲克與麻將牌組原語、確定性洗發抽／牌尾補牌／回收、區域視角投影與隱藏資訊／事件遮蔽、順位／攀升／吃墩／面子槓牌胡牌聽牌／優先權宣告窗口、計分排名、電腦輔助 |
| `@platform/card-game-kit/ui` | peerDep `react`，dep `@platform/ui-kit` | `PlayingCard`、`MahjongTileView`、`CardHand`、`SeatStrip`、`SeatBadge`、`TableCenter`、`ActionBar`、`EventLog`、`useEventLog` |
| `@platform/card-game-kit/ui.css` | 僅使用 `@platform/ui-kit/tokens.css` 變數 | `.cgk-*` 命名空間樣式（`--tap` >= 44px、`prefers-reduced-motion`） |
| `@platform/card-game-kit/testing` | `@platform/game-sdk/testing` | `verifyCardGameModule`（整合 `fuzz`、開局 `checkRedaction` 與三級電腦完賽驗證） |

**核心設計細項**：
- **實體唯一識別符（解決 `SDK-INV-06` 同面多張牌誤報與字牌衝突）**：`@platform/game-sdk/testing` 的 `checkRedaction` 以 `JSON.stringify(view).includes(JSON.stringify(token))` 檢查隱藏資訊是否洩漏。所有實體牌張 MUST 具全域唯一實例 ID：
  - 單副撲克：`S2`..`SA`（選用 `JK1`/`JK2`）；多副撲克：`0:S2`、`1:S2`。
  - 麻將牌（34 種互異面值 × 4 份 `#0..#3` = 136 張）：數牌 `1m`..`9m`（萬）、`1p`..`9p`（筒）、`1s`..`9s`（條）；風牌 `E`（東）、`S`（南）、`W`（西）、`N`（北）；三元牌 **`DR`（紅中）、`DG`（青發）、`DW`（白板）**（避免白板與西風 `W` 碰撞）。搭配純函式 `faceOf(id)`／`copyOf(id)` 解析牌種與面值，牌型比較以 `faceOf` 運算、狀態與 `hiddenFacts` 一律追蹤實體 ID。
- **區域模型與視角投影**：`projectTableView(state, viewer, options)` 統一產生座位（己方手牌＋全體張數＋公開區）、觀戰（張數＋公開區）、全知（全部手牌供重播）畫面；`collectZoneHiddenFacts(state, options)` 自動從各私有手牌區與未公開牌堆／王牌區產出 `HiddenFact[]`（並支援動態排除已公開區域，如迷你橋牌首攻後的明手手牌、已宣告之暗槓面子，以及日本麻將已翻開的寶牌指示牌）；`redactPrivateEvent` 對私有摸牌／補牌／發牌事件替換牌張清單為張數。
- **核心規則輔助模組**：
  - `deck.ts`：標準撲克（可配置點數序 `2..A` 或 `3..2`、花色序台灣 `♣<♦<♥<♠` 或香港 `♦<♣<♥<♠`）與麻將牌組建構；`shuffleDeck`、`dealHands`、`drawFromDeck`、**`drawFromBack`**（自牌尾補牌，供槓牌嶺上補張使用）、`recycleDiscard` 均為純函式並接收 `Rng`／`RngState`。
  - `turn.ts`：`nextSeat(seat, seatCount, dir, isActive)` 與莊家輪轉。
  - `climbing.ts`：攀升出牌狀態（`leadSeat`、`lastPlaySeat`、`currentCombo`、`passedSeats`）與全員過牌重置。
  - `trick.ts`：`legalFollowSuitCards`、單墩蒐集、`resolveTrickWinner`（王牌 > 領出花色 > 其餘，同花色依點數序）。
  - `meld.ts`：
    - 面子與槓牌原語：`isPair`、`isTriplet`、`isQuad`、`isSequence`，以及明槓（`findOpenKong`）、暗槓（`findClosedKongs`）與加槓（`findAddedKongs`，由既有碰牌升級為槓）。
    - 通用胡牌與聽牌計算：`canWinStandardHand(faces, meldCount)`（`meldCount` 為剩餘須在手牌中湊齊的面子數，即扣除**全部已宣告面子數（含暗槓）**，如日本麻將 `4 - melds.length`、台灣麻將 `5 - melds.length`，並可回傳所有合法分解供平胡／一盃口／對對和判定）、`isSevenPairs(faces)`（14 張且為 7 組互異面值對子，排除 4 張同牌拆兩對）、`waitingFaces(handFaces, meldCount, options)`（枚舉 34 種面值回傳所有能胡牌之聽牌進張集合，供聽牌判定、振聽檢查、立直暗槓不改聽牌檢查與流局聽牌判定共用）。
    - 優先權宣告窗口：`openClaimWindow`／`resolveClaimWindow`（優先權 `hu > kong/pong > chow`，同級依棄牌者起算順位，直接對映 SDK `Pending` 的 `window: 'response'` 與 `windowId`）。
  - `scoring.ts`：`rankOutcomeByScore`（單人或隊伍、高分勝或低分勝、平手判定 `'draw'`）。
  - `bot.ts`：`scoreAndPick`（確定性 RNG 打破平手）、`fallbackLegal`、`createBotProvider`、基於 `BotInput.events` 的記牌 fold 工具。

### 3. 發佈管線擴充（`scripts/build-sdk-packages.mjs`）

- 依序建置：`game-sdk` → `ui-kit` → `card-game-kit` → `game-build`。
- 子路徑原始碼與編譯產物對齊：`src/index.ts` → `dist/index.{js,d.ts}`（`.`）、`src/ui/index.ts` → `dist/ui/index.{js,d.ts}`（`./ui`）、`src/ui.css` → `dist/ui.css`（`./ui.css`）、`src/testing/index.ts` → `dist/testing/index.{js,d.ts}`（`./testing`），於 `SPECS` 中統一對應 `entries: { index: 'index.ts', 'ui/index': 'ui/index.ts', 'testing/index': 'testing/index.ts' }`。
- 擴充 `emitDeclarations` 的 TypeScript `paths`，同時包含：
  - `'@platform/game-sdk': ['./game-sdk/dist/index.d.ts']`
  - `'@platform/game-sdk/testing': ['./game-sdk/dist/testing/index.d.ts']`（避免 `card-game-kit/src/testing/index.ts` 引用 `@platform/game-sdk/testing` 時觸發 `TS6059`）
  - `'@platform/ui-kit': ['./ui-kit/dist/index.d.ts']`
- 映射發佈名稱為 `@cxyfer/platform-card-game-kit`，並沿用現有 `rewriteDeps`（`scripts/build-sdk-packages.mjs:228`）鎖定**精確版本**（無 `^`）：`@platform/game-sdk: npm:@cxyfer/platform-game-sdk@<ver>` 與 `@platform/ui-kit: npm:@cxyfer/platform-ui-kit@<ver>`（與 `PKG-06a` 及 `sdk-packages.test.ts` 一致），保留 `./ui`、`./ui.css`、`./testing` 子路徑 exports。

### 4. 起步範本與腳手架（`templates/card-game/` ＋ `scripts/create-card-game.mjs`）

- 範本內含最小可玩四套件（`rules`、`bots`、`client`、`bundle`，以最小比大小牌局示範完整 SDK＋`card-game-kit` 接線，含 `{{GAME_ID}}`、`{{GAME_PKG}}`、`{{CSS_PREFIX}}` 佔位符）。
- `scripts/create-card-game.mjs`（透過 `package.json` 暴露 `pnpm new:card-game <id>`，並支援選用 `--games-dir <dir>` 參數，預設 `<repo>/games`，以利測試輸出至隔離暫存目錄而不污染真實 `games/`）：
  1. 以與 `gameManifest.id` 一致的格式 `/^[a-z][a-z0-9-]{1,31}$/` 驗證 `<id>`。
  2. 檢查 `<id>` 不在 `PLATFORM_PATHS` 內。
  3. 檢查 `<gamesDir>/<id>` 尚未存在（若驗證任一項失敗直接退出非零，不建立目錄）。
  4. 遞迴複製並替換佔位符後，印出下一步指令。

### 5. 三款初始範例遊戲設計與平台整合細節

三款遊戲均採 `games/<id>/{rules,bots,client,bundle}` 四套件結構、宣告 `resume: 'suspend'`、支援繁中與英文雙語、`RulesHelp`、`statKeys`、初／中／高三級電腦策略，並各自獨立 CSS 命名空間（`.b2-*`、`.mb-*`、`.mj-*`）：

1. **`games/big-two`（`id: 'big-two'`，大老二）**
   - 規則組：`big-two/classic@1`（4 人，13 張，`rankedEligible: true`）。
   - 選項（休閒局，`optionFields` 僅用 `select`/`boolean`）：`suitOrder`（`'taiwan'` `♣<♦<♥<♠`｜`'hk'` `♦<♣<♥<♠`）、`mustStartClubThree`（`boolean`，預設 `true`）。
   - **牌型、自由領出與怪物牌型壓制規則**：
     - 合法牌型：單張、對子、五張牌型（順子 < 同花 < 葫蘆 < 鐵支帶單 < 同花順）；不含三條；點數序 `3<4<5<6<7<8<9<10<J<Q<K<A<2`。
     - 自由領出（`currentCombo === null`，含開局首出）：可打出任意合法單張、對子或五張牌型（**包含鐵支帶單與同花順**），自由領出時**禁止 `pass`**。啟用 `mustStartClubThree` 時，由持有 `C3` 的座位首出且首出牌型必須包含 `C3`；關閉 `mustStartClubThree` 時由座位 0 自由領出。
     - 順子／同花順合法序列與大小序：允許 10 組連續序列（**禁止 `J-Q-K-A-2`、`Q-K-A-2-3`、`K-A-2-3-4` 跨頭尾**），序列強弱由大至小固定為：`2-3-4-5-6` > `10-J-Q-K-A` > `9-10-J-Q-K` > `8-9-10-J-Q` > `7-8-9-10-J` > `6-7-8-9-10` > `5-6-7-8-9` > `4-5-6-7-8` > `3-4-5-6-7` > `A-2-3-4-5`；同序列比較該序列關鍵最大牌之花色（`2-3-4-5-6` 比 `2`、`A-2-3-4-5` 比 `5`，其餘比最高點數牌）依當局 `suitOrder` 決定。
     - 其餘同牌型比大小：
       - 單張：比點數（`3..2`），同點比當局 `suitOrder`。
       - 對子：比對子點數（`3..2`），同點比兩張中較大花色。
       - 同花：依手牌五張點數由大至小（`2..3`）字典序比較，完全同點數時比花色（依當局 `suitOrder`）。
       - 葫蘆：比三條點數（`3..2`）。
       - 鐵支帶單（怪物牌型）：比四條點數（`3..2`）。
       - 同花順（怪物牌型）：比上述 10 組順子序列大小，同序列比花色。
     - 怪物牌型跨牌型壓制：**鐵支帶單（`fourOfAKind`）** 與 **同花順（`straightFlush`）** 在桌面有待壓制牌型時，可跨牌型壓制**任意非怪物牌型**（單張、對子、順子、同花、葫蘆）；怪物之間 `straightFlush > fourOfAKind`。
   - **倍數罰分零和結算**：
     - 首位手牌歸零者獲勝；每位剩餘對手之罰分為：`penalty = cardsLeft * (cardsLeft >= 10 ? 2 : 1) * (2 ** twosLeft)`（`twosLeft` 為該對手結束時仍持有的點數 `2` 張數）。
     - 零和分數：各敗者 `score = -penalty`，勝者 `score = sum(opponents' penalties)`（`statKeys`: `score`、`cardsLeft`）。
   - 電腦：`easy` 隨機合法；`normal` 優先最小可壓制牌型、自由領出優先出多張牌型並保留怪物牌型／`2`、手牌仍高於 10 張或他家快出清時優先清 `2` 與降張數；`hard` 讀取 `events` 追蹤已出 `2`/`A` 與高張，偵測對手 ≤ 2 張時頂大或以怪物牌型截斷對手順勢。

2. **`games/mini-bridge`（`id: 'mini-bridge'`，迷你橋牌）**
   - 規則組：`mini-bridge/single@1`（4 人固定 2v2：`0&2` NS vs `1&3` EW，`rankedEligible: true`）。
   - 流程：
     1. 發每人 13 張，計算並公開雙方搭檔大牌點總和（`A=4, K=3, Q=2, J=1`）；高分方為莊家方（**兩隊同分由座位 0 所屬 NS 方任莊家方**）；莊家方內大牌點較高者為莊家、搭檔為明手（**隊內兩人同大牌點時由座位編號較小者任莊家**，即 NS 為座位 `0`、EW 為座位 `1`）。
     2. `contract` 階段（`timeoutClass: 'decision'`）：莊家決定王牌花色（`♠/♥/♦/♣/NT`）與合約層級（`part` = 7 墩、`game` = 無王 9 墩／高花 10 墩／低花 11 墩）。
     3. `play` 階段（`timeoutClass: 'turn'`）：13 墩跟花吃墩；莊家左手邊防家首攻，首攻落地後標記 `dummyRevealed = true`（明手手牌立即從 `hiddenFacts` 移除並於所有人畫面公開），輪到明手順位時 `pending` 改指派給莊家代打明手牌張。
   - **合約計分公式（零和隊伍分數）**：
     - 達成合約（`tricks >= target`）：設超六墩數 `odd = tricks - 6`；墩分 `trickPts` 為低花（`♣/♦`）`odd * 20`、高花（`♥/♠`）`odd * 30`、無王（`NT`）`40 + (odd - 1) * 30`；獎分 `bonus` 為部分合約 `+50`、成局合約 `+300`；莊家方得分 `+(trickPts + bonus)`、防家方得分 `-(trickPts + bonus)`。
     - 合約倒墩（`tricks < target`）：罰分 `penalty = (target - tricks) * 50`；莊家方得分 `-penalty`、防家方得分 `+penalty`。
     - 以 `team: 'ns' | 'ew'` 產出 `Outcome`（`statKeys`: `tricks`、`score`）。
   - 電腦：`easy` 隨機合法；`normal` 依最長／最強花色選王牌與合約，出最小贏張或墊最小敗張、缺門王吃；`hard` 讀取 `events` 記王牌與大牌，採第二家出小、第三家出大與領攻長門啟發。

3. **`games/mahjong`（`id: 'mahjong'`，麻將：台灣 16 張／日本 13 張立直）**
   - **共用結構與資訊隔離**：
     - 136 張標準牌（`1m..9m`、`1p..9p`、`1s..9s`、`E/S/W/N`、`DR/DG/DW` × `#0..#3`）；`resume: 'suspend'`；前端宣告 `supportsAutopass: true` 與 `.mj-*` 樣式命名空間。
     - **暗槓與門清語意**：暗槓宣告後將該 4 張牌由手牌移入公開副露區（標記 `kind: 'closedKong'`）並自 `hiddenFacts` 移除；手牌胡牌分解扣除**全部已宣告面子數（含暗槓）**；**門清**判定將暗槓視為不破門清（`melds.every(m => m.kind === 'closedKong')`）。
     - **加槓邊界**：初版加槓不開搶槓窗口，直接自牌尾補牌（`drawFromBack`）。
     - **回應窗口防洩漏**：棄牌後一律對其餘三家開啟同一 `windowId` 的 `window: 'response'` 同時回應窗口（優先權 `hu > kong/pong > chow`，同級依棄牌者起算順位）；**窗口尚未結算前，`view(s, viewer)` 不得公開他家已緩衝的宣告內容或手牌 ID**（避免單步 `checkRedaction` 洩漏並遵守 `MATCH-13b`）；所有待回應座位提交後才結算並公開勝出宣告與涉及牌張。私有摸牌與牌尾補牌事件均經 `redactPrivateEvent` 遮蔽。
   - **規則組 A：`mahjong/tw16@1`（台灣 16 張麻將）**
     - 4 人，每人起手 16 張，莊家（座位 0）起手加摸第 17 張開始；牌尾預留 16 張海底鐵八墩（不可摸），活牌堆耗盡無人胡牌即流局平手；單局總槓數上限 4 次，開槓須活牌堆尚餘至少 1 張可補牌，槓後呼叫 `drawFromBack` 自牌尾補牌並標記 `lastDrawWasKong`（支援槓上開花）。
     - 胡牌：5 面子（含副露與暗槓）＋1 對子共 17 張（`canWinStandardHand(handFaces, 5 - melds.length)`）。
     - 動作：回合內可自摸胡、暗槓、加槓、棄牌；棄牌回應窗口提供胡（榮胡）、明槓、碰、吃（限下家）、過。
     - **底加台數計分（零和）**：底 3 台，單家支付額 `points = (3 + totalTai) * 100`；放槍由放槍者單獨支付（勝者 `+points`、放槍者 `-points`），自摸由其餘三家各付（勝者 `+3*points`、三家各 `-points`）；台型：莊家（+1）、門清（+1）、自摸（+1，門清自摸不求人合計 +3）、三元刻（`DR`/`DG`/`DW` 每組 +1）、場風東／門風刻（各 +1）、**平胡（+2：5 組全順子、雀頭非三元或場／門風、榮胡非自摸，且至少一種分解為兩面聽）**、碰碰胡（+4）、混一色（+4）、清一色（+8）、槓上開花（+1）（`statKeys`: `tai`、`score`）。
   - **規則組 B：`mahjong/jp13@1`（日本 13 張立直麻將）**
     - 4 人，每人起手 13 張，莊家（座位 0）起手加摸第 14 張開始；開局自洗好的 136 張牌尾獨立切出 14 張王牌，拆為 **1 張公開寶牌指示牌（`doraIndicators`，獨立於 `liveWall` 且排除於 `hiddenFacts`）** 與 **13 張隱藏王牌（`deadWallHidden`，列於 `hiddenFacts`，槓後由此 `drawFromBack` 補牌，不觸碰公開指示牌）**；由指示牌推算寶牌面值（數牌 `1→…→9→1`、風牌 `E→S→W→N→E`、三元牌 `DW→DG→DR→DW`）。活牌堆耗盡前總槓數上限 4 次。
     - 胡牌：4 面子＋1 對子（`canWinStandardHand(handFaces, 4 - melds.length)`）或七對子（`isSevenPairs`，限門清），且**必須滿足至少 1 飜有效役種（無役不可胡，寶牌不構成役）**。
     - **核心標準役種**：立直（1 飜，門清）、門前清自摸和（1 飜，門清）、斷么九（1 飜）、役牌（`DR`/`DG`/`DW`/場風 `E`/門風，各 1 飜）、平和（1 飜，門清 4 順子＋非役牌雀頭＋兩面聽）、一盃口（1 飜，門清）、對對和（2 飜）、七對子（2 飜，門清）、混一色（門清 3 飜／副露 2 飜）、清一色（門清 6 飜／副露 5 飜），加計寶牌張數計算總飜數。
     - **簡化飜數點數表（零和）**：閒家／莊家分別為：`1 飜` 1000/1500、`2 飜` 2000/3000、`3 飜` 4000/6000、`4–5 飜（滿貫）` 8000/12000、`6–7 飜（跳滿）` 12000/18000、`8–10 飜（倍滿）` 16000/24000、`11–12 飜（三倍滿）` 24000/36000、`13+ 飜（役滿封頂）` 32000/48000。榮胡由放槍者全額支付；自摸採 100 點進位分攤（莊家自摸三家各付 `ceil100(pts/3)`，閒家自摸莊家付 `ceil100(pts/2)`、兩閒家各付 `ceil100(pts/4)`，勝者得實收總和，維持嚴格零和）。
     - **立直（Riichi）**：門清、打出該捨牌後 `waitingFaces` 非空、未曾立直且活牌堆尚餘 ≥ 4 張時可宣告立直並打出對應捨牌。單局制不預扣 1000 點供託棒（避免流局歸屬破壞零和），直接標記 `riichi = true` 並賦予胡牌時 `+1` 飜立直役；宣告後鎖定手牌，後續摸牌僅能自摸胡（有役）、執行不改變 `waitingFaces` 之暗槓，或自動摸切剛摸入的牌張，回應窗口僅能對可榮胡牌宣告胡（若未振聽）或過牌。
     - **捨牌振聽（Discard Furiten）**：各座 `discardHistory` 保留自己曾經打出的所有牌面（包含已被他家吃／碰／槓走的牌）；若 `waitingFaces` 中任一面值出現在自己的 `discardHistory`，禁止宣告榮胡（`legal` 不提供榮胡、`apply` 拒絕），但自摸仍允許（初版不含同巡暫時振聽）。
     - **流局結算（荒牌流局）**：活牌堆摸盡無人胡牌時，依各家是否聽牌分配總額 3000 點流局罰符（1 聽 3 未聽 `+3000/-1000`、2 聽 2 未聽 `+1500/-1500`、3 聽 1 未聽 `+1000/-3000`、全聽或全未聽 `0`）（`statKeys`: `han`、`score`）。
   - **三級電腦（同時支援 `tw16` 與 `jp13`）**：
     - `easy`：必胡（合法可自摸／榮胡必選），其餘於合法指令中隨機選擇。
     - `normal`：必胡、可門清立直時立直、保留面子與對子並優先打孤張／邊緣么九、遇可促成對對／役牌／明顯改善結構時碰／吃；`jp13` 副露前檢查有役路徑避免陷入無役死局。
     - `hard`：計算簡化向聽數與公開牌（棄牌＋副露＋寶牌指示牌）剩餘有效進張數，優先保留高進張形與寶牌／役種方向，並於他家立直時優先打出安全現物（對手棄牌堆已見面值）進行防守。

4. **開發、相依與既有測試相容性**：
   - `apps/server/package.json` 與 `apps/web/package.json` 的 `devDependencies` 須加入 `@big-two/bundle`、`@mini-bridge/bundle`、`@mahjong/bundle`（`workspace:*`），確保 pnpm 嚴格相依隔離下 `dev-games.ts` 正常匯入。
   - `apps/server/src/dev-games.ts` 與 `apps/web/src/dev-games.ts` 註冊三款新範例遊戲時，**必須維持 `@sample/bundle` 位於陣列第 0 位**（符合 `apps/server/test/server.test.ts:206` 對 `cfg.games[0]` 為 `sample` 的斷言）。
   - 同步更新兩處既有的「單一範例遊戲」硬編碼斷言：
     - `apps/server/test/server.test.ts:2228`（`[EXT-01]`）：將預期排序遊戲清單由 `['arena', 'sample']` 更新為含全部內建開發遊戲加外接遊戲（`['arena', 'big-two', 'mahjong', 'mini-bridge', 'sample']`）。
     - `scripts/docker-smoke.sh:32`：將 `bundled` 目標的 `/api/config` 遊戲清單冒煙檢查更新為驗證全部四款內建遊戲均已載入（含 `sample`、`big-two`、`mini-bridge`、`mahjong`）。
   - 三款遊戲 ID（`big-two`、`mini-bridge`、`mahjong`）均符合命名規則且不與 `PLATFORM_PATHS` 撞名。

## Risks / Trade-offs

- **同面多張牌與公開寶牌指示牌的隱藏資訊邊界（`SDK-INV-06`）** → 全套以實體唯一識別符（`1m#0..3`）追蹤，並明確將 `jp13` 已翻開之 `doraIndicators` 排除於 `hiddenFacts`、僅將其餘 13 張未翻王牌納入 `hiddenFacts`，由 `CARDKIT-11b` 逐回合檢驗 `checkRedaction`。
- **136 張麻將與 `SDK-INV-07` 步數及執行效能** → 實測 `fuzz.ts` 預設 `maxSteps = 5000`，單局最多約 300～365 步，具 10 倍以上餘裕；且 `waitingFaces` 與 5 面子遞迴分解以面值計數陣列（長度 34 `number[]`）實作並加剪枝，確保單次查詢在亞毫秒內完成不拖慢 `fuzz` 與 50/200/1500ms 電腦思考預算。
- **日本麻將立直暗槓不改聽牌判定** → 暗槓僅於滿足「門清已立直、槓後剩餘手牌計算出之 `waitingFaces` 與槓前完全相同」時才開放合法，避免破壞標準立直規則與振聽一致性。
- **迷你橋牌明手公開的動態 `hiddenFacts` 一致性** → 首攻落地後同步更新 `dummyRevealed`、移除明手 `hiddenFacts` 並於三種視角公開，由 `CARDKIT-10a` 在首攻前後逐回合檢驗 `checkRedaction`。
- **大老二怪物牌型與五張組合列舉** → 13 張手牌的合法 5 張組合與怪物牌型（鐵支／同花順）以花色／點數分組剪枝生成，避免每步暴力列舉 C(13,5)；且當桌面為單張／對子時額外附加上手中所有合法怪物牌型指令。
- **多款範例遊戲建置時間與開發模式 CSS 碰撞** → 嚴格以 `.cgk-*`、`.b2-*`、`.mb-*`、`.mj-*` 前綴隔離樣式；並由 `pnpm build:games`、`pnpm typecheck`、`pnpm test`、`pnpm trace` 與 `pnpm contracts:check` 全數驗證。

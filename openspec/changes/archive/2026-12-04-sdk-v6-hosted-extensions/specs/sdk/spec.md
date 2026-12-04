# Spec Delta

## ADDED Requirements

### Requirement: SDK-10 遊戲模組支援非枚舉指令空間
`GameModule` SHALL 允許省略 `legal`，改提供選用的 `sampleCommand(v, seat, rng)` 依行動者可見畫面與亂數產生合法指令或回傳 `null`；同時保留既有提供 `legal` 模組的行為。

#### Scenario: 省略合法指令枚舉並提供抽樣函式
- **GIVEN** 一款具有組合型指令空間的遊戲模組省略了 `legal` 並提供 `sampleCommand`
- **WHEN** 平台載入該模組並由對局執行環境與前端渲染使用
- **THEN** 平台成功載入該模組，提供 `legal` 的既有模組（如範例遊戲）仍照原有行為運作

#### Scenario: 省略合法指令枚舉時開啟回應窗口
- **GIVEN** 一個省略 `legal` 的模組開啟了帶有 `window: 'response'` 的待決回應窗口
- **WHEN** 平台建立回應窗口並接收該座位送入的回應指令
- **THEN** 平台保守認定窗口內座位皆可能有合法回應而不自動略過，並以 `commandSchema` 解析與 `apply` 預檢驗證該回應指令

### Requirement: SDK-10a 載入時要求至少提供一種合法指令來源
平台在載入遊戲套件時 MUST 拒絕同時缺少 `legal` 與 `sampleCommand` 的 `GameModule`。

#### Scenario: 同時缺少合法指令與抽樣函式
- **GIVEN** 一個遊戲套件的模組既沒有提供 `legal`，也沒有提供 `sampleCommand`
- **WHEN** 平台啟動並載入遊戲套件
- **THEN** 該套件被跳過並記錄錯誤，其他合格遊戲照常上架

### Requirement: SDK-10b 測試工具對非枚舉指令模組檢查不變式
當 `GameModule` 省略 `legal` 時，測試工具 SHALL 改用 `sampleCommand` 抽樣驗證 `SDK-INV-01` 至 `SDK-INV-08`，包括驗證抽樣產生的指令與必答待決行動的逾時指令均通過 `commandSchema` 與 `apply`，且非待決座位的指令必被拒絕。

#### Scenario: 非枚舉模組通過隨機不變式檢查
- **GIVEN** 一個省略 `legal` 且正確實作 `sampleCommand` 的遊戲模組
- **WHEN** 以固定 seed 執行隨機對局不變式檢查
- **THEN** 檢查過程呼叫 `sampleCommand` 並通過 `SDK-INV-01` 至 `SDK-INV-08`

#### Scenario: 必答待決座位無法抽樣合法指令
- **GIVEN** 一個省略 `legal` 的模組在未終局狀態下對必答待決座位的 `sampleCommand` 回傳 `null`
- **WHEN** 執行隨機對局不變式檢查
- **THEN** 檢查失敗並回報 `SDK-INV-07` 與重現用的 seed

#### Scenario: 必答待決座位的逾時指令套用失敗
- **GIVEN** 一個省略 `legal` 的模組對必答待決座位回傳無法通過 `apply` 的逾時指令
- **WHEN** 執行隨機對局不變式檢查
- **THEN** 檢查失敗並回報 `SDK-INV-05` 與重現用的 seed

### Requirement: SDK-11 遊戲模組可宣告選答型待決行動
`Pending` SHALL 支援選用欄位 `optional?: true` 標示非強制立即回應的選答座位（省略時視為必答）；在未終局狀態下，待決行動清單仍需包含至少一個非選答的必答 `Pending`。

#### Scenario: 同時回傳必答與選答待決行動
- **GIVEN** 一款遊戲於行動階段替回合行動者回傳一般必答 `Pending`，同時替其他可交易對手回傳帶有 `optional: true` 的 `Pending`
- **WHEN** 平台讀取待決行動並受理任一位選答對手的互動指令
- **THEN** 選答對手的指令被接受且不影響必答行動者的待決狀態

### Requirement: SDK-11a 測試工具對選答型待決行動放寬必答不變式
當 `Pending.optional` 為 `true` 時，測試工具 SHALL 不要求該座位的 `legal` 或 `sampleCommand` 回傳非空結果，亦不對該待決行動檢查 `SDK-INV-05`；若未終局狀態下沒有任何非選答的必答 `Pending`，測試工具則回報違規 `SDK-INV-07`。

#### Scenario: 選答座位沒有合法動作但不卡死
- **GIVEN** 一場未終局對局同時存在一個可正常抽樣的必答待決座位，以及一個 `optional: true` 且當下沒有動作可做的待決座位
- **WHEN** 執行隨機對局不變式檢查
- **THEN** 檢查不對該選答座位檢查 `SDK-INV-05` 或非空要求，且整體檢查通過

#### Scenario: 未終局只剩選答待決行動
- **GIVEN** 一個模組在未終局狀態下回傳的全數 `Pending` 皆標示為 `optional: true`
- **WHEN** 執行隨機對局不變式檢查
- **THEN** 檢查失敗並回報 `SDK-INV-07` 與重現用的 seed

### Requirement: SDK-12 電腦策略可接收該座位可見的事件紀錄
`BotInput` SHALL 支援選用欄位 `events?: readonly E[]`，提供經過 `GameModule.redact` 以該電腦座位視角遮蔽後的歷史事件紀錄，並維持既有僅讀取畫面與合法指令的電腦策略相容性。

#### Scenario: 電腦策略讀取遮蔽後的對局事件紀錄
- **GIVEN** 一場進行中對局已產生包含公開與私有資訊的事件紀錄
- **WHEN** 平台替某個電腦座位呼叫 `BotPolicy.decide`
- **THEN** `BotInput.events` 包含該座位依 `redact` 規則可見的事件，且不含其他座位的私有資訊

### Requirement: SDK-12a 電腦策略可回傳延遲重查而不立即送出指令
`BotPolicy.decide` SHALL 支援回傳一般指令或結構化延遲重查決策（`{ cmd: C | null; recheckAfterMs?: number }`），使電腦策略在等待其他玩家互動期間能暫緩動作並於指定時間後由平台重新呼叫，而不視為逾時或錯誤（若為必答待決座位回傳 `{ cmd: null }` 且未提供有效正數 `recheckAfterMs`，則立即退回 `onTimeout`）。

#### Scenario: 回傳延遲重查決策
- **GIVEN** 一個電腦策略在等待對手回覆報價時回傳 `{ cmd: null, recheckAfterMs: 6000 }`
- **WHEN** 平台處理該次決策回傳值
- **THEN** 平台不送出指令也不轉用逾時指令，並維持既有的回傳單一指令相容性

#### Scenario: 必答座位回傳空指令且無延遲重查時退回逾時
- **GIVEN** 一個非選答的必答待決座位，其電腦策略回傳 `{ cmd: null }` 且沒有正數 `recheckAfterMs`
- **WHEN** 平台處理該次決策回傳值
- **THEN** 平台立即改送該待決行動的 `onTimeout` 指令以維持對局推進

### Requirement: SDK-13 規則組可宣告分組與快速配對資格及可用電腦等級
`RulesetDef` SHALL 支援選用欄位 `groupKey?: string`、`quickMatchEligible?: boolean` 與 `botLevels?: readonly BotLevel[]`，分別宣告規則組分組顯示鍵、是否允許快速配對（省略預設為允許）與支援的電腦難度等級（省略預設為支援全部等級）。

#### Scenario: 規則組宣告可用電腦等級與配對資格
- **GIVEN** 某規則組宣告 `groupKey`、`quickMatchEligible: false` 與 `botLevels: ['easy', 'normal']`，另一既有規則組省略上述欄位
- **WHEN** 平台載入這兩款遊戲套件
- **THEN** 前者保留其宣告設定，後者預設允許快速配對且支援全部三種電腦等級

### Requirement: SDK-13a 規則組可宣告預設計時檔位與時間銀行及寬限期覆寫
`RulesetDef` SHALL 支援選用欄位 `defaultTiming?: TimingPreset`、`timeBankMs?: number` 與 `graceMs?: number`（其中 `TimingPreset = 'fast' | 'standard' | 'relaxed' | 'untimed'`），允許長局規則組覆寫預設計時檔位、開局時間銀行上限與斷線寬限期（省略時沿用平台預設值）。

#### Scenario: 規則組宣告長局計時覆寫
- **GIVEN** 某規則組宣告 `defaultTiming: 'untimed'`、`timeBankMs: 300_000` 與 `graceMs: 120_000`
- **WHEN** 平台載入該遊戲套件並以此規則組開局
- **THEN** 載入後的規則組保留上述覆寫參數，省略覆寫的規則組沿用平台預設值

### Requirement: SDK-13b 載入時拒絕不合法的規則組擴充宣告
平台在載入遊戲套件時 MUST 拒絕包含下列不合法 `RulesetDef` 擴充欄位的套件：`botLevels` 為空陣列或含重複／未知電腦等級、`groupKey` 為空字串或超過 64 字元，或 `timeBankMs`／`graceMs` 為非正數或非有限數值。

#### Scenario: 規則組宣告空的電腦等級清單或無效時間銀行
- **GIVEN** 兩個遊戲套件分別宣告了 `botLevels: []` 與 `timeBankMs: 0`
- **WHEN** 平台啟動並載入遊戲套件
- **THEN** 這兩個套件都被跳過並記錄錯誤，其他合格遊戲照常上架

### Requirement: SDK-14 SDK v6 擴充使套件格式版本遞增為 6
`GameModule`、`Pending`、`BotInput`、`BotPolicy` 與 `RulesetDef` 的契約擴充使遊戲套件格式版本（`SDK_VERSION`）遞增為 6，平台 MUST 只載入格式版本等於 6 的遊戲套件並跳過格式版本為 5 或其他版本的套件。

#### Scenario: 載入格式 5 的舊套件
- **GIVEN** 一個格式版本為 5 的遊戲套件與一個格式版本為 6 的遊戲套件，而平台支援的格式版本為 6
- **WHEN** 平台啟動並載入遊戲套件
- **THEN** 格式 5 的套件被跳過並記錄版本不符錯誤，格式 6 的套件正常載入上架

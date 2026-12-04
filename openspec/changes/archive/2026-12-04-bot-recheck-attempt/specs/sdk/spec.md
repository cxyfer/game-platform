# Spec Delta

## MODIFIED Requirements

### Requirement: SDK-12a 電腦策略可回傳延遲重查而不立即送出指令
`BotPolicy.decide` SHALL 支援回傳一般指令或結構化延遲重查決策（`{ cmd: C | null; recheckAfterMs?: number }`），並在 `BotInput` 額外提供 `recheckAttempt?: number`（保證於同一 `(version, window)` 世代初次評估為 `0`、未經歷狀態推進的連續定時重查每次遞增 `1`、狀態版本推進時重設為 `0`），使電腦策略在等待其他玩家互動期間能暫緩動作，並於請求延遲先依平台排程上限鉗制（有人類參與的對局為 `60_000ms`，純電腦對局為 `allBotStep`）後再經 `Math.round` 捨入為整數毫秒的延遲時間，由平台（含 `InlineBotRunner` 與無狀態多工作執行緒池）重新呼叫並做出一致決策，而不視為逾時或錯誤（若為必答待決座位回傳 `{ cmd: null }` 且未提供有效正數 `recheckAfterMs`，則立即退回 `onTimeout`）。

#### Scenario: 回傳延遲重查決策
- **GIVEN** 一個電腦策略在等待對手回覆報價時回傳 `{ cmd: null, recheckAfterMs: 6000 }`
- **WHEN** 平台處理該次決策回傳值
- **THEN** 平台不送出指令也不轉用逾時指令，並維持既有的回傳單一指令相容性

#### Scenario: 必答座位回傳空指令且無延遲重查時退回逾時
- **GIVEN** 一個非選答的必答待決座位，其電腦策略回傳 `{ cmd: null }` 且沒有正數 `recheckAfterMs`
- **WHEN** 平台處理該次決策回傳值
- **THEN** 平台立即改送該待決行動的 `onTimeout` 指令以維持對局推進

#### Scenario: 連續延遲重查遞增重查次數並於狀態推進時重設
- **GIVEN** 一個電腦策略被派發至無 worker 本地狀態的多執行緒執行環境，且依 `BotInput.recheckAttempt` 決定暫緩重查或結束等待
- **WHEN** 對局在同一 `(version, window)` 世代下連續觸發定時延遲重查，隨後由選答待決座位提交指令推進狀態版本
- **THEN** 策略依序收到 `recheckAttempt` 為 `0`、`1`、`2`，且在狀態版本推進後的下一次評估重設為 `0`

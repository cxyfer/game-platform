# Fogport 遺留文件

這裡的文件來自 Fogport repo（DDDDD 平台），只當作撰寫新 spec 的**素材**，不是需求的來源。需求的唯一來源是 `openspec/specs/`。

- 來源：`Fogport` 的 `docs/finalize-specs` 分支，commit `86f7912`（與 `master` `e01e8fe` 只差在文件狀態改為定稿）
- 只複製跟平台有關的文件；霧港遊戲本身的文件、內容與原作邊界的 ADR（0004、0006）沒有複製
- 編號：遷移時保留數字、去掉 `P-` 前綴，例如 `P-MATCH-10` → `MATCH-10`

## 遷移規則

1. 不整批轉換。只有某個變更要改到的領域才遷移。
2. 遷移後，在本目錄對應的章節開頭加上一行標註，例如：
   `> 已遷移至 openspec/specs/match/spec.md（變更 make-turn-timer-optional），本節不再維護。`
3. 遷移後的章節不再修改內容，只保留標註。

## 遷移狀態

| 文件 | 章節 | 狀態 |
|---|---|---|
| `platform/SPEC.md` | §5.2 計時與回應窗口（P-MATCH-10～16） | 已遷移至 `match` spec（變更 make-turn-timer-optional） |
| `platform/SPEC.md` | P-ID-11（玩家性別）、P-REC-06（開局座位快照） | 已一般化並遷移至 `id`、`rec` spec（變更 generalize-player-attributes） |
| `platform/SPEC.md` | §8 積分與排行榜（P-RATE-01～08）、P-REC-05（保存期限） | 已遷移至 `rate`、`rec` spec（變更 add-match-report）；P-RATE-06 由 RATE-06 與 `report` spec 的 REPORT-09、REPORT-12 取代 |
| `platform/SPEC.md` | §5.1 對局 actor（P-MATCH-01～06）、§5.3 斷線與代打（P-MATCH-20～24） | 已遷移至 `match` spec（變更 add-suspend-resume）；P-MATCH-24 以實作為準，並加上暫存的例外 |
| `platform/SPEC.md` | §7 電腦玩家執行環境（P-BOT-01～05） | 已遷移至 `bot` spec（變更 sdk-v6-hosted-extensions）；保留數字並納入事件紀錄與延遲重查語意 |
| `platform/SPEC.md` | §3 帳號與身分（P-ID-01～10） | 已遷移至 `id` spec（變更 harden-login）；以實作現況為準，並加上驗證後才建立憑證、OAuth 改為 POST 發起、限流與管理員設定的新行為 |
| `platform/SPEC.md` | §4 房間與配對（P-ROOM-01～10） | 已遷移至 `room` spec（變更 platform-multi-game-shell） |
| `platform/SPEC.md` | §10 聊天與檢舉（P-CHAT-01～03） | 已遷移至 `chat` spec（變更 platform-multi-game-shell） |
| `platform/SPEC.md` | 其餘章節 | 未遷移 |
| `platform/API.md` | `/api/me`、`PATCH /api/me`、重播回應的性別相關欄位 | 已改成 `attributes`（變更 generalize-player-attributes） |
| `platform/API.md` | `/api/users/:id` | 已改成從結算報告算出，`byStat` 取代 `byFaction`、`byCharacter`（變更 add-match-report） |
| `platform/API.md` | §2「身分」（`/api/auth/*`） | 已過時，以 `id` spec 為準（變更 harden-login）：註冊先驗證、OAuth 發起改為 POST、驗證只對所屬使用者生效、`pendingEmail`、即時連線 4001 |
| `platform/API.md` | 其餘 | 未遷移 |
| `sdk/GAME_MODULE.md` | §3 介面、§4 不變式、§5 電腦策略、§8 版本與相容 | 已遷移至 `sdk` spec（變更 specify-hosted-module） |
| `sdk/GAME_MODULE.md` | §9 遊戲套件 | 已遷移至 `pkg` spec（變更 add-suspend-resume） |
| `sdk/GAME_MODULE.md` | 其餘章節（§1、§2、§6、§7、§10） | 未遷移 |
| `DECISIONS.md` | D-PLAT-38、D-UI-14（玩家性別） | 已一般化（變更 generalize-player-attributes） |
| `DECISIONS.md` | D-PLAT-09（積分顯示、定級、換季） | 已遷移至 `rate` spec（變更 add-match-report） |
| `DECISIONS.md` | D-PLAT-20（管理員） | 已遷移至 `id` spec 的 ID-12 系列（變更 harden-login）；新增 `ADMIN_OAUTH` |
| `DECISIONS.md` | 其餘（含霧港遊戲的決定，只參考 `D-PLAT`、`D-SDK` 等平台條目） | 未遷移 |
| `adr/0001`～`0003`、`0005` | — | 背景參考；新的決定寫在 `docs/adr/` |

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
| `platform/SPEC.md` | 其餘章節 | 未遷移 |
| `platform/API.md` | 全部 | 未遷移 |
| `sdk/GAME_MODULE.md` | §3 介面、§4 不變式、§5 電腦策略、§8 版本與相容 | 已遷移至 `sdk` spec（變更 specify-hosted-module） |
| `sdk/GAME_MODULE.md` | 其餘章節（§1、§2、§6、§7、§9、§10） | 未遷移 |
| `DECISIONS.md` | 全部（含霧港遊戲的決定，只參考 `D-PLAT`、`D-SDK` 等平台條目） | 未遷移 |
| `adr/0001`～`0003`、`0005` | — | 背景參考；新的決定寫在 `docs/adr/` |

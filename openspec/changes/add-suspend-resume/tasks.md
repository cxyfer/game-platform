# Tasks

Workflow：使用者在 `/goal` 明確授權「直接開始實作」，略過 CLAUDE.md 的「使用者審 spec 差異後才實作」關卡；其餘流程照舊（測試先行、`pnpm trace`、archive）。分段 commit：A（SDK 宣告與舊章節遷移）→ B（暫存、續玩、到期）→ C（前端、e2e 與收尾）。

## A. SDK 宣告與舊章節遷移

- [x] A1 先寫失敗的測試：[SDK-09][SDK-09a][SDK-09b] 宣告、拒絕補位續玩與未知層級、格式版本 5；再在 `game-sdk` 加 `GameModule.resume`、`SDK_VERSION = 5`、載入檢查，所有套件描述檔與測試固件改為格式 5，驗證遊戲宣告暫存續玩
- [x] A2 遷移 PKG-01～05：把現有測試加上編號、補 [PKG-05] 共用模組的測試；舊文件 §9 標註已遷移
- [x] A3 遷移 MATCH-01～06、MATCH-20～24：逐條對到具體測試（MATCH-03、04、23 與 MATCH-24 的各情境用 toy 遊戲補強），舊文件 §5.1、§5.3 標註已遷移；更新 `docs/legacy/fogport/README.md`

## B. 暫存、續玩、到期

- [x] B1 migration 0007（含 down 與 migrations 測試）與 schema
- [x] B2 先寫失敗的測試：[MATCH-30][MATCH-31][MATCH-32][MATCH-32a][MATCH-33][MATCH-34][MATCH-34a] 提案與表決、各種取消、自動暫存、暫存的效果與 seed 不外洩；再實作 actor 的暫存與 `MatchManager`
- [x] B3 先寫失敗的測試：[MATCH-35][MATCH-35a][MATCH-37][MATCH-38] 到期作廢、續玩與到期的競態、續玩還原狀態與時間銀行、紀錄標記；再實作續玩與到期作廢（接到伺服器定時器）
- [ ] B4 先寫失敗的測試：[MATCH-36][MATCH-36a][REC-07] 續玩房的鎖定、取得或建立、開始條件、暫存清單；再實作房間與 HTTP、訊息協定

## C. 前端與收尾

- [ ] C1 前端：暫存提案與表決、暫存後的提示、個人頁的暫存清單與續玩；e2e（練習局暫存→個人頁續玩→回到牌桌）
- [ ] C2 更新 ADR-0002、ROADMAP（變更 7 已實作並刪除草稿）、README、legacy README、CLAUDE.md 的實測紀錄（沒有 MODIFIED，「尚未驗證」那行保留）
- [ ] C3 跑 `pnpm typecheck && pnpm test && pnpm build && pnpm e2e && pnpm contracts:check`、`openspec validate --all --strict`、`pnpm trace`，全部通過；archive 後確認 `match`、`sdk`、`rec`、`pkg` 的條數

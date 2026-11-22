# Tasks

Workflow：使用者在 `/goal` 明確授權「直接開始實作」，略過 CLAUDE.md 的「使用者審 spec 差異後才實作」關卡；其餘流程照舊（測試先行、`pnpm trace`、archive）。

## 1. SDK：型別、檢查與版本

- [ ] 1.1 先寫失敗的測試：[SDK-08a] 各種不合法的宣告都被 `achievementProblems` 指出（識別字、key、分類、門檻、統計鍵引用、連續型缺條件、去重型）；合法宣告通過；再在 `@platform/game-sdk` 加型別（`AchievementDef` 等）、`GameModule.achievements` 與 `achievementProblems`
- [ ] 1.2 先寫失敗的測試：[SDK-08b] `SDK_VERSION` 是 4，格式 3 的套件被跳過；再遞增 `SDK_VERSION`（同時把 [SDK-07b] 的「目前是 3」斷言改成大於等於 3，README 同步）
- [ ] 1.3 先寫失敗的測試：[SDK-08a] 載入時拒絕不合法的宣告、合格的照常上架；再在 `checkServerEntry` 呼叫 `achievementProblems`

## 2. 計算（純函式）

- [ ] 2.1 先寫失敗的測試（含 fast-check）：[ACH-02a][ACH-02b][ACH-02c][ACH-02d][ACH-02e][ACH-04][ACH-04a][ACH-08a] `advance` 的各種計數器、條件、分類與連續規則；再寫 `packages/platform-core/src/achievements/advance.ts`
- [ ] 2.2 [ACH-01][ACH-08] 平台成就清單（6a）與成就目錄（`catalog`：平台成就加上目前規則版本的遊戲成就、全平台識別字、指紋）；先寫測試再實作

## 3. 資料與結算

- [ ] 3.1 migration 0005：`achievement_progress`、`achievement_unlocks`、`achievement_meta`（含 down 與 migrations 測試）
- [ ] 3.2 先寫失敗的測試：[ACH-01a][ACH-02][ACH-03][ACH-05][ACH-06][ACH-07][ACH-13][ACH-14] 結算時更新進度與解鎖、作廢不計、重複結算不變、電腦座位與重複座位、換季不變；再在 `settleReport` 第 7 步加 `applyAchievements`
- [ ] 3.3 先寫失敗的測試：[ACH-10a] 結算回傳解鎖內容取自解鎖紀錄、重複結算相同；再改 `SettleResult` 與 `duplicateResult`

## 4. 重算與啟動

- [ ] 4.1 先寫失敗的測試（含 fast-check property）：[ACH-11] 即時逐場結算等於從空狀態重播（產生器含兩個規則版本、作廢、和局、versus／other）；[ACH-11a] 門檻調高、調低、定義移除；再寫 `recomputeAchievements`
- [ ] 4.2 先寫失敗的測試：[ACH-12] 第一次啟動補算既有報告、指紋相同不重算、定義改變重算；再在 `createPlatformServer` 啟動流程加入（接受結算之前）

## 5. 通知、個人頁與前端

- [ ] 5.1 先寫失敗的測試：[ACH-10] 對局結束時每位玩家只收到自己的解鎖、觀戰者與作廢的對局是空陣列；再改 `match.end` 與 `MatchActor.finish`
- [ ] 5.2 先寫失敗的測試：[ACH-09] `profileOf` 回傳所有成就的進度與各級解鎖；再實作；前端個人頁與結算畫面顯示成就；i18n（平台成就文字、範例遊戲文字，含 i18n 測試）；e2e 檢查個人頁
- [ ] 5.3 範例遊戲宣告 `winning-streak` 與 `high-score`，用 `fuzz` 與 `pnpm test` 確認

## 6. 文件與收尾

- [ ] 6.1 更新 ADR-0003（去重型是平台成就專用的第五種累計方式）、ROADMAP（變更 5 已實作）、README、CLAUDE.md 的實測紀錄
- [ ] 6.2 跑 `pnpm typecheck && pnpm test && pnpm build && pnpm e2e && pnpm contracts:check`、`openspec validate --all --strict`、`pnpm trace`，全部通過；archive 後確認 `ach` 有 24 條需求、`sdk` 多了 SDK-08、08a、08b

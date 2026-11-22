# Tasks

## 1. 遷移計時與回應窗口的既有行為

- [ ] 1.1 把既有測試標題的 `P-MATCH-12`～`P-MATCH-16` 改成新編號，並為 MATCH-10、10a、11、12、12a、13、13a、13b、14、15、16、16a 每條補齊至少一個測試；用 `pnpm test` 與追溯檢查確認通過
- [ ] 1.2 在 `docs/legacy/fogport/platform/SPEC.md` §5.2 開頭標註已遷移至 `openspec/specs/match/spec.md`，並更新 `docs/legacy/fogport/README.md` 的遷移狀態表

## 2. 不計時檔位

- [ ] 2.1 先寫失敗的測試：[MATCH-17] 休閒房可以選不計時、設定變更會取消準備；[MATCH-18] 建立不計時的積分房被拒絕、不計時的休閒房改成積分房被拒絕、積分房把計時檔位改成不計時被拒絕；再在協定與房間設定的驗證加上 `untimed`，用 `pnpm test` 確認通過
- [ ] 2.2 先寫失敗的測試：[MATCH-17a] 用假時鐘推進 10 分鐘，沒有逾時指令；[MATCH-17b] 推播的 `deadlines`、`banks` 為空；[MATCH-17c] 回應窗口在 10 分鐘後仍開啟；再修改對局 actor，用 `pnpm test` 確認通過
- [ ] 2.3 加上 [MATCH-13] 不計時時最短持續時間為 2.5 秒的測試，以及不計時對局中斷線的座位過了寬限期由電腦代打的回歸測試；用 `pnpm test` 確認通過

## 3. 前端

- [ ] 3.1 房間設定表單加上不計時選項與繁中、英文字串，積分房不顯示這個選項；用 i18n 對等測試與 `pnpm typecheck` 確認通過
- [ ] 3.2 不計時對局不顯示倒數與時間銀行；用 Playwright 建一間不計時的休閒房下幾步，確認畫面上沒有倒數
- [ ] 3.3 確認現有用戶端遇到無法辨識的計時檔位時的行為（design 第 5 點），把結果寫進 PR 說明；沒有提示重新整理的機制時，在 `docs/ROADMAP.md` 待決事項加一列

## 4. 收尾

- [ ] 4.1 在 `CLAUDE.md` 的「編號」一節補上實測結果：需求標題帶編號時，archive 的合併是否正常（這個變更沒有 MODIFIED，記錄 ADDED 的結果，MODIFIED 留到第一個有 MODIFIED 的變更）
- [ ] 4.2 更新 `docs/ROADMAP.md` 變更 2 的狀態
- [ ] 4.3 跑 `pnpm typecheck && pnpm test && pnpm build && pnpm e2e` 與 `openspec validate --all --strict`，全部通過

## Workflow follow-up

- 合併後 archive 這個變更，確認 `openspec/specs/match/spec.md` 產生且內容正確。

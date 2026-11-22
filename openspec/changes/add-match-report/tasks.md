# Tasks

## 1. SDK 契約：統計鍵宣告

- [x] 1.1 先寫失敗的測試：[SDK-07] 模組宣告統計鍵後公開設定帶出名稱、種類與顯示文字 key，沒宣告時清單為空；再在 `GameModule` 加上選用的 `statKeys`（`category`／`number`）與公開設定的欄位；用 `pnpm test` 與 `pnpm typecheck` 確認通過
- [x] 1.2 先寫失敗的測試：[SDK-07a] 結果含未宣告的鍵、數值鍵填字串，隨機對局檢查失敗並回報鍵與 seed；再在測試工具的 `fuzz` 加上統計檢查（失敗項目用獨立名稱，不併入 SDK-INV 表）；用 `pnpm test` 確認通過
- [x] 1.3 先寫失敗的測試：[SDK-07b] 格式 2 的套件被跳過並記錄錯誤、其他遊戲照常上架；再把 `SDK_VERSION` 遞增為 3（更新 `package.ts` 的版本註解、`@platform/game-build` 與既有的套件測試）；用 `pnpm test` 確認通過
- [x] 1.4 驗證遊戲宣告數值統計鍵 `score`（目前輸出的統計），更新它的規則測試與 `fuzz` 設定；用 `pnpm test` 確認通過

## 2. 報告契約與 `contracts/`

- [x] 2.1 先寫失敗的測試：[REPORT-10] 未知版本、缺少版本的報告被 schema 拒絕，[REPORT-12] 帶結算序號欄位的報告被 schema 拒絕（strict），[REPORT-03] 結果與隊伍的組合（作廢報告全部無結果、正常報告沒有無結果）；再在 `@platform/protocol` 新增 `MatchReport` 的 zod schema 與 `MATCH_REPORT_FORMAT = 1`；用 `pnpm test` 確認通過
- [x] 2.2 先寫失敗的測試：[REPORT-10a] 重新產生的契約檔與已提交的相同、合法報告通過而缺座位清單的報告不通過；再建立 `scripts/contracts/generate.ts`、`contracts/match-report.schema.json`、`pnpm contracts` 與 `pnpm contracts:check`；用 `pnpm test` 確認通過
- [x] 2.3 在 `.github/workflows/ci.yml` 的 `check` job 加一步 `pnpm contracts:check`；用 `pnpm contracts:check` 在本機確認通過

## 3. 資料庫與結算入口

- [x] 3.1 先寫失敗的 migration 測試：新增的表與欄位存在、`platform_counters` 的初始列、既有資料升級後不變、`down` 還原；再寫 `0004_match_reports`（design 第 4 點）並更新 `schema.ts`；用 `pnpm test` 確認通過
- [x] 3.2 先寫失敗的測試：[RATE-03] 顯示分數公式與新玩家 1000、[RATE-05] 換季後的 σ（含上限）、[RATE-02]、[RATE-02a]、[RATE-02b] 的純計算（兩隊對戰、各自一隊、全和局、單一隊伍）；再把 `rating.ts` 拆成純計算（`rateSeats`、`seasonReset`）與資料庫寫入；把 `identity.test.ts` 裡既有的積分測試改帶上需求編號；用 `pnpm test` 確認通過
- [x] 3.3 先寫失敗的測試：[REPORT-05] 相同內容重送回傳原結果且資料不變、不同內容 `report-conflict`；[REPORT-04] 未宣告的鍵與種類不符都 `undeclared-stat`；[REPORT-10] 未知版本 `unsupported-format`；[REPORT-12] 序號遞增、結算時間；[REPORT-06] 積分寫入失敗時整個交易回滾（含序號）；再寫 `settle(tx, report)`：取得序號必須是交易裡第一個寫入（design 第 3 點，程式註解寫明原因）；用 `pnpm test` 確認通過
- [x] 3.4 先寫失敗的測試：[RATE-01] 休閒局、積分局、作廢的積分局；[RATE-06] 積分紀錄含序號與前後 μ、σ；[REPORT-12a] 同一位玩家兩場同時結算的紀錄首尾相接；再把積分寫入接進 `settle`（只處理積分局、未作廢；全和局不寫入）；用 `pnpm test` 確認通過

## 4. 對局流程接上報告

- [x] 4.1 先寫失敗的測試：[REPORT-02a] 積分局開局時決定天梯、換季後才結束仍結算進開局時的賽季，休閒局沒有天梯；再在開局流程（確保賽季、取得天梯、寫 `matches.ladder_id`）實作；用 `pnpm test` 確認通過
- [x] 4.2 先寫失敗的測試：[REPORT-01] 正常結束與中止各產生一份報告、[REPORT-02] 基本欄位、[REPORT-03] 真人與電腦混合的座位內容、[REPORT-04a] 遊戲多回報未宣告的鍵時丟棄並記錄錯誤、[REPORT-07] 四種座位組成的分類；再實作託管模組的報告組裝（`buildReport`），並讓 `MatchActor` 在結束時於同一個交易內呼叫 `settle`，取代 `onFinishTx` 與 `match_seats` 的結果欄位寫入；用 `pnpm test` 確認通過
- [x] 4.3 先寫失敗的測試：[REPORT-08] 作廢的積分局與休閒局保存作廢報告、積分與局數不變；再讓 `abort()` 在同一個交易內寫入作廢報告；用 `pnpm test` 確認通過
- [x] 4.4 先寫失敗的測試：[RATE-07] 積分局中途離開、由電腦代打到結束的玩家照實際結果計分；用 `pnpm test` 確認通過（預期現有行為已滿足，若失敗再修）

## 5. 戰績、保存期限、換季與重算

- [x] 5.1 先寫失敗的測試：[RATE-08] 類別統計分項、沒有宣告類別統計鍵的遊戲沒有分項、作廢局不計入；[RATE-04] 第 9 局與第 10 局的上榜與「定級中」；[RATE-03] 不同家族分開；再把 `profileOf` 改成讀 `report_seats`，`ProfileResponse` 改成 `byStat`、`recent[]` 加 `gameId` 並移除 `faction`；用 `pnpm test` 確認通過
- [x] 5.2 先寫失敗的測試：[REC-05] 91 天前的休閒局被清除、積分局保留；[REC-05a] 清除後報告與個人頁的總局數、勝場不變；再改 `purgeOldMatches` 不碰報告與投影表；用 `pnpm test` 確認通過
- [x] 5.3 先寫失敗的測試：[REPORT-13] 換季紀錄的序號順序、[RATE-05a] 換季前後各一場榜單分開、[RATE-05] 換季後的積分；再讓 `nextSeason` 的交易以取得序號開頭並寫入 `season_changes`；用 `pnpm test` 確認通過
- [x] 5.4 先寫失敗的測試：[REPORT-09] 重算與當初一致（含新賽季沒有對局的玩家，見 [REPORT-13]）、不一致時先比對再套用、非管理員 403；[REPORT-09a] 有結算序號為 0 的積分紀錄時拒絕套用；再寫 `recomputeRatings` 與 `POST /api/admin/ratings/recompute`；另用 `fast-check` 寫 property test：隨機的報告與換季序列（含全和局、單一隊伍、同名次），重算與即時結算相同、同一位玩家的紀錄首尾相接（不斷言和局該不該動積分，見 design 第 5 點）；用 `pnpm test` 確認通過

## 6. 前端

- [x] 6.1 個人頁的「各陣營／各人物」換成依 `byStat` 與遊戲統計宣告產生的分項（沒有分項時不顯示該區塊）、最近對局不再顯示陣營、作廢的對局標示作廢；更新繁中與英文字串與 i18n 對等測試；用 `pnpm test` 與 `pnpm typecheck` 確認通過
- [x] 6.2 [RATE-08] e2e：驗證遊戲只宣告數值統計鍵，沒有類別鍵，所以類別分項在單元測試（`records.test.ts`）與伺服器測試覆蓋；e2e 在 `e2e/smoke.spec.ts` 檢查個人頁在新的 `ProfileResponse` 形狀下正常顯示總局數、沒有分項；完整打完一場對局再看戰績太久，改由 `records.test.ts` 與 `server.test.ts` 覆蓋；用 `pnpm e2e` 確認通過

## 7. 文件與收尾

- [x] 7.1 在 `docs/legacy/fogport/platform/SPEC.md` 的 §8（P-RATE-01～08）與 P-REC-05、`API.md` 的 `/api/users/:id`、`DECISIONS.md` 的 D-PLAT-09 加上已遷移標註，更新 `docs/legacy/fogport/README.md` 的遷移狀態表；用 `grep` 確認每處標註都在
- [x] 7.2 更新 `docs/ROADMAP.md`：變更 4 的狀態；刪掉變更 4 草稿（規則：展開成 spec 後刪草稿），把 REPORT-11 與 REPORT-01 的外接半句搬到變更 6 的新草稿區；更新待決事項表的「歷史報告的保存期限」與「對局分類」兩列；README 補上報告契約與 `contracts/` 的說明
- [x] 7.3 跑 `pnpm typecheck && pnpm test && pnpm build && pnpm e2e && pnpm contracts:check`、`openspec validate --all --strict`、`pnpm trace`，全部通過
- [ ] 7.4 archive 後確認 `openspec/specs/report/spec.md`、`rate/spec.md` 產生，`rec/spec.md` 多了 REC-05、REC-05a，`sdk/spec.md` 多了 SDK-07 系列；把 `rec` spec 的 Purpose 改成涵蓋 REC-05 與 REC-06，並把實測結果補在 CLAUDE.md「編號」段（本變更沒有 MODIFIED，MODIFIED 比對仍未驗證）

## Workflow follow-up

- 依使用者在 `/goal` 的明確指示（「直接開始實作」），這個變更在 spec 起草後不等審查就進入實作；審查關卡（CLAUDE.md 開發流程第 3 點）因此改為事後審查：使用者可以在實作的 commit 上提出修改，spec 的差異以 `docs(report): propose add-match-report` 這個 commit 為準。
- 變更 4 完成後，ROADMAP 的下一個是變更 5（成就）。

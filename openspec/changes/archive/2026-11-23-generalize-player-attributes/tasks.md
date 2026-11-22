# Tasks

## 1. 協定與 SDK 契約

- [x] 1.1 先寫失敗的測試：[SDK-06] 模組宣告欄位後公開設定帶出鍵、選項與說明 key，沒宣告時欄位清單為空；再在 `GameModule` 加上選用的欄位宣告與公開設定的欄位資訊；用 `pnpm test` 與 `pnpm typecheck` 確認通過
- [x] 1.2 先寫失敗的測試：[SDK-06a] 開局收到的快照只含宣告過的欄位、電腦座位與未設定的欄位不出現，重播與測試重算傳入同一份；再把 `SeatInit` 改成 `{ attributes }`，更新 `runScenario`、`fuzz`、`replay` 的座位快照選項；把既有 `seats.test.ts` 的標題改帶 `[SDK-06a]`；用 `pnpm test` 確認通過
- [x] 1.3 先寫失敗的測試：[SDK-06b] 格式版本為 1 的套件被跳過並記錄錯誤、其他遊戲照常上架；再把 `SDK_VERSION` 遞增為 2，更新 `@platform/game-build` 與既有的套件測試；用 `pnpm test` 確認通過
- [x] 1.4 重新產生契約檔（`contracts/`），確認「重新產生後 `git diff` 為空」；若 `contracts/` 與產生腳本尚不存在，先回報、不自行建立（專案規則第 7 點）（2026-11-23 確認：`contracts/` 與產生腳本都不存在，沒有可重新產生的檔案，已在回報中說明，未自行建立）

## 2. 資料庫與身分

- [x] 2.1 先寫失敗的 migration 測試：建立舊結構（`users.gender`、`match_seats.gender`），塞入有值、未設定、電腦座位三種資料，升級後 `user_game_attributes` 與 `match_seats.attributes` 內容正確，`down` 還原 `gender`；再寫 `0003_player_attributes`（design 第 4 點）；用 `pnpm test` 確認通過
- [x] 2.2 先寫失敗的測試：[ID-11] 設定、修改、清除；不在宣告內的值、欄位、遊戲都回 400 且同一請求的其他欄位不變；[ID-11a] 兩款遊戲同名欄位互不影響；[ID-11b] 公開個人頁、排行榜、房間座位、對局公開座位資訊都不含欄位，本人的帳號資料含欄位；再改身分模組與 `PATCH /api/me`、`MeResponse`，移除 `gender`；把既有的性別測試改寫成通用版並帶上編號；用 `pnpm test` 確認通過

## 3. 開局快照與重播

- [x] 3.1 先寫失敗的測試：[REC-06] 開局快照（有值、未設定、電腦座位）；[REC-06a] 開局後修改設定，重啟恢復的狀態與重啟前相同、重播回傳原快照；[REC-06b] 遊戲移除宣告後新對局的快照不含該欄位、玩家已存的值仍在；再改房間開局、對局 actor、對局紀錄與重播回應（`seatInit`），把既有的 `gender-snapshot.test.ts` 改寫並帶上編號；用 `pnpm test` 確認通過

## 4. 驗證遊戲與前端

- [x] 4.1 驗證遊戲宣告一個欄位取代性別，規則改讀 `attributes`，更新它的規則測試與 `fuzz` 設定；用 `pnpm test` 確認通過
- [x] 4.2 先寫 [ID-11c] 的 e2e：訪客在個人頁看到驗證遊戲的欄位、說明與可見範圍提醒，設定後重新整理仍保留，再改回未設定；沒有宣告欄位的遊戲不顯示（用單元測試覆蓋）；再把 `GenderField` 換成依宣告產生的通用表單（個人頁與等待中的房間），並更新繁中、英文字串；用 `pnpm e2e` 與 i18n 對等測試確認通過
- [x] 4.3 確認既有的 `e2e/smoke.spec.ts` 性別測試改寫成通用版後仍涵蓋「設定、重新整理保留、清除」；用 `pnpm e2e` 確認通過

## 5. 文件與收尾

- [x] 5.1 在 `docs/legacy/fogport/platform/SPEC.md` 的 P-ID-11 與 P-REC-06 條目、`API.md` 的 `/api/me`、`PATCH /api/me`、重播回應條目、`DECISIONS.md` 的 D-PLAT-38 與 D-UI-14 加上已遷移標註，更新 `docs/legacy/fogport/README.md` 的遷移狀態表；用 `grep` 確認每處標註都在
- [x] 5.2 更新 `docs/ROADMAP.md` 變更 3 的狀態；在 README 的平台與遊戲相依說明中補上 `SDK_VERSION` 2 的說明（若有提到格式版本）
- [x] 5.3 跑 `pnpm typecheck && pnpm test && pnpm build && pnpm e2e` 與 `openspec validate --all --strict`、`pnpm trace`，全部通過

## Workflow follow-up

- 使用者審過 spec 差異與契約變更後才開始實作；必須在變更 9（`specify-hosted-module`）archive 之後才能 archive 這個變更，否則 SDK-06 沒有可合併的 `sdk` spec。
- archive 後確認 `openspec/specs/id/spec.md`、`rec/spec.md` 產生，`sdk/spec.md` 多了 SDK-06、06a、06b。

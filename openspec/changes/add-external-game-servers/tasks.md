# Tasks

Workflow：使用者在 `/goal` 明確授權「直接開始實作」，略過 CLAUDE.md 的「使用者審 spec 差異後才實作」關卡；其餘流程照舊（測試先行、`pnpm trace`、archive）。分段 commit：A（契約與註冊）→ B（開局與入場）→ C（報告送入與逾時）→ D（前端與收尾）。

## A. 契約、描述資料、簽章

- [x] A1 先寫失敗的測試：[EXT-12] 契約檔與重新產生的結果相同、協定版本；再在 `@platform/protocol` 以 zod 定義描述資料、開局通知、入場憑證、報告送入的回應與 `EXTERNAL_PROTOCOL_VERSION`，擴充 `scripts/contracts` 產生 JSON Schema 與 OpenAPI，`contracts:check` 涵蓋
- [x] A2 先寫失敗的測試：[EXT-06] 簽章的產生與驗證（原始 body、時間窗、`timingSafeEqual`、未註冊的伺服器）、入場憑證的簽發與驗證；再在平台核心實作
- [x] A3 先寫失敗的測試：[EXT-01][EXT-01a][EXT-02] 描述資料載入、各種不合法、i18n 字串涵蓋、註冊表的外接條目、遊戲清單、統計鍵驗證與成就目錄；再實作載入器與 `GameRegistry` 外接條目

## B. 開局與入場

- [x] B1 migration 0006：`external_matches`（含 down 與 migrations 測試）
- [x] B2 先寫失敗的測試：[EXT-03][EXT-03a][EXT-04][EXT-04a][EXT-11] 外接房間的限制、開局通知（含簽章與內容）、失敗回到等待、跨種類的對局互斥；再實作 `ExternalMatches.start` 與 `Lobby.start` 的分支
- [x] B3 先寫失敗的測試：[EXT-05][EXT-05a] 入場憑證的介面與權限；再實作 `POST /api/matches/:id/entry`

## C. 報告送入與逾時

- [x] C1 先寫失敗的測試：[EXT-07][EXT-08][REPORT-11][REPORT-11a][REPORT-11b][REPORT-11c] 報告送入的所有拒絕情形與成功路徑、原子性；再實作 `POST /api/external/reports`
- [x] C2 先寫失敗的測試：[EXT-09] 逾時作廢、與真報告的競態；再實作逾時處理並接到伺服器定時器

## D. 前端與收尾

- [ ] D1 先寫失敗的測試：[EXT-10] 個人頁 `replayable`、重播 404；[EXT-13] bridge 的純函式；再實作前端的嵌入與個人頁
- [ ] D2 更新 ADR-0002、ROADMAP（變更 6 已實作並刪除草稿）、README、CLAUDE.md 的實測紀錄
- [ ] D3 跑 `pnpm typecheck && pnpm test && pnpm build && pnpm e2e && pnpm contracts:check`、`openspec validate --all --strict`、`pnpm trace`，全部通過；archive 後確認 `ext` 有 17 條需求、`report` 多了 REPORT-11、11a、11b、11c

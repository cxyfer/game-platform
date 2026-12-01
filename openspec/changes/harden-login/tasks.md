# Tasks

Workflow：使用者審過 spec 差異（`specs/id/spec.md`）與 design 後才開始 A 以後的實作；每個任務先寫失敗的測試，測試標題帶需求編號。

## A. 舊章節遷移、既有行為與測試設施

- [x] A0 測試設施：`apps/server/test/server.test.ts` 的 Outbox 記錄 `{ to, subject, text }`，提供依收件人取信與取 token 的方法（比照 core testkit 的 OutboxMailer）；可注入「不會回應」的 mailer；限流相關測試以 `RATE_LIMIT_SCALE` 調低額度，或每次用不同 Email，避開 ID-09a 的延遲
- [x] A1 遷移 ID-01～10 中屬於既有行為的需求：把現有測試加上編號，缺的補測試。涵蓋 [ID-01][ID-01a][ID-01b][ID-02][ID-02a][ID-02b][ID-03][ID-03a][ID-03c][ID-03d][ID-04a][ID-04i][ID-04k][ID-04m][ID-04n][ID-06][ID-06a][ID-07a][ID-07b][ID-08][ID-08a][ID-09][ID-09a][ID-10]
- [ ] A2 舊文件標註已遷移：`platform/SPEC.md` §3（P-ID-01～10）、`DECISIONS.md` D-PLAT-20、`platform/API.md` §2「身分」；更新 `docs/legacy/fogport/README.md` 的遷移狀態表；直接改寫主 spec `openspec/specs/id/spec.md` 的 Purpose

## B. 憑證與帳號生命週期

- [x] B1 先寫失敗的 migration 測試 [ID-04b]：重複資料被清理、保留最早的、變成未驗證、未用連結失效、之後無法再插入第二個；第 1 步後中斷再重跑結果相同。再加 migration 0008（design Decision 2，含 `users.auth_epoch` 與 down）
- [x] B2 先寫失敗的測試：[ID-04][ID-04q][ID-04r] 申請註冊不建立憑證、不改變種類（仍是訪客）、申請中的 Email 不能登入且他人也能申請、新申請讓舊連結失效、本人開啟連結後升級並輪換 session；[ID-04b] 已有密碼憑證時拒絕申請、同時完成兩個驗證至多一個成功；[ID-04r] 冷卻中重寄或再次申請不影響舊連結（同一個瀏覽器仍可完成）、冷卻後重寄讓舊連結失效；[ID-05][ID-07] 完成驗證時升級、申請與完成時都輪換 session；並發申請只留下一個有效連結（第二個有效連結以直接寫入資料庫建立）。再實作 `register` token、申請時輪換、完成驗證、`pendingEmail`、重寄，並讓寫入依約束名稱轉換錯誤（Decision 1、5）。同時改寫依賴「註冊即建立憑證」的既有測試：`identity.test.ts` 的 [ID-11] 升級（約第 64 行）、Email 註冊與驗證（約第 139 行，`verifyEmail` 改帶身分）、重設密碼（約第 153 行，先完成驗證再申請重設）；`server.test.ts` 的輪換（約第 204 行）與 [ID-11b]（約第 427 行）
- [ ] B3 先寫失敗的測試：[ID-04g] 到期、重複與同時使用；[ID-04h] 連結的 Email 已不在帳號上時無效且不動任何東西；[ID-04o] 未驗證且帳號還有其他憑證時不寄重設信（Email 先或 Google 先都一樣）；[ID-04t] 寄信後才綁 Google，使用連結時無效、Email 仍未驗證、不授予管理員，並測與重設交錯的 OAuth 綁定回 `oauth-failed`；[ID-04j] 密碼比對通過後、發出 session 前完成重設，那個登入回 `bad-credentials` 且沒有有效 session（以可暫停的假 hasher 製造時序）；再改重設密碼、登入與 OAuth 綁定（Decision 3、4、4a）
- [x] B4 先寫失敗的測試：[ID-04c][ID-04d][ID-04e][ID-06] 以直接寫入資料庫建立升級前的未驗證憑證：完成驗證時取代它、驗證完成前原持有人仍可登入、舊的驗證與重設連結失效、沒有憑證時降回訪客、已驗證時拒絕申請；回 `credential-taken` 時 token 已消耗（再開一次回 `bad-token`）；原持有人進行中的舊密碼登入回 `bad-credentials`。再實作完成驗證的取代（Decision 3、5，依 id 順序鎖住雙方）。另加以環境變數（例如 `PG_TEST_URL`）開啟、沒有時略過的 Postgres 選用測試：完成驗證與原持有人的 OAuth 綁定交錯、重設與密碼登入交錯
- [ ] B5 先寫失敗的測試：[ID-04f] 其他身分開啟時回 `verify-wrong-user` 且不消耗、本人開啟才成功、複製舊 cookie 的人重新申請被拒、升級前的 `verify` 連結也只對所屬使用者生效；[ID-04p] `next` 只接受站內路徑（共用檢查函式的單元測試，加上 Email 登入與 OAuth callback 的導回）；再改 `/api/auth/verify`、前端註冊頁（顯示「請到信箱開啟驗證連結，若沒收到稍後可重寄」）、個人頁（等待驗證與重寄）、驗證頁（成功後停止即時連線再 `sessionChanged()`）與登入頁（Decision 5、6、7）
- [ ] B6 先寫失敗的測試：[ID-12] 驗證後、以重設完成驗證後成為管理員；[ID-12b] 只開 OAuth 時以設定的 Google 帳號登入成為管理員、其他帳號不是、格式錯誤的設定讓啟動失敗；[ID-12a] 從設定移除後重啟降級、手動授予者重啟後降級、OAuth 管理員重啟後保留、兩個設定都為空時重啟後沒有管理員；再加 `ADMIN_OAUTH` 設定、拆成單向授予與啟動時降級、無寄信設定時的 warn（Decision 10）

## C. session、OAuth、限流

- [ ] C1 先寫失敗的測試：[ID-07c] 登出（含同瀏覽器的其他分頁）、登出其他裝置、重設密碼時立即以 4001 關閉對應的即時連線；[ID-07d] 直接把 session 的到期時間改成過去（或刪除輪換掉的舊 session），再以 FakeClock `advance(60_000)`，連線已以 4001 關閉（定期檢查先排下一次計時器再查詢，避免大幅推進時漏掉）；再實作連線的 session 記錄、主動關閉與以 `clock.setTimeout` 排程的定期檢查（Decision 7）
- [ ] C2 前端（Decision 7）：會改變 session 的操作前先停止即時連線、忽略已停止連線的 close、重新取得 session 做成 single-flight、處理非自己造成的 4001 與重連時的 401；測試 [ID-07c] 單一分頁登入或登出後只建立一個 session，cookie 與畫面上的使用者一致；忘記密碼頁加上「帳號也綁了 Google／Discord 時請改用它登入後重寄驗證信」的說明
- [ ] C3 先寫失敗的測試：[ID-08b] 跨站 POST 與舊的 GET 都被拒、沒有 OAuth 交易 cookie，允許的 Origin 回傳授權網址並設定 cookie；再改路由與前端登入頁、個人頁的按鈕（Decision 8）
- [ ] C4 先寫失敗的測試：[ID-03b] 偽造 callback 不建立使用者；[ID-09c] callback 限流時不呼叫 provider；再調整 callback 的順序與 cookie 檢查
- [ ] C5 先寫失敗的測試：[ID-09d] 同一位址一小時至多 3 封、24 小時至多 5 封、60 秒冷卻、回應的狀態碼與格式不變、不同位址與不同種類分開計算、註冊驗證信與升級前的驗證信共用額度（被抑制時回應的 `pendingEmail` 是 null）；[ID-09e] 多個位址合計 24 小時至多 20 封；[ID-09f] `+` 標籤與 Gmail 點號視為同一信箱；[ID-04l] 寄信服務不回應時兩種重設請求都立即得到相同回應。這些測試以預設 `RATE_LIMIT_SCALE`、注入 FakeClock，並以 `TRUST_PROXY=true` 加自帶的 `X-Forwarded-For` 模擬不同位址；重設請求在背景處理，每次請求後先 `drain()` 再檢查與推進時間。再實作兩層限流（先全部查、再一次記錄；儲存有上限）與背景處理的重設請求（Decision 4、9）
- [ ] C6 先寫失敗的測試：[ID-09b] 自帶 `X-Forwarded-For` 無法重置額度、位址數不足時用連線來源；[ID-09g] 同一個 /64 共用額度、`::ffff:1.2.3.4` 與 `1.2.3.4` 共用額度且不同 IPv4 不共用（防止所有 IPv4 落進同一個 /64）；再加 `TRUSTED_PROXY_HOPS`、共用的限流鍵函式與啟動 log（Decision 11）

## D. 收尾

- [ ] D1 更新 README（`ADMIN_EMAILS` 與 `ADMIN_OAUTH` 是唯一來源、如何取得 OAuth 穩定 id、手動授予會失效、`ADMIN_EMAILS` 需要寄信設定；`TRUSTED_PROXY_HOPS` 的設定、代理要求與升級注意；註冊在驗證後才完成、驗證連結要在申請的瀏覽器開啟）、`.env.example`，以及 ADR／ROADMAP 中提到的地方
- [ ] D2 跑 `pnpm typecheck && pnpm test && pnpm build && pnpm e2e && pnpm contracts:check`、`openspec validate --all --strict`、`pnpm trace`，全部通過
- [ ] D3 PR 說明附上線前後的手動檢查，含可直接執行的 SQL：
  - 上線前：列出同一個 `user_id` 有兩筆以上 `type = 'password'` 的使用者與 Email（migration 會清理）；列出升級前留下的未驗證密碼憑證與其中有戰績的帳號（持有人完成註冊驗證時會依 ID-04c 取代它們，考慮先通知本人完成驗證）；把手動授予的管理員 Email 加進 `ADMIN_EMAILS`，或把他的 OAuth 帳號加進 `ADMIN_OAUTH`；有 CDN 或多層代理時設定 `TRUSTED_PROXY_HOPS`
  - 上線後：確認沒有任何使用者有兩筆密碼憑證、唯一索引已建立；`users.role = 'admin'` 的名單與 `ADMIN_EMAILS`、`ADMIN_OAUTH` 一致；log 中的用戶端位址是真實位址；OAuth 登入與綁定可以前往 provider；申請註冊後在同一個瀏覽器開啟驗證連結可完成註冊、在其他瀏覽器開啟會看到說明
  - 排查修補前可能已被利用的後門：OAuth 憑證的 `created_at` 介於同帳號密碼憑證的 `created_at` 與 `verified_at` 之間的帳號，列出交給營運者確認

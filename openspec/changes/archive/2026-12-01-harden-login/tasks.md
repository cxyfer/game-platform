# Tasks

Workflow：使用者審過 spec 差異（`specs/id/spec.md`）與 design 後才開始 A 以後的實作；每個任務先寫失敗的測試，測試標題帶需求編號。

## A. 舊章節遷移、既有行為與測試設施

- [x] A0 測試設施：`apps/server/test/server.test.ts` 的 Outbox 記錄 `{ to, subject, text }`，提供依收件人取信與取 token 的方法（比照 core testkit 的 OutboxMailer）；可注入「不會回應」的 mailer；限流相關測試以 `RATE_LIMIT_SCALE` 調低額度，或每次用不同 Email，避開 ID-09a 的延遲
- [x] A1 遷移 ID-01～10 中屬於既有行為的需求：把現有測試加上編號，缺的補測試。涵蓋 [ID-01][ID-01a][ID-01b][ID-02][ID-02a][ID-02b][ID-03][ID-03a][ID-03c][ID-03d][ID-04a][ID-04i][ID-04k][ID-04m][ID-04n][ID-06][ID-06a][ID-07a][ID-07b][ID-08][ID-08a][ID-09][ID-09a][ID-10]
- [x] A2 舊文件標註已遷移：`platform/SPEC.md` §3（P-ID-01～10）、`DECISIONS.md` D-PLAT-20、`platform/API.md` §2「身分」；更新 `docs/legacy/fogport/README.md` 的遷移狀態表；直接改寫主 spec `openspec/specs/id/spec.md` 的 Purpose

## B. 憑證與帳號生命週期

- [x] B1 先寫失敗的 migration 測試 [ID-04b]：重複資料被清理、保留最早的、變成未驗證、未用連結失效、之後無法再插入第二個；第 1 步後中斷再重跑結果相同。再加 migration 0008（design Decision 2，含 `users.auth_epoch` 與 down）
- [x] B2 先寫失敗的測試：[ID-04][ID-04q][ID-04r] 申請註冊不建立憑證、不改變種類（仍是訪客）、申請中的 Email 不能登入且他人也能申請、新申請讓舊連結失效、本人開啟連結後升級並輪換 session；[ID-04b] 已有密碼憑證時拒絕申請、同時完成兩個驗證至多一個成功；[ID-04r] 冷卻中重寄或再次申請不影響舊連結（同一個瀏覽器仍可完成）、冷卻後重寄讓舊連結失效；[ID-05][ID-07] 完成驗證時升級、申請與完成時都輪換 session；並發申請只留下一個有效連結（第二個有效連結以直接寫入資料庫建立）。再實作 `register` token、申請時輪換、完成驗證、`pendingEmail`、重寄，並讓寫入依約束名稱轉換錯誤（Decision 1、5）。同時改寫依賴「註冊即建立憑證」的既有測試：`identity.test.ts` 的 [ID-11] 升級（約第 64 行）、Email 註冊與驗證（約第 139 行，`verifyEmail` 改帶身分）、重設密碼（約第 153 行，先完成驗證再申請重設）；`server.test.ts` 的輪換（約第 204 行）與 [ID-11b]（約第 427 行）
- [x] B3 先寫失敗的測試：[ID-04g] 到期、重複與同時使用；[ID-04h] 連結的 Email 已不在帳號上時無效且不動任何東西；[ID-04o] 未驗證且帳號還有其他憑證時不寄重設信（Email 先或 Google 先都一樣）；[ID-04t] 寄信後才綁 Google，使用連結時無效、Email 仍未驗證、不授予管理員，並測與重設交錯的 OAuth 綁定回 `oauth-failed`；[ID-04j] 密碼比對通過後、發出 session 前完成重設，那個登入回 `bad-credentials` 且沒有有效 session（以可暫停的假 hasher 製造時序）；再改重設密碼、登入與 OAuth 綁定（Decision 3、4、4a）
- [x] B4 先寫失敗的測試：[ID-04c][ID-04d][ID-04e][ID-06] 以直接寫入資料庫建立升級前的未驗證憑證：完成驗證時取代它、驗證完成前原持有人仍可登入、舊的驗證與重設連結失效、沒有憑證時降回訪客、已驗證時拒絕申請；回 `credential-taken` 時 token 已消耗（再開一次回 `bad-token`）；原持有人進行中的舊密碼登入回 `bad-credentials`。再實作完成驗證的取代（Decision 3、5，依 id 順序鎖住雙方）。另加以環境變數（例如 `PG_TEST_URL`）開啟、沒有時略過的 Postgres 選用測試：完成驗證與原持有人的 OAuth 綁定交錯、重設與密碼登入交錯
- [x] B5 先寫失敗的測試：[ID-04f] 其他身分開啟時回 `verify-wrong-user` 且不消耗、本人開啟才成功、複製舊 cookie 的人重新申請被拒、升級前的 `verify` 連結也只對所屬使用者生效；[ID-04p] `next` 只接受站內路徑（共用檢查函式的單元測試，加上 Email 登入與 OAuth callback 的導回）；再改 `/api/auth/verify`、前端註冊頁（顯示「請到信箱開啟驗證連結，若沒收到稍後可重寄」）、個人頁（等待驗證與重寄）、驗證頁（成功後停止即時連線再 `sessionChanged()`）與登入頁（Decision 5、6、7）
- [x] B6 先寫失敗的測試：[ID-12] 驗證後、以重設完成驗證後成為管理員；[ID-12b] 只開 OAuth 時以設定的 Google 帳號登入成為管理員、其他帳號不是、格式錯誤的設定讓啟動失敗；[ID-12a] 從設定移除後重啟降級、手動授予者重啟後降級、OAuth 管理員重啟後保留、兩個設定都為空時重啟後沒有管理員；再加 `ADMIN_OAUTH` 設定、拆成單向授予與啟動時降級、無寄信設定時的 warn（Decision 10）

## C. session、OAuth、限流

- [x] C1 先寫失敗的測試：[ID-07c] 登出（含同瀏覽器的其他分頁）、登出其他裝置、重設密碼時立即以 4001 關閉對應的即時連線；[ID-07d] 直接把 session 的到期時間改成過去（或刪除輪換掉的舊 session），再以 FakeClock `advance(60_000)`，連線已以 4001 關閉（定期檢查先排下一次計時器再查詢，避免大幅推進時漏掉）；再實作連線的 session 記錄、主動關閉與以 `clock.setTimeout` 排程的定期檢查（Decision 7）
- [x] C2 前端（Decision 7）：會改變 session 的操作前先停止即時連線、忽略已停止連線的 close、重新取得 session 做成 single-flight、處理非自己造成的 4001 與重連時的 401；測試 [ID-07c] 單一分頁登入或登出後只建立一個 session，cookie 與畫面上的使用者一致；忘記密碼頁加上「帳號也綁了 Google／Discord 時請改用它登入後重寄驗證信」的說明
- [x] C3 先寫失敗的測試：[ID-08b] 跨站 POST 與舊的 GET 都被拒、沒有 OAuth 交易 cookie，允許的 Origin 回傳授權網址並設定 cookie；再改路由與前端登入頁、個人頁的按鈕（Decision 8）
- [x] C4 先寫失敗的測試：[ID-03b] 偽造 callback 不建立使用者；[ID-09c] callback 限流時不呼叫 provider；再調整 callback 的順序與 cookie 檢查
- [x] C5 先寫失敗的測試：[ID-09d] 同一位址一小時至多 3 封、24 小時至多 5 封、60 秒冷卻、回應的狀態碼與格式不變、不同位址與不同種類分開計算、註冊驗證信與升級前的驗證信共用額度（被抑制時回應的 `pendingEmail` 是 null）；[ID-09e] 多個位址合計 24 小時至多 20 封；[ID-09f] `+` 標籤與 Gmail 點號視為同一信箱；[ID-04l] 寄信服務不回應時兩種重設請求都立即得到相同回應。這些測試以預設 `RATE_LIMIT_SCALE`、注入 FakeClock，並以 `TRUST_PROXY=true` 加自帶的 `X-Forwarded-For` 模擬不同位址；重設請求在背景處理，每次請求後先 `drain()` 再檢查與推進時間。再實作兩層限流（先全部查、再一次記錄；儲存有上限）與背景處理的重設請求（Decision 4、9）
- [x] C6 先寫失敗的測試：[ID-09b] 自帶 `X-Forwarded-For` 無法重置額度、位址數不足時用連線來源；[ID-09g] 同一個 /64 共用額度、`::ffff:1.2.3.4` 與 `1.2.3.4` 共用額度且不同 IPv4 不共用（防止所有 IPv4 落進同一個 /64）；再加 `TRUSTED_PROXY_HOPS`、共用的限流鍵函式與啟動 log（Decision 11）

## D. 收尾

- [x] D1 更新 README（`ADMIN_EMAILS` 與 `ADMIN_OAUTH` 是唯一來源、如何取得 OAuth 穩定 id、手動授予會失效、`ADMIN_EMAILS` 需要寄信設定；`TRUSTED_PROXY_HOPS` 的設定、代理要求與升級注意；註冊在驗證後才完成、驗證連結要在申請的瀏覽器開啟）、`.env.example`，以及 ADR／ROADMAP 中提到的地方
- [x] D2 跑 `pnpm typecheck && pnpm test && pnpm build && pnpm e2e && pnpm contracts:check`、`openspec validate --all --strict`、`pnpm trace`，全部通過
- [x] D3 PR 說明附上線前後的手動檢查，含可直接執行的 SQL：
  - 執行這些 SQL 之前：
    - 下列 SQL 都已在 SQLite 與 Postgres 16 實際執行過；只有「唯一索引已建立」的檢查兩種資料庫寫法不同，各自標明。
    - `created_at`、`verified_at` 在兩種資料庫都是 Unix 毫秒整數（`bigint`），直接用數字比較。要看成時間：SQLite 用 `datetime(created_at / 1000, 'unixepoch')`，Postgres 用 `to_timestamp(created_at / 1000.0)`。
    - `<ADMIN_EMAILS>` 換成 `ADMIN_EMAILS` 的每個 Email：去掉空白、轉成小寫（和伺服器的比對方式相同），各自用單引號包起來，以逗號分隔，例如 `'admin@example.com', 'ops@example.com'`。
    - `<ADMIN_OAUTH>` 換成 `ADMIN_OAUTH` 的每一項：去掉空白，保持 `provider:穩定 id` 的形式，各自用單引號包起來，例如 `'google:1234567890', 'discord:9876543210'`。
    - 設定為空時填 `''`，不要留下空的括號：Postgres 不接受 `IN ()`。值裡有單引號時寫成兩個單引號。
    - `<credential_id>`、`<user_id>` 換成前面查詢輸出的 id，保留外面的單引號。
  - 上線前（以下幾項都要在部署新版之前做：伺服器啟動時就會執行 migration 0008，會清理並刪除這裡要列出的資料）：
    - 列出同一個 `user_id` 有兩筆以上 `type = 'password'` 的使用者與 Email。0008 會把這些帳號所有密碼憑證的 `verified_at` 清成 NULL，每位只留 `created_at` 最早（相同時 `id` 較小）的一筆；`after_0008` 欄就是用同樣的規則算出的結果（`delete` 會被刪除，`keep-unverified` 保留但變成未驗證）：
      ```sql
      SELECT c.user_id, c.id AS credential_id, c.subject AS email, c.created_at, c.verified_at,
             CASE WHEN EXISTS (
               SELECT 1 FROM credentials o
               WHERE o.user_id = c.user_id
                 AND o.type = 'password'
                 AND (o.created_at < c.created_at OR (o.created_at = c.created_at AND o.id < c.id))
             ) THEN 'delete' ELSE 'keep-unverified' END AS after_0008
      FROM credentials c
      WHERE c.type = 'password'
        AND c.user_id IN (
          SELECT user_id FROM credentials
          WHERE type = 'password'
          GROUP BY user_id
          HAVING COUNT(*) > 1
        )
      ORDER BY c.user_id, c.created_at, c.id;
      ```
    - 列出升級前留下的未驗證密碼憑證與其中有戰績的帳號。持有人完成註冊驗證時會依 ID-04c 取代它們，考慮先通知本人完成驗證。
      - `settled_matches` 是個人頁顯示的已結算對局（`report_seats`）。
      - `match_seat_rows` 是對局座位（`match_seats`），含未結算的對局與舊資料庫搬來的對局。
      - 兩者任一大於 0 就是有戰績。
      - `other_credentials` 為 0 的帳號，憑證被取代後會變回訪客（現有 session 保留），之後無法再用這個 Email 登入。
      ```sql
      SELECT c.user_id, u.display_name, u.kind, c.id AS credential_id, c.subject AS email, c.created_at,
             (SELECT COUNT(*) FROM credentials x WHERE x.user_id = c.user_id AND x.id <> c.id) AS other_credentials,
             (SELECT COUNT(*) FROM report_seats r WHERE r.user_id = c.user_id) AS settled_matches,
             (SELECT COUNT(*) FROM match_seats s WHERE s.user_id = c.user_id) AS match_seat_rows
      FROM credentials c
      JOIN users u ON u.id = c.user_id
      WHERE c.type = 'password'
        AND c.verified_at IS NULL
      ORDER BY c.user_id, c.created_at;
      ```
    - 列出目前的管理員與他們的憑證，把手動授予的管理員 Email 加進 `ADMIN_EMAILS`，或把他的 OAuth 帳號加進 `ADMIN_OAUTH`。
      - `type = 'password'` 的 `subject` 是 Email。`verified_at` 為 NULL 的 Email，或在上面「兩筆以上密碼憑證」清單上的 Email，放進 `ADMIN_EMAILS` 也不會生效（0008 會清空後者的驗證）。
      - 其他 `type` 寫成 `type:subject`（如 `google:1234567890`）加進 `ADMIN_OAUTH`。
      - 沒有任何憑證（`type` 為 NULL）的管理員，升級後會被降級。
      ```sql
      SELECT u.id AS user_id, u.display_name, c.type, c.subject, c.verified_at
      FROM users u
      LEFT JOIN credentials c ON c.user_id = u.id
      WHERE u.role = 'admin'
      ORDER BY u.id, c.type, c.subject;
      ```
    - 有 CDN 或多層代理時設定 `TRUSTED_PROXY_HOPS`。
  - 上線前，**部署新版之前**：排查修補前可能已被利用的後門，並保存輸出。
    - 為什麼一定要在部署前：伺服器啟動時就會執行 migration，0008 會把重複帳號所有密碼憑證的 `verified_at` 清成 NULL，並刪掉多出來的密碼憑證。之後再查，最可疑的帳號會因為 `verified_at` 是 NULL 而查不到。上線後的重設與註冊驗證也會改寫 `verified_at`，所以越早查越可靠。
    - 對正式資料庫執行，或對部署前一刻的備份執行。
    - 條件：OAuth 憑證的 `created_at` 介於同帳號密碼憑證的 `created_at` 與 `verified_at` 之間（含兩端）。一筆密碼憑證配一筆 OAuth 憑證輸出一列，所以有兩筆密碼憑證的帳號可能出現多列。列出的帳號交給營運者確認：
      ```sql
      SELECT p.user_id, p.subject AS email, p.created_at AS password_created_at, p.verified_at AS password_verified_at,
             o.id AS oauth_credential_id, o.type AS oauth_provider, o.subject AS oauth_subject, o.created_at AS oauth_created_at
      FROM credentials p
      JOIN credentials o ON o.user_id = p.user_id AND o.type <> 'password'
      WHERE p.type = 'password'
        AND p.verified_at IS NOT NULL
        AND o.created_at >= p.created_at
        AND o.created_at <= p.verified_at
      ORDER BY p.user_id, o.created_at;
      ```
    - 0008 不會移除 OAuth 憑證。所以上面「兩筆以上密碼憑證」清單上的帳號，也要對照這份輸出，確認帳號上的 OAuth 是否屬於本人；migration 清理之後，那些 OAuth 仍然可以登入。
  - 上線後：
    - 確認沒有任何使用者有兩筆密碼憑證（應該沒有任何輸出）：
      ```sql
      SELECT user_id, COUNT(*) AS password_credentials
      FROM credentials
      WHERE type = 'password'
      GROUP BY user_id
      HAVING COUNT(*) > 1;
      ```
    - 確認唯一索引已建立（各輸出一列，定義是 `UNIQUE`、欄位 `user_id`、條件 `type = 'password'`）。只有這一項兩種資料庫寫法不同。
      - SQLite：
        ```sql
        SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name = 'credentials_user_password';
        ```
      - Postgres：
        ```sql
        SELECT schemaname, indexname, indexdef FROM pg_indexes WHERE indexname = 'credentials_user_password';
        ```
    - 確認 `users.role = 'admin'` 的名單與 `ADMIN_EMAILS`、`ADMIN_OAUTH` 一致（應該沒有任何輸出）。條件和伺服器的管理員同步相同：已驗證且 Email 在 `ADMIN_EMAILS` 內的密碼憑證，或 `type:subject` 在 `ADMIN_OAUTH` 內的 OAuth 憑證。`admin-not-in-settings` 是設定外的管理員，`in-settings-not-admin` 是符合設定卻不是管理員的使用者；伺服器啟動時會同步，所以兩種都不應該出現：
      ```sql
      SELECT 'admin-not-in-settings' AS problem, u.id AS user_id, u.display_name
      FROM users u
      WHERE u.role = 'admin'
        AND u.id NOT IN (
          SELECT user_id FROM credentials
          WHERE (type = 'password' AND verified_at IS NOT NULL AND subject IN (<ADMIN_EMAILS>))
             OR (type || ':' || subject) IN (<ADMIN_OAUTH>)
        )
      UNION ALL
      SELECT 'in-settings-not-admin' AS problem, u.id AS user_id, u.display_name
      FROM users u
      WHERE u.role <> 'admin'
        AND u.id IN (
          SELECT user_id FROM credentials
          WHERE (type = 'password' AND verified_at IS NOT NULL AND subject IN (<ADMIN_EMAILS>))
             OR (type || ':' || subject) IN (<ADMIN_OAUTH>)
        )
      ORDER BY problem, user_id;
      ```
    - log 中的用戶端位址是真實位址；OAuth 登入與綁定可以前往 provider；申請註冊後在同一個瀏覽器開啟驗證連結可完成註冊、在其他瀏覽器開啟會看到說明。
  - 上線後，補救 `ADMIN_EMAILS` 的帳號。
    - 為什麼要做：修補前的驗證連結不比對開啟者的身分。攻擊者可能註冊了管理員的 Email，再讓真正的持有人點了那封驗證信，於是攻擊者的帳號帶著已驗證的管理員 Email。這種帳號只有一筆密碼憑證，0008 不會處理它；依 ID-12，它照樣是管理員，「role 與設定一致」的檢查也會把它當成正常。資料庫裡看不出驗證連結是誰點的，所以只能靠下面的流程補救。
    - 列出這些帳號（`<ADMIN_EMAILS>` 的填法見最前面）：
      ```sql
      SELECT u.id AS user_id, u.display_name, u.role, c.subject AS email, c.created_at, c.verified_at
      FROM users u
      JOIN credentials c ON c.user_id = u.id AND c.type = 'password'
      WHERE c.subject IN (<ADMIN_EMAILS>)
        AND c.verified_at IS NOT NULL
      ORDER BY c.subject;
      ```
    - 請每位 Email 持有人確認這個帳號是本人註冊的。
    - 不論確認結果，每位持有人都在升級後用「忘記密碼」重設一次密碼。重設會覆寫原本的密碼，並登出這個帳號的所有裝置（ID-04i）。
    - 重設不會移除 OAuth 憑證。所以接著列出這些帳號上的 OAuth 憑證，請持有人逐筆確認：
      ```sql
      SELECT c.user_id, c.id AS credential_id, c.type AS provider, c.subject, c.created_at
      FROM credentials c
      WHERE c.type <> 'password'
        AND c.user_id IN (
          SELECT user_id FROM credentials
          WHERE type = 'password'
            AND subject IN (<ADMIN_EMAILS>)
            AND verified_at IS NOT NULL
        )
      ORDER BY c.user_id, c.created_at;
      ```
    - 有本人不認得的 OAuth 憑證時，刪除那一筆，再刪除該使用者的所有 session（即時連線會在 60 秒內被定期檢查關閉，ID-07d）。`type <> 'password'` 是防呆：誤填密碼憑證的 id 時不會刪除任何資料。
      ```sql
      DELETE FROM credentials WHERE id = '<credential_id>' AND type <> 'password';
      DELETE FROM sessions WHERE user_id = '<user_id>';
      ```

# Design

## Context

2026-12-01 的登入安全審查（proposal「Why」）確認了五個問題，另有兩項取決於部署端。這個變更一次修完，並把身分領域剩下的舊需求遷進 `id` spec。

**已決定**（使用者，2026-12-01）：一個 PR 全部修；`ADMIN_EMAILS` 與新增的 `ADMIN_OAUTH` 是管理員的唯一來源（Decision 10）；信件上限以「信箱＋申請者」分開計算（Decision 9）。註冊原本決定「取代他人未驗證的同 Email」，複審發現可被輪流爭奪後，改為「驗證後才建立憑證」（Decision 5）。

**契約版本**：`contracts/` 只有外接遊戲與結算報告，這個變更都不動；`SDK_VERSION`、報告 `format`、外接協定版本不變。

### 遷移的舊章節

依 `CLAUDE.md` 開發流程第 6 點：

- Fogport `platform/SPEC.md` §3 的 P-ID-01～10 → ID-01～10 系列，保留數字、去掉 `P-`，多子句的拆成字母編號。P-ID-11 已在變更 generalize-player-attributes 遷移。
- `DECISIONS.md` D-PLAT-20（管理員由 `ADMIN_EMAILS` 指定）→ ID-12、ID-12a，另加 ID-12b（`ADMIN_OAUTH`）。舊文件沒有 P-ID-12，直接用 12。
- `platform/API.md` §2「身分（SPEC §3）」標註已過時：OAuth 發起改成 POST、驗證需要登入。
- 主 spec `openspec/specs/id/spec.md` 的 Purpose 直接改寫（delta 的 Purpose 在 spec 已存在時會被忽略），說明 ID-01～12 都已遷入。

舊需求以**實作現況**為準遷移，再加上這次的新行為。沒有 MODIFIED。與舊文字不同的地方：

| 舊條目 | 遷移後 | 差異 |
|---|---|---|
| P-ID-02 cookie 一律 `Secure` | ID-02 | 只在對外網址是 HTTPS 時設 `Secure`；HTTP 的開發環境無法使用 Secure cookie（D-PLAT-22 的現況） |
| P-ID-02 session 存在伺服器端 | ID-02a、ID-02b | 補上現有的 30 天有效期 |
| P-ID-03 PKCE＋state | ID-03、03c、03d | 拆成三條 |
| P-ID-04 argon2id | ID-04n | spec 只寫可觀察的「不保存原文」；argon2id 參數留在實作（D-PLAT-15） |
| P-ID-04 Email 驗證後才能玩積分局 | ID-04a | 照現況寫成「OAuth 或已驗證 Email」 |
| P-ID-05 戰績和積分保留 | ID-05 | 不變 |
| P-ID-06 可以綁多個憑證 | ID-06a | 不變；但每種最多一個 Email 密碼憑證（ID-04b） |
| P-ID-07 登入、登出、綁定時輪換 | ID-07、07b | 登出是讓 session 失效並清 cookie，不是發新 session（現況）；Email 註冊在申請與驗證完成時各輪換一次 |
| P-ID-04、P-ID-05 註冊綁到目前帳號並升級 | ID-04、04q | 改成驗證完成才建立憑證並升級（Decision 5） |
| P-ID-09 登入和註冊要限流 | ID-09 | 照現況列出所有受限的端點 |

## Decisions

### 1. 一個帳號最多一個密碼憑證（ID-04b）

現在只靠 `register` 開頭的先查再寫，中間還隔著一次 argon2 雜湊，競態視窗很寬。改由資料庫保證：

- 對 `credentials(user_id)` 建立部分唯一索引 `credentials_user_password`，條件是 `type = 'password'`。SQLite 與 Postgres 都支援部分索引。
- 寫入時在交易外捕捉唯一約束錯誤，依約束名稱轉換。Postgres 看錯誤的 `constraint` 欄位，SQLite 看錯誤訊息中的欄位：
  - `credentials_user_password` → `already-has-password`
  - `credentials_type_subject` → `credential-taken`

### 2. Migration 0008：清理既有的重複資料

正常流程產生不出「同一位使用者有兩個密碼憑證」，只有並發註冊的競態做得到，所以現有的重複資料一律當成可疑處理。

Kysely 在 SQLite 上不把 migration 包在交易裡，中途中斷後重跑必須仍然正確。所以步驟排成**可重跑**的順序，每一步只針對「密碼憑證超過一個的使用者」：

1. 把這些使用者**所有**密碼憑證的 `verified_at` 設為空值。
2. 把這些使用者所有尚未使用的 email token 標成已使用。
3. 每位只保留 `created_at` 最早的密碼憑證（相同時取 `id` 較小者），刪除其餘的。
4. 建立唯一索引。

中途中斷時，重跑會再找到同一批使用者，前兩步重做也沒有副作用。第 3 步完成後就不再有重複，前兩步也不會再碰到任何人。

**理由**：

- **為什麼清空驗證狀態：** 被濫用時，兩個憑證是攻擊者自己的信箱和被冒用的信箱，且兩者都被那個 bug 標成已驗證。無法從資料分辨哪個才屬於帳號主人，所以保留的那個也要重新證明。
- **管理員一併收回：** 清空驗證後，啟動時的管理員同步（Decision 10）會把靠這種方式取得的管理員降級。
- **被佔的 Email 釋放：** 被刪掉的 Email 可以由真正的持有人重新註冊；保留的那個已變成未驗證，持有人完成註冊驗證時會依 ID-04c 取代它。
- **使用者仍是會員：** 還有一個憑證，不會留下無法登入的帳號。

**down**：只刪除索引，刪掉的資料不還原。PR 說明附上線前的查詢（tasks D3，包含後門排查），讓營運者先記下會受影響的使用者。伺服器啟動時就會執行 migration，所以這些查詢要在部署新版之前，對正式資料庫或其備份執行並保存結果。

### 3. 交易與寄信的界線（適用 Decision 4、5、6）

SQLite 只有一條連線，交易期間所有查詢都在排隊；Postgres 則會長時間持有列鎖。因此：

- **交易前：** 算好密碼雜湊。
- **交易內：** 只做查詢、條件式寫入、刪除與 `kind` 更新。
- **commit 之後：** 建立 `verify`、`reset` 信件 token 並寄信。寄信失敗只影響信件，不回滾已完成的綁定，與現況相同。
- **例外：** `register` token 在交易內寫入（作廢舊的與寫入新的都在使用者列鎖內，Decision 5），commit 之後只寄信。這樣並發的申請與重寄才會串行，不會各留下一個有效連結。寄信失敗時舊連結已被作廢，見 Risks。
- **例外：** 申請註冊與完成註冊驗證的 session 輪換也在同一個交易內（Decision 5），條件式刪除舊 session 必須恰好 1 列，否則整個回滾。新的 session 在 commit 之後、寄信之前寫進 cookie。

### 4. 重設密碼（ID-04g～04j、ID-04l、ID-04o、ID-04t）

**請求重設**：HTTP handler 依序檢查 Email 功能是否啟用（否則 `email-disabled`）、用戶端位址限流（否則 429）與輸入格式（否則 `bad-request`），之後立即回 `{ ok: true }`（ID-04l），其餘在背景執行：

1. 找出 `(password, email)` 憑證。沒有就結束。
2. 憑證未驗證，且同一位使用者還有任何其他憑證：不寄（ID-04o）。
3. 套用帳號信件上限（Decision 9 的兩層：申請者層與信箱層；用途：重設信），通過才建立 token 並寄信。
4. 背景工作由伺服器追蹤，提供只給測試用的 `drain()`，讓測試能等背景工作結束再檢查 Outbox 或推進時間。

**使用重設連結**（交易內，雜湊事先算好）：

1. 把使用者的 `auth_epoch` 加 1（Decision 4a），同時鎖住該使用者列。
2. 以條件式更新消耗 token：`used_at` 為空、未過期、用途相符才更新，依受影響列數判斷。0 列就回 `bad-token` 並回滾。
3. 讀出 `(user_id, password, token 的 email)` 憑證。找不到（Email 已不在帳號上，含 Decision 5 取代之後的舊連結）就回 `bad-token` 並回滾，不刪 session（ID-04h）。
4. 憑證未驗證，且帳號此刻有其他憑證（寄信之後才綁上的）：回 `bad-token` 並回滾（ID-04t）。第 1 步已鎖住使用者列，OAuth 綁定也要取得同一把鎖（Decision 4a），所以這個檢查不會與綁定交錯。
5. 以 `user_id`、`type` **加上 token 的 email** 為條件，更新密碼雜湊與 `verified_at`。
6. 把該使用者其他尚未使用的 email token 標成已使用，並刪除他所有的 session。
7. commit 之後：關閉他所有的即時連線（Decision 7），並執行管理員的單向授予（Decision 10）。

**重設不再移除任何憑證**。上一版的做法是「證明未驗證 Email 時移除較晚建立的憑證」，複審發現兩個問題：

- **打錯 Email 的正常使用者：** 先註冊打錯的 Email、後綁自己 Google 的使用者，會被那個信箱的真正持有人拿走整個帳號。
- **同毫秒的邊界：** 建立時間相同時規則有漏洞。

改成在請求階段就擋掉：未驗證的 Email 所屬帳號只要還有其他憑證，就不寄重設信（ID-04o）。寄信之後才綁上的，在使用連結時再擋一次（ID-04t）。

**結果**：

- **重設成功的帳號：** 只會是「已驗證的 Email」或「只有這一個未驗證 Email」的帳號，不會讓信箱持有人接手一個別人還能登入的帳號，預先綁 OAuth 的後門因此不成立。
- **升級前就被搶註並綁了 OAuth 的 V：** 重設信不會寄出，持有人改用註冊驗證取得 V（Decision 5）。改版後搶註本身做不到。
- **打錯 Email 的使用者：** 改版後打錯的 Email 永遠不會變成憑證（驗證信寄不到本人）。升級前留下的打錯 Email，不論和 Google 哪個先綁，本人都保有自己的 Google 與帳號；那個 Email 由真正持有人完成註冊驗證時取代。
- **代價：** 同時綁了 Google 的使用者若 Email 還沒驗證、又忘了密碼，收不到重設信。他可以用 Google 登入、重寄驗證信，驗證後再重設。忘記密碼頁加一行說明。

### 4a. 發出 session 與重設的原子性（ID-04j）

`login()` 先讀憑證、跑一次 argon2 verify（數十到數百毫秒），之後才 `rotate()` 發出 session。重設若在這段期間完成，舊密碼的登入仍會在「刪除所有 session」之後插入新的 session，留下 30 天有效的後門。重設後若帳號被授予管理員，這就是管理員 session。

做法：

- `users` 新增 `auth_epoch`（整數，預設 0，migration 0008；同一個 migration 也加 `email_tokens.secret_hash`，Decision 5）。重設在交易的第一步把它加 1。
- 密碼登入在讀憑證時一併讀 `auth_epoch`。密碼比對通過後，在同一個交易內：
  1. 先執行 `UPDATE users SET auth_epoch = auth_epoch WHERE id = ? AND auth_epoch = ?`，0 列就回 `bad-credentials`。
  2. 再插入 session、刪除舊 session。
- 為什麼這樣做在兩種資料庫都成立：
  - Postgres：這個 UPDATE 會等待重設交易釋放列鎖，之後以新值重新比對 WHERE，所以重設之後必定 0 列。
  - SQLite：所有交易本來就是串行的。
- **OAuth 綁定新憑證**也要取得這把鎖（包含 bind 模式，以及 login 模式把新憑證綁到目前使用者）：
  - callback 一開始（向 provider 換取身分之前）讀出目前使用者的 `auth_epoch`。
  - 綁定的交易內先執行同樣的條件式 UPDATE，0 列就回 `oauth-failed`。
  - 結果：與重設交錯的 callback 不會在重設之後把憑證綁進帳號（ID-04t 的競態）。
  - callback 內新建的訪客（ID-03b）是在換取身分之後才建立，直接用它的初始值，不受影響。
- **OAuth 登入既有憑證**不需要：重設不移除 OAuth 憑證，以 OAuth 登入本來就合法。

### 5. 驗證後才建立憑證（ID-04、ID-04b～04e、ID-04q、ID-04r）

使用者在 2026-12-01 的第二次決定：註冊改成「點了驗證連結才建立密碼憑證」，取代原本的「註冊即建立、遇到他人未驗證的同 Email 就取代」。原因是取代可以被兩個帳號輪流搶，讓持有人永遠完成不了驗證（複審發現）。驗證連結只寄到信箱，攻擊者拿不到；再加上 ID-04f 要求以申請的帳號開啟，申請中的 Email 不會被任何人佔用。

**申請註冊**（`POST /api/auth/register`，請求格式不變，回應的 `user` 多了 `pendingEmail`）：

1. 目前使用者已有密碼憑證：回 `already-has-password`。
2. 這個 Email 已有**已驗證**的密碼憑證：回 `credential-taken`，不寄信（保留 P-ID-06 的行為，見 Risks）。
   - 第 1、2 步在交易外先查一次（一般情況不必雜湊就能回錯誤），第 5 步取得使用者列鎖後再查一次：雜湊期間本人完成了先前的驗證、或別人完成了同一個 Email 的驗證時，照樣回這兩個錯誤，不輪換、不寫 token、不寄信。
3. 雜湊密碼。
4. 輪換 session（ID-07），不論之後是否寄信。在第 5 步的交易內、使用者列鎖之內執行，是條件式的：
   - 以 `DELETE FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at >= now` 刪除舊 session，必須恰好 1 列；0 列表示舊 session 已被並發的請求輪換掉、登出或撤銷，這個請求已過時，回 401 `unauthorized`，整個交易回滾，不寫 token、不寄信。
   - 刪除成功才插入新 session，新的 token 在 commit 之後、寄信之前寫進 cookie（寄信失敗也不會讓瀏覽器失去 session）。
   - 複製了申請前 cookie 的人因此失去 session，重新申請時回 401（ID-04f 的第二個情境）。他的請求即使已通過 session 檢查、正在雜湊（例如壓住 body 等受害者先申請），輪換時也刪不到舊 session，同樣回 401。
   - token 綁的是使用者，不是 session：輪換不會讓已寄出的連結失效。上一版曾綁 session，複審發現冷卻中再按一次申請就會讓連結永遠無法使用，所以改回綁使用者。
   - 只綁使用者仍擋得住複製 cookie 的攻擊：攻擊者若在申請後才複製到 cookie 並重新申請，那次申請會輪換 session，受害者的瀏覽器失去該使用者，之後開啟任何連結都是 `verify-wrong-user`。
5. 在一個交易內依序執行（不論上限是否擋下）：
   1. 以 `UPDATE users SET auth_epoch = auth_epoch WHERE id = ?` 鎖住使用者列，重查第 1、2 步，再做第 4 步的條件式輪換。
   2. 套用帳號信件上限（Decision 9 的兩層：申請者層與信箱層；用途：驗證信，`register` 與 `verify` 共用額度）。
      - **超過時：** 只輪換，交易照常 commit；不作廢舊的申請、不建立新的。被抑制的再次申請沿用先前申請的 Email 與密碼。回應的狀態碼與格式照常，`pendingEmail` 是仍有效的申請，沒有就是 `null`；這個差異列在 Risks。
      - **通過時：** 繼續下面兩步。
   3. 把這位使用者先前尚未使用的 `register` token 標成已使用（ID-04r）。
   4. 寫入新的 `register` token，內容是 Email 與密碼雜湊，24 小時到期。
   - **鎖的順序：** 所有寫入 `register` token、完成驗證、重設與 OAuth 綁定的路徑，都先依 user id 由小到大鎖住所有會被修改的使用者列，再碰 `email_tokens` 與 `credentials`；交易只修改已鎖住的使用者自己的 token 與憑證列，不碰其他使用者的。這讓並發的申請與重寄串行，也避免 Postgres 因取鎖順序相反而死結。
6. commit 之後寄驗證信。
7. 使用者的種類不變。註冊頁送出成功後切換成「等待驗證」狀態，顯示「請到信箱開啟驗證連結；若沒收到，稍後可以重寄」：
   - 回應的 `pendingEmail` 不是 `null` 時顯示它（可能與剛輸入的不同，例如再次申請被上限抑制），是 `null` 時顯示輸入的 Email。
   - 只提供重寄按鈕，不再顯示可重新輸入密碼的表單；要改 Email 或密碼時說明要等冷卻結束後重新申請。
   - 離開等待狀態的條件：重寄回 `nothing-to-verify`、`/api/me` 的 `pendingEmail` 從有值變成 `null`（分頁回到前景時重新取得一次，不輪詢）、目前的使用者 id 改變，都顯示說明並回到可重新申請的表單；帳號已有密碼憑證（在其他分頁完成）時改顯示已驗證。申請回應的 `pendingEmail` 一開始就是 `null`（被上限抑制）時不離開。
   - 申請、重寄或驗證收到 401 `unauthorized` 時，走 single-flight 重新取得 session：身分沒變就提示再試一次，身分變了就說明要在申請的瀏覽器重新開啟連結或重新申請。

`email_tokens` 新增可為空的 `secret_hash` 欄位，`purpose` 多一種 `register`（migration 0008）。同一個 Email 可以同時有多位使用者在申請中；只有收得到信的人能完成。

**完成驗證**（`POST /api/auth/verify`，Decision 6 的身分檢查之後）。token 的用途是 `register` 時：

0. 交易外先讀出這個 Email 是否有他人留下的未驗證密碼憑證，記下原持有人甲的 user id。
1. 交易內依 user id 由小到大，以條件式 UPDATE 鎖住完成者與甲（若有）的使用者列，再條件式消耗 token。
2. 這個 Email 已有已驗證的密碼憑證：回 `credential-taken`。token 已在第 1 步消耗，**commit**（不回滾），同一個連結再開一次回 `bad-token`。
3. 持有甲的鎖後重新讀 `credentials WHERE email = ? AND type = 'password' AND verified_at IS NULL`：
   - 讀到的使用者不是第 0 步的甲（期間有變化）：回滾，回 `credential-taken`，token 不消耗。
   - 以 `DELETE … WHERE id = ? AND verified_at IS NULL` 刪除；0 列同上。
   - 把它尚未使用的 email token 標成已使用（ID-04d）。
   - 把甲的 `auth_epoch` 加 1，讓甲進行中的舊密碼登入回 `bad-credentials`（Decision 4a，ID-04c）。
   - 持有甲的鎖時計算他剩下的憑證；沒有任何憑證時，`kind` 改回 `guest`（ID-04e）。他的 session 保留，user id、暱稱、戰績不變。
   - 完成驗證已證明信箱，所以由他取代未證明的一方。這不會被反覆爭奪：每次取代都需要收得到信。
4. 插入密碼憑證（`verified_at = now`），`kind` 改為 `member`，再以申請註冊第 4 步同樣的條件式刪除輪換 session（ID-07）；舊 session 已不在就回 401 `unauthorized`，整個回滾，連結不消耗。
   - **不作廢**這個 Email 其他人尚未使用的 `register` token。上一版會作廢，但那是在沒有鎖住那些使用者列時修改他們的 token 列：沒有原持有人時，兩位使用者同時完成同一個 Email，Postgres 上會互等對方的唯一鍵與 token 列鎖而死結（40P01，以 500 結束）。
   - 其他申請者之後開啟自己的連結時，第 2 步回 `credential-taken`，token 消耗並 commit，再開一次回 `bad-token`。
   - `pendingEmail` 與重寄不把「Email 已有已驗證密碼憑證」的申請算成申請中：前者是 `null`，後者回 `nothing-to-verify`，不會一直顯示等待驗證。
   - 同時完成時，輸家通常在插入憑證時撞到 `credentials_type_subject`，整個回滾、token 不消耗，回 `credential-taken`；之後再開一次也是 `credential-taken`（這次在第 2 步，token 消耗）。
5. 交易外：依 Decision 1 轉換唯一約束錯誤。同一位使用者同時完成兩個 Email，只會有一個成功（ID-04b）。
6. commit 之後：
   - 把第 4 步的新 session 寫進 cookie。
   - 對完成者與被降級的原持有人執行 `hub.updateUser`，讓即時連線上的身分跟著更新。
   - 執行管理員的單向授予（Decision 10）。

`/api/auth/resend`：

- 有尚未完成的註冊時：
  - 先套用帳號信件上限（Decision 9 的兩層；用途：驗證信），超過就什麼都不做（舊連結仍有效）。
  - 通過時，在鎖住使用者列的交易內，以同一組 Email 與密碼雜湊發一個新的 `register` token，舊的作廢（ID-04r）。鎖內重新確認使用者還沒有密碼憑證、申請仍有效，否則回 `nothing-to-verify`。
- 有升級前留下的未驗證憑證時，照現況寄 `verify` 連結。

`MeResponse.user.pendingEmail: string | null`（`/api/me`、`/api/session`、註冊與登入的回應都有），個人頁據此顯示「等待驗證」與重寄按鈕。

**升級前留下的未驗證憑證**：

- 照常可以登入，本人可以重寄驗證信完成驗證。
- 真正的信箱持有人完成註冊驗證時，依上面第 3 步取代它。
- 重設信只在帳號沒有其他憑證時寄出（ID-04o）。

### 6. 驗證連結的身分檢查（ID-04f、ID-04p）

**伺服器：**

1. `/api/auth/verify` 需要 session。
2. 先查 token，不消耗：無效、已用、過期或用途不符回 `bad-token`。
3. 目前使用者不是 token 的使用者時，回 403 `verify-wrong-user`，不消耗（ID-04f）。`register` 與 `verify` 兩種用途都一樣。
4. 相符時：
   - 用途是 `register`：走 Decision 5 的完成驗證。
   - 用途是 `verify`（升級前留下的未驗證憑證）：以條件式更新消耗 token，並以 `(user_id, password, token 的 email)` 為條件標記已驗證。被取代之後的舊連結更新 0 列，回 `bad-token`（ID-04d）。之後執行管理員的單向授予。

**前端：**

- 每個瀏覽器都有訪客 session，所以「未登入」實際上是「登入成另一位訪客」，同樣回 `verify-wrong-user`。
- 驗證頁收到 `verify-wrong-user` 時，顯示「請在申請註冊的瀏覽器開啟這個連結；帳號若能用其他方式登入，也可以先登入再開啟」，並連到 `/login?next=<目前路徑與查詢字串>`。

**登入頁的 `next`（ID-04p）：**

- 只接受以單一 `/` 開頭、第二個字元不是 `/` 或 `\` 的值，其他一律當成首頁。
- Email 登入成功後由前端導向。
- OAuth 登入時，`next` 隨發起的 POST 送出、存進 OAuth 交易 cookie，callback 成功後套用同一條規則導回。
- 檢查函式前後端共用，放在 `@platform/protocol`。

**代價**：

- 訪客申請註冊後，只能在同一個瀏覽器完成驗證：他在別的裝置沒有任何登入方式。
- 已有 OAuth 的會員可以在別的裝置先用 OAuth 登入再開啟。
- 不能放寬：放寬後，受害者點了攻擊者為他的信箱申請的連結，就會在攻擊者的帳號上建立已驗證的受害者 Email（若在 `ADMIN_EMAILS` 內即成為管理員）。

### 7. session 失效時關閉即時連線（ID-07c、ID-07d）

**伺服器：**

- 即時連線建立時記下 session token 的雜湊，伺服器維護「session 雜湊 → 連線」的對照。
- 主動撤銷時立即關閉，關閉代碼 4001、原因 `session-ended`（ID-07c）：
  - 登出：該 session 的所有連線，包含同一瀏覽器的其他分頁。
  - 登出其他裝置：同一位使用者、目前 session 以外的連線。
  - 重設密碼：該使用者全部的連線。
  - 關閉時先移出對照，之後這條連線收到的訊息（以及撤銷前已排入、還沒處理的）一律丟掉，不轉給 hub。
  - `close()` 只送出 close frame 並等對方回送（ws 預設最多 30 秒）；持有被撤銷 session 的用戶端不一定配合，所以 1 秒寬限期後仍未關閉就強制中斷（真實時間的 unref 計時器）。
- **upgrade 與撤銷的競態：** upgrade 查完 session 之後才登記連線，撤銷若落在兩者之間就找不到這條連線。所以登記之後再查一次 session，已不存在就以 4001 關閉。撤銷的刪除一定在關閉連線之前提交，兩種先後都涵蓋。
- **輪換不主動關閉。** 審查發現的競態：若伺服器在登入回應抵達前就送出 4001，前端會帶著已刪除的舊 cookie 去取 session，結果建立新訪客，可能蓋掉剛登入的 cookie。輪換後的舊連線交給定期檢查。
- 定期檢查（ID-07d）：
  - 以注入的 `clock.setTimeout` 每 30 秒排程一次，不用全域的 `setInterval`。測試可用 FakeClock 推進。
  - 一次查詢所有連線的 session 雜湊，不存在或已到期的以 4001 關閉。
  - 同時涵蓋到期、輪換與其他沒有主動通知的刪除，所以「60 秒內」成立。

**前端**：

- 會改變自己 session 的操作之前先 `realtime.stop()`，完成後由 `sessionChanged()` 重新連線。這些操作包括登入、申請註冊、完成註冊驗證（驗證頁成功後）、登出、重設密碼，以及發起 OAuth 前的跳轉。
  - 已停止的連線收到的 close 事件一律忽略，所以自己發出的登出不會觸發 4001 處理。
  - 發起 OAuth 的跳轉沒有「完成後」可以重連，恢復有兩條路徑：
    - 從 provider 按上一頁、頁面由 bfcache 還原（`pageshow` 且 `persisted`）時，恢復連線與按鈕。
    - 跳轉被取消（Esc、停止鈕）時頁面不會卸載，也沒有 `pageshow`，所以跳轉後排一個 10 秒的備援計時器，逾時就恢復連線與按鈕。頁面真的離開時，計時器會跟著消失。
    - 這段期間若有別的流程停止過連線（例如改用表單登入），計時器只恢復按鈕、不重連，避免在那個操作中途用舊 cookie 連線。
    - 逾時前就用舊 cookie 重連是安全的：callback 還沒執行，session 沒有輪換，伺服器也不會因此送出 4001。
- 「重新取得 session」做成 single-flight：4001 處理與 `sessionChanged()` 共用同一個進行中的 promise，同一時間只會有一個 `POST /api/session`。
  - 登入、申請註冊、登出、重設密碼在 `realtime.stop()` 之後、送出請求之前，先等進行中的重新取得結束，並採用它取得的身分。已送出的 `POST /api/session` 無法取消，它的 `Set-Cookie` 照樣會寫入；先等它結束，操作回應的 cookie 才一定寫在它之後。操作失敗時，畫面上的使用者也和 cookie 一致（都是那位新訪客）。
- 收到非自己造成的 4001（例如別的裝置按了登出其他裝置）時，走 single-flight 重新取得 session，變成新的訪客後重連。
- 連線還沒開啟就關閉，且連續發生 3 次時，呼叫 `GET /api/me`；回 401 就走同一個 single-flight 流程。這處理離線期間 session 失效、重連時 upgrade 回 401 的情形，瀏覽器只看得到 1006。
- 跨分頁：single-flight 只在單一分頁內有效。同一瀏覽器的另一個分頁收到 4001 時：
  - 先等 0～500 毫秒的隨機時間，再呼叫 `GET /api/me`。若登出分頁已取得新的訪客 cookie，這時會直接沿用；只有回 401 才 `POST /api/session`。
  - 極少數情況兩個分頁仍可能各建立一位訪客，後寫入的 cookie 勝出。另一個分頁重連時會以 welcome 訊息更新身分。這個結果可以接受，C2 的「只建立一個 session」驗收限定在單一分頁。

停權踢線（既有的 4003）不在這次範圍。

### 8. OAuth 發起與 callback（ID-03b～03d、ID-08b、ID-09c）

**發起（ID-08b）：**

- 改成 `POST /api/auth/oauth/:provider`，body `{ mode?: 'bind', next?: string }`，回 `{ url }`。前端以 `api()` 呼叫，拿到網址後以 `window.location` 前往。
- 舊的 GET 不再提供，回 404。
- 用 fetch 而不是 HTML 表單：
  - 表單送出後的轉址受 CSP `form-action 'self'` 限制，Chrome 會擋下轉往 provider 的轉址；用 fetch 就不必放寬 CSP。
  - fetch 的 POST 帶 Origin，直接套用既有的 Origin 檢查（ID-08）。
  - 同源 fetch 回應的 `Set-Cookie` 會正常寫入 OAuth 交易 cookie。
- 沒有 session 時先建立訪客（受訪客限流），這點維持現況，只是改在 POST 裡做。
- 前端改動：登入頁的 Google／Discord 按鈕、個人頁的兩個綁定按鈕。

**callback 的順序：**

1. 限流，使用既有的認證額度，以用戶端位址為鍵。超過就導回 `/login?error=rate-limited`，不向 provider 發出請求（ID-09c）。
2. 解析 cookie。`state`、`verifier` 必須是非空字串，`mode` 只能是 `login` 或 `bind`，`next` 套用 Decision 6 的規則。之後比對 state（ID-03c）。
3. 向 provider 換取身分。
4. 這時才在沒有 session 的情況下建立訪客承接（ID-03b），然後走 `oauthComplete`。

### 9. 帳號信件上限（ID-09d～09f）

使用者在 2026-12-01 的第三次決定：上限改成「信箱＋申請者」分開計算，再加一個較寬的每日上限。只以信箱為鍵時，任何人每小時申請 5 次就能讓持有人永遠收不到自己的驗證信，等於把選 B 想避免的結果搬到寄信額度上。

- **兩層限流**，在寄信入口依序檢查，任何一層超過就不建立 token、不寄信，呼叫端照常回應（狀態碼與格式相同）：
  - **申請者層（ID-09d）：** 鍵是「用戶端位址（ID-09b）＋正規化後的信箱＋用途」，每 60 秒 1 封、每小時 3 封、每 24 小時 5 封。
  - **信箱層（ID-09e）：** 鍵是「正規化後的信箱＋用途」，每 24 小時 20 封，不論誰申請。
  - 兩層都通過才計數，被擋下的請求不消耗額度。用專用的同步元件：先查所有窗口與兩層（不記錄），全部通過才一次記錄，查與記錄之間沒有 `await`。
  - 額度乘上 `RATE_LIMIT_SCALE`（與既有限流相同，e2e 用 50 時不會被冷卻擋下）。單元測試以預設 scale 1、注入 FakeClock 推進時間，並以 `TRUST_PROXY=true` 加自帶的 `X-Forwarded-For` 模擬不同位址。
- **儲存有上限：** 每層最多 10 萬個鍵，超過時依插入順序淘汰最舊的並記 warn；每個鍵最多存 5 個時間戳；過期鍵以 `clock.setTimeout` 每分鐘清一次，不在每次呼叫時掃描。受到淘汰壓力時上限可能少算。
- **申請者用位址而不是使用者：** 訪客帳號很便宜（每個位址每分鐘可建 20 個），位址比較難大量取得。位址依 Decision 11 的規則計算（IPv6 以 /64 前綴，ID-09g）。
- **用途：** `verify` 與 `register` 共用「驗證信」，`reset` 另外計算。匿名的重設請求耗不掉帳號主人重寄驗證信的額度。
- **信箱正規化（ID-09f）只用在限流的鍵**，不改變存進憑證的 Email：
  - 轉小寫、去空白。
  - 去掉 local part 中 `+` 之後的部分。
  - `gmail.com`、`googlemail.com` 再去掉 local part 的點，網域統一成 `gmail.com`。
- 限流存在記憶體，重啟歸零、不跨行程共享，與既有的限流相同。

**殘留風險**：

- **信箱層可以被用滿：** 每個位址（IPv6 為每個 /64）對同一信箱一天最多觸發 5 封，所以攻擊者至少要 4 個位址，才能在一天內用滿信箱層的 20 封，之後持有人當天收不到該種信件；要每天持續，就得每天投入這些位址。比原本「單一位址每小時 5 次」的成本高，但沒有消除，這種行為也會留在 log（同一信箱被大量申請）。
  - 沒有申請者每日上限時，單一位址每小時 3 封、約 6 小時（7 批）就能用滿，所以補上每日 5 封。
  - 這個成本假設的前提是 IPv6 以 /64 計算（ID-09g）；擁有多個 /64 或大量 IPv4 的攻擊者成本更低。
- **轟炸上限：** 一小時內的突發量從原本的 5 封放寬到 20 封；以一天計，每種信件最多 20 封、兩種合計 40 封，比原規則（每小時 5 封，一天 120 封）少。
- **重設信可被耗盡：** 攻擊者可以在持有人看信之前用滿 20 封重設信，讓那些連結（15 分鐘到期，ID-04g）過期，持有人最多約 24 小時無法重設密碼，成本同信箱層。接受理由：使用者決定信箱層一體適用；持有人仍可用其他登入方式，或隔天再試。若要改成重設信只受申請者層限制，需要使用者另外決定。

### 10. 管理員同步（ID-12、ID-12a、ID-12b）

使用者在 2026-12-01 的第三次決定：新增 OAuth 管理員設定。原因是管理員原本只認已驗證的 Email 密碼憑證，沒有 SMTP（只開 OAuth）的部署一個管理員都不會有，而手動授予的又會在每次重啟時被降級。

- **新設定 `ADMIN_OAUTH`：**
  - 逗號分隔，每項是 `google:<穩定 id>` 或 `discord:<穩定 id>`。
  - 解析：逐項 trim，空項目忽略（與 `ADMIN_EMAILS` 一致）；以第一個 `:` 切開；provider 只接受小寫的 `google`、`discord`；id 不可為空。
  - 格式錯誤（未知的 provider、大寫的 provider、缺少 id）時啟動失敗（ID-12b）。
  - 穩定 id 就是憑證的 `subject`（ID-03a）。README 說明怎麼取得：管理員先以該 OAuth 登入，再到資料庫查自己的 `credentials.subject`。
- **管理員集合**是以下兩種使用者的聯集：
  - 擁有「已驗證、且 Email 在 `ADMIN_EMAILS` 內」的密碼憑證。
  - 擁有「`(type, subject)` 在 `ADMIN_OAUTH` 內」的 OAuth 憑證。
- **單向授予：** 把集合內的使用者設為 `admin`。執行時機：
  - 啟動。
  - Email 驗證成功、重設密碼成功（ID-12）。
  - OAuth 登入或綁定成功（ID-12b）。
  - 授予與降級的查詢只對非空的設定組條件，不產生空的 `IN ()`；兩個設定都為空時授予直接跳過。
- **降級（ID-12a）：** `role = 'admin'` 但不在集合內的使用者，設回 `user`。
  - **只在啟動時**執行，所以 `server.test.ts` 的 `adminClient` 直接改資料庫授予的管理員，在同一次啟動內不受影響。
  - 兩個設定都為空時改走 `UPDATE users SET role = 'user' WHERE role = 'admin'`。
- **啟動 log：** 沒有可用的寄信設定、但 `ADMIN_EMAILS` 不為空時，記一筆 warn「ADMIN_EMAILS 在沒有寄信設定時無法生效」。
- **README 寫明：**
  - `ADMIN_EMAILS` 與 `ADMIN_OAUTH` 是管理員的唯一來源。
  - 直接改資料庫授予的管理員會在下次重啟時失效；要保留就把他的 Email 或 OAuth 帳號加進設定。

### 11. 反向代理後的用戶端位址（ID-09b）

- 新增 `TRUSTED_PROXY_HOPS`，整數 1～10，預設 1，只在 `TRUST_PROXY=true` 時有效。
- 解析 `X-Forwarded-For`：
  - 以逗號分開，去掉空白與空值（多行標頭由 Node 合併成逗號分隔）。
  - 取由右往左第 N 個。
  - 位址數不足 N 時，改用連線的來源位址。
- **限流鍵用的位址（ID-09g）：** IPv4 用完整位址；IPv4-mapped IPv6（`::ffff:a.b.c.d`，Node 常這樣回報 IPv4 用戶端）先轉回 IPv4；其他 IPv6 取 /64 前綴。所有以位址為鍵的限流（ID-09、09c、09d、訪客建立、即時連線）共用同一個函式。log 仍記完整位址。
- HTTP 與即時連線共用同一個函式。
- 啟動時若 `TRUST_PROXY=true`，記一筆 info log 說明目前的 N。
- README、`.env.example` 與 PR 說明補充：
  - 代理必須附加或覆寫這個標頭。
  - 應用程式的埠不要對外開放。
  - **升級注意：** 有 CDN 或多層代理時要把 `TRUSTED_PROXY_HOPS` 設成層數。原本取最左邊的值，升級後預設取最右邊一個；設錯會讓大量使用者共用同一個限流鍵。

## Risks

- **既有的未驗證會員**：升級前留下的未驗證密碼憑證，會在真正的信箱持有人完成註冊驗證時被取代（ID-04c）。本人若就是持有人，自己完成驗證即可。上線前用 tasks D3 的查詢列出這些帳號，必要時先通知他們完成驗證。
- **修補前已被背書的管理員帳號**：修補前的驗證連結不比對開啟者，攻擊者的帳號可能帶著由真正持有人點擊驗證、在 `ADMIN_EMAILS` 內的 Email。這種帳號只有一筆密碼憑證，0008 不處理；依 ID-12 它照樣是管理員。資料庫看不出是誰點了驗證，不以程式處理（migration 也讀不到 `ADMIN_EMAILS`），改由 tasks D3 的上線後補救：列出這些帳號、請持有人確認並重設一次密碼、檢查帳號上的 OAuth 憑證。
- **其他會影響正常使用者的情境：**
  - 訪客申請註冊後只能在同一個瀏覽器完成驗證（Decision 6）。
  - 手動授予的管理員重啟後失效（Decision 10）。
  - 使用多層代理的部署要調整 `TRUSTED_PROXY_HOPS`（Decision 11）。
  - 這些都寫進 README 或 PR 說明。
- **信件上限的殘留 DoS**：見 Decision 9。
- **申請回應的 `pendingEmail` 透露信箱上限的狀態**：超過上限時 `pendingEmail` 不是剛申請的 Email，替任意信箱申請的人可以藉此得知該信箱當天是否已被大量申請。資訊價值低，不另外處理；spec ID-09d、09e 只要求狀態碼與格式相同。
- **註冊仍可列舉已驗證的 Email**：申請已驗證的 Email 會回 `credential-taken`（P-ID-06 的現況）。要完全不洩漏，得改成一律回成功並改寄「此 Email 已註冊」的信，這次不做。
- **ID-04o 的代價**：見 Decision 4。
- **migration 清空驗證狀態**：見 Decision 2。理論上可能影響碰巧並發註冊的正常使用者，但 UI 一次只送一個註冊請求，正常操作做不出這種資料。
- **限流都在記憶體**：多個實例時各自計算。這次不引入共享儲存。
- **註冊驗證信寄送失敗**：新的 `register` token 在交易內寫入時已作廢舊連結（Decision 3 的例外），commit 之後寄信若失敗，舊連結已失效，使用者要等冷卻結束後重寄。
- **Postgres 的鎖路徑沒有在 CI 測試**：測試套件只跑 SQLite（交易本來就串行）。`auth_epoch` 與鎖順序在 Postgres 上的行為，由以環境變數開啟的選用測試驗證，PR 前手動跑一次並回報結果。

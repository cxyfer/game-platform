# id Specification

## Purpose

定義平台的帳號與身分：訪客自動建立與暱稱（ID-01）、session 與即時連線（ID-02、ID-07）、OAuth 與 Email／密碼登入及註冊驗證、重設密碼（ID-03、ID-04）、憑證綁定與升級（ID-05、ID-06）、Origin 檢查（ID-08）、認證端點與帳號信件的限流（ID-09）、沒有寄信設定時的行為（ID-10）、玩家為各款遊戲設定的資料（ID-11），以及管理員的唯一來源（ID-12）。

## Requirements

### Requirement: ID-11 玩家可以設定遊戲宣告的資料欄位
系統 SHALL 讓玩家（訪客與會員）針對遊戲宣告的單選欄位設定、修改或清除自己的值，值只能是該欄位宣告的選項之一。

#### Scenario: 設定與清除
- **GIVEN** 一款宣告了單選欄位「性別」（選項 `male`、`female`）的遊戲，以及一位尚未設定的訪客
- **WHEN** 該訪客把這個欄位設為 `female`，之後再清除
- **THEN** 設定後重新整理仍顯示 `female`，清除後回到未設定

#### Scenario: 不在宣告內的值
- **GIVEN** 同上的遊戲與玩家
- **WHEN** 玩家送出不在選項內的值、不存在的欄位，或不存在的遊戲
- **THEN** 系統回傳 400 `bad-request`，同一個請求裡的其他欄位也都不變

#### Scenario: 沒有宣告欄位的遊戲
- **GIVEN** 一款沒有宣告任何欄位的遊戲
- **WHEN** 玩家開啟個人頁或該遊戲的等待中房間
- **THEN** 畫面上沒有任何該遊戲的玩家資料設定

### Requirement: ID-11a 玩家資料按遊戲分開保存
系統 SHALL 把玩家資料按遊戲分開保存，修改某款遊戲的欄位不影響其他遊戲。

#### Scenario: 兩款遊戲有同名欄位
- **GIVEN** 兩款遊戲各宣告一個鍵相同的欄位，玩家在遊戲甲把它設為 `a`
- **WHEN** 玩家在遊戲乙把它設為 `b`
- **THEN** 遊戲甲的值仍是 `a`，遊戲乙的值是 `b`

### Requirement: ID-11b 玩家資料只有本人看得到
系統 MUST NOT 在公開個人頁、排行榜、房間座位與對局的公開座位資訊中顯示玩家資料，也 MUST NOT 讓它影響配對。

#### Scenario: 其他人查看
- **GIVEN** 一位玩家設定了某款遊戲的欄位
- **WHEN** 另一位玩家查看該玩家的公開個人頁、排行榜、同房間的座位清單與對局的公開座位資訊
- **THEN** 這些資料中都不含任何玩家資料欄位

#### Scenario: 本人查看
- **GIVEN** 同上
- **WHEN** 該玩家取得自己的帳號資料
- **THEN** 回應包含自己已設定的欄位值

### Requirement: ID-11c 設定介面說明用途與可見範圍
系統 SHALL 在設定介面顯示遊戲提供的欄位說明，並由平台附上固定的可見範圍提醒：同桌玩家可能看得到、賽後重播會帶出，開局當下的設定才算。

#### Scenario: 設定介面的說明
- **GIVEN** 一款宣告了欄位的遊戲
- **WHEN** 玩家在個人頁或等待中的房間看到這個欄位
- **THEN** 欄位旁有遊戲提供的說明與平台的可見範圍提醒

### Requirement: ID-01 首次造訪自動建立訪客
系統 SHALL 在沒有有效 session 的瀏覽器首次造訪時，建立一位訪客使用者與對應的 session，已有有效 session 時沿用原本的使用者。

#### Scenario: 首次造訪
- **GIVEN** 一個沒有任何 cookie 的瀏覽器
- **WHEN** 前端開啟平台
- **THEN** 系統建立一位訪客並設定 session cookie，回應中的使用者種類是訪客

#### Scenario: 再次造訪
- **GIVEN** 一個已經有有效 session 的瀏覽器
- **WHEN** 前端再次開啟平台
- **THEN** 回應中是同一位使用者，系統沒有建立新的使用者

### Requirement: ID-01a 暱稱長度
系統 SHALL 只接受 2 到 16 個字元的暱稱。

#### Scenario: 長度不符
- **GIVEN** 一位使用者
- **WHEN** 他把暱稱改成 1 個字元或 17 個字元
- **THEN** 系統回傳 `nickname-format`，暱稱不變

### Requirement: ID-01b 暱稱過濾保留字與不當字詞
系統 MUST NOT 接受冒充管理身分、與保留字相同（可多帶數字）或含不當字詞的暱稱，比對時忽略大小寫與空白。

#### Scenario: 保留字
- **GIVEN** 一位使用者
- **WHEN** 他把暱稱改成「Admin 01」或「官方小幫手」
- **THEN** 系統回傳 `nickname-reserved`，暱稱不變

#### Scenario: 不當字詞
- **GIVEN** 一位使用者
- **WHEN** 他把暱稱改成「xFuckx」
- **THEN** 系統回傳 `nickname-blocked`，暱稱不變

#### Scenario: 不誤擋
- **GIVEN** 一位使用者
- **WHEN** 他把暱稱改成「modern」
- **THEN** 修改成功

### Requirement: ID-02 session cookie 只放隨機 token
系統 SHALL 以 HttpOnly、SameSite=Lax 的 cookie 存放 session，cookie 只含隨機 token，對外網址是 HTTPS 時同時設定 Secure。

#### Scenario: cookie 屬性
- **GIVEN** 對外網址是 HTTPS 的平台
- **WHEN** 新的瀏覽器取得 session
- **THEN** Set-Cookie 帶 HttpOnly、SameSite=Lax、Secure，值與使用者 id 無關

### Requirement: ID-02a 資料庫只保存 session token 的雜湊
系統 MUST NOT 在資料庫保存 session token 的原文。

#### Scenario: 資料庫內容
- **GIVEN** 一個剛建立的 session
- **WHEN** 檢查資料庫的 session 資料
- **THEN** 找不到 cookie 裡的 token 原文，只有它的雜湊值

### Requirement: ID-02b session 30 天後失效
系統 SHALL 讓 session 在建立 30 天後失效。

#### Scenario: 到期
- **GIVEN** 一個剛建立的 session
- **WHEN** 時間經過 31 天
- **THEN** 帶著同一個 cookie 的請求被視為沒有 session

### Requirement: ID-03 提供已設定的 OAuth 登入
系統 SHALL 只提供已設定的 Google 或 Discord OAuth 登入。

#### Scenario: 沒有設定的 provider
- **GIVEN** 有設定 Google，沒有設定 Discord
- **WHEN** 前端讀取公開設定，並分別要求以兩者發起登入
- **THEN** 公開設定中 Google 啟用、Discord 停用；Discord 的發起回傳找不到

### Requirement: ID-03a OAuth 只取穩定 id 與顯示名稱
系統 SHALL 只以 provider 的穩定 user id 辨識 OAuth 憑證，訪客第一次綁定時若 provider 的顯示名稱是合法暱稱，就以它作為暱稱。

#### Scenario: 訪客以 OAuth 登入
- **GIVEN** 一位訪客，provider 回傳穩定 id `g-1` 與顯示名稱「小明」
- **WHEN** 他完成 OAuth 登入
- **THEN** 他升級為會員、暱稱變成「小明」，之後以 `g-1` 登入都回到同一位使用者

### Requirement: ID-03b OAuth callback 在取得 provider 身分前不建立使用者
系統 MUST NOT 在 OAuth callback 成功向 provider 換得使用者身分之前建立任何使用者。

#### Scenario: 偽造的 callback
- **GIVEN** 一個沒有 session 的用戶端，自備一組 state 相符的 OAuth 交易 cookie 與 query，但授權碼無效
- **WHEN** 它呼叫 callback
- **THEN** 系統導回登入頁並顯示 OAuth 失敗，使用者總數不變

### Requirement: ID-03c OAuth callback 檢查 state
系統 MUST NOT 在 callback 的 state 與發起時不符時改變任何身分。

#### Scenario: state 不符
- **GIVEN** 已設定 Google 登入，一個瀏覽器發起了 OAuth
- **WHEN** 它帶著與發起時不同的 state 回到 callback
- **THEN** 系統導回登入頁並顯示 state 錯誤，沒有向 provider 換取授權碼，也沒有建立使用者、憑證或新的 session

### Requirement: ID-03d OAuth 使用 PKCE
系統 SHALL 在發起 OAuth 時附上 PKCE 的 code challenge，並在 callback 以對應的 verifier 換取授權碼。

#### Scenario: 發起與換取
- **GIVEN** 已設定 Google 登入
- **WHEN** 瀏覽器發起 OAuth，之後帶著相符的 state 回到 callback
- **THEN** 授權網址帶 S256 的 code challenge，換取授權碼時使用的 verifier 與它相符

### Requirement: ID-04 Email 註冊在驗證後完成
系統 SHALL 讓沒有密碼憑證的使用者以 Email 與密碼申請註冊並寄出驗證信（受 ID-09d～09f 的上限限制），在他完成驗證時才建立密碼憑證並升級為會員。

#### Scenario: 訪客註冊
- **GIVEN** 啟用 Email 的平台與一位訪客
- **WHEN** 他以 `a@example.com` 與合法密碼申請註冊
- **THEN** 他仍是訪客、還沒有密碼憑證，`a@example.com` 收到驗證信；他在同一個瀏覽器開啟連結後升級為會員，user id 不變，之後可以用這組 Email 與密碼登入

### Requirement: ID-04a 積分局資格
系統 SHALL 只讓有 OAuth 憑證或已驗證 Email 的會員取得積分局資格。

#### Scenario: 升級前留下的未驗證 Email
- **GIVEN** 一位只有升級前留下、未驗證 Email 憑證的會員
- **WHEN** 系統判斷他的積分局資格
- **THEN** 結果是沒有資格；他完成 Email 驗證後結果變成有資格

### Requirement: ID-04b 一個帳號最多一個密碼憑證
系統 MUST NOT 讓同一位使用者擁有超過一個 Email 密碼憑證，同時完成的多個驗證與升級前留下的資料也一樣。

#### Scenario: 已有密碼憑證
- **GIVEN** 一位已有 Email 密碼憑證的會員
- **WHEN** 他以另一個 Email 申請註冊
- **THEN** 系統回傳 `already-has-password`，沒有寄出驗證信，他仍只有原本的密碼憑證

#### Scenario: 同時完成兩個驗證
- **GIVEN** 資料庫中同一位訪客有兩個都還有效的註冊驗證連結，分別對應 `a@example.com` 與 `b@example.com`（例如以直接寫入資料庫模擬的異常資料）
- **WHEN** 他同時開啟兩個連結
- **THEN** 至多一個成功，他最多只有一個密碼憑證

#### Scenario: 升級前留下的重複資料
- **GIVEN** 升級前的資料庫裡，一位使用者有兩個已驗證的密碼憑證，還有尚未使用的信件連結
- **WHEN** 資料庫升級到這個版本
- **THEN** 他只剩建立時間最早的那個密碼憑證且變成未驗證，原本尚未使用的連結都失效

### Requirement: ID-04c 驗證完成時取代他人未驗證的同 Email 憑證
系統 SHALL 在使用者完成某個 Email 的註冊驗證時，移除另一位使用者以同一個 Email 留下的未驗證密碼憑證，並把這個 Email 綁到完成驗證的使用者。

#### Scenario: 升級前留下的未驗證憑證
- **GIVEN** 使用者甲有升級前留下、未驗證的 `v@example.com` 憑證
- **WHEN** 使用者乙以 `v@example.com` 申請註冊，並在自己的瀏覽器開啟驗證連結
- **THEN** 乙擁有這個 Email 的已驗證密碼憑證，甲不再有這個憑證，也無法再以它登入

#### Scenario: 驗證完成之前
- **GIVEN** 同上，乙已申請註冊但還沒開啟驗證連結
- **WHEN** 甲以 `v@example.com` 與自己的密碼登入
- **THEN** 登入成功，甲的憑證不變

#### Scenario: 已驗證的 Email
- **GIVEN** 使用者甲的 `v@example.com` 已驗證
- **WHEN** 使用者乙以 `v@example.com` 申請註冊
- **THEN** 系統回傳 `credential-taken`，沒有寄出驗證信，甲的憑證不變

### Requirement: ID-04d 被取代的憑證的信件連結失效
系統 MUST NOT 讓被取代的憑證在取代之前寄出的驗證或重設連結生效。

#### Scenario: 舊的驗證連結
- **GIVEN** 使用者甲只有升級前留下、未驗證的 `v@example.com` 憑證，並收到它的驗證連結；超過 60 秒後，使用者乙完成 `v@example.com` 的註冊驗證
- **WHEN** 甲在原本的瀏覽器（session 仍有效）開啟甲的那個驗證連結
- **THEN** 系統回傳連結無效，`v@example.com` 仍屬於乙

#### Scenario: 舊的重設連結
- **GIVEN** 同上（`v@example.com` 是甲唯一的憑證），甲在乙完成驗證之前申請了重設連結
- **WHEN** 有人使用那個重設連結
- **THEN** 系統回傳連結無效，乙的密碼不變

### Requirement: ID-04e 被取代後沒有憑證的使用者降回訪客
系統 SHALL 在使用者的最後一個憑證被取代時，把他降回訪客。

#### Scenario: 只有一個憑證
- **GIVEN** 使用者甲只有升級前留下、未驗證的 `v@example.com` 憑證
- **WHEN** 使用者乙完成 `v@example.com` 的註冊驗證
- **THEN** 甲的使用者種類變回訪客，user id、暱稱與戰績不變

#### Scenario: 還有其他憑證
- **GIVEN** 使用者甲有升級前留下、未驗證的 `v@example.com` 與一個 Google 憑證
- **WHEN** 使用者乙完成 `v@example.com` 的註冊驗證
- **THEN** 甲仍是會員，仍可用 Google 登入

### Requirement: ID-04f Email 驗證連結只對所屬的使用者生效
系統 MUST NOT 以連結所屬使用者以外的身分完成或消耗 Email 驗證連結（註冊驗證與升級前留下的驗證都一樣）。

#### Scenario: 在其他身分的瀏覽器開啟
- **GIVEN** 使用者甲申請註冊後收到驗證連結
- **WHEN** 一個只有其他訪客 session 的瀏覽器，或登入成使用者乙的瀏覽器開啟這個連結
- **THEN** 系統回傳 `verify-wrong-user`，甲仍沒有密碼憑證、連結仍可使用；在甲的瀏覽器開啟同一個連結就註冊成功

#### Scenario: 持有舊 cookie 的人重新申請
- **GIVEN** 有人複製了甲申請註冊之前的 session cookie
- **WHEN** 甲申請註冊後，那個人用複製的 cookie 以同一個 Email 與另一組密碼重新申請
- **THEN** 那個 cookie 已沒有 session，重新申請被拒絕；甲開啟連結後的密碼是甲設定的那組

#### Scenario: 升級前留下的驗證連結
- **GIVEN** 使用者甲只有升級前留下、未驗證的 `a@example.com` 憑證，並收到它的驗證連結
- **WHEN** 一個登入成使用者乙的瀏覽器開啟這個連結
- **THEN** 系統回傳 `verify-wrong-user`，`a@example.com` 仍是未驗證；甲登入後開啟同一個連結就驗證成功

### Requirement: ID-04g 重設密碼用一次性 token
系統 SHALL 以只能使用一次、15 分鐘到期的連結重設密碼。

#### Scenario: 到期與重複使用
- **GIVEN** 一位有密碼憑證的會員申請了重設連結
- **WHEN** 他在 15 分鐘後使用連結，或在 15 分鐘內使用第二次
- **THEN** 系統回傳連結無效，密碼不變

#### Scenario: 同時使用
- **GIVEN** 一個有效的重設連結
- **WHEN** 兩個請求同時用它設定不同的密碼
- **THEN** 只有一個成功，另一個回傳連結無效

### Requirement: ID-04h 重設密碼只影響連結對應的 Email 憑證
系統 MUST NOT 以重設連結修改連結所對應 Email 以外的憑證。

#### Scenario: 連結的 Email 已不在帳號上
- **GIVEN** 使用者甲的密碼憑證是 `a@example.com`，另有一個屬於甲、但對應 `b@example.com` 的重設連結
- **WHEN** 有人使用這個連結重設密碼
- **THEN** 系統回傳連結無效，`a@example.com` 的密碼與驗證狀態都不變，甲的 session 都還有效

### Requirement: ID-04i 重設密碼後登出所有裝置
系統 SHALL 在重設密碼成功後讓該使用者所有的 session 失效。

#### Scenario: 其他裝置
- **GIVEN** 一位會員在兩個瀏覽器都已登入
- **WHEN** 他用重設連結重設密碼
- **THEN** 兩個瀏覽器原本的 session 都失效

### Requirement: ID-04j 重設當下進行中的登入不留下有效 session
系統 MUST NOT 讓在重設密碼之前開始、以舊憑證狀態通過驗證的登入，在重設完成後留下有效的 session。

#### Scenario: 與重設同時進行的舊密碼登入
- **GIVEN** 一位會員，有人正以他的舊密碼登入，密碼比對已通過但 session 尚未發出
- **WHEN** 這時他的密碼被重設完成，之後那個登入才繼續
- **THEN** 那個登入回傳 `bad-credentials`，該使用者沒有任何有效的 session

### Requirement: ID-04k 登入錯誤不洩漏帳號是否存在
系統 SHALL 對不存在的 Email 與錯誤的密碼回傳相同的登入錯誤。

#### Scenario: 兩種錯誤
- **GIVEN** 已註冊的 `a@example.com`
- **WHEN** 分別以 `a@example.com` 加錯誤密碼、以不存在的 `z@example.com` 登入
- **THEN** 兩個回應的狀態碼與內容相同

### Requirement: ID-04l 重設請求立即回應
系統 SHALL 在 Email 功能啟用且未超過用戶端位址限流時，不等待帳號查詢與寄信，就對每個格式正確的重設密碼請求回應相同的成功結果。

#### Scenario: 寄信很慢
- **GIVEN** 寄信服務不會回應，且 `a@example.com` 已註冊
- **WHEN** 分別對 `a@example.com` 與不存在的 `z@example.com` 送出重設請求
- **THEN** 兩個請求都立即得到相同的成功回應

### Requirement: ID-04m 密碼長度
系統 SHALL 只接受 8 到 128 個字元的密碼。

#### Scenario: 長度不符
- **GIVEN** 一位訪客
- **WHEN** 他以 7 個字元或 129 個字元的密碼申請註冊
- **THEN** 系統回傳 `bad-request`，沒有寄出驗證信

### Requirement: ID-04n 不保存密碼原文
系統 MUST NOT 在資料庫保存密碼原文。

#### Scenario: 資料庫內容
- **GIVEN** 一位訪客以密碼 `correct horse battery` 申請註冊
- **WHEN** 分別在申請後與完成驗證後檢查資料庫的憑證與申請資料
- **THEN** 兩次都找不到這個密碼的原文

### Requirement: ID-04o 帳號有其他憑證時不為未驗證的 Email 寄重設信
系統 MUST NOT 為未驗證、且所屬帳號還有其他憑證的 Email 憑證寄出重設信，回應與寄出時相同。

#### Scenario: 先有 Google 再綁的 Email
- **GIVEN** 使用者甲以 Google 登入，另有一個升級前留下、未驗證的 `typo@example.com` 憑證
- **WHEN** 有人對 `typo@example.com` 送出重設請求
- **THEN** 回應與一般的重設請求相同，但 `typo@example.com` 沒有收到重設信

#### Scenario: 先註冊 Email 再綁 Google
- **GIVEN** 使用者甲有升級前留下、未驗證的 `v@example.com` 憑證，之後綁上 Google
- **WHEN** 有人對 `v@example.com` 送出重設請求
- **THEN** `v@example.com` 沒有收到重設信，甲的 Google 憑證不變

#### Scenario: 只有這個 Email
- **GIVEN** 使用者甲只有升級前留下、未驗證的 `a@example.com` 憑證
- **WHEN** 有人對 `a@example.com` 送出重設請求
- **THEN** `a@example.com` 收到重設信

### Requirement: ID-04t 寄出重設信後才綁上的憑證讓未驗證 Email 的重設連結失效
系統 MUST NOT 以未驗證 Email 的重設連結完成重設，若使用連結時該帳號已有其他憑證。

#### Scenario: 寄信後才綁 Google
- **GIVEN** 使用者甲只有升級前留下、未驗證的 `v@example.com` 憑證，有人對它送出重設請求並寄出了連結
- **WHEN** 甲接著綁上 Google，之後 `v@example.com` 的持有人使用那個連結
- **THEN** 系統回傳連結無效，`v@example.com` 仍是未驗證，甲的密碼與角色都不變

### Requirement: ID-04p 登入後只導回站內路徑
系統 SHALL 在登入成功後導回登入前指定的站內路徑，指定的不是站內路徑時導回首頁。

#### Scenario: 站內路徑
- **GIVEN** 登入頁帶著導回 `/verify?token=x` 的指定
- **WHEN** 使用者以 Email 或 OAuth 登入成功
- **THEN** 瀏覽器前往 `/verify?token=x`

#### Scenario: 站外路徑
- **GIVEN** 登入頁帶著導回 `//evil.example`、`/\evil.example` 或 `https://evil.example` 的指定
- **WHEN** 使用者登入成功
- **THEN** 瀏覽器前往首頁

### Requirement: ID-04q 驗證完成前不建立憑證
系統 MUST NOT 在註冊驗證完成之前，為申請中的 Email 建立任何憑證。

#### Scenario: 申請中的 Email
- **GIVEN** 使用者甲以 `v@example.com` 申請註冊，還沒有驗證
- **WHEN** 有人以 `v@example.com` 與甲設定的密碼登入；超過 60 秒後，另一位使用者乙也以 `v@example.com` 申請註冊
- **THEN** 登入回傳 `bad-credentials`；乙的申請成功並寄出驗證信

### Requirement: ID-04r 寄出新的註冊驗證信時讓先前的連結失效
系統 SHALL 在為使用者建立新的註冊驗證連結（新的申請或重寄）時，讓他先前尚未完成的註冊連結失效；因 ID-09d～09f 的上限而未建立新的連結時，先前的連結維持有效。

#### Scenario: 改用另一個 Email
- **GIVEN** 一位訪客以 `a@example.com` 申請註冊，之後又以 `b@example.com` 申請並寄出了驗證信
- **WHEN** 他開啟 `a@example.com` 收到的驗證連結
- **THEN** 系統回傳連結無效；開啟 `b@example.com` 的連結則註冊成功

#### Scenario: 冷卻中重寄或再次申請
- **GIVEN** 一位訪客剛以 `a@example.com` 申請註冊並收到驗證信
- **WHEN** 10 秒後他要求重寄，或以同一個 Email 再申請一次
- **THEN** 沒有寄出新信，原本的連結在同一個瀏覽器仍可完成註冊

#### Scenario: 冷卻後重寄
- **GIVEN** 一位訪客以 `a@example.com` 申請註冊並收到驗證信
- **WHEN** 2 分鐘後他要求重寄
- **THEN** 他收到新的驗證信；舊的連結無效，新的連結可完成註冊

### Requirement: ID-05 訪客綁定憑證升級為會員
系統 SHALL 在訪客綁定任一憑證時把他升級為會員，user id 不變。

#### Scenario: 綁定後
- **GIVEN** 一位已有戰績與積分的訪客
- **WHEN** 他綁定 Google，或完成 Email 註冊的驗證
- **THEN** 他的使用者種類變成會員，user id、戰績與積分不變

### Requirement: ID-06 憑證屬於他人時拒絕綁定
系統 MUST NOT 把已屬於其他使用者的憑證綁到目前的使用者，也不自動合併兩個帳號；ID-04c 的未驗證 Email 是唯一例外。

#### Scenario: 綁定別人的 Google
- **GIVEN** 使用者甲已綁定 Google 帳號 `g-1`
- **WHEN** 使用者乙在個人頁以綁定模式完成 `g-1` 的 OAuth
- **THEN** 系統回傳 `credential-taken`，兩個帳號都不變

### Requirement: ID-06a 一個帳號可以綁多種憑證
系統 SHALL 讓一位使用者同時擁有 Email 密碼、Google 與 Discord 憑證，以任一種登入都回到同一位使用者。

#### Scenario: 兩種憑證
- **GIVEN** 一位以 Email 註冊的會員，之後綁定了 Google
- **WHEN** 他分別以 Email 與 Google 登入
- **THEN** 兩次都是同一位使用者

### Requirement: ID-07 登入與綁定時輪換 session
系統 SHALL 在登入、OAuth 綁定、申請 Email 註冊與完成註冊驗證時發出新的 session，並讓原本的 session 失效。

#### Scenario: 登入
- **GIVEN** 一個帶著訪客 session 的瀏覽器
- **WHEN** 它以 Email 與密碼登入
- **THEN** 回應設定新的 session cookie，原本的 session 不再有效

### Requirement: ID-07a 登出其他裝置
系統 SHALL 讓使用者一次讓自己目前 session 以外的所有 session 失效。

#### Scenario: 兩個裝置
- **GIVEN** 一位會員在甲、乙兩個瀏覽器都已登入
- **WHEN** 他在甲選擇登出其他裝置
- **THEN** 乙的 session 失效，甲的 session 仍有效

### Requirement: ID-07b 登出
系統 SHALL 在登出時讓目前的 session 失效並清除 session cookie。

#### Scenario: 登出後
- **GIVEN** 一位已登入的會員
- **WHEN** 他登出
- **THEN** 回應清除 session cookie，帶著原本 cookie 的請求取得自己的帳號資料時回傳 401

### Requirement: ID-07c 主動撤銷 session 時立即關閉即時連線
系統 SHALL 在登出、登出其他裝置與重設密碼使 session 失效時，立即關閉以那些 session 建立的即時連線。

#### Scenario: 登出其他裝置
- **GIVEN** 一位會員在甲、乙兩個瀏覽器都已登入並建立即時連線
- **WHEN** 他在甲選擇登出其他裝置
- **THEN** 乙的即時連線被關閉，甲的即時連線不受影響

#### Scenario: 登出
- **GIVEN** 一位會員在同一個瀏覽器的兩個分頁都建立了即時連線
- **WHEN** 他在其中一個分頁登出
- **THEN** 兩個分頁原本的即時連線都被關閉

#### Scenario: 重設密碼
- **GIVEN** 一位會員已建立即時連線
- **WHEN** 他的密碼被重設
- **THEN** 他所有的即時連線都被關閉

### Requirement: ID-07d 其他原因失效的 session 在 60 秒內關閉即時連線
系統 SHALL 在 session 因到期、輪換或其他原因失效後 60 秒內，關閉以它建立的即時連線。

#### Scenario: session 到期
- **GIVEN** 一個即時連線所屬的 session 已到期
- **WHEN** 時間再經過 60 秒
- **THEN** 這個連線已被關閉

#### Scenario: 輪換
- **GIVEN** 一位訪客在兩個分頁都建立了即時連線
- **WHEN** 他在其中一個分頁登入，時間再經過 60 秒
- **THEN** 另一個分頁以舊 session 建立的連線已被關閉

### Requirement: ID-08 會改變狀態的請求檢查 Origin
系統 SHALL 拒絕 Origin 不在允許清單內或沒有 Origin 的會改變狀態的 HTTP 請求，外接遊戲伺服器以簽章送入的報告除外。

#### Scenario: 跨站請求
- **GIVEN** 一位已登入的使用者
- **WHEN** 一個 Origin 為其他網站的 POST 請求帶著他的 cookie 送到平台
- **THEN** 系統回傳 403，沒有任何狀態改變

### Requirement: ID-08a 即時連線檢查 Origin 與 session
系統 SHALL 只在 Origin 在允許清單內且帶有有效 session 時接受即時連線。

#### Scenario: 不合格的連線
- **GIVEN** 平台
- **WHEN** 分別以其他網站的 Origin、以及沒有 session 的請求建立即時連線
- **THEN** 兩者都被拒絕

### Requirement: ID-08b OAuth 只能由平台頁面發起
系統 SHALL 把發起 OAuth 視為會改變狀態的請求，只接受來自允許 Origin 的發起。

#### Scenario: 跨站發起
- **GIVEN** 已設定 Google 登入
- **WHEN** 以其他網站的 Origin 發起 OAuth，或以不會改變狀態的方法存取發起網址
- **THEN** 系統拒絕，回應中沒有 provider 的授權網址，也沒有設定 OAuth 交易的 cookie

#### Scenario: 平台頁面發起
- **GIVEN** 已設定 Google 登入
- **WHEN** 以允許的 Origin 發起 OAuth
- **THEN** 回應帶有 provider 的授權網址，並設定 OAuth 交易的 cookie

### Requirement: ID-09 認證端點以用戶端位址限流
系統 SHALL 以用戶端位址限制註冊、登入、重寄驗證信、重設密碼與建立訪客的請求頻率，超過時回傳 429。

#### Scenario: 超過額度
- **GIVEN** 同一個位址在一分鐘內已用不同的 Email 送出額度內所有的登入請求
- **WHEN** 它再送一次登入
- **THEN** 系統回傳 429

### Requirement: ID-09a 連續登入失敗逐步延遲
系統 SHALL 在同一位址對同一 Email 連續登入失敗時逐步增加回應延遲，直到成功登入為止。

#### Scenario: 連續失敗
- **GIVEN** 同一位址對 `a@example.com` 已連續失敗 3 次
- **WHEN** 它再送一次登入
- **THEN** 回應延遲比第一次失敗時長

#### Scenario: 成功後重置
- **GIVEN** 同一位址對 `a@example.com` 已連續失敗 3 次，接著登入成功一次
- **WHEN** 它再以錯誤密碼登入一次
- **THEN** 這次回應沒有額外延遲

### Requirement: ID-09b 反向代理後的用戶端位址
系統 SHALL 在設定信任反向代理時，以 X-Forwarded-For 由右往左數第 N 個位址作為用戶端位址，N 是設定的代理層數（預設 1），位址數不足時改用連線的來源位址。

#### Scenario: 用戶端自帶 X-Forwarded-For
- **GIVEN** 信任一層反向代理，用戶端自帶 `X-Forwarded-For: 1.1.1.1`，代理附加了實際來源 `2.2.2.2`
- **WHEN** 這個用戶端每次換一個自帶的位址，連續送出請求直到超過額度
- **THEN** 限流以 `2.2.2.2` 計算，更換自帶的位址不會讓額度重置

#### Scenario: 位址數不足
- **GIVEN** 信任兩層反向代理，但請求的 X-Forwarded-For 只有一個位址
- **WHEN** 它送出請求
- **THEN** 限流以連線的來源位址計算

### Requirement: ID-09c OAuth callback 限流
系統 SHALL 以用戶端位址限制 OAuth callback 的請求頻率，超過時不向 provider 發出請求。

#### Scenario: 超過額度
- **GIVEN** 已設定 Google 登入，同一個位址已用完 callback 的額度
- **WHEN** 它再呼叫一次 callback
- **THEN** 系統沒有向 provider 換取授權碼，導回登入頁並顯示請求過於頻繁

### Requirement: ID-09d 每個申請者對每個信箱的帳號信件上限
系統 MUST NOT 因同一個用戶端位址的請求，對同一個信箱的同一種帳號信件（驗證，含註冊驗證；或重設）在 60 秒內寄出超過 1 封、一小時內超過 3 封或 24 小時內超過 5 封，超過時不寄出，且回應的狀態碼與格式與寄出時相同。

#### Scenario: 同一位址重複要求寄信
- **GIVEN** 已註冊的 `a@example.com`
- **WHEN** 同一個位址在一小時內每隔 2 分鐘對它送出重設請求，共 10 次
- **THEN** `a@example.com` 在這一小時內只收到 3 封重設信，每次回應的狀態碼與格式都相同

#### Scenario: 同一位址的每日上限
- **GIVEN** 已註冊的 `a@example.com`
- **WHEN** 同一個位址在 24 小時內每隔 2 小時對它送出重設請求，共 10 次
- **THEN** `a@example.com` 在這 24 小時內只收到 5 封重設信

#### Scenario: 冷卻時間
- **GIVEN** 同一個位址剛讓 `a@example.com` 收到一封重設信
- **WHEN** 10 秒後它再送出一次重設請求
- **THEN** 沒有寄出新的重設信

#### Scenario: 不同位址分開計算
- **GIVEN** 位址甲這一小時已讓 `a@example.com` 收到 3 封驗證信
- **WHEN** 帳號主人從位址乙要求寄驗證信
- **THEN** `a@example.com` 收到驗證信

#### Scenario: 不同種類分開計算
- **GIVEN** 一位會員只有升級前留下、未驗證的 `a@example.com` 憑證，同一個位址這一小時寄給它的重設信已達上限
- **WHEN** 他從同一個位址要求重寄驗證信
- **THEN** `a@example.com` 收到驗證信

#### Scenario: 註冊驗證信與升級前的驗證信共用額度
- **GIVEN** 使用者甲只有升級前留下、未驗證的 `a@example.com` 憑證，他從位址 X 要求重寄並收到了驗證信
- **WHEN** 10 秒內另一位沒有申請中註冊的訪客從同一個位址 X 以 `a@example.com` 申請註冊
- **THEN** 沒有寄出驗證信，回應的狀態碼與格式與寄出時相同，回應中的申請中 Email 是空的

### Requirement: ID-09e 每個信箱的每日帳號信件上限
系統 MUST NOT 在 24 小時內對同一個信箱寄出超過 20 封同一種帳號信件，不論由誰申請，超過時不寄出，且回應的狀態碼與格式與寄出時相同。

#### Scenario: 從很多位址轟炸
- **GIVEN** 已註冊的 `a@example.com`
- **WHEN** 24 小時內從 30 個不同位址各送出一次重設請求
- **THEN** `a@example.com` 在這 24 小時內只收到 20 封重設信

### Requirement: ID-09f 帳號信件上限以正規化後的信箱計算
系統 SHALL 在計算 ID-09d 與 ID-09e 的上限時，把大小寫、`+` 標籤與 Gmail 的點號寫法不同的地址視為同一個信箱。

#### Scenario: 同一信箱的不同寫法
- **GIVEN** 同一個位址這一小時已讓 `victim@gmail.com` 收到 3 封驗證信
- **WHEN** 它再分別以 `Victim+1@gmail.com`、`v.ictim@gmail.com` 申請註冊
- **THEN** 這兩次都沒有寄出驗證信，回應的狀態碼與格式與寄出時相同

### Requirement: ID-09g 以 IPv6 /64 前綴計算用戶端位址的限流
系統 SHALL 在以用戶端位址為鍵的限流中，把同一個 IPv6 /64 前綴內的位址視為同一個用戶端，並把以 IPv6 表示的 IPv4 位址當成該 IPv4 位址。

#### Scenario: 同一個 /64 內換位址
- **GIVEN** 信任一層反向代理，用戶端位址 `2001:db8:1:2::1` 已用完 ID-09 的額度
- **WHEN** 同一個 /64 內的 `2001:db8:1:2::ffff` 送出同一種請求
- **THEN** 回傳 429；另一個 /64 的 `2001:db8:1:3::1` 則不受影響

#### Scenario: 以 IPv6 表示的 IPv4 位址
- **GIVEN** 信任一層反向代理，用戶端位址 `::ffff:1.2.3.4` 已用完 ID-09 的額度
- **WHEN** `1.2.3.4` 送出同一種請求，另一個以 IPv6 表示的 `::ffff:1.2.3.5` 也送出同一種請求
- **THEN** `1.2.3.4` 回傳 429，`::ffff:1.2.3.5` 不受影響

### Requirement: ID-10 沒有寄信設定時停用 Email 註冊與重設
系統 SHALL 在沒有可用的寄信設定時停用 Email 註冊、重寄驗證信與重設密碼，OAuth 與訪客照常可用。

#### Scenario: 沒有寄信設定
- **GIVEN** 沒有可用的寄信設定（沒有 SMTP，也沒有開啟把信件印到 log）
- **WHEN** 訪客嘗試以 Email 註冊或申請重設密碼
- **THEN** 系統回傳 `email-disabled`，公開設定中 Email 為停用，訪客身分照常可用

### Requirement: ID-12 管理員由設定的 Email 授予
系統 SHALL 在伺服器啟動、Email 驗證成功與重設密碼成功時，把擁有已驗證且列在管理員 Email 設定中的密碼憑證的使用者設為管理員。

#### Scenario: 驗證後成為管理員
- **GIVEN** 管理員 Email 設定為 `admin@example.com`，一位訪客以它申請註冊
- **WHEN** 他完成 Email 驗證
- **THEN** 他可以使用管理員功能；驗證之前不行

#### Scenario: 以重設完成驗證
- **GIVEN** 管理員 Email 設定為 `admin@example.com`，一位會員只有升級前留下、未驗證的這個 Email 憑證
- **WHEN** 他用寄到該信箱的連結重設密碼並重新登入
- **THEN** 他可以使用管理員功能

### Requirement: ID-12b 管理員由設定的 OAuth 帳號授予
系統 SHALL 在伺服器啟動與 OAuth 登入或綁定成功時，把擁有列在管理員 OAuth 設定中的 OAuth 憑證（provider 與穩定 id）的使用者設為管理員。

#### Scenario: 只開 OAuth 的部署
- **GIVEN** 沒有寄信設定，管理員 OAuth 設定為 `google:g-1`
- **WHEN** 一位訪客以 Google 帳號 `g-1` 登入
- **THEN** 他可以使用管理員功能；以其他 Google 帳號登入的人不行

#### Scenario: 格式錯誤的設定
- **GIVEN** 管理員 OAuth 設定為 `facebook:x` 或缺少穩定 id
- **WHEN** 伺服器啟動
- **THEN** 啟動失敗並指出設定錯誤

### Requirement: ID-12a 管理員設定是唯一來源
系統 SHALL 在伺服器啟動時，把既不符合 ID-12、也不符合 ID-12b 的管理員降回一般使用者，兩個設定都為空時也一樣。

#### Scenario: 從設定移除
- **GIVEN** `admin@example.com` 原本在管理員 Email 設定中，其使用者是管理員
- **WHEN** 設定改為不含它並重新啟動伺服器
- **THEN** 該使用者不再能使用管理員功能

#### Scenario: 手動授予的管理員
- **GIVEN** 一位使用者的角色被直接在資料庫改成管理員，但他的 Email 與 OAuth 帳號都不在設定中
- **WHEN** 伺服器重新啟動
- **THEN** 他變回一般使用者

#### Scenario: OAuth 管理員保留
- **GIVEN** 管理員 Email 設定為空，管理員 OAuth 設定為 `google:g-1`，綁定 `g-1` 的使用者是管理員
- **WHEN** 伺服器重新啟動
- **THEN** 他仍是管理員

#### Scenario: 設定都為空
- **GIVEN** 有一位管理員，兩個管理員設定都改為空
- **WHEN** 伺服器重新啟動
- **THEN** 系統中沒有任何管理員


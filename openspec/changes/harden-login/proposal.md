# Proposal

## Why

登入機制的安全審查（2026-12-01，只讀原始碼，四個視角審查後再由獨立 agent 反駁驗證）確認了五個問題：

1. **高**：同一個訪客同時送出兩個註冊，可在一個帳號上掛兩個 Email 密碼憑證；重設密碼時又會把帳號上所有密碼憑證一起標成已驗證。攻擊者用自己信箱的重設連結，就能把 `ADMIN_EMAILS` 裡尚未註冊的 Email 標成已驗證，取得管理員。
2. **中**：任何人都能用別人的 Email 註冊（不需驗證），佔住該 Email。持有人點了驗證信會替攻擊者的帳號背書；改走忘記密碼接手帳號後，攻擊者預先綁上的 OAuth 仍可登入。
3. **中**：登出、登出其他裝置、重設密碼都只刪 session 資料，已經建立的即時連線仍能以原身分進房、對局、聊天。
4. **低～中**：OAuth callback 沒有限流，偽造的 callback 也會在換取 provider 身分之前建立訪客。
5. **低**：寄信端點只以 IP 限流，可對任意信箱持續寄信；重設請求只在帳號存在時才等寄信，回應時間可用來列舉 Email。

另外兩項需要部署端事實才能確認，但修法便宜：OAuth 發起是 GET（可跨站發起）；`TRUST_PROXY` 開啟時取 `X-Forwarded-For` 最左邊的值（用戶端可偽造，繞過所有以 IP 為鍵的限流）。

使用者已決定（2026-12-01）：全部放進一個變更；`ADMIN_EMAILS` 與新增的 `ADMIN_OAUTH` 是管理員的唯一來源，啟動時降級不符合者；信件上限以「信箱＋申請者」分開計算。註冊原本決定「取代他人未驗證的同 Email」，複審發現可被兩個帳號輪流爭奪、讓持有人永遠驗證不了，使用者改選「驗證後才建立憑證」。

## What Changes

- **一個帳號最多一個密碼憑證**（ID-04b）：資料庫層保證，並發註冊也一樣；migration 先清理既有的重複資料（design Decision 2）。
- **重設密碼**：
  - 只動連結對應的 Email（ID-04h）。
  - 未驗證的 Email 所屬帳號還有其他憑證時，不寄重設信（ID-04o），讓信箱持有人不會接手一個別人還能登入的帳號。
  - 重設當下進行中的舊密碼登入不留下 session（ID-04j）；寄信之後才綁上的憑證讓連結失效（ID-04t）。
  - 重設後登出所有裝置（ID-04i，既有行為）。
- **驗證後才建立憑證**（ID-04、ID-04q、ID-04r）：
  - 申請註冊只寄出驗證連結；在申請的帳號上開啟連結才建立密碼憑證並升級為會員。未驗證的 Email 不再能佔位或登入。
  - 寄出新的驗證信（新的申請或重寄）時，先前的連結失效；因上限沒有寄出時，先前的連結仍有效（ID-04r）。
- **升級前留下的未驗證憑證**（ID-04c～04e）：
  - 真正的信箱持有人完成註冊驗證時取代它，作廢它的信件連結。
  - 原持有人因此沒有憑證時降回訪客。
- **驗證連結只對所屬的使用者生效**（ID-04f）：受害者點了別人替他的信箱申請的連結，不會在別人的帳號上完成驗證。登入頁支援只限站內路徑的導回（ID-04p），前端驗證頁配合。
- **session 失效時關閉它的即時連線**：登出、登出其他裝置、重設密碼時立即關閉（ID-07c）；到期、輪換等其他原因在 60 秒內關閉（ID-07d）。
- **OAuth**：
  - 發起改成 POST 並受 Origin 檢查（ID-08b）。
  - callback 限流（ID-09c）。
  - 換得 provider 身分前不建立使用者（ID-03b）。
- **寄信**：
  - 同一位址對同一信箱、同一種信件每 60 秒至多 1 封、每小時至多 3 封、每 24 小時至多 5 封（ID-09d）。
  - 同一信箱、同一種信件每 24 小時至多 20 封，不論誰申請（ID-09e）。
  - 信箱以正規化後的地址計算（ID-09f）；驗證信與重設信分開計算。
  - 重設請求不等帳號查詢與寄信就回應（ID-04l）。
- **反向代理**：新增 `TRUSTED_PROXY_HOPS`（預設 1），從 `X-Forwarded-For` 右邊數第 N 個取用戶端位址（ID-09b）；以位址為鍵的限流把 IPv6 以 /64 前綴計算（ID-09g）。
- **管理員**：新增 `ADMIN_OAUTH`（`google:<id>`、`discord:<id>`），讓只開 OAuth 的部署也能指定管理員（ID-12b）；`ADMIN_EMAILS` 與 `ADMIN_OAUTH` 是唯一來源，啟動時降級不符合者，設定都為空也執行（ID-12、ID-12a）。README 寫明手動改資料庫授予的管理員會在重啟後失效。
- **遷移舊章節**（`CLAUDE.md` 開發流程第 6 點）：Fogport `platform/SPEC.md` §3 的 P-ID-01～10 全部遷移成 ID-01～10 系列（ID-11 已遷移），`DECISIONS.md` D-PLAT-20 遷移成 ID-12 系列，`platform/API.md` 身分一節標註已過時。遷移時補上缺少的測試。

## Capabilities

### New Capabilities

（無）

### Modified Capabilities

（無 MODIFIED：P-ID-01～10 原本不在主 spec，以 ADDED 帶新行為遷移。）

- `id`：ADDED ID-01～10 系列與 ID-12 系列，共 54 條。
  - 這次新增或改變的行為：03b、04、04b～04f、04h、04j、04l、04o～04r、04t、07（註冊改在申請與驗證完成時輪換）、07c、07d、08b、09b～09g、12、12a、12b。
  - 其餘是既有行為的遷移。

## Impact

- 資料庫：migration 0008（清理重複的密碼憑證、對每位使用者的密碼憑證加唯一索引、`users.auth_epoch`、`email_tokens.secret_hash` 與新的用途 `register`）。
- HTTP：
  - `/api/auth/oauth/:provider` 由 GET 改成 POST，回傳 `{ url }`。前端以 fetch 取得網址後前往；不用 HTML 表單，因為 CSP 的 `form-action` 會擋下轉往 provider 的轉址。
  - `/api/auth/register` 的請求格式不變，但不再建立憑證，回應的使用者多了 `pendingEmail`；申請時仍輪換 session。
  - `/api/auth/verify` 需要以連結所屬的帳號登入，新增錯誤碼 `verify-wrong-user`；完成註冊時輪換 session。
  - `/api/me` 的回應多 `pendingEmail`（`MeResponse` 在 `@platform/protocol`，不在 `contracts/`）。
  - 其餘端點的請求與回應格式不變。
- 即時連線：新增關閉代碼 4001（session 已失效）。
- 設定：新增環境變數 `TRUSTED_PROXY_HOPS`、`ADMIN_OAUTH`；`ADMIN_EMAILS` 與 `ADMIN_OAUTH` 是管理員的唯一來源。
- 契約：`contracts/` 的檔案（外接遊戲、結算報告）不受影響；`SDK_VERSION`、報告 `format`、外接協定版本都不變。
- 不在範圍內：OAuth 以登入模式遇到未知憑證時綁到目前會員的語意（改成 POST 後已無法跨站觸發）、停權踢線改用強制中斷、`X-Forwarded-Host` 轉址的快取標頭、HSTS、解除綁定的介面。

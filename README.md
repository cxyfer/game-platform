# game-platform

多款網路遊戲共用的平台，正式名稱 **DDDDD**（`PLATFORM_NAME` 可改）。從 Fogport 裡的 DDDDD 平台抽出（[ADR-0001](docs/adr/0001-extract-platform-from-fogport.md)）；規劃見 [docs/ROADMAP.md](docs/ROADMAP.md)。

伺服器權威的瀏覽器遊戲平台，提供訪客／會員登入、房間與快速配對、人機對戰、觀戰、聊天、賽後重播、積分與排行榜、成就。遊戲以「遊戲套件」的形式在平台啟動時載入，平台本身不認識任何遊戲。

## 快速開始（開發）

需要 Node.js 22 以上（開發用 24）與 pnpm 10。

```bash
pnpm install
pnpm dev          # 伺服器 http://localhost:3000 ＋ Vite http://localhost:5173（開這個）
```

開發環境不需要任何設定：資料庫是 `./apps/server/data/platform.db`（SQLite），seed 金鑰自動產生在 `data/.seed-key`，信件（驗證、重設密碼）印在伺服器 log。要調整設定就把 `.env.example` 複製成 `.env`。

| 指令 | 用途 |
|---|---|
| `pnpm test` | 全部單元／整合測試（SDK、平台核心、伺服器、i18n 對等、驗證遊戲、追溯檢查腳本）。設定 `PG_TEST_URL`（例如 `postgres://postgres:pw@127.0.0.1:5432/postgres`）才會多跑 Postgres 選用測試（`apps/server/test/identity.pg.test.ts`，驗證帳號並發情境的列鎖），沒設定時略過 |
| `pnpm typecheck` | TypeScript strict 檢查 |
| `pnpm build` | 建置前端外殼（`apps/web/dist`）、伺服器（`apps/server/dist`）與遊戲套件（收集到 `dist/games`） |
| `pnpm build:games` | 只建置遊戲套件（`games/*/bundle`），收集到 `dist/games` |
| `pnpm start` | 執行建置後的伺服器（同時提供前端，從 `dist/games` 載入遊戲） |
| `pnpm e2e` | 瀏覽器端到端測試（Playwright；需要先 `pnpm build`，第一次要 `pnpm exec playwright install chromium`）。測試用一個假的 SMTP 收信器接信（SMTP 埠 `E2E_SMTP_PORT`，預設 3212；取信用的 HTTP 埠 `E2E_MAIL_HTTP_PORT`，預設 3213），另外還用到 `E2E_PORT`（3210）、`E2E_EXT_PORT`（3211），埠被占用時用這些變數調整 |
| `pnpm trace` | 需求追溯檢查：spec 的每個需求編號至少有一個測試引用，測試引用的編號必須存在（見下） |

## 驗證遊戲

`games/sample/` 是平台自己的**驗證遊戲**，一款小型手牌遊戲（出牌、用同點數的牌擋下、牌堆抽完結算）。它有兩個作用：

1. 取代平台測試與開發環境裡的特定遊戲：隱藏手牌、回應窗口、兩個規則組與不同人數範圍、隊伍與勝負、三級電腦、開局座位快照，涵蓋平台測試用到的所有 SDK 功能。
2. 證明「照 SDK 做的遊戲就能接上平台」：它走和正式遊戲相同的建置與載入路徑（`build:games`、`GAMES_DIR`），並通過 SDK 的不變式 fuzz（SDK-INV-01～08）。

它不是要上線的遊戲。平台不依賴它；正式站要上哪些遊戲，由部署時掛載的遊戲套件決定。

## 部署

平台和遊戲分開發佈（Fogport ADR-0005）：平台的 image 不含任何遊戲，啟動時從 `GAMES_DIR`（image 內是 `/app/games`）載入遊戲套件。前端與 API 同源。

Dockerfile 有兩個 target：

| target | 內容 | 用途 |
|---|---|---|
| `bundled`（預設） | 平台＋這個 repo 內的遊戲（目前只有驗證遊戲） | 一個 image 就能跑，也是 compose 預設用的 |
| `platform` | 只有平台 | 正式站：遊戲另外部署，掛載遊戲目錄或疊一層衍生 image |

```bash
cp .env.example .env
# 至少設定：
#   PUBLIC_ORIGIN=https://ddddd.app
#   PLATFORM_NAME=DDDDD                                  ← 測試站可以用別的名字，例如 DDDDD Dev
#   SEED_ENCRYPTION_KEY=<openssl rand -hex 32 的輸出>   ← 務必保存：遺失後舊對局無法重播
#   POSTGRES_PASSWORD=<…>                               ← 只有 Postgres 版需要

docker compose up -d --build                                   # SQLite（資料在 platform-data volume）
docker compose -f docker-compose.postgres.yml up -d --build    # Postgres
```

`.env` 裡的 `NODE_ENV`、`DATABASE_URL`、`DATA_DIR`、`WEB_DIST`、`GAMES_DIR` 會被 compose 檔覆寫，不必修改。

### 平台與遊戲分開部署

遊戲套件是一個目錄（`manifest.json`＋`server/`＋`client/`）。更新遊戲不必重建平台：

```bash
docker build --target platform -t game-platform .

# 做法一：掛載遊戲目錄。更新遊戲＝換掉目錄內容後重啟 container
pnpm build:games                       # 輸出到 dist/games/<id>/
docker run -d -p 3000:3000 -v platform-data:/data -v "$PWD/dist/games:/app/games:ro" \
  -e PUBLIC_ORIGIN=https://ddddd.app -e PLATFORM_NAME=DDDDD -e SEED_ENCRYPTION_KEY=<64 位 hex> game-platform
# 不要直接用 --env-file .env：.env.example 裡的 NODE_ENV、DATA_DIR 是開發用值，會蓋掉 image 的設定

# 做法二：在平台 image 上疊一層只放遊戲套件的 image
#   FROM game-platform
#   COPY dist/games/ /app/games/
```

- 平台啟動時檢查每個套件：`format` 必須等於平台支援的版本（目前是 5；1 → 2 把座位快照的 `gender` 改成遊戲宣告的 `attributes`，2 → 3 要求對局結果的統計鍵由遊戲在 `statKeys` 宣告，3 → 4 讓遊戲能用 `achievements` 宣告成就，4 → 5 讓遊戲能用 `resume` 宣告續玩層級，舊套件都要重新建置），目錄名稱必須等於遊戲 id，規則版本、規則組 id 與家族、統計鍵名稱必須是 1 到 64 個字元（統計鍵不可重複；隊伍代號與類別統計值同樣上限 64，測試工具會檢查）。不合格的套件會被跳過並記在 log（`game package skipped`），其他遊戲照常上架。
- 遊戲套件和平台跑在同一個行程、權限相同，只能放自己建置或信任的套件。
- 拿掉遊戲的舊規則版本後，用那個版本開局、還沒結束的對局會在重啟時暫停。
- 暫存續玩（`openspec/specs/match`）：遊戲在 `GameModule.resume` 宣告 `'suspend'` 後，休閒局可以暫存——所有沒離開房間的真人在線並同意（60 秒內），或所有真人離線超過 10 分鐘時自動暫存。暫存的對局不算進行中、不產生報告、不提供重播與 seed，原房間關閉；座位上的真人從個人頁（`GET /api/me/suspended`）對它發起續玩（`POST /api/matches/:id/resume`），進入唯一的續玩房，所有人回來並準備後才開始，時間銀行照暫存時的剩餘量還原。暫存時已離開房間的座位續玩後仍由電腦代打。積分局不能暫存。超過 `SUSPEND_TTL_DAYS`（預設 30）沒有續玩就結算作廢報告（檢查掛在每 6 小時一次的清理計時器上，實際作廢時間可能晚於到期最多 6 小時）。

### 其他

- 放在反向代理（TLS）後面時設 `TRUST_PROXY=true`，並把 WebSocket（`/ws`）一起轉發。`PUBLIC_ORIGIN` 必須是使用者看到的網址：Origin 檢查、cookie 的 Secure 屬性、OAuth callback、信件連結都以它為準。
- 用戶端位址（限流用）：`TRUST_PROXY=true` 時，取 `X-Forwarded-For` 由右往左第 `TRUSTED_PROXY_HOPS` 個位址（1 到 10，預設 1，只在 `TRUST_PROXY=true` 時有效；位址數不足時用連線來源）。要求：
  - 代理必須附加或覆寫 `X-Forwarded-For`，不能原樣轉送用戶端自帶的值。
  - 應用程式的埠不要對外開放，只讓代理連得到。
  - 前面有 CDN 或多層代理時，把 `TRUSTED_PROXY_HOPS` 設成代理（含 CDN）的層數。設太小會讓許多使用者共用同一個限流額度，設太大會取到用戶端自帶的偽造值。
  - **升級注意：** 舊版取最左邊的值，現在改取由右數來第 N 個；有多層代理的部署升級時務必設定。
  - IPv6 以 /64 前綴計算限流，同一個 /64 共用額度；`::ffff:1.2.3.4` 與 `1.2.3.4` 視為同一位址。
  - 代理附加的值可以帶連接埠（`1.2.3.4:41234`、`[2001:db8::1]:443`，例如 Azure Application Gateway），系統會先去掉連接埠。
- OAuth callback：`<PUBLIC_ORIGIN>/api/auth/oauth/google/callback`、`<PUBLIC_ORIGIN>/api/auth/oauth/discord/callback`。沒設定的提供者不會顯示。OAuth 只能由平台頁面以 POST 發起（`POST /api/auth/oauth/:provider`，回傳授權網址並設定交易 cookie）；直接開舊的 GET 網址或跨站 POST 會被拒絕。
- production 沒有 SMTP 時停用 Email 註冊與重設密碼（仍可用 OAuth）。
- Email 註冊在驗證後才完成：申請註冊只會寄出驗證信，不建立憑證；要在申請註冊的那個瀏覽器開啟驗證連結才會完成（其他瀏覽器或身分開啟會看到說明，連結不會被消耗）。沒收到信可以在冷卻後重寄，新的連結會讓舊的失效。
- 管理員：`ADMIN_EMAILS` 與 `ADMIN_OAUTH` 是管理員的**唯一來源**，成為管理員後可使用 `/admin`。
  - `ADMIN_EMAILS`：逗號分隔的 Email，該 Email 的密碼憑證驗證後（或重設密碼後、伺服器啟動時）自動成為管理員。需要寄信設定（SMTP）才能驗證；沒有寄信設定又設了 `ADMIN_EMAILS` 時，啟動 log 會有 warn。
  - `ADMIN_OAUTH`：逗號分隔，每項是 `google:<穩定 id>` 或 `discord:<穩定 id>`（provider 小寫；格式錯誤時伺服器無法啟動），沒有 SMTP、只開 OAuth 的部署用這個。穩定 id 的取得方式：先用該 provider 登入一次，再到資料庫查自己的 `credentials.subject`（`SELECT type, subject FROM credentials WHERE user_id = '<你的使用者 id>'`）。
  - 直接改資料庫手動授予的管理員，會在下一次重啟時被降級；要保留就把他的 Email 或 OAuth 帳號加進上面的設定。兩個設定都為空時，重啟後沒有任何管理員。
- 健康檢查 `GET /healthz`；log 是一行一個 JSON。`SIGTERM` 會停止接收新指令、寫入快照後結束（compose 預留 30 秒）。重啟後進行中的對局會從快照＋指令日誌恢復。

### 備份

seed 金鑰（`SEED_ENCRYPTION_KEY`）要和資料庫一起備份。

```bash
# SQLite 線上備份（不需停機；WAL 模式下安全）
docker compose exec platform node -e "const D=require('/app/server/node_modules/better-sqlite3');new D('/data/platform.db').backup('/data/backup-'+Date.now()+'.db').then(()=>console.log('ok'))"
docker compose cp platform:/data/backup-<時間>.db ./

# Postgres
docker compose -f docker-compose.postgres.yml exec db pg_dump -U platform -Fc platform > platform-$(date +%F).dump
```

## 專案結構

```text
apps/
  server/            Hono HTTP＋WebSocket、OAuth、寄信、電腦 worker pool、遊戲載入器、esbuild 打包
  web/               React 前端外殼：大廳、房間、對局外殼、重播、排行榜、個人頁、管理
packages/
  game-sdk/          平台與遊戲之間的合約（GameModule、Viewer、亂數、遊戲套件格式、不變式檢查工具）
  game-build/        把一款遊戲建置成遊戲套件（buildGamePackage）
  protocol/          HTTP／WebSocket 訊息的 zod schema 與型別
  platform-core/     對局 actor、房間與配對、身分、積分、紀錄、資料庫 migration
  ui-kit/            設計 token、共用元件、GameClientModule 介面
games/sample/        驗證遊戲
  rules/             純函式規則（GameModule 實作）
  bots/              三個等級的電腦策略
  client/            牌桌 UI 與規則說明
  bundle/            遊戲套件的入口與建置腳本（輸出 dist/sample/）
scripts/
  traceability/      需求追溯檢查（pnpm trace）
  contracts/         由 zod 產生契約檔（pnpm contracts、pnpm contracts:check）
  docker-smoke.sh    Docker image 的冒煙測試（CI 的 docker job 用）
contracts/           機器可讀的契約，由 zod 產生，不手改：結算報告 match-report.schema.json，外接遊戲的描述資料 external-game-descriptor.schema.json 與協定 external-game.openapi.json
openspec/            spec（需求的唯一來源）與進行中的變更
docs/                ADR、ROADMAP、從 Fogport 帶來的舊文件（只當素材）
```

遊戲只透過 `GameModule`（伺服器與重播）與 `GameClientModule`（畫面）兩個介面接觸平台。平台的建置產物不含任何遊戲：遊戲各自建置成遊戲套件，平台啟動時載入。開發時（`pnpm dev`）平台直接引用 workspace 內的遊戲原始碼，不必先建置。新增遊戲照同樣結構放在 `games/<id>/`，加一個 `bundle/` 即可。

## 開發流程

採 spec-driven development，用 OpenSpec 管理需求：行為變更先改 spec，審過再實作，測試標題帶需求編號。完整規則見 [CLAUDE.md](CLAUDE.md)。

- `pnpm trace`：spec 裡每個需求編號至少有一個測試引用，測試標題裡方括號內的編號（例如 `[MATCH-10]`）必須存在於有效 spec。比較基準預設 `origin/main`，可用 `--base <ref>` 指定。
- `pnpm contracts`：由 zod schema 重新產生 `contracts/`；`pnpm contracts:check` 檢查已提交的檔案與重新產生的結果相同。結算報告（`MatchReport`，格式版本 `format` 與遊戲套件的 `SDK_VERSION` 各自獨立）是戰績、積分與成就的唯一來源，外接遊戲伺服器依這份契約送報告。
- 成就：平台成就（總局數、勝場、真人對戰勝場、玩過的遊戲數、活躍天數）與遊戲在 `GameModule.achievements` 宣告的成就，都只在對局結算時從報告算出（`openspec/specs/ach`）。平台啟動時若成就定義與上次不同（或從未記錄），會先從歷史報告重算再接受結算；重算與既有解鎖取聯集，不撤銷已解鎖的成就。
- 外接遊戲伺服器（ADR-0002 方式二，`openspec/specs/ext`）：不是 TypeScript 或不想交給平台執行規則的遊戲，自己跑遊戲伺服器。`EXTERNAL_GAMES_FILE` 指到描述資料檔（JSON 陣列，格式見 `contracts/external-game-descriptor.schema.json`），每款遊戲的共用密鑰放在它的 `secretEnv` 指定的環境變數（至少 32 字元）；不合格的遊戲整款跳過並記錄錯誤。平台湊齊玩家後以簽章請求通知 `startUrl` 開局，玩家頁面（`playUrl`）嵌入平台的對局頁，入場憑證經 postMessage 交給它；對局結束後遊戲伺服器對 `POST /api/external/reports` 送簽章報告（協定見 `contracts/external-game.openapi.json`）。外接遊戲不能開積分局，也沒有電腦、快速配對、觀戰與重播；超過 `EXTERNAL_MATCH_TTL_HOURS`（預設 24）沒有報告的對局由平台作廢（檢查掛在每 6 小時一次的清理計時器上，實際作廢時間可能晚於到期最多 6 小時；期間玩家不能開始其他對局）。`EXTERNAL_START_TIMEOUT_MS`（預設 5000）是開局通知的逾時。
- 積分重算：管理員 `POST /api/admin/ratings/recompute`（body `{ "apply": true }` 才寫入，預設只比對）依結算序號從歷史報告與換季紀錄重播；資料庫有沒有對應報告的舊積分紀錄時拒絕套用（409 `legacy-history`）。
- CI（[.github/workflows/ci.yml](.github/workflows/ci.yml)）：`check`（型別檢查、測試、建置、`openspec validate --all --strict`、契約檔檢查、追溯檢查）、`e2e`、`docker`（兩個 target 的冒煙測試）三個 job，可以單獨重跑。
- 發布（[RELEASING.md](RELEASING.md)）：推送 `vX.Y.Z` tag 由 [.github/workflows/release.yml](.github/workflows/release.yml) 建置並驗證 `ghcr.io/cxyfer/game-platform` 與 `ghcr.io/cxyfer/game-platform-bundled`（`linux/amd64`、`linux/arm64`）；SDK 套件則走 [.github/workflows/publish-sdk.yml](.github/workflows/publish-sdk.yml)（`sdk-v*`）。

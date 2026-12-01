# 平台 API

> 型別的唯一來源是 `packages/protocol/src/index.ts`（zod schema＋TypeScript 型別）。本文件是給人看的索引；兩者不一致時以程式為準。

## 1. 共通規則

- 所有 API 同源：前端與 API 由同一個伺服器提供（開發時 Vite 代理 `/api`、`/ws` 到 3000）。
- 前端路由：`/` 平台首頁、`/<gameId>` 遊戲大廳、`/<gameId>/rules` 遊戲規則，其餘是平台層級的頁面（D-PLAT-37）。平台佔用的頂層路徑見 `@platform/protocol/routes`。
- 遊戲子網域 `<gameId>.<PUBLIC_ORIGIN 主機>` 的 GET／HEAD 一律 301 轉回 `PUBLIC_ORIGIN`：首頁轉 `/<gameId>`，其他路徑原樣（D-OPS-03）。
- 身分用 HttpOnly session cookie：`fp_sid`；`PUBLIC_ORIGIN` 是 https 時改名為 `__Host-fp_sid`（D-PLAT-22）。
- 會改狀態的請求（POST／PATCH／DELETE）和 WebSocket upgrade 都檢查 `Origin`，只接受 `PUBLIC_ORIGIN` 與 `ALLOWED_ORIGINS`。
- 請求 body 一律是 JSON，用 strict schema 驗證：多出的欄位也會被拒絕。
- 錯誤格式固定為 `{ "error": "<code>", "messageKey": "platform.err.<code>" }`。前端用 `messageKey` 查 i18n 字串，`apps/web/src/i18n/i18n.test.ts` 會檢查每個錯誤碼都有翻譯。
- 限流：訪客建立、登入／註冊／寄信類端點都依 IP 限流（`TRUST_PROXY=true` 時採用 `X-Forwarded-For`）；超過限制回 429 `rate-limited`。

## 2. HTTP

### 系統

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/healthz` | `{ ok, matches }`；資料庫連不上時回 503 |
| GET | `/api/config` | `PublicConfig`：平台名稱（`platform.name`，D-PLAT-36）、啟用的 OAuth、是否能寄信、遊戲與規則組清單、目前賽季 |
| GET | `/games/<id>/<檔名>` | 遊戲套件的前端檔案（只提供套件的 `client/`；manifest 與伺服器入口不對外）。檔名帶 hash，`immutable` 長快取，有 `.br`／`.gz` 時依 `Accept-Encoding` 送出；找不到回 404（ADR-0005） |
| GET | `/`、其他前端路由 | `index.html`，`no-cache`。伺服器把 `<title>` 換成平台名稱，並在 `</head>` 前注入 `<script type="application/json" id="platform-games">`（遊戲清單：`id`、`version`、`script`、`styles`）、遊戲入口的 `modulepreload` 與樣式連結（D-PLAT-32） |

### 身分（SPEC §3）

> 已遷移至 openspec/specs/id/spec.md（變更 harden-login），本節的表格已過時，不再維護。與實作不同之處：`POST /api/auth/register` 只寄出驗證信，不建立憑證，驗證連結開啟後才完成註冊（回應與 `/api/me` 帶 `pendingEmail`）；`POST /api/auth/verify` 只對所屬使用者生效，其他身分開啟回 `verify-wrong-user`；OAuth 發起改成 `POST /api/auth/oauth/:provider`（回傳授權網址並設定交易 cookie），不再是 GET；session 失效時即時連線以 WebSocket 關閉碼 4001 關閉。以 `openspec/specs/id/spec.md` 與程式為準。

| 方法 | 路徑 | Body | 說明 |
|---|---|---|---|
| POST | `/api/session` | `{}` | 有 session 就回目前使用者；沒有就建立訪客並設 cookie（D-PLAT-21） |
| GET | `/api/me` | | `MeResponse`；`user.gender` 是本人的性別設定（`'male' \| 'female' \| null`），只有本人看得到，`UserPublic`（房間座位、`welcome`）、`/api/users/:id`、排行榜都不含性別（P-ID-11） **【性別相關部分已由變更 generalize-player-attributes 改成 `attributes`，見 `openspec/specs/id/spec.md`、`rec/spec.md`】** |
| PATCH | `/api/me` | `{ name?, gender? }`（至少一個） | 改暱稱（2–16 字、保留字與屏蔽字檢查，D-PLAT-17）與（或）性別：`gender` 為 `'male'`、`'female'`，`null` 表示清除，其他值回 400 `bad-request`；沒給的欄位維持原值，暱稱不合法時整個請求失敗、性別也不變。訪客也能用（P-ID-11） **【性別相關部分已由變更 generalize-player-attributes 改成 `attributes`，見 `openspec/specs/id/spec.md`、`rec/spec.md`】** |
| POST | `/api/auth/register` | `{ email, password }` | 把 Email＋密碼綁定到**目前的訪客帳號**，戰績保留；寄驗證信；輪換 session |
| POST | `/api/auth/login` | `{ email, password }` | 連續失敗會逐步增加延遲；輪換 session |
| POST | `/api/auth/logout` | `{}` | 刪除目前 session |
| POST | `/api/auth/logout-others` | `{}` | 刪除同一帳號的其他 session，回 `{ count }` |
| POST | `/api/auth/verify` | `{ token }` | Email 驗證（連結 `/verify?token=…`） |
| POST | `/api/auth/resend` | `{}` | 重寄驗證信 |
| POST | `/api/auth/reset-request` | `{ email }` | 寄重設連結（`/reset?token=…`，15 分鐘）；不論 Email 是否存在都回 ok |
| POST | `/api/auth/reset` | `{ token, password }` | 設定新密碼並撤銷所有 session |
| GET | `/api/auth/oauth/:provider` | `?mode=bind` 可選 | `google`／`discord`；PKCE＋state cookie 後轉址到提供者 |
| GET | `/api/auth/oauth/:provider/callback` | | 完成登入或綁定；成功導回 `/` 或 `/profile?bound=<provider>`，失敗導回 `/login?error=<code>` |

### 房間、紀錄、排行（SPEC §4、§9、§10）

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/rooms?gameId=&rulesetId=&ranked=` | 公開房間列表（`RoomSummary[]`） |
| POST | `/api/rooms` | `{ settings: RoomSettings }` → `{ roomId, code }`；之後用 WebSocket `room.join` 進房 |
| GET | `/api/rooms/by-code/:code` | 6 碼邀請碼 → `{ roomId }` |
| GET | `/api/leaderboard?gameId=&family=&season=` | `{ gameId, families, family, seasons, season, rows: LeaderboardRow[] }`（`seasons` 每項為 `{ id, name, active }`）；只列已完成定級的玩家 |
| GET | `/api/users/:id` | `ProfileResponse`：總戰績、各陣營／人物、各排行榜分數、最近對局 **【已由變更 add-match-report 改成從結算報告算出：`byFaction`、`byCharacter` 換成依遊戲統計宣告產生的 `byStat`，`recent[].faction` 移除，見 `openspec/specs/rate/spec.md`（RATE-08）】** |
| GET | `/api/matches/:id/replay` | `ReplayResponse`：seed（base64）＋指令日誌＋`seatInit`（開局時的座位快照，`[{ gender }]`，重算時要原樣傳給 `GameModule.setup` 的第 5 個參數，P-REC-06）；**只有結束或中止的對局**才提供（P-REC-02）。`seats`（公開座位資訊）不含性別 **【性別相關部分已由變更 generalize-player-attributes 改成 `attributes`，見 `openspec/specs/id/spec.md`、`rec/spec.md`】** |
| POST | `/api/reports` | `{ targetUserId, matchId?, messageId?, reason }` |

### 管理（P-ADM，需要 admin）

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/admin/reports` | 最近 200 筆檢舉（含被檢舉訊息內容、是否已停權） |
| POST | `/api/admin/users/:id/ban` | `{ banned }`；停權會刪除該使用者所有 session 並斷開連線 |
| POST | `/api/admin/seasons/next` | `{ gameId }`：結束目前賽季、開新賽季，積分軟重置（D-PLAT-09） |
| GET | `/api/admin/stats` | 進行中對局數、公開房間數、連線數、電腦 worker 使用狀況 |

管理員由環境變數 `ADMIN_EMAILS` 與 `ADMIN_OAUTH` 指定（D-PLAT-20 已遷移至 `id` spec 的 ID-12 系列）。

## 3. WebSocket `/ws`

連線時帶 session cookie；Origin 或 session 不合法時 upgrade 直接被拒絕。伺服器每 15 秒 ping 一次，45 秒沒回應就斷線。每則訊息上限 64 KB；同一連線的訊息依序處理（D-PLAT-23）。

### 用戶端 → 伺服器（`ClientMsg`）

| type | 欄位 | 說明 |
|---|---|---|
| `hello` | `resume?: { matchId, lastVersion }` | 連線後第一則；帶 resume 時伺服器補送缺少的 `events`，或直接送最新 `view` |
| `ping` | `t` | 時鐘校正，回 `pong { t, serverTime }` |
| `room.join` | `roomId, as?: 'player' \| 'spectator'` | 進房；以玩家身分進入時會自動坐到空位（有的話） |
| `room.leave` | `roomId` | 對局中離開＝交給電腦代打到結束（D-PLAT-04） |
| `room.sit` / `room.stand` | `roomId, seat` / `roomId` | 換座位、起身成觀戰者 |
| `room.ready` | `roomId, ready` | 準備（房主不需要） |
| `room.settings` | `roomId, settings: Partial<RoomSettings>` | 房主改設定；改了會清掉所有人的準備狀態 |
| `room.kick` / `room.transfer` | `roomId, userId` | 房主踢人（10 分鐘內不能回來）／轉移房主 |
| `room.bot` | `roomId, seat, level \| null` | 房主在空位加入／移除電腦（積分房不允許） |
| `room.start` | `roomId` | 房主開局；不符合條件時 `room.state.blockedKey` 會說明原因 |
| `room.rematch` | `roomId` | 房主在對局結束後讓房間回到等待狀態（保留設定與座位、清除準備），再由房主開局 |
| `queue.join` / `queue.leave` | `gameId, rulesetId, ranked` / — | 快速配對（D-PLAT-11） |
| `match.watch` / `match.unwatch` | `matchId` | 觀戰訂閱；也用來在 `reject.resync` 後重新同步 |
| `cmd` | `commandId (uuid), matchId, expectedVersion, payload` | 遊戲指令；`payload` 由遊戲的 `commandSchema` 驗證 |
| `match.autopass` | `matchId, on` | 自動略過所有回應 |
| `chat` | `roomId, text?` 或 `phrase?` | 聊天（每則 ≤ 200 字、每 10 秒 ≤ 5 則）；`phrase` 是 `QUICK_PHRASES` 的 key |

### 伺服器 → 用戶端（`ServerMsg`）

| type | 說明 |
|---|---|
| `welcome` | 目前使用者、伺服器時間、進行中的對局（可直接回到對局） |
| `pong` | 回應 `ping`：`{ t, serverTime }` |
| `room.state` | 房間完整狀態（座位、準備、觀戰者、設定、`blockedKey`、上一局 id） |
| `room.closed` | 房間對你關閉，`reason`：`left`（自己離開）、`kicked`、`host-left`（房主離開而且沒有其他真人可接手）、`empty`、`idle` |
| `queue.state` | 配對狀態（`queued, gameId?, rulesetId?, ranked?, since?`） |
| `view` | 這個觀看者的完整視角：`matchId`、`roomId`、`gameId`、`rulesVersion`、`rulesetId`、`version`、`viewer`（`{ kind: 'seat', seat }` 或 `{ kind: 'spectator' }`）、`view`（已遮蔽）、`pending`（`PendingPublic[]`）、`deadlines`、`banks`、`queued`、`autopass`、`presence`、`seats`（`MatchSeatPublic[]`，只有座位、名稱、使用者 id、電腦等級，不含性別）、`status`。合法指令由用戶端自己用同一個規則版本的 `GameModule.legal(view, seat)` 算（D-PLAT-14、D-PLAT-35） |
| `events` | `fromVersion → toVersion` 之間、已依視角遮蔽的事件；永遠在對應的 `view` **之前**送出 |
| `ack` | 指令已 commit，`version` 是新版本 |
| `queued` | 回應窗口內的提交已收到，等窗口關閉才一起結算（D-PLAT-01） |
| `reject` | `code`、`messageKey`；`resync: true` 表示用戶端版本過期，應重新 `match.watch` |
| `presence` | 各座位連線／代打／離開狀態 |
| `match.end` | 結果與積分變化（`ratings`，休閒局為 null） |
| `chat` | 聊天訊息 |
| `error` | 非指令類錯誤（格式錯、限流、權限…） |

### 指令的生命週期

```text
client: cmd(commandId, expectedVersion=v)
server: 驗證版本 → 驗證 payload → GameModule.apply
        ├─ 回應窗口中：緩衝 → queued；窗口關閉時依座位順序一次 commit
        └─ 其他：寫入資料庫（指令＋必要時快照）→ ack(version=v+1)
        → events（每個訂閱者各自遮蔽）→ view
```

同一個 `commandId` 重送會得到同樣的結果（去重），斷線重連後可以安全重送。

# 平台規格（Platform SPEC）

- 狀態：v1（2026-11-22 使用者定稿；已實作）
- 更新：2026-11-22
- 相關文件：`docs/PRD.md`、`docs/sdk/GAME_MODULE.md`、ADR-0001～0003

## 1. 範圍

平台負責所有跟遊戲規則無關的事：身分、房間、配對、對局執行與計時、即時傳輸、電腦玩家的執行環境、積分、紀錄、聊天與安全。遊戲模組負責規則、各視角投影、電腦策略、遊戲畫面。

## 2. 元件

```
Browser ──HTTP/WS──▶ apps/server
                       ├─ http       路由、驗證、限流
                       ├─ realtime   WebSocket 連線、訂閱、推播
                       ├─ identity   使用者、session、OAuth、Email
                       ├─ lobby      房間、座位、快速配對
                       ├─ match      對局 actor：指令佇列、計時、代打
                       ├─ bots       worker pool，執行 BotPolicy
                       ├─ rating     結算、OpenSkill、排行榜
                       ├─ records    對局紀錄、重播
                       └─ store      Kysely（Postgres／SQLite）
GameRegistry ◀── GAMES_DIR/*：遊戲套件（ADR-0005、GAME_MODULE §9）
```

依賴方向：`match` 只依賴 GameModule 介面。平台的任何模組都不 import 特定遊戲的型別。

遊戲以遊戲套件的形式在啟動時載入，平台的建置產物不含任何遊戲程式碼（ADR-0005）。遊戲套件和平台在同一個行程裡執行，必須是受信任的程式碼。

## 3. 帳號與身分（P-ID）

> 已遷移至 openspec/specs/id/spec.md（變更 harden-login）：P-ID-01～10 → ID-01～10 系列（多子句拆成字母編號，例如 ID-04a～04t、ID-09a～09g），P-ID-11 已先由變更 generalize-player-attributes 遷移，本節不再維護。以實作現況為準：Email 註冊在驗證連結開啟後才建立憑證（ID-04）、OAuth 只能由 POST 發起（ID-08b）。

| ID | 需求 |
|---|---|
| P-ID-01 | 首次造訪時自動建立訪客使用者和 session；暱稱可修改（2–16 字元，過濾保留字與不當字詞） |
| P-ID-02 | session 存在伺服器端；cookie 設 `HttpOnly; Secure; SameSite=Lax`，只放隨機 token，資料庫只存雜湊值 |
| P-ID-03 | OAuth 支援 Google、Discord，採 authorization code + PKCE + state；只取 provider 的穩定 user id 和顯示名稱 |
| P-ID-04 | Email／密碼用 argon2id 雜湊；Email 驗證後才能玩積分局；重設密碼用一次性 token，15 分鐘到期 |
| P-ID-05 | 訪客綁定任一憑證就升級為會員，user id 不變，戰績和積分保留 |
| P-ID-06 | 一個使用者可以綁多個憑證；如果憑證已屬於其他使用者就拒絕，不自動合併 |
| P-ID-07 | 登入、登出、綁定時輪換 session；個人頁可以登出其他裝置 |
| P-ID-08 | 會改變狀態的 HTTP 請求要檢查 `Origin`；WebSocket upgrade 要檢查 `Origin` 和 session |
| P-ID-09 | 登入和註冊要限流；連續失敗時逐步增加延遲 |
| P-ID-10 | 沒設定 SMTP 時停用 Email 註冊和重設密碼；OAuth 和訪客照常可用 |
| P-ID-11 | 玩家性別（選填，`male`／`female`，預設未填）：訪客與會員都可以設定、隨時修改或清除。只用於「供部分遊戲的人物技能判定」：在開局時快照給遊戲模組（P-REC-06），遊戲自己決定怎麼用、怎麼公開；平台不得顯示在公開個人頁、排行榜、房間座位或對局的公開座位資訊，也不得影響配對。設定頁要說明用途與可見範圍（同桌玩家可見、含賽後重播）；開局當下的設定才算，進行中的對局不受之後的修改影響 **【已遷移至 `openspec/specs/id/spec.md`（變更 generalize-player-attributes），本條不再維護】** |

## 4. 房間與配對（P-ROOM）

> 已遷移至 `openspec/specs/room/spec.md`（變更 platform-multi-game-shell）：P-ROOM-01～10 → ROOM-01～10，本節不再維護。

狀態機：`waiting → playing → finished → waiting`（再來一局）。任何狀態都可能進入 `closed`（所有人離開或閒置逾時）。

| 房間設定 | 說明 |
|---|---|
| 遊戲、規則組 | 規則組決定人數範圍與可調選項 |
| 座位數 | 在規則組允許的範圍內 |
| 公開／私人 | 私人房只能用邀請碼加入 |
| 積分／休閒 | 積分局的限制見 P-ROOM-06 |
| 計時檔位 | 快速／標準／從容 |
| 回應窗口模式 | 標準（防洩漏）／極速（休閒限定，見 P-MATCH-16） |
| 電腦補位 | 開始時空位由電腦補上，可選等級 |
| 觀戰 | 允許／不允許 |

| ID | 需求 |
|---|---|
| P-ROOM-01 | 邀請碼 6 碼，排除容易混淆的字元（0/O、1/I/L），而且不可預測 |
| P-ROOM-02 | 開始條件：入座人數達到規則組下限，所有真人都已準備 |
| P-ROOM-03 | 開始前房主可以改設定；任何設定變更都會取消所有人的準備狀態 |
| P-ROOM-04 | 房主離開時，移交給最早入座的真人；沒有真人就關房 |
| P-ROOM-05 | 開始前房主可以踢人；被踢的人 10 分鐘內不能再加入同一房 |
| P-ROOM-06 | 積分局的條件：每個座位都是會員（OAuth 或 Email 已驗證）、開局時沒有電腦、規則組在該賽季核可清單內、設定鎖定 |
| P-ROOM-07 | 公開房列表顯示遊戲、規則組、人數、積分或休閒，並可篩選 |
| P-ROOM-08 | 快速配對依（遊戲、規則組、積分或休閒）分佇列。積分佇列依積分區間配對，等越久區間越寬；休閒佇列等超過 T 秒，就用電腦補到人數下限 |
| P-ROOM-09 | 對局中座位固定；玩家離開房間就等於放棄，由電腦代打到結束 |
| P-ROOM-10 | 同一個使用者同時只能在一場進行中的對局佔有座位 |

## 5. 對局執行（P-MATCH）

### 5.1 對局 actor

> 已遷移至 openspec/specs/match/spec.md（變更 add-suspend-resume）：P-MATCH-01～06 → MATCH-01～06，本節不再維護。

每場對局在伺服器內是一個 actor，持有目前的 state。所有輸入（玩家指令、逾時、代打決策）都排進同一個佇列，依序處理：

1. 用 zod 驗證 envelope
2. 確認發送者擁有該座位，而且該座位目前有對應的 pending
3. 呼叫 `module.apply`
4. 在同一個 DB transaction 內寫入指令和新版本號，必要時寫快照
5. commit 之後，把新的 view 和經過 `redact` 的事件推送給每位觀看者

| ID | 需求 |
|---|---|
| P-MATCH-01 | 指令帶 client 產生的 `commandId`（UUID）；同一個 id 重送時回傳原結果，不重複執行 |
| P-MATCH-02 | 指令帶 `expectedVersion`；不符時拒絕並要求 client 重新同步 |
| P-MATCH-03 | 違反規則時回傳錯誤碼和 i18n key，state 不變 |
| P-MATCH-04 | 尚未 commit 的結果不得推送給任何人 |
| P-MATCH-05 | 每 50 個指令（可調）以及對局結束時寫入快照；重啟時用最新快照加上之後的指令恢復 |
| P-MATCH-06 | 對局固定在開局時的 `rulesVersion`；伺服器沒有該版本的引擎時，對局標記為暫停並通知玩家，不得改用新版續跑 |

### 5.2 計時與回應窗口

> 已遷移至 openspec/specs/match/spec.md（變更 make-turn-timer-optional），本節不再維護。

隱藏資訊遊戲在線上最容易出現的洩漏就是時間：如果系統只在有人能回應時才停下來等，所有人都會知道「有人手上有回應牌」；如果沒人能回應就直接跳過，大家也會知道「沒有人有回應牌」。以下規則用來堵住這個洩漏。

| ID | 需求 |
|---|---|
| P-MATCH-10 | 每個 pending 都有截止時間，秒數依計時檔位決定；時間到了，伺服器以系統身分送出 `onTimeout` 指令 |
| P-MATCH-11 | 每位玩家在每局有時間銀行（預設 60 秒）；單一決策超時先扣銀行，扣完才觸發逾時 |
| P-MATCH-12 | 回應窗口一律用同樣方式開啟：所有有資格回應的座位都收到同一個窗口。沒有合法回應的座位由伺服器自動略過 |
| P-MATCH-13 | 窗口至少持續一段最短時間（快速 1.5 秒、標準 2.5 秒）；過了最短時間、而且所有座位都已略過，才提前關閉。**任何人都看不到別人是否已經略過** |
| P-MATCH-14 | 電腦玩家的反應時間在固定區間內隨機，跟有沒有可用的牌無關 |
| P-MATCH-15 | 玩家可以設定「自動略過所有回應」，伺服器處理方式與手動略過相同 |
| P-MATCH-16 | 休閒房可以選「極速」模式：沒有任何人有合法回應時直接跳過窗口。這會洩漏「沒人能回應」，所以積分局不能用 |

### 5.3 斷線與代打

> 已遷移至 openspec/specs/match/spec.md（變更 add-suspend-resume）：P-MATCH-20～24 → MATCH-20～24（MATCH-24 以實作為準：休閒局與積分局都作廢；支援暫存的休閒局改為暫存，見 MATCH-33），本節不再維護。

| ID | 需求 |
|---|---|
| P-MATCH-20 | 斷線後保留座位。寬限期預設 30 秒；如果斷線時正輪到該座位決策，寬限期立刻起算。寬限期過後由電腦代打 |
| P-MATCH-21 | 代打的電腦只拿得到該座位的 view；畫面上標示「代打中」 |
| P-MATCH-22 | 玩家重連後，從下一個決策開始恢復控制 |
| P-MATCH-23 | 重連時依 `lastVersion` 補送漏掉的事件；差距太大或已無法補送時，改送完整的 view |
| P-MATCH-24 | 所有真人都離線超過 10 分鐘時：休閒局自動結束；積分局作廢、不計分 |

## 6. 即時協定概要（P-RT）

完整欄位定義寫在 `docs/platform/API.md`，P2 開始前完成。

| 方向 | 訊息 |
|---|---|
| Client → Server | `hello`（可帶 `resume: { matchId, lastVersion }`）、`cmd`（`commandId`、`matchId`、`expectedVersion`、`payload`）、`chat`、`room.*`、`ping` |
| Server → Client | `welcome`、`view`（`matchId`、`version`、`view`、`pending`、`deadlines`）、`events`（`fromVersion`、`toVersion`、`events[]`）、`ack`、`reject`、`presence`、`chat`、`room.*` |

| ID | 需求 |
|---|---|
| P-RT-01 | 所有訊息都用 zod schema 驗證；有未知欄位就拒絕 |
| P-RT-02 | 每位觀看者收到的遊戲內容，完全由 `view` 和 `redact` 決定；平台不得自行把 state 的任何欄位放進訊息 |
| P-RT-03 | 心跳每 15 秒一次；45 秒沒回應就視為斷線 |
| P-RT-04 | 限流：每個連線每秒最多 10 個指令；聊天每 10 秒最多 5 則 |

## 7. 電腦玩家執行環境（P-BOT）

> 已遷移至 openspec/specs/bot/spec.md（變更 sdk-v6-hosted-extensions）：P-BOT-01～05 → BOT-01～05，本節不再維護。

| ID | 需求 |
|---|---|
| P-BOT-01 | 電腦在 worker thread pool 裡執行，主執行緒不跑搜尋 |
| P-BOT-02 | 輸入只有 `(view, legal, budgetMs, rngSeed)`，拿不到 state |
| P-BOT-03 | 超過時間預算或拋出錯誤時，改用該 pending 的 `onTimeout` 指令，並記錄下來 |
| P-BOT-04 | 電腦分初級、中級、高級，由遊戲模組提供 |
| P-BOT-05 | 沒有真人參與的對局（練習觀戰、測試）可以加速執行，不受窗口最短時間限制 |

## 8. 積分與排行榜（P-RATE）

> 已遷移至 openspec/specs/rate/spec.md（變更 add-match-report），本節不再維護。

| ID | 需求 |
|---|---|
| P-RATE-01 | 只有積分局計分；結算和對局結束寫在同一個 transaction |
| P-RATE-02 | 依 ADR-0003 使用 OpenSkill：同陣營為一隊、獨立者各自一隊；獲勝隊伍並列第一，其餘並列第二 |
| P-RATE-03 | 排行榜以（遊戲、規則組系列、賽季）為單位；顯示分數由 `ordinal = μ − 3σ` 線性映射 |
| P-RATE-04 | 在某個排行榜完成 10 局之前不上榜，個人頁顯示「定級中」 |
| P-RATE-05 | 換賽季時保留 μ、提高 σ；舊賽季榜單保留為唯讀 |
| P-RATE-06 | 每局都寫入每位玩家前後的 `(μ, σ)`，可以從紀錄完整重算 |
| P-RATE-07 | 中途斷線或放棄的人，照實際結果計分 |
| P-RATE-08 | 統計項目：總局數、勝率、各陣營勝率、各人物使用次數與勝率；資料來自 `outcome.stats` |

## 9. 對局紀錄與重播（P-REC）

| ID | 需求 |
|---|---|
| P-REC-01 | 每局保存：遊戲 id、`rulesVersion`、規則組與選項、座位與使用者、seed、指令日誌、結果 |
| P-REC-02 | 對局結束前，seed 不得出現在任何送往 client 的資料 |
| P-REC-03 | 賽後重播可以選視角：任一座位，或全知 |
| P-REC-04 | 觀看進行中的對局時，只看得到公開資訊（`viewer = spectator`） |
| P-REC-05 | 保存期限：積分局永久保存，休閒局保存 90 天 **【已遷移至 `openspec/specs/rec/spec.md`（變更 add-match-report，REC-05、REC-05a；結算報告永久保存），本條不再維護】** |
| P-REC-06 | 開局時把每個座位的玩家性別快照進對局紀錄（電腦座位與未填為 null），並以同一份快照呼叫 `GameModule.setup` 的 `seats`；伺服器重啟恢復、賽後重播（重播 API 的 `seatInit`）、測試重算都只用這份快照，不再讀使用者目前的設定，所以結果與即時對局完全一致 **【已遷移至 `openspec/specs/rec/spec.md`（變更 generalize-player-attributes），本條不再維護】** |

## 10. 聊天與檢舉（P-CHAT）

> 已遷移至 `openspec/specs/chat/spec.md`（變更 platform-multi-game-shell）：P-CHAT-01～03 → CHAT-01～03，本節不再維護。

| ID | 需求 |
|---|---|
| P-CHAT-01 | 房間文字聊天：每則最多 200 字元、有限流、可以靜音特定玩家 |
| P-CHAT-02 | 提供快捷短語，方便手機玩家在對局中快速表態 |
| P-CHAT-03 | 可以檢舉玩家和聊天內容；管理員後台可以查看並停權 |

## 11. 隱藏資訊保證（P-SEC）

| ID | 需求 |
|---|---|
| P-SEC-01 | 自動化測試：跑大量隨機對局，在每個版本號檢查每個座位的 view 和事件，不含其他座位的隱藏資訊。比對依據是遊戲模組提供的 `hiddenFacts` |
| P-SEC-02 | 錯誤訊息不得洩漏隱藏資訊（例如「目標手上沒有某張牌」） |
| P-SEC-03 | 觀戰者和已出局的玩家是不同的 viewer。出局玩家能否看全部資訊由規則組決定，預設不行，避免場外通風報信 |
| P-SEC-04 | 回應窗口的時間行為依 P-MATCH-12～16 處理 |

## 12. 持久化（邏輯模型）

| 資料表 | 主要欄位 |
|---|---|
| `users` | id、display_name、kind（guest／member）、created_at、banned_at、gender（選填；P-ID-11） **【gender 欄位已由變更 generalize-player-attributes 改成 `user_game_attributes` 與 `match_seats.attributes`】** |
| `credentials` | user_id、type（password／google／discord）、subject、secret_hash、verified_at |
| `sessions` | token_hash、user_id、created_at、last_seen_at、expires_at |
| `rooms` | id、invite_code、host_user_id、game_id、ruleset_id、options、visibility、ranked、state |
| `room_seats` | room_id、seat、user_id 或 bot_level、ready |
| `matches` | id、room_id、game_id、rules_version、ruleset_id、options、seed（加密）、status、started_at、ended_at |
| `match_seats` | match_id、seat、user_id 或 bot_level、outcome、gender（開局時的性別快照；P-REC-06） **【gender 欄位已由變更 generalize-player-attributes 改成 `user_game_attributes` 與 `match_seats.attributes`】** |
| `match_commands` | match_id、version、seat、source（player／bot／timeout）、command_id、payload、created_at |
| `match_snapshots` | match_id、version、state |
| `ladders`、`seasons` | 排行榜與賽季定義 |
| `ratings` | user_id、ladder_id、mu、sigma、games、updated_at |
| `rating_events` | match_id、user_id、ladder_id、前後的 mu 與 sigma |
| `chat_messages`、`reports`、`audit_log` | 聊天、檢舉、管理操作 |

## 13. 部署與維運

- 平台 image 不含遊戲；遊戲套件放在 `GAMES_DIR`（image 內預設 `/app/games`），每個子目錄一款遊戲（ADR-0005）
- Dockerfile 提供兩個 stage：`platform`（不含遊戲）與 `bundled`（platform 加上 repo 內的遊戲，預設）；`docker-compose.yml`（SQLite volume）和 `docker-compose.postgres.yml` 預設用 `bundled`
- 設定都走環境變數：`PORT`、`DATABASE_URL`、`PUBLIC_ORIGIN`、`GAMES_DIR`、`OAUTH_GOOGLE_*`、`OAUTH_DISCORD_*`、`SMTP_*`、`SEED_ENCRYPTION_KEY`
- 提供 `/healthz`；log 採結構化 JSON
- 優雅關機：停止接收新指令，處理完佇列，寫入快照
- 文件化備份方式：SQLite 線上備份、`pg_dump`

## 14. 非功能需求（P-NFR）

| ID | 需求 |
|---|---|
| P-NFR-01 | 單節點、200 桌負載下，從收到指令到推播的 p95 小於 150 ms（不含網路延遲） |
| P-NFR-02 | 已回 `ack` 的指令，伺服器當機後不會遺失 |
| P-NFR-03 | 在模擬 4G 網路下，首次載入到可互動少於 4 秒；CJK 字型依 unicode-range 子集分段載入 |
| P-NFR-04 | 支援最新兩版的 Chrome、Edge、Firefox、Safari（含 iOS） |

## 15. 待決事項

| ID | 問題 | 預設 |
|---|---|---|
| PS-Q1 | 計時檔位的實際秒數 | 在 P2 依試玩數據調整；先用 RULES.md §11 的類別 |
| PS-Q2 | 快速配對的 T 值與積分區間放寬曲線 | 休閒 T = 45 秒；積分區間每 30 秒放寬一級 |

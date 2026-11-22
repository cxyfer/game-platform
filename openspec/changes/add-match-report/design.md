# Design

## Context

依 ADR-0003：戰績、積分、成就都只從結算報告算出，寫在同一個交易裡，可以從歷史報告重算；積分是唯一的例外，換季也會改變積分，所以換季要記錄成與報告共用結算序號的紀錄。ROADMAP 變更 4 草稿（REPORT-01～13）是起點；這份 design 讀了現有程式碼後調整（2026-11-23）。

現況（讀程式碼）：

- 結算：`MatchActor` 在指令 commit 的同一個 tx 內寫 `matches.outcome`、`match_seats.result/team/stats`，再由 `MatchManager` 的 hook 呼叫 `rateMatch`。`rateMatch` 用「結算當下的進行中賽季」決定天梯，讀 `ratings` 再寫回。
- 作廢：`MatchActor.abort()` 只把 `matches.status` 改成 `aborted`，不留任何結算紀錄；休閒局與積分局都一樣。
- 積分：`rateMatch` 在「全部座位都是和局」時直接 return（不寫事件、`games` 不增加）；只有一隊、或名次全部相同但不是全和局時，會寫一筆前後相同的事件並把 `games` 加一。
- 換季：`nextSeason` 當下對所有舊天梯的玩家軟重置，複製成新天梯（`games`、`wins` 歸零），沒有序號、沒有換季紀錄。
- 個人戰績：`profileOf` 從 `match_seats` 算，並把 `stats.faction`、`stats.character` 寫死在平台裡（霧港專屬）。
- 保存期限：`purgeOldMatches` 把 90 天以上休閒局的 `matches`、`match_seats`、指令與快照整批刪掉，所以個人戰績的總局數會跟著縮水。
- `contracts/` 目錄與產生腳本不存在；也沒有外接遊戲伺服器的註冊與簽章機制（變更 6）。

**遷移的舊章節**：Fogport `platform/SPEC.md` §8 全部（P-RATE-01～08）與 §9 的 P-REC-05。P-REC-01～04 與 P-REC-06 不在這個變更：P-REC-06 已遷移（變更 3），其餘沒有行為變更。**契約版本**：新增報告契約 `format` 1；`SDK_VERSION` 2 → 3。

## Goals / Non-Goals

**Goals:**

- 戰績、積分只從報告算出，與報告同一個交易；對局作廢也有報告。
- 積分可以從歷史報告與換季紀錄重算，結果與當初一致。
- 報告格式是有版本的契約，並產生 JSON Schema，讓外接遊戲伺服器（變更 6）直接使用。
- 平台不再認識任何具體的統計鍵。

**Non-Goals:**

- 外接遊戲伺服器的報告送入、簽署與座位名單比對（變更 6）。結算入口寫成「收到一份報告」的函式，變更 6 只需要加傳輸與驗證。
- 成就的計數、解鎖與介面（變更 5）。結算入口在寫入積分之後留一個擴充點，同一個交易內執行。
- 舊資料回填（Open Questions 2）。
- 改變積分演算法（OpenSkill、顯示分數公式、定級局數）。

## Decisions

### 1. 報告分成「內容」與「結算紀錄」

- **報告內容**由遊戲（外接）或平台（託管）產出，一旦結算就不再改變：對局 id、遊戲 id、規則版本、規則組與選項、開始與結束時間、結束原因、是否為積分局與所屬天梯與賽季（REPORT-02a）、對局分類（REPORT-07）、每個座位的參與者／結果／隊伍／統計。
- **結算紀錄**由平台在結算時指派：結算序號、結算時間、每位玩家的積分前後。這些**不是報告的欄位**，所以外接遊戲伺服器送的報告不會包含它們，也不能指定它們（REPORT-12）。
- 「內容相同的重送」（REPORT-05）以內容的穩定序列化（鍵排序）比對，不含結算紀錄。

### 2. 報告契約：獨立的 `format`，zod 為單一來源

- schema 放在 `@platform/protocol`（`MatchReport`、`MATCH_REPORT_FORMAT = 1`）。外接遊戲伺服器不使用 SDK 套件，所以報告的 `format` 與 `SDK_VERSION` **各自獨立**。我對 CLAUDE.md「契約有版本，和 SDK 的 `format`／`SDK_VERSION` 對應」的解讀：契約檔要寫明它依賴的版本，不要求數字相同。`contracts/match-report.schema.json` 的 `description` 寫入報告 `format`。
- JSON Schema 用 zod 內建的 `z.toJSONSchema()`（zod 已是 v4，不新增依賴），由 `scripts/contracts/generate.ts` 產生，`pnpm contracts` 重新產生、`pnpm contracts:check` 檢查（產生後與工作樹比對）。CI 在 `check` job 加一步 `pnpm contracts:check`。`contracts/` 與腳本是這個變更**新建**的（CLAUDE.md 第 7 點：先回報再建；這裡在 proposal 回報，使用者授權直接實作）。
- 報告用 `format` 欄位辨識版本；不認識的版本整份拒絕（REPORT-10），不嘗試相容解讀。

### 3. 結算入口與寫入順序

`settle(tx, report)` 依序：

1. 驗證格式與版本（REPORT-10）。
2. 同一個 `matchId` 已有報告 → 內容相同回傳原結果，不同則拒絕（REPORT-05）。
3. 驗證統計鍵（REPORT-04）。
4. **取得結算序號**：`UPDATE platform_counters SET value = value + 1 WHERE name = 'settlement' RETURNING value`。這一步必須是結算交易裡的**第一個寫入、也在讀任何 `ratings` 之前**：它同時是全平台的鎖，讓結算依序進行；Postgres 預設的 READ COMMITTED 下，同一位玩家同時有兩場對局結算時，只有先拿鎖、後讀積分，後者讀到的才是前者提交後的值（SQLite 單寫入者，測試抓不到順序錯誤，所以要靠程式順序與這段說明保證）。序號在交易內取得，交易回滾時序號一起回滾，所以序號沒有缺號。
5. 寫 `match_reports`、`report_seats`；積分局且未作廢時，用純函式算出新積分，寫 `rating_events` 與 `ratings`。
6. 擴充點：成就（變更 5），同一個交易。

任何一步失敗，整個交易回滾，什麼都不寫（REPORT-06）。

### 4. 資料表

migration `0004_match_reports`：

- `match_reports`：`match_id`（主鍵，**不設外鍵到 `matches`**：`purgeOldMatches` 會刪 `matches`，報告要永久保存，所以報告自帶 REPORT-02 的全部欄位）、`format`、`seq`（唯一）、`settled_at`、`body`（報告內容的穩定序列化 JSON，真正的來源）、以及為了查詢而冗餘的 `game_id`、`ranked`、`void`、`ladder_id`、`category`、`ended_at`。
- `report_seats`：`match_id`、`seat`、`user_id`、`bot_level`、`result`、`team`、`stats`（JSON）。主鍵（`match_id`、`seat`），`user_id` 建索引。這是 `body` 的投影，為了「某位玩家的戰績」可以用索引查詢；寫入時與 `body` 同一個交易，不會不一致。
- `season_changes`：`seq`（唯一）、`game_id`、`from_season_id`（可為空）、`to_season_id`、`at`。
- `platform_counters`：`name`（主鍵）、`value`；預設插入 `('settlement', 0)`。
- `matches` 加 `ladder_id`（可為空）：開局時寫入（REPORT-02a）。
- `rating_events` 加 `seq`（結算序號，預設 0）、`games_after`（該玩家在這個天梯結算後的局數，預設 0），讓「重送回傳原結果」能還原 `provisional`，也讓重算有更多可比對的欄位。

### 5. 積分計算拆成純函式，即時結算與重算共用

`rating.ts` 拆成：

- 純計算：`rateSeats(prev, seats)`（輸入每位玩家目前的 μ、σ、局數、勝場與座位結果，輸出新值與事件）、`seasonReset`（已存在）。**不碰資料庫。**
- 資料庫寫入：讀取目前的積分、呼叫純計算、寫事件與積分。

重算（`recompute.ts`）依序號把報告與換季紀錄重播一遍，在記憶體裡累積積分，用同一組純函式；即時結算與重算因此不可能因為「兩份實作不同」而不一致。

**和局規則寫進 spec（RATE-02a），維持現行行為**：積分局的報告中**全部座位都是和局**時，不改變積分、不計入定級局數、不產生積分紀錄；其餘情形（包含只有一隊、名次全部相同，但不是全和局）仍計入定級局數並產生積分紀錄，積分可能不變。這不是最漂亮的規則，但維持現行結果，避免這次改動讓積分跟著變動；是否改成更一致的規則見 Open Questions 6。

重算的 property test 要產生各種結果組合（含全和局、單一隊伍、多隊同名次），但**不能把這個不一致固定成唯一正確的答案**：測試斷言的是「重算與即時結算相同」與「同一位玩家的積分紀錄前後相接」，不斷言和局的積分該不該動。

### 6. 統計宣告與報告驗證

- `GameModule` 多一個選用的 `statKeys`：每項 `key`、`kind`（`category`＝字串類別；`number`＝有限數字）、`labelKey`（統計鍵顯示名稱的 i18n key，字串放在遊戲前端的 messages，與 `playerFields` 一致；類別值的顯示文字沿用遊戲前端既有的 `formatStat`）。沒有宣告就沒有統計。
- 為什麼要帶種類：個人戰績需要「類別」才能一般化成各值的局數與勝率；成就的計數器（變更 5）需要「數值」才能累計；REPORT-04 的驗證也要涵蓋值的種類。
- **結算入口**遇到未宣告的鍵或種類不符的值，整份拒絕（REPORT-04）。**託管模組由平台自己組報告**，遊戲的 bug 不能讓已經走到終局的對局卡住（沒有人能重送），所以組報告時丟棄未宣告的鍵與種類不符的值、記錄錯誤（REPORT-04a）。平台用不到未宣告的鍵（個人戰績與成就都只看宣告過的鍵），所以丟棄不損失平台能用的資訊。
- 測試工具多檢查「結果的統計鍵都已宣告、種類相符」（SDK-07a），在測試時抓出 bug；它以獨立需求新增，不放進 SDK-02 的不變式表格：不修改既有條目（本變更沒有 MODIFIED），也不讓 ROADMAP REMOTE-15 的「SDK-INV-01～08」失準。
- `SDK_VERSION` 2 → 3：`outcome.stats` 的意義從「任意鍵」變成「宣告過的鍵」，格式 2 的套件若有統計會被靜悄悄丟棄，所以要求重新建置（SDK-07b），沿用 SDK-06b 的機制。

### 7. 戰績投影、保存期限與個人戰績

- 個人戰績（總局數、勝率、依類別統計鍵的分項）從 `report_seats` 算，不再讀 `match_seats`。作廢的報告不計入總局數與勝率，只出現在最近對局清單（標示作廢）。
- `purgeOldMatches` 照舊清除休閒局的 `matches`、`match_seats`、指令與快照，但**不碰報告與投影表**（REC-05、REC-05a）。結果：總局數與勝率不再因為清除而縮水；最近 20 筆之外的舊休閒局本來就看不到，重播連結過期是既有行為。
- `ProfileResponse`：`byFaction`、`byCharacter` 換成 `byStat`（`{ gameId, key, values: { [值]: { games, wins } } }` 的陣列，只含 `category` 類的鍵）；`recent[]` 加 `gameId`，移除 `faction`。前端的顯示文字沿用既有的 `formatGameStat`。

### 8. 舊欄位不刪除

`match_seats.result`、`team`、`stats` 從此不再寫入（報告是唯一來源）。**不在 migration 刪除**：從 Fogport 搬來的資料庫裡，這三欄是舊對局結果的唯一副本，刪了就無法事後回填。schema 註解標明「變更 add-match-report 起不再寫入，只供搬舊資料使用」。`matches.outcome` 仍然寫入（賽後重播需要遊戲的原始結果）。

### 9. 重算操作

- `recomputeRatings(db, { apply })`：依序號讀全部報告與換季紀錄，重播並與 `ratings`、`rating_events` 比對；`apply=false`（預設）只回報不一致的筆數與前幾筆明細，`apply=true` 在一個交易內用重算結果取代。
- 管理員端點 `POST /api/admin/ratings/recompute`，body `{ apply?: boolean }`。沒有 UI，因為這是計算規則改變後才會用的維運操作。
- **保護**：資料庫裡有「沒有對應報告的積分紀錄」（`rating_events.seq = 0`，例如從舊資料庫搬來、沒有回填）時，`apply=true` 回 409 `legacy-history`，避免用不完整的歷史覆蓋掉舊積分；`apply=false` 仍可執行並在回應標示 `legacy: true`。

### 10. 換季

`nextSeason` 的交易以取得序號開頭（與結算相同的鎖，第 3 點），寫入 `season_changes`，再做原本的軟重置。軟重置的結果（μ 保留、σ 提高、`games`、`wins` 歸零）不變。重算時，換季紀錄的處理與即時換季是同一個函式（`seasonReset` 加上「每位在舊天梯有積分的玩家都得到新天梯的一列」），所以在新賽季沒有對局的玩家，重算後的新賽季積分也與當初一致（REPORT-13）。

### 11. 對局開局時決定天梯

積分局開局時：確保遊戲有進行中的賽季、取得（或建立）該（規則組家族、賽季）的天梯，把天梯 id 存進 `matches.ladder_id`；建立報告時，家族與賽季取自這個欄位，**不再查詢結算當下的賽季**。休閒局的 `ladder_id` 為空。

## Risks / Trade-offs

- [換季時進行中的積分局仍結算進舊天梯] → 新賽季在換季當下已從舊天梯複製並軟重置，所以那一局不會反映到新賽季；依序號重播仍然一致（REPORT-09、REPORT-13 不受影響）。RATE-05 因此不寫「舊榜單唯讀」，而是「新賽季開始後，新開的積分局不再計入舊賽季」。見 Open Questions 1。
- [結算序號是全域鎖，高併發時結算會排隊] → 結算交易很短（只有幾列寫入）；目標規模是單節點，遠低於會成為瓶頸的量。若之後要水平擴充，改成每遊戲一個序號再議。
- [報告 `body` 與 `report_seats` 兩份資料] → 同一個交易寫入，`report_seats` 明確標示為投影；重算只讀 `body`。
- [平台丟棄託管模組未宣告的統計鍵，遊戲 bug 被靜悄悄吞掉] → 記錄錯誤等級的 log，測試工具會抓出（SDK-07a）。
- [SDK 又一次破壞性變更] → 目前只有驗證遊戲；`format` 檢查讓舊套件被跳過並記 log，而不是載入後行為不同。
- [舊資料庫的個人戰績在搬進來後是空的] → 這個 repo 沒有部署過；搬霧港資料庫是一次性的維運工作，見 Open Questions 2。

## Open Questions

審查 spec 時請決定（括號是我的預設，已寫進 spec；每題都先請 advisor 看過）：

1. **換季時進行中的積分局怎麼處理**（預設：照 ROADMAP 草稿，開局時決定天梯，換季後才結算的局寫進舊天梯）。後果見 Risks 第一點。替代方案：(a) 換季時把進行中的積分局作廢；(b) 有積分局進行時拒絕換季。(a) 對玩家不公平，(b) 讓管理員操作可能被卡住；兩者都比預設複雜。
2. **是否回填既有對局的報告**（預設：不回填）。這個 repo 沒部署過；回填的資料先天無法滿足 REPORT-09「重算＝當初結果」：舊積分用結算當下的賽季決定天梯、全和局不寫積分事件、超過 90 天的休閒局座位已被清除。搬霧港的資料庫時，若要保留舊戰績，建議當時另寫一次性腳本，並接受舊歷史不可重算（`legacy-history` 保護見 Decisions 第 9 點）。
3. **對局分類怎麼分**（預設：沿用 ROADMAP 待決事項，兩類：`versus`＝至少兩位真人且沒有電腦座位、`other`＝其餘）。成就可以各自決定看哪一類；之後要再細分（例如真人數）是對報告契約的加法，要遞增 `format`。
4. **託管模組回報未宣告的統計鍵時怎麼辦**（預設：平台組報告時丟棄並記錄錯誤，對局照常結算；結算入口本身對收到的報告整份拒絕）。替代方案：整份拒絕後把對局當作廢處理，對玩家不公平，而且那是遊戲的 bug。
5. **REPORT-11（外接報告的簽署與座位名單比對）與 REPORT-01 的外接半句是否延到變更 6**（預設：是）。它們需要伺服器註冊與憑證，變更 6 才有；ROADMAP 變更 4 草稿刪除時，這兩條搬到變更 6 的草稿，REPORT-11 的編號留空。
6. **和局的計分與定級**（預設：維持現行行為並寫進 spec，見 Decisions 第 5 點）。若要改成「和局也不改積分、不計定級局數」的一致規則，或「全和局也計入定級局數」，會讓同一份歷史的積分結果不同，要另開變更。

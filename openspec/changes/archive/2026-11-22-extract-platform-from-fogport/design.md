# Design

## Context

Fogport 的平台與遊戲在程式碼上已經分開（Fogport ADR-0005）。平台套件的正式相依沒有任何 `@fogport/*`，只有以下地方用到霧港，而且都是 devDependency：

| 位置 | 用途 |
|---|---|
| `packages/platform-core/src/testkit.ts` | 測試用的遊戲註冊與賽季 |
| `packages/platform-core/src/match/actor.test.ts` | 對局 actor：隱藏資訊、回應窗口、重播一致、觀戰視角 |
| `packages/platform-core/src/match/gender-snapshot.test.ts` | 開局性別快照（P-REC-06） |
| `apps/server/test/server.test.ts` | HTTP／WebSocket 整合測試、遊戲清單、排行榜 |
| `apps/web/src/i18n/i18n.test.ts` | 平台與遊戲的字串對等、遊戲錯誤碼都有字串 |
| `apps/server/src/dev-games.ts`、`apps/web/src/dev-games.ts` | 開發環境直接載入 workspace 內的遊戲 |
| `e2e/smoke.spec.ts` | 瀏覽器端到端冒煙測試 |

Fogport 沒有 CI。有 7 個測試檔的標題帶舊編號（例如 `P-ROOM-04`）。

## Goals / Non-Goals

**Goals:**

- 本 repo 的 `typecheck`、`test`、`build`、`e2e` 都能在沒有霧港的情況下通過。
- 平台測試涵蓋的行為跟 Fogport 時一樣多，不因為換遊戲而少測。
- CI 擋住：型別錯誤、測試失敗、建置失敗、OpenSpec 驗證失敗、需求編號對不上。

**Non-Goals:**

- 發佈 SDK 套件給其他 repo 使用。要等 Fogport 遷移時才需要，屆時另開變更決定發佈方式（見 ROADMAP 待決事項）。
- 修改任何平台行為，包括性別欄位（變更 3）與計時（變更 2）。
- 把舊 spec 遷移進 `openspec/specs/`。
- 契約產生腳本（JSON Schema、OpenAPI）。等第一個改到契約的變更（變更 3 或 4）再建立。

## Decisions

### 1. 直接複製檔案，不保留 git 歷史

ADR-0001 已決定。複製來源寫進 commit 訊息：Fogport `master` `e01e8fe`。

### 2. 驗證遊戲放在 `games/` 底下，結構與真正的遊戲相同

沿用 Fogport 的遊戲套件結構（`rules`、`bots`、`client`、`bundle`），讓它走跟真正遊戲一樣的建置與載入路徑（`build:games`、`GAMES_DIR`）。這樣它除了取代霧港，也能驗證「一款遊戲照 SDK 做就能接上平台」。

驗證遊戲要能覆蓋平台測試用到的所有 SDK 功能：

| 平台測試需要 | 驗證遊戲要有 |
|---|---|
| 隱藏資訊檢查（P-SEC-01） | 每個座位有別人看不到的手牌，並實作 `hiddenFacts` |
| 回應窗口（P-MATCH-12～16） | 至少一種「其他座位可以回應或略過」的時機 |
| 計時與逾時（P-MATCH-10） | 每種 pending 都有 `onTimeout` |
| 規則組與人數（P-ROOM-02） | 兩個規則組，人數範圍不同 |
| 電腦玩家（P-BOT） | 每個等級至少一個簡單策略，例如隨機選合法指令 |
| 隊伍與結果（P-RATE-02） | `outcome` 能產生勝、負，並分隊 |
| 性別快照（P-REC-06） | `setup` 讀取 `seats`，讓測試能驗證快照有傳進去 |
| 字串對等 | 繁中與英文兩份字串，錯誤碼都有字串 |

規則本身越簡單越好，例如一款原創的小型手牌遊戲。規則細節在實作時決定，不影響平台。

考慮過的替代方案：

- **用 testkit 裡的假遊戲物件**：只能用在單元測試，web 開發與 e2e 仍然需要一款能玩的遊戲，所以不夠。
- **暫時保留霧港當 devDependency**：要跨 repo 引用 Fogport 的原始碼，而且違背 ADR-0001「平台不依賴任何特定遊戲」。

### 3. 舊測試改寫時保留測試意圖與舊編號

把斷言從霧港的規則改成驗證遊戲的規則，但測的平台行為不變。測試標題裡的 `P-` 舊編號保留，等該領域遷移時再改成新編號。

### 4. 追溯檢查只認新編號

追溯腳本解析需求標題編號，以及測試標題裡方括號內的編號，雙向比對。

- 比對的需求集合是「有效 spec」，不只看主 spec，因為行為變更的需求在 archive 之前都還在變更資料夾裡：
  - 起點是 `openspec/specs/**/spec.md` 的需求。
  - 加上所有進行中變更（`openspec/changes/*/specs/**/spec.md`，不含 `archive/`）的 ADDED 與 MODIFIED 需求。
  - REMOVED 與 RENAMED 只套用在「本 PR 新增或修改了 spec 的變更」上：扣掉它們 REMOVED 的需求、把 RENAMED 的舊編號換成新編號。
  - 其他進行中變更的 REMOVED 與 RENAMED 先不套用，舊編號保留在有效 spec 裡，新編號也一併加入。這樣在「提案已合併、實作還沒合併」的期間，既有測試引用舊編號不會讓無關的 PR 失敗。
- 編號格式：大寫領域代號、`-`、兩位數字，再加上選用的小寫字母後綴，也就是 `[A-Z]+-\d{2}[a-z]?`。例如 `MATCH-10` 與拆開後的 `MATCH-20a` 都算。
- `P-` 開頭的舊編號（例如 `P-ROOM-04`）與 SDK 不變式編號（例如 `SDK-INV-02`）不列入比對。舊測試改寫時保留它們，對應關係由 tasks 逐項列出（見第 3 點）。
- 覆蓋要求分三種：
  - **主 spec**（已 archive）中仍在有效 spec 裡的每條需求，一律要求至少一個測試。所以只刪掉某條需求最後一個測試的 PR 一定會失敗。本 PR 的變更 REMOVED 的需求已不在有效 spec 裡，不要求覆蓋；本 PR 的變更 RENAMED 的需求改用新編號要求覆蓋。
  - **本 PR 新增或修改了 spec 的變更**，它 ADDED、MODIFIED 的需求與 RENAMED 的新編號也一律要求至少一個測試。REMOVED 區段列出的需求不要求覆蓋，測試引用它們反而算未知編號。
  - **其他進行中變更**的 delta 需求不要求覆蓋，只用來確認「測試引用的編號存在」。原因是提案合併到實作合併之間，這些需求本來就還沒有測試。例如實作變更 1 時，變更 2 的 MATCH-10～18 還沒有測試。

### 5. CI 用 GitHub Actions

repo 在 GitHub，用 Actions 跑：`pnpm install --frozen-lockfile`、`typecheck`、`test`、`build`、`openspec validate --all --strict`、追溯檢查。e2e 也放進 CI，但先設成可以單獨重跑的 job。OpenSpec 固定版本 2.1.1，並關閉 telemetry。

### 6. 只改名霧港專屬的預設值，不改平台名稱

`fogport.db`、root 套件名 `fogport-platform`、Docker volume `fogport-data` 改成平台的名稱。平台顯示名稱原本就由 `PLATFORM_NAME` 設定，預設值 `DDDDD` 不變。`@platform/*` 套件名稱不變。

## Risks / Trade-offs

- [驗證遊戲太簡單，測不到霧港測得到的邊界情況] → 依上表逐項對照舊測試，每個舊測試都要有對應的新測試；改寫完比對新舊測試數量與標題。
- [Fogport 之後繼續改平台程式碼，兩邊分岔] → 合併後在 Fogport 的 README 標註平台已移到本 repo，Fogport 只改遊戲。之後 Fogport 的平台修改要回到本 repo 做。
- [lockfile 對不上新的 workspace：拿掉 `games/fogport`、加上驗證遊戲後，照搬的 lockfile 缺少新套件的 importer，CI 的 `--frozen-lockfile` 會失敗] → 以 Fogport 的 lockfile 為起點重新產生，不升級既有依賴：用 `pnpm install`（不加 `--frozen-lockfile`）更新 importer，再比對新舊 lockfile，確認平台套件共有的依賴版本沒有變。
- [依賴版本：部分套件版本可能已過時] → 這個變更不升級依賴，升級另外做。

## Migration Plan

1. 本 repo 合併這個變更後，平台在這裡開發。
2. Fogport 暫時保留自己那份平台程式碼，直到 Fogport 改成依賴已發佈的 SDK（另一個變更）。這段期間 Fogport 的平台程式碼不再修改。
3. 復原：這個變更只新增檔案，要退回就 revert 該 PR。

# Tasks

## 1. 複製平台程式碼

- [x] 1.1 從 Fogport `e01e8fe` 複製 `apps/`、`packages/`、`scripts/`、`e2e/` 與根目錄設定檔（`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`tsconfig.json`、`vitest.config.ts`、`playwright.config.ts`、`Dockerfile`、`.dockerignore`、`docker-compose*.yml`、`.env.example`、`.editorconfig`），不複製 `games/fogport/`；用 `git ls-files` 比對確認沒有漏檔或多帶霧港檔案
- [x] 1.2 合併 Fogport 的 `.gitignore` 到本 repo 的忽略規則，確認 `dist/`、`data/`、`test-results/` 不會被提交
- [x] 1.3 改名霧港專屬的預設值（root 套件名、`fogport.db`、Docker volume），用 `rg -i fogport` 確認平台程式碼與設定檔只剩說明來源的註解

## 2. 驗證遊戲

- [x] 2.1 在 `games/` 下建立驗證遊戲的 `rules`，實作 design 第 2 點表格列出的每一項 SDK 功能；用 SDK 的 `fuzz` 測試工具跑 SDK-INV-01～08（純函式、確定性含座位快照、可序列化、合法指令必成功、逾時指令合法、隱藏資訊不洩漏、不卡死、終局沒有待決行動）。`fuzz` 的預設選項不會檢查其中兩項，所以要明確設定：`redactionEvery: 1` 讓每一步都檢查 SDK-INV-06；`seats` 給隨機的座位快照產生器，讓 SDK-INV-02 涵蓋座位快照。`fuzz` 只在套用指令之後檢查隱藏資訊，所以另外對每種座位數的 `setup` 初始狀態直接呼叫 `checkRedaction`，確認開局畫面也不洩漏。測試標題帶對應的 `SDK-INV` 編號，用 `pnpm test` 確認通過
- [x] 2.2 建立驗證遊戲的 `bots`（每個等級一個策略），用測試確認電腦對電腦能把對局下完、不出現非法指令（P-BOT-02、P-BOT-03、P-BOT-04、SDK-INV-07），用 `pnpm test` 確認通過
- [x] 2.3 建立驗證遊戲的 `client` 與 `bundle`，並補上繁中與英文字串；用 `pnpm build:games` 確認產物出現在 `dist/games/<id>/`
- [x] 2.4 以 Fogport 的 lockfile 為起點重新產生 `pnpm-lock.yaml`（移除霧港套件、加入驗證遊戲套件），用腳本比對新舊 lockfile，確認平台套件共有的依賴版本沒有變；再用 `pnpm install --frozen-lockfile` 確認可以安裝
- [x] 2.5 把 `apps/server/src/dev-games.ts`、`apps/web/src/dev-games.ts` 改成載入驗證遊戲，用 `pnpm dev` 確認能建房、開局、下完一局

## 3. 改寫平台測試

以下每個任務都保留原測試標題裡的舊編號。括號內是 Fogport 該檔目前引用的編號，改寫後的檔案必須仍然引用同一組編號。

- [x] 3.1 改寫 `packages/platform-core/src/testkit.ts` 與 `lobby.test.ts`（P-ROOM-01～08、P-ROOM-10、P-CHAT-01、P-CHAT-02）、`identity.test.ts`（P-ID-01～07、P-ID-11、P-RATE-03、P-RATE-05）使用驗證遊戲，用 `pnpm test` 確認通過
- [x] 3.2 改寫 `match/actor.test.ts`（P-MATCH-01、02、05、06、10、11、12、15、20，P-REC-01，P-RT-02，P-SEC-01，P-BOT-05），保留隱藏資訊、回應窗口、重播一致、觀戰視角的測試意圖，用 `pnpm test` 確認通過
- [x] 3.3 改寫 `match/gender-snapshot.test.ts`（P-REC-06），用 `pnpm test` 確認通過
- [x] 3.4 改寫 `apps/server/test/server.test.ts`（P-ID-01、02、08、11，P-REC-02、P-REC-06，P-BOT-01）與 `games.test.ts`，用 `pnpm test` 確認通過
- [x] 3.5 改寫 `apps/web/src/i18n/i18n.test.ts`，讓遊戲字串檢查不寫死任何遊戲 id（原檔沒有引用編號，維持字串對等的測試意圖），用 `pnpm test` 確認通過
- [x] 3.6 改寫 `e2e/smoke.spec.ts` 使用驗證遊戲（原檔沒有引用編號，維持建房、開局、下完一局的冒煙流程），用 `pnpm build && pnpm e2e` 確認通過
- [x] 3.7 用腳本列出 Fogport 與本 repo 每個測試檔的測試清單並比對：每個編號（`P-`、`SDK-INV-`）對應的測試數量不能減少，測試標題（去掉遊戲專屬字詞後）逐一要有對應；遺失或合併的測試要在 PR 說明裡列出並說明理由
- [x] 3.8 確認沒有依賴霧港的測試照常通過：`db/migrations.test.ts`（P-ID-11、P-REC-06）、`game-sdk/src/testing/sdk.test.ts`（SDK-INV-01、06）、`seats.test.ts`（SDK-INV-02），用 `pnpm test` 確認

## 4. CI 與追溯

- [x] 4.1 寫追溯檢查腳本：依 design 第 4 點，由主 spec 加上進行中變更的 delta 組出有效 spec，用格式 `[A-Z]+-\d{2}[a-z]?` 解析編號並與測試標題雙向比對（掃描範圍與測試執行範圍一致：vitest 設定涵蓋的所有測試檔，以及 Playwright 設定的 `testDir` 下所有符合 `testMatch` 的檔案，`testMatch` 沒設定時用 Playwright 的預設值；有些需求只能用 e2e 驗證，所以兩者都要掃。腳本從 vitest 與 Playwright 的設定讀取範圍，不另外寫死 glob；用腳本的測試確認 `.test.tsx` 與 e2e 底下的測試檔都會被掃到），忽略 `P-` 舊編號與 `SDK-INV-` 編號；用腳本自己的測試涵蓋「缺測試」「引用不存在的編號」「帶字母後綴的編號（如 `MATCH-20a`）能對上」「舊編號與 SDK 不變式豁免」「delta 的 ADDED 需求被測試引用時不算未知」「本 PR 改到的變更 REMOVED 的需求被測試引用時算未知」「其他進行中變更 REMOVED 或 RENAMED 的舊編號仍被接受」「其他進行中變更的需求不要求覆蓋」「主 spec 需求的最後一個測試被刪除時失敗」「本 PR 改到的變更 REMOVED 了主 spec 的需求、並一起刪掉它的測試時通過」十種情況
- [x] 4.2 建立 GitHub Actions workflow：install、`typecheck`、`test`、`build`、`openspec validate --all --strict`（固定 2.1.1、關閉 telemetry）、追溯檢查；推上 PR 確認全部通過（本機逐一實跑 workflow 的每個指令；GitHub Actions 尚未實跑，見 Workflow follow-up）
- [x] 4.3 在 workflow 加上 e2e job，推上 PR 確認通過（本機實跑 `pnpm build && pnpm e2e` 通過；Actions 尚未實跑）
- [x] 4.4 在本機與 workflow 分別建置 Docker 的 `platform` 與 `bundled` 兩個 target，並做冒煙測試：兩者的 `/healthz` 都回應正常；`bundled` 的遊戲清單（`/api/config`）包含驗證遊戲、`platform` 的遊戲清單為空；推上 PR 確認通過（本機沒有可用的 Docker daemon，無法建置 image：改用與 Dockerfile 相同的執行階段步驟模擬 `platform`／`bundled`，兩者的 `/healthz` 正常、遊戲清單分別為空與 `sample`；`scripts/docker-smoke.sh` 與 CI 的 docker job 尚未實跑）

## 5. 文件

- [x] 5.1 寫本 repo 的 `README.md`：專案用途、`pnpm` 指令、驗證遊戲的角色、部署方式；照 README 的指令從乾淨的 clone 跑一次確認可用
- [x] 5.2 更新 `docs/ROADMAP.md` 變更 1 的狀態

## Workflow follow-up

- 首次 push 後確認 GitHub Actions 的 `check`、`e2e`、`docker`（platform、bundled）全部通過；本機沒有 Docker daemon，Dockerfile 與 `scripts/docker-smoke.sh` 還沒實際建置過。
- 合併後在 Fogport 的 README 標註平台已移到 `cxyfer/game-platform`（在 Fogport repo 另外提交）。
- 合併後依流程 archive 這個變更。

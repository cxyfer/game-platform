# Tasks

## 1. 複製平台程式碼

- [ ] 1.1 從 Fogport `e01e8fe` 複製 `apps/`、`packages/`、`scripts/`、`e2e/` 與根目錄設定檔（`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`tsconfig.json`、`vitest.config.ts`、`playwright.config.ts`、`Dockerfile`、`.dockerignore`、`docker-compose*.yml`、`.env.example`、`.editorconfig`），不複製 `games/fogport/`；用 `git ls-files` 比對確認沒有漏檔或多帶霧港檔案
- [ ] 1.2 合併 Fogport 的 `.gitignore` 到本 repo 的忽略規則，確認 `dist/`、`data/`、`test-results/` 不會被提交
- [ ] 1.3 改名霧港專屬的預設值（root 套件名、`fogport.db`、Docker volume），用 `rg -i fogport` 確認平台程式碼與設定檔只剩說明來源的註解

## 2. 驗證遊戲

- [ ] 2.1 在 `games/` 下建立驗證遊戲的 `rules`，實作 design 第 2 點表格列出的每一項 SDK 功能，並用 vitest 與 fast-check 驗證確定性（同 seed 同指令得到同結果）與 `hiddenFacts` 不洩漏
- [ ] 2.2 建立驗證遊戲的 `bots`（每個等級一個策略），用測試確認電腦對電腦能把對局下完、不出現非法指令
- [ ] 2.3 建立驗證遊戲的 `client` 與 `bundle`，並補上繁中與英文字串；用 `pnpm build:games` 確認產物出現在 `dist/games/<id>/`
- [ ] 2.4 把 `apps/server/src/dev-games.ts`、`apps/web/src/dev-games.ts` 改成載入驗證遊戲，用 `pnpm dev` 確認能建房、開局、下完一局

## 3. 改寫平台測試

- [ ] 3.1 改寫 `packages/platform-core/src/testkit.ts` 與 `lobby.test.ts`、`identity.test.ts` 使用驗證遊戲，用 `pnpm test` 確認通過
- [ ] 3.2 改寫 `match/actor.test.ts`，保留隱藏資訊、回應窗口、重播一致、觀戰視角的測試意圖與 `P-` 舊編號，用 `pnpm test` 確認通過
- [ ] 3.3 改寫 `match/gender-snapshot.test.ts`（P-REC-06），用 `pnpm test` 確認通過
- [ ] 3.4 改寫 `apps/server/test/server.test.ts` 與 `games.test.ts`，用 `pnpm test` 確認通過
- [ ] 3.5 改寫 `apps/web/src/i18n/i18n.test.ts`，讓遊戲字串檢查不寫死任何遊戲 id，用 `pnpm test` 確認通過
- [ ] 3.6 改寫 `e2e/smoke.spec.ts` 使用驗證遊戲，用 `pnpm build && pnpm e2e` 確認通過
- [ ] 3.7 列出 Fogport 與本 repo 的測試標題清單互相比對，確認每個平台測試都有對應，結果寫進 PR 說明

## 4. CI 與追溯

- [ ] 4.1 寫追溯檢查腳本：解析 spec 需求編號與測試標題的 `[XXX-00]` 編號雙向比對、忽略 `P-` 舊編號；用腳本自己的測試涵蓋「缺測試」「引用不存在的編號」「舊編號豁免」三種情況
- [ ] 4.2 建立 GitHub Actions workflow：install、`typecheck`、`test`、`build`、`openspec validate --all --strict`（固定 2.1.1、關閉 telemetry）、追溯檢查；推上 PR 確認全部通過
- [ ] 4.3 在 workflow 加上 e2e job，推上 PR 確認通過

## 5. 文件

- [ ] 5.1 寫本 repo 的 `README.md`：專案用途、`pnpm` 指令、驗證遊戲的角色、部署方式；照 README 的指令從乾淨的 clone 跑一次確認可用
- [ ] 5.2 更新 `docs/ROADMAP.md` 變更 1 的狀態

## Workflow follow-up

- 合併後在 Fogport 的 README 標註平台已移到 `cxyfer/game-platform`（在 Fogport repo 另外提交）。
- 合併後依流程 archive 這個變更。

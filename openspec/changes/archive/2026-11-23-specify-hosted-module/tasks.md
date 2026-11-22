# Tasks

## 1. 既有測試改標題（既有行為，不改程式）

- [x] 1.1 盤點每條需求對應的既有測試：SDK-01 對應驗證遊戲的全電腦對局測試、SDK-01a 對應 `packages/game-sdk/src/testing/seats.test.ts` 與 `packages/platform-core/src/match/gender-snapshot.test.ts`、SDK-02／02a／02b 對應 `packages/game-sdk/src/testing/sdk.test.ts`（`fuzz`、`checkRedaction`、`runScenario` 與 `replay`）與驗證遊戲的規則測試；把標題加上 `[SDK-xx]`，一個測試可以帶多個編號；這些都是既有行為，測試應該不改程式就通過，不通過就表示 spec 與程式不符，要回頭修 spec 而不是改程式；用 `pnpm test` 確認通過
- [x] 1.2 SDK-01a 的三個情境（同一份快照、不同快照、省略快照）與 SDK-02a 的兩個情境（非純函式、隱藏資訊洩漏）逐一確認各有一個測試，缺的在 2.x 補；用 `pnpm trace` 確認 SDK-01、01a、02、02a、02b 都有測試引用

## 2. 補缺的測試（先寫測試，既有程式應直接通過）

- [x] 2.1 SDK-03：在 `packages/platform-core/src/match/` 用玩具遊戲寫兩個測試：連續兩個 `windowId` 不同的窗口，後者的最短持續時間從後者開啟時重算；窗口內有人提交而 `windowId` 不變時，不重算；用 `pnpm test` 確認通過
- [x] 2.2 SDK-04：把 `actor.test.ts`「座位 view 由 module.view 產生」改標題為 `[SDK-04]`，並補上斷言：策略輸入的欄位只有畫面、座位、合法指令、思考預算與亂數種子，沒有完整狀態；用 `pnpm test` 確認通過
- [x] 2.3 SDK-04a：用假時鐘寫兩個測試：策略拋出錯誤、策略永遠不回應（思考預算加 2 秒後），兩者都由逾時指令代打且對局繼續；用 `pnpm test` 確認通過
- [x] 2.4 SDK-04b：在 `packages/platform-core/src/` 為註冊表寫測試：只有初級時要求高級用初級、只有普通與初級時要求高級用普通、完全沒有策略時以逾時指令代打；用 `pnpm test` 確認通過
- [x] 2.5 SDK-05：為註冊表與對局寫測試：依序註冊 v1、v2 後新對局用 v2；先以 v1 開局的對局在 v2 註冊後仍用 v1；用 `pnpm test` 確認通過

## 3. 文件

- [x] 3.1 在 `docs/legacy/fogport/sdk/GAME_MODULE.md` 的 §3、§4、§5、§8 開頭各加一行已遷移標註，並更新 `docs/legacy/fogport/README.md` 的遷移狀態表（`sdk/GAME_MODULE.md` 改為「§3、§4、§5、§8 已遷移至 `sdk` spec，其餘未遷移」）；用 `grep` 確認四處標註都在
- [x] 3.2 刪掉 `docs/ROADMAP.md` 的「變更 9 草稿」一節（已展開成正式 spec），並更新變更清單的狀態；用 `grep -n "變更 9 草稿" docs/ROADMAP.md` 確認沒有殘留

## 4. 收尾

- [x] 4.1 跑 `pnpm typecheck && pnpm test && pnpm build && pnpm e2e` 與 `openspec validate --all --strict`、`pnpm trace`，全部通過（`pnpm trace` 因為變更 3 的提案已在 `openspec/changes/`，仍會列出 ID、REC、SDK-06 系列未被引用，這是預期的；SDK-01～05 都有測試引用）

## Workflow follow-up

- 使用者審過 spec 差異後才開始實作；實作完成後 archive 這個變更，確認 `openspec/specs/sdk/spec.md` 產生且 SDK-01～05 都在。
- archive 之後，變更 3 用 MODIFIED 修改 SDK-01a；第一個 MODIFIED 的合併結果要補在 `CLAUDE.md` 的「編號」一節。

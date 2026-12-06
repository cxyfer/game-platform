# Tasks

> **執行與驗證規範**：
> - 依 `CLAUDE.md` 開發流程第 3 點，須待使用者審查通過本 OpenSpec 變更後再開始實作。
> - 每個含測試的任務均採測試先行（先寫失敗測試並於測試標題標註 `[ID]`，例如 `[CARDKIT-01]`），以滿足 `pnpm trace` 追溯檢查。
> - 本變更為全新能力，不涉及 `docs/legacy/fogport/` 舊章節遷移（無須標註舊文件），且不遞增 `SDK_VERSION` 或修改 `contracts/`。
> - **並行切分建議**：完成「1. `@platform/card-game-kit` 核心與介面」後，「2. 發佈管線與腳手架」、「3. 大老二」、「4. 迷你橋牌」、「5. 麻將（台灣 16 張／日本 13 張立直）」四組任務彼此檔案獨立，可並行開發；最後進入「6. 平台整合與全量驗證」。

## 1. `@platform/card-game-kit` 共用套組（核心、介面、測試輔助）

- [x] 1.1 建立 `packages/card-game-kit` 套件骨架與 `package.json` 子路徑 exports（`.`、`./ui`、`./ui.css`、`./testing`），並確認 `pnpm install` 與 `pnpm typecheck` 正常解析新工作區套件
- [x] 1.2 先寫失敗的測試（含 `fast-check` 屬性測試）：[CARDKIT-01][CARDKIT-01a][CARDKIT-01b] 驗證標準 52/54 張與多副撲克牌實體唯一性與台／港花色及點數排序、136 張麻將牌實體唯一性與面值解析、以及確定性洗牌／發牌／牌首抽牌／牌尾補牌（`drawFromBack`）／棄牌回收不修改原輸入；實作 `deck.ts` 與 `mahjong.ts` 並以 `pnpm test packages/card-game-kit` 驗證通過
- [x] 1.3 先寫失敗的測試：[CARDKIT-02][CARDKIT-02a] 驗證 `projectTableView`（座位／觀戰／全知三視角）、`collectZoneHiddenFacts`（含動態排除公開區域）與 `redactPrivateEvent` 均通過 `@platform/game-sdk/testing` 之 `checkRedaction`；實作 `zones.ts` 與 `redaction.ts` 並以 `pnpm test packages/card-game-kit` 驗證通過
- [x] 1.4 先寫失敗的測試：[CARDKIT-03][CARDKIT-04][CARDKIT-05][CARDKIT-05a][CARDKIT-05b][CARDKIT-06] 驗證順位輪轉（順／逆時針、跳過非活躍座）、攀升過牌重置、吃墩跟花與王牌判勝、面子／明暗加槓／任意面子數（4 與 5 組）標準胡牌／七對子／`waitingFaces` 聽牌計算、多人同時宣告優先權結算、單人／隊伍分數排名，以及電腦評分確定性擇優與空候選退避；實作 `turn.ts`、`climbing.ts`、`trick.ts`、`meld.ts`、`scoring.ts`、`bot.ts` 並以 `pnpm test packages/card-game-kit` 驗證通過
- [x] 1.5 先寫失敗的測試：[CARDKIT-07][CARDKIT-07a] 驗證 `PlayingCard`、`MahjongTileView`、`CardHand`（單選／多選／停用與無障礙屬性）、`SeatStrip`/`SeatBadge`、`TableCenter`、`ActionBar`、`EventLog`/`useEventLog` 與 `.cgk-*` 樣式（含 `--tap` >= 44px 與 `prefers-reduced-motion`）；實作 `src/ui/index.ts`、`src/ui.css` 與 `src/testing/index.ts`（`verifyCardGameModule`）並以 `pnpm test packages/card-game-kit` 驗證通過

## 2. 套件發佈管線、起步範本與腳手架（完成群組 1 後可與群組 3～5 並行）

- [ ] 2.1 先寫失敗的測試：[PKG-06d] 擴充 `scripts/build-sdk-packages.mjs` 與發佈驗證測試，檢查 `@platform/card-game-kit` 建置順序位於 `game-sdk` 與 `ui-kit` 之後、`emitDeclarations` `paths` 同步包含 `@platform/game-sdk`、`@platform/game-sdk/testing` 與 `@platform/ui-kit`、產出 `@cxyfer/platform-card-game-kit` 發佈目錄（含 `dist/index.{js,d.ts}`、`dist/ui/index.{js,d.ts}`、`dist/ui.css`、`dist/testing/index.{js,d.ts}` 且內部互依為無 `^` 之精確版本 `npm:@cxyfer/platform-*@<ver>`、不含 `workspace:*`），並於獨立隔離暫存目錄透過 `npm:` alias 安裝建置一款測試遊戲套件驗證 `SHARED_MODULES` 相容；執行 `pnpm build:sdk` 與對應測試驗證通過
- [ ] 2.2 先寫失敗的測試：[CARDKIT-08][CARDKIT-08a] 於 `scripts/create-card-game.test.ts` 驗證 `scripts/create-card-game.mjs`（`pnpm new:card-game <id>`，支援選用 `--games-dir <dir>` 輸出至隔離暫存目錄以避免平行測試污染真實 `games/`）能從 `templates/card-game/` 產出四套件新遊戲並於隔離環境通過 `verifyCardGameModule` 與 `buildGamePackage` 套件建置，且對大寫／非法字元、保留路徑（如 `admin`）及既有目錄（如 `sample`）回傳非零退出碼且不留殘留檔；實作 `templates/card-game/`、`scripts/create-card-game.mjs` 與 `package.json` 腳本並驗證測試通過

## 3. 範例遊戲一：`games/big-two` 大老二（完成群組 1 後可與群組 2、4、5 並行）

- [ ] 3.1 先寫失敗的測試：[CARDKIT-09][CARDKIT-09a][CARDKIT-09b] 建立 `games/big-two/rules` 與 `games/big-two/bots` 測試，覆蓋 `big-two/classic@1` 梅花 3 先出、台灣／香港花色排序選項、單張／對子／五張牌型壓制、鐵支與同花順跨牌型壓制非怪物牌型與怪物牌型互比、連續過牌重置、餘牌滿 10 張與持 `2` 倍數罰分零和結算、`resume: 'suspend'`、`verifyCardGameModule`（`SDK-INV-01`～`08` 與隱藏資訊）以及 `easy`/`normal`/`hard` 全電腦完賽；實作 `rules` 與 `bots` 並以 `pnpm test games/big-two` 驗證通過
- [ ] 3.2 建立 `games/big-two/client`（基於 `@platform/card-game-kit/ui` 多選手牌與 `.b2-*` 樣式、繁中／英文雙語文字、`RulesHelp`、`optionFields`）與 `games/big-two/bundle`，驗證 `pnpm --filter @big-two/bundle build` 與雙語鍵完整性測試通過

## 4. 範例遊戲二：`games/mini-bridge` 迷你橋牌（完成群組 1 後可與群組 2、3、5 並行）

- [ ] 4.1 先寫失敗的測試：[CARDKIT-10][CARDKIT-10a] 建立 `games/mini-bridge/rules` 與 `games/mini-bridge/bots` 測試，覆蓋 `mini-bridge/single@1` 2v2 搭檔大牌點決定莊家／明手、合約階段（王牌花色與部分／成局目標）、首攻前後明手手牌動態公開與 `hiddenFacts` 邊界一致性、莊家代打明手、跟花／王牌吃墩、隊伍合約計分、`resume: 'suspend'`、`verifyCardGameModule` 與三級電腦完賽；實作 `rules` 與 `bots` 並以 `pnpm test games/mini-bridge` 驗證通過
- [ ] 4.2 建立 `games/mini-bridge/client`（`.mb-*` 樣式、合約選擇面板、公開明手區、繁中／英文雙語文字、`RulesHelp`）與 `games/mini-bridge/bundle`，驗證 `pnpm --filter @mini-bridge/bundle build` 與雙語鍵完整性測試通過

## 5. 範例遊戲三：`games/mahjong` 麻將（台灣 16 張／日本 13 張立直）（完成群組 1 後可與群組 2、3、4 並行）

- [ ] 5.1 先寫失敗的測試：[CARDKIT-11][CARDKIT-11a][CARDKIT-11b] 建立 `games/mahjong/rules` 與 `games/mahjong/bots` 測試，分別覆蓋：
  - `mahjong/tw16@1`：136 張牌、起手 16 張莊家先摸第 17 張、5 面子＋1 對子胡牌、16 張海底鐵八墩流局、吃／碰／明暗加槓＋牌尾補牌、三家同時回應窗口（胡 > 槓／碰 > 吃與順位決議）、底＋台計分（莊家／門清／自摸／三元刻／風刻／平胡／碰碰胡／混一色／清一色／槓上開花）；
  - `mahjong/jp13@1`：136 張牌＋14 張王牌＋1 張公開寶牌指示牌、起手 13 張莊家先摸第 14 張、4 面子＋1 對子或七對子胡牌、吃／碰／明暗加槓＋牌尾補牌、門清立直宣言與手牌鎖定（含不變聽牌暗槓）、無役不可胡（核心標準役種＋寶牌）、振聽禁止榮胡但允許自摸、流局聽牌／未聽牌罰符結算；
  - 共同驗證：`resume: 'suspend'`、同面暗牌實體唯一隔離、寶牌指示牌公開而其餘 13 張王牌隱藏之 `checkRedaction`、私有摸牌事件遮蔽、`verifyCardGameModule`（確認步數遠低於 `SDK-INV-07` 上限 5000）以及兩規則組的 `easy`/`normal`/`hard` 全電腦完賽；實作 `rules` 與 `bots` 並以 `pnpm test games/mahjong` 驗證通過
- [ ] 5.2 建立 `games/mahjong/client`（基於 `MahjongTileView` 與 `.mj-*` 樣式、`supportsAutopass: true`、副露／寶牌指示牌／立直標記／吃碰槓胡操作列、台型與役種結算摘要、繁中／英文雙語文字、`RulesHelp`）與 `games/mahjong/bundle`，驗證 `pnpm --filter @mahjong/bundle build` 與雙語鍵完整性測試通過

## 6. 平台多遊戲並存整合與全量驗證

- [ ] 6.1 先寫失敗的測試：[CARDKIT-12] 驗證平台同時載入 `sample`、`big-two`、`mini-bridge`、`mahjong` 四款遊戲（`DEV_GAMES[0]` 仍維持 `sample` 不破壞既有測試）、公開設定回傳四款遊戲與正確格式版本、雙語鍵齊全且樣式表按遊戲掛載／卸載隔離；於 `apps/server/package.json` 與 `apps/web/package.json` 的 `devDependencies` 加入 `@big-two/bundle`、`@mini-bridge/bundle`、`@mahjong/bundle`，更新 `apps/server/src/dev-games.ts`、`apps/web/src/dev-games.ts`，同步更新 `apps/server/test/server.test.ts`（`[EXT-01]` 遊戲清單斷言）與 `scripts/docker-smoke.sh`（`bundled` 冒煙檢查），並驗證整合測試通過
- [ ] 6.2 執行完整檢查與建置：`pnpm typecheck && pnpm test && pnpm build && pnpm build:sdk && pnpm contracts:check && pnpm trace` 與 `openspec validate --all --strict`，確認零錯誤、無未覆蓋需求編號且無契約飄移

## Workflow follow-up

- 實作 PR 通過審查並合併後，執行 `openspec archive add-card-game-template` 歸檔本變更，並再次確認 `openspec validate --all --strict` 與 `pnpm trace` 通過。

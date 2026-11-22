# ADR-0005：平台與遊戲分開發佈

- 狀態：已採用（2026-11-15，複核時決定）
- 日期：2026-11-15
- 取代：ADR-0001 的「部署：單一 Docker image」一條；ADR-0001 其餘內容不變

## 背景

ADR-0001 把平台和遊戲打包成同一個 Docker image。程式碼的邊界已經分開：平台的套件不 import 任何遊戲，只有 `apps/server` 與 `apps/web` 各有一個組裝點。可是遊戲在建置時被編進平台的 JS，所以加一款遊戲、改一條規則，都要重建並重新部署整個平台。

我們希望平台和遊戲分開，之後部署比較方便。未來接入的 katan 也在另一個 repo。

## 決定

1. **平台 image 不含任何遊戲。** 遊戲以「遊戲套件」發佈：一個目錄，內含 `manifest.json`、伺服器入口、前端入口與素材。格式見 GAME_MODULE §9。
2. **平台啟動時載入遊戲。** 伺服器掃描 `GAMES_DIR` 底下的每個子目錄，驗證 manifest 後用 `import()` 載入伺服器入口，並註冊到 GameRegistry。電腦 worker 載入同一份清單。
3. **遊戲仍在平台行程內執行。** 對局 actor 同步呼叫規則引擎，延遲和現在一樣。不把遊戲拆成獨立服務。
4. **前端共用模組由平台提供。** `react`、`react-dom`、`react/jsx-runtime`、`@platform/ui-kit` 只有平台那一份，放在全域表 `globalThis.__platformShared`。遊戲建置時，這些 import 會被改成讀這張表；其他相依（包括 `@platform/game-sdk` 的純函式）由遊戲各自打包。
5. **不多一次請求。** 伺服器回傳 `index.html` 時，注入遊戲清單（JSON）、遊戲前端入口的 `modulepreload` 與樣式連結。前端開機時直接讀清單、載入遊戲，不必先問 API。
6. **版本相容。** manifest 的 `format` 必須等於平台的 `SDK_VERSION`。格式不符、manifest 不合法、目錄名稱與 id 不符、缺檔或入口匯出不對時，平台跳過該遊戲並記錄 error，照常啟動。
7. **開發與測試不變。** 沒有設定 `GAMES_DIR` 且不是 production 時，平台直接引用 workspace 內的遊戲原始碼（devDependency）。正式建置的產物不含任何遊戲程式碼。
8. **部署方式。** Dockerfile 分成兩個 stage：`platform` 不含遊戲；`bundled` 是 platform 加上 workspace 內的遊戲，也是預設 target。要分開部署時，用 platform image 加上掛載的遊戲目錄，或在 platform image 上疊一層只放遊戲套件的衍生 image。

## 考慮過的替代方案

| 方案 | 不採用的原因 |
|---|---|
| 遊戲拆成獨立服務（RPC） | 每個指令都要跨網路呼叫規則引擎驗證、套用、投影，P-NFR-01 的 150 ms 預算大半花在往返上；「先寫入再推播」（D-PLAT-02）要跨服務保持一致；電腦策略也要跑規則，得跟著搬過去。只有遊戲用其他語言寫、或來自不受信任的第三方時才值得 |
| 用 import map 共用 React | React 19 沒有官方 ESM 版本，要另外產生列出所有具名匯出的包裝檔，React 升版時還得同步更新。全域表配合 esbuild 的 CommonJS 互通，不必列舉匯出名稱 |
| Module Federation | 需要額外的建置外掛與執行期程式；目前只有一兩款遊戲，規模用不到 |
| 維持單一 image | 加遊戲、改規則都要重建平台，和分開部署的目標衝突 |

## 後果

- 遊戲套件是**受信任的程式碼**：它和平台在同一個行程、擁有同樣的權限。只能載入自己建置或信任來源的套件。
- 共用套件的大版本（React 19、ui-kit 的介面）綁在 `format` 上。升級 React 大版本或改動 ui-kit 介面時要遞增 `format`，所有遊戲重新建置。
- 遊戲更新時，只要替換遊戲目錄並重啟平台，或重建只多一層的衍生 image。
- 舊重播需要的舊規則版本由遊戲套件保留（GAME_MODULE §8）。如果拿掉舊版本，那些對局會在重啟時暫停（D-PLAT-10）。
- 前端開機時多載入一個遊戲入口檔；因為有 modulepreload，它和平台的 JS 並行下載。

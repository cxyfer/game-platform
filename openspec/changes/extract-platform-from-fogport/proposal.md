# Proposal

## Why

ADR-0001 決定以 Fogport 裡的 DDDDD 平台當正式平台，但平台程式碼目前還在 Fogport repo，測試與開發環境也直接拿《霧港》當遊戲。要先讓平台在本 repo 獨立建置、測試、執行，後面的變更（計時可關閉、結算報告、成就、外接遊戲伺服器）才有地方落地。

## What Changes

- 從 Fogport `master`（`e01e8fe`）複製平台程式碼：`apps/server`、`apps/web`、`packages/{platform-core,game-sdk,protocol,ui-kit,game-build}`，以及建置、Docker、Playwright 等設定。
- 不複製《霧港》：`games/fogport/` 與它的模擬腳本、內容資料都不帶過來。
- 新增平台自己的**驗證遊戲**，取代測試與開發環境裡的霧港。它同時用來證明 SDK 不依賴任何特定遊戲。
- 把原本測霧港的平台測試改成測驗證遊戲，測試的意圖不變。
- 改名霧港專屬的預設值，例如資料庫檔名、root 套件名稱、Docker 的資料 volume。
- 建立 CI：型別檢查、測試、建置、`openspec validate`、需求編號的追溯檢查。
- 性別欄位（Fogport P-ID-11）**這次不動**，留給變更 3 一般化。

## Capabilities

### New Capabilities

（無）

### Modified Capabilities

（無）

這個變更不改變平台的可觀察行為，所以設定 `skip_specs: true`。平台現有的行為仍以 `docs/legacy/fogport/` 為素材，等之後的變更改到某個領域時才遷移成 spec。

## Impact

- 本 repo 第一次有程式碼、`package.json`、pnpm workspace 與 CI。
- Fogport 不受影響；Fogport 改成依賴已發佈的 SDK 是另一個變更，在 Fogport repo 進行。
- Docker image：`bundled` target 改成只含驗證遊戲。正式站要上哪些遊戲，之後由部署時掛載的遊戲套件決定。

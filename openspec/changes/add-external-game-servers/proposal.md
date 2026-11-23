# Proposal

## Why

ADR-0002 的第二種接入方式：遊戲自己跑伺服器（動作類，或任何想自己處理對局的遊戲）。平台仍負責帳號、房間、配對、紀錄、成就；對局由遊戲伺服器執行，結束時送回結算報告（ADR-0003）。變更 4 已經建好結算入口，並把外接報告的簽署（REPORT-11）移到這裡。

## What Changes

- 新領域 `ext`：外接遊戲在**啟動時**由描述資料檔註冊（規則版本、各語系字串、規則組、統計鍵、成就、開局通知網址、玩家入口網址、密鑰的環境變數名稱）；描述資料不合法的遊戲被跳過。
- 開局：房間湊齊後平台建立外接對局紀錄、簽章後通知遊戲伺服器；玩家向平台取得簽章的入場憑證，經 bridge（postMessage）交給嵌入的遊戲頁面。
- 報告送入：`POST /api/external/reports`，驗證簽章與開局紀錄（`report` 的 REPORT-11、11a、11b、11c），再走既有的結算入口；結算與對局結束在同一個交易。
- 外接遊戲不能開積分局、不能有電腦座位；沒有觀戰、代打與平台重播（ADR-0002）；逾時沒有報告就由平台作廢。
- 機器可讀的協定契約（zod → JSON Schema、OpenAPI，納入 `contracts:check`），協定有自己的版本號。

## Capabilities

### New Capabilities

- `ext`：外接遊戲伺服器的註冊、開局、入場、報告送入與逾時。

### Modified Capabilities

（無 MODIFIED。`report` 以 ADDED 新增 REPORT-11、11a、11b、11c。）

## Impact

- 資料庫：新增 `external_matches`（migration 0006），外接對局不放進 `matches`（避免被重啟恢復、重播與清除流程誤用）。
- 平台程式碼：外接遊戲載入器、`GameRegistry` 的外接條目、簽章、`ExternalMatches` 服務、`Lobby.start` 的分支、報告送入路由、前端嵌入。
- 契約：新增外接協定（版本 1）；報告契約（`format` 1）與 `SDK_VERSION`（4）都不變。
- 不在範圍內：遠端規則服務（變更 8）、外接遊戲的積分局與電腦座位、觀戰與重播、伺服器註冊的管理介面（設定檔加重啟）。

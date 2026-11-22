# ADR-0001：TypeScript monorepo 與自建遊戲伺服器

- 狀態：已採用（2026-11-22，使用者定稿）
- 日期：2026-11-14

## 背景

我們需要一個能掛載多款遊戲的平台。第一款是有大量隱藏資訊和連鎖回應的卡牌遊戲。未來可能接入的 katan 是 TypeScript 專案：自建 Node 服務，規則引擎是純函式。

## 決定

- pnpm workspace monorepo，全部使用 TypeScript，Node 22 以上
- 伺服器：HTTP 路由用 Hono（Node adapter），WebSocket 用 `ws`，兩者共用同一個 HTTP server；所有輸入用 zod 驗證
- 資料庫：正式環境用 Postgres，開發和小型自架用 SQLite；存取層用 Kysely，兩種方言都支援，migration 也用 Kysely
- 前端：React 19 + Vite；動畫用 Motion；樣式用 CSS Modules 搭配 CSS 變數設計 token
- 測試：vitest 跑單元測試和 fixture，fast-check 跑 property-based 測試，Playwright 跑 E2E 和視覺回歸
- 部署：單一 Docker image（已由 ADR-0005 取代：平台 image 不含遊戲，遊戲以遊戲套件在啟動時載入）

### 目錄配置

```
apps/server            平台服務
apps/web               平台前端外殼
packages/platform-core 身分、房間、對局執行、計時、積分（不認識任何遊戲）
packages/game-sdk      GameModule 合約與測試工具
packages/protocol      wire 協定（zod schema）
packages/ui-kit        設計系統元件
games/fogport/rules    《霧港》規則引擎（純函式）
games/fogport/content  卡牌、人物、身分分配資料
games/fogport/bots     電腦策略
games/fogport/client   遊戲畫面
```

## 考慮過的替代方案

| 方案 | 不採用的原因 |
|---|---|
| boardgame.io | 有內建的 playerView 和 MCTS bot，但維護停滯；連鎖回應窗口、計時、帳號積分都得自己補，架構也跟 katan 不同 |
| Colyseus | 房間和狀態同步很成熟，但同步機制以 schema 差量為主，隱藏資訊要逐欄位 filter，容易漏；指令日誌和重播要另外做 |
| Cloudflare Workers + Durable Objects | 房間 actor 模型很合適，但跟 Docker 自架的決定衝突 |

## 後果

- 房間、計時、重連、持久化都要自己寫、自己測，工作量較大，換來的是完全掌握隱藏資訊流向
- 平台和遊戲共用型別；wire 協定的型別由 zod schema 推導

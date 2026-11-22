# syntax=docker/dockerfile:1.7
# 平台與遊戲分開發佈（ADR-0005）：
#   platform：只有平台（伺服器＋前端外殼），遊戲從 GAMES_DIR 載入，可以用 volume 掛進來
#   bundled ：platform 再加上這個 repo 內所有遊戲的遊戲套件（預設 target）

FROM node:24-bookworm-slim AS build
# better-sqlite3／argon2 沒有預編譯檔時需要工具鏈
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@10.28.0
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile
# 建置前端外殼、伺服器，以及 games/*/bundle 的遊戲套件（收集到 dist/games/）
RUN pnpm build
# 執行階段相依只有原生模組（build.mjs 產生的 dist/package.json）
RUN cd apps/server/dist && npm install --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim AS platform
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    DATABASE_URL=sqlite:/data/platform.db \
    WEB_DIST=/app/web \
    GAMES_DIR=/app/games
WORKDIR /app
COPY --from=build /src/apps/server/dist/ ./server/
COPY --from=build /src/apps/web/dist/ ./web/
RUN mkdir -p /data /app/games && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# 伺服器自己處理 SIGTERM（停止收新指令、寫入快照後結束）
STOPSIGNAL SIGTERM
CMD ["node", "--enable-source-maps", "server/main.js"]

FROM platform AS bundled
# 遊戲套件只有 JS、CSS 與 manifest；平台啟動時載入（GAME_MODULE §9）
COPY --from=build /src/dist/games/ /app/games/

import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { jsonLogger } from '@platform/core';
import { createPlatformServer } from './app';
import { loadConfig } from './config';
import { DEV_GAMES } from './dev-games';

const log = jsonLogger;

async function main() {
  const config = loadConfig();
  if (config.env.BOT_WORKERS === undefined) {
    // 預設保留一個核心給主執行緒，最多 4 個 worker
    config.env.BOT_WORKERS = Math.max(1, Math.min(4, availableParallelism() - 1));
  }
  if (config.env.WEB_DIST === undefined) {
    // src/ 與 dist/ 都在 apps/server 底下，前端建置輸出在 apps/web/dist
    const guess = fileURLToPath(new URL('../../web/dist', import.meta.url));
    if (existsSync(guess)) config.env.WEB_DIST = guess;
  }
  if (config.env.GAMES_DIR === undefined && !DEV_GAMES) {
    // 建置後的伺服器不含遊戲（ADR-0005）；本機執行時找 pnpm build:games 收集的 dist/games。
    // 開發模式（tsx）有 workspace 遊戲可用，不猜，避免用到舊的建置產物
    const guess = fileURLToPath(new URL('../../../dist/games', import.meta.url));
    if (existsSync(guess)) config.env.GAMES_DIR = guess;
  }
  const server = await createPlatformServer({ config, log });
  const port = await server.listen();
  log.info('server listening', { port, origin: config.env.PUBLIC_ORIGIN, env: config.env.NODE_ENV });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutting down', { signal });
    const force = setTimeout(() => {
      log.error('shutdown timed out');
      process.exit(1);
    }, 15_000);
    force.unref();
    try {
      await server.close();
      log.info('shutdown complete');
      process.exit(0);
    } catch (e) {
      log.error('shutdown failed', { error: String(e) });
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

process.on('unhandledRejection', (e) => log.error('unhandled rejection', { error: String((e as Error)?.stack ?? e) }));

main().catch((e) => {
  log.error('startup failed', { error: String((e as Error)?.stack ?? e) });
  process.exit(1);
});

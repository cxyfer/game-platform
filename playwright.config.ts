import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// 端到端測試跑在建置後的伺服器上（先 pnpm build）；每次用全新的 SQLite
const PORT = Number(process.env.E2E_PORT ?? 3210);
const DATA = mkdtempSync(join(tmpdir(), 'platform-e2e-'));
// 本機已有其他版本的 Chromium 時，可用 PW_CHROMIUM_PATH 指定執行檔，省下 playwright install
const executablePath = process.env.PW_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'zh-TW',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], launchOptions: { executablePath } } },
    { name: 'mobile', use: { ...devices['Pixel 7'], launchOptions: { executablePath } } },
  ],
  webServer: {
    command: 'node apps/server/dist/main.js',
    url: `http://localhost:${PORT}/healthz`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      NODE_ENV: 'development',
      PORT: String(PORT),
      PUBLIC_ORIGIN: `http://localhost:${PORT}`,
      DATABASE_URL: `sqlite:${join(DATA, 'e2e.db')}`,
      DATA_DIR: DATA,
      WEB_DIST: 'apps/web/dist',
      // 走正式的遊戲套件載入路徑（ADR-0005）
      GAMES_DIR: 'dist/games',
      MAIL_TO_LOG: 'true',
      BOT_WORKERS: '1',
    },
  },
});

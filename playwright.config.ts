import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// 端到端測試跑在建置後的伺服器上（先 pnpm build）；每次用全新的 SQLite
const PORT = Number(process.env.E2E_PORT ?? 3210);
const EXT_PORT = Number(process.env.E2E_EXT_PORT ?? 3211);
const SMTP_PORT = Number(process.env.E2E_SMTP_PORT ?? 3212);
const MAIL_HTTP_PORT = Number(process.env.E2E_MAIL_HTTP_PORT ?? 3213);
const EXT_SECRET = 'e2e-secret-'.padEnd(40, 'x');
const DATA = mkdtempSync(join(tmpdir(), 'platform-e2e-'));
// 假外接遊戲 arena 的描述資料（ADR-0002 方式二）：平台啟動時讀這個檔
const EXTERNAL_FILE = join(DATA, 'external-games.json');
writeFileSync(
  EXTERNAL_FILE,
  JSON.stringify([
    {
      protocol: 1,
      id: 'arena',
      rulesVersion: '1',
      startUrl: `http://localhost:${EXT_PORT}/platform/start`,
      playUrl: `http://localhost:${EXT_PORT}/play`,
      secretEnv: 'EXT_SECRET_ARENA',
      rulesets: [{ id: 'arena/ffa@1', family: 'arena/ffa', nameKey: 'arena.ffa', seats: { min: 2, max: 2 } }],
      statKeys: [{ key: 'kills', kind: 'number', labelKey: 'arena.kills' }],
      achievements: [],
      messages: { 'zh-TW': { 'arena.ffa': '混戰', 'arena.kills': '擊倒' }, en: { 'arena.ffa': 'Free for all', 'arena.kills': 'Kills' } },
    },
  ]),
);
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
  webServer: [
    {
      command: 'node e2e/support/fake-external-game.mjs',
      url: `http://localhost:${EXT_PORT}/matches`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { E2E_EXT_PORT: String(EXT_PORT), E2E_PLATFORM_URL: `http://localhost:${PORT}`, EXT_SECRET_ARENA: EXT_SECRET },
    },
    {
      // 假 SMTP 收信箱：讓 e2e 能走完整的 Email 註冊與驗證（測試以 HTTP 取回最新一封信）
      command: 'node e2e/support/smtp-sink.mjs',
      url: `http://localhost:${MAIL_HTTP_PORT}/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: { E2E_SMTP_PORT: String(SMTP_PORT), E2E_MAIL_HTTP_PORT: String(MAIL_HTTP_PORT) },
    },
    {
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
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: String(SMTP_PORT),
        BOT_WORKERS: '1',
        // 所有測試都從 localhost 連線、共用同一個 IP 的限流額度（WebSocket 每分鐘 30 次、訪客建立每分鐘 20 次），
        // 測試一多就會被回 429；限流本身由伺服器測試涵蓋
        RATE_LIMIT_SCALE: '50',
        EXTERNAL_GAMES_FILE: EXTERNAL_FILE,
        EXT_SECRET_ARENA: EXT_SECRET,
      },
    },
  ],
});

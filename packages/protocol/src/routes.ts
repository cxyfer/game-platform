/**
 * 平台佔用的網址第一段（D-PLAT-37）。遊戲放在 `/<gameId>`，所以遊戲 id 不能用這些名字：
 * 伺服器載入遊戲套件時會拒絕撞名的套件。前端外殼新增頂層路由時要一併加進來
 * （apps/web 的 routes.test 會檢查）。
 */
export const PLATFORM_PATHS = [
  // 伺服器
  'api',
  'ws',
  'games',
  'assets',
  'healthz',
  // 前端外殼
  'room',
  'join',
  'leaderboard',
  'u',
  'profile',
  'replay',
  'login',
  'register',
  'forgot',
  'reset',
  'verify',
  'rules',
  'admin',
  'dev',
] as const;

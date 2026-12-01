import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';

/** 所有設定都走環境變數（SPEC §13） */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  /** 平台名稱：頂欄、頁面標題、信件寄件人與主旨都用它（D-PLAT-36）；開發與正式環境可以設不同名字 */
  PLATFORM_NAME: z.string().trim().min(1).max(40).default('DDDDD'),
  /** `sqlite:./data/platform.db`、`postgres://…`；沒有前綴且以 .db 結尾也視為 SQLite */
  DATABASE_URL: z.string().default('sqlite:./data/platform.db'),
  /** 對外網址：OAuth callback、信件連結、Origin 檢查都以它為準 */
  PUBLIC_ORIGIN: z.url().default('http://localhost:5173'),
  /** 額外允許的 Origin（逗號分隔），例如直接連 3000 埠測試 */
  ALLOWED_ORIGINS: z.string().default(''),
  /** 32 bytes，hex 或 base64；production 必填 */
  SEED_ENCRYPTION_KEY: z.string().optional(),
  OAUTH_GOOGLE_CLIENT_ID: z.string().optional(),
  OAUTH_GOOGLE_CLIENT_SECRET: z.string().optional(),
  OAUTH_DISCORD_CLIENT_ID: z.string().optional(),
  OAUTH_DISCORD_CLIENT_SECRET: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().default(587),
  SMTP_SECURE: z.stringbool().default(false),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  /** 不設就用 `<PLATFORM_NAME> <no-reply@<PUBLIC_ORIGIN 的主機名>>` */
  SMTP_FROM: z.string().optional(),
  /** 沒有 SMTP 時把信件印到 log（預設只在非 production 開啟，D-PLAT-16） */
  MAIL_TO_LOG: z.stringbool().optional(),
  /** 已驗證的這些 Email 會被設成管理員（逗號分隔） */
  ADMIN_EMAILS: z.string().default(''),
  /** 這些 OAuth 帳號會被設成管理員（逗號分隔，每項 `google:<穩定 id>` 或 `discord:<穩定 id>`，ID-12b） */
  ADMIN_OAUTH: z.string().default(''),
  /** 在反向代理後面時，信任 X-Forwarded-For 取得用戶端 IP */
  TRUST_PROXY: z.stringbool().default(false),
  /** 信任的反向代理層數 N（ID-09b）：取 X-Forwarded-For 由右往左第 N 個；只在 TRUST_PROXY=true 時有效 */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(1).max(10).default(1),
  /**
   * 限流額度的倍率（訪客建立、登入類、建房、檢舉、WebSocket 連線，以及 ID-09d／09e 的帳號信件上限：
   * 每個申請者對每個信箱 60 秒 1 封、每小時 3 封、每天 5 封，每個信箱每天 20 封，也一起放大）；預設 1。
   * 端到端測試全部來自同一個 IP，要調高
   */
  RATE_LIMIT_SCALE: z.coerce.number().positive().default(1),
  BOT_WORKERS: z.coerce.number().int().min(0).max(32).optional(),
  /** 前端建置輸出；存在時由伺服器直接提供靜態檔 */
  WEB_DIST: z.string().optional(),
  /** 遊戲套件目錄，每個子目錄一款遊戲（ADR-0005）；開發時不設就直接用 workspace 內的遊戲 */
  GAMES_DIR: z.string().optional(),
  /** 外接遊戲的描述資料檔（JSON 陣列，EXT-01）；密鑰放在描述資料指定的環境變數，不進檔案 */
  EXTERNAL_GAMES_FILE: z.string().optional(),
  /** 外接對局開局後這麼久沒有報告就由平台作廢（EXT-09），預設 24 小時 */
  EXTERNAL_MATCH_TTL_HOURS: z.coerce.number().positive().default(24),
  /** 開局通知的逾時（EXT-04a） */
  EXTERNAL_START_TIMEOUT_MS: z.coerce.number().int().min(100).default(5000),
  /** 暫存的對局保存幾天，過期由平台作廢（MATCH-35），預設 30 天 */
  SUSPEND_TTL_DAYS: z.coerce.number().positive().default(30),
  DATA_DIR: z.string().default('./data'),
});

export type Env = Omit<z.infer<typeof schema>, 'SMTP_FROM'> & { SMTP_FROM: string };

export interface Config {
  env: Env;
  production: boolean;
  allowedOrigins: Set<string>;
  secureCookies: boolean;
  seedKey: string;
  adminEmails: string[];
  /** 管理員 OAuth 帳號：provider 與憑證的 subject（ID-12b） */
  adminOAuth: AdminOAuth[];
  mailToLog: boolean;
}

export interface AdminOAuth {
  provider: 'google' | 'discord';
  subject: string;
}

/**
 * 解析 `ADMIN_OAUTH`（design Decision 10）：逐項 trim、空項目忽略；以第一個 `:` 切開，
 * provider 只接受小寫的 google、discord，id 不可為空。格式錯誤就丟錯，讓啟動失敗（ID-12b）
 */
function parseAdminOAuth(raw: string): AdminOAuth[] {
  const out: AdminOAuth[] = [];
  for (const item of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
    const at = item.indexOf(':');
    const provider = at < 0 ? item : item.slice(0, at);
    const subject = at < 0 ? '' : item.slice(at + 1);
    if ((provider !== 'google' && provider !== 'discord') || !subject) {
      throw new Error(`invalid environment: ADMIN_OAUTH: "${item}" must be google:<id> or discord:<id>`);
    }
    out.push({ provider, subject });
  }
  return out;
}

export function loadConfig(raw: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`invalid environment: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  const env = parsed.data;
  const production = env.NODE_ENV === 'production';
  const publicOrigin = new URL(env.PUBLIC_ORIGIN).origin;
  const allowedOrigins = new Set([publicOrigin, ...env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)]);
  return {
    env: { ...env, PUBLIC_ORIGIN: publicOrigin, SMTP_FROM: env.SMTP_FROM ?? `${JSON.stringify(env.PLATFORM_NAME)} <no-reply@${new URL(publicOrigin).hostname}>` },
    production,
    allowedOrigins,
    secureCookies: publicOrigin.startsWith('https://'),
    seedKey: resolveSeedKey(env, production),
    adminEmails: env.ADMIN_EMAILS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    adminOAuth: parseAdminOAuth(env.ADMIN_OAUTH),
    mailToLog: env.MAIL_TO_LOG ?? !production,
  };
}

/**
 * production 必須提供金鑰；開發環境沒有提供時，產生一把存在資料夾裡，
 * 重啟後還能解開舊對局的 seed（D-PLAT-19）。
 */
function resolveSeedKey(env: z.infer<typeof schema>, production: boolean): string {
  if (env.SEED_ENCRYPTION_KEY) return env.SEED_ENCRYPTION_KEY;
  if (production) throw new Error('SEED_ENCRYPTION_KEY is required in production (32 bytes, hex or base64)');
  if (env.NODE_ENV === 'test') return '00'.repeat(32);
  const file = resolve(env.DATA_DIR, '.seed-key');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  mkdirSync(dirname(file), { recursive: true });
  const key = randomBytes(32).toString('hex');
  writeFileSync(file, key, { mode: 0o600 });
  return key;
}

import { z } from 'zod';

/**
 * 外接遊戲伺服器協定的版本（EXT-12）。與結算報告的 `format`、遊戲套件的 `SDK_VERSION` 各自獨立：
 * 協定改變（描述資料、開局通知、入場憑證、簽章方式）要遞增，平台拒絕不支援的版本。
 */
export const EXTERNAL_PROTOCOL_VERSION = 1;

/** 簽章相關的 HTTP 標頭（EXT-06）；雙向相同：平台通知遊戲伺服器、遊戲伺服器送報告給平台 */
export const EXTERNAL_HEADERS = { server: 'x-platform-server', timestamp: 'x-platform-timestamp', signature: 'x-platform-signature' } as const;

const text = z.string().min(1).max(64);

const condition = z.union([z.strictObject({ result: z.enum(['win', 'loss', 'draw']) }), z.strictObject({ stat: text, equals: text })]);

const achievement = z.strictObject({
  id: text,
  nameKey: text,
  descriptionKey: text,
  categories: z.array(z.enum(['versus', 'other'])).min(1),
  counter: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('count'), when: condition.optional() }),
    z.strictObject({ kind: z.literal('sum'), stat: text }),
    z.strictObject({ kind: z.literal('best'), stat: text }),
    z.strictObject({ kind: z.literal('streak'), when: condition }),
  ]),
  tiers: z.array(z.number().positive()).min(1),
});

const strings = z.record(z.string().min(1), z.string());

/**
 * 外接遊戲的描述資料（EXT-01）：平台啟動時從描述資料檔載入。形狀在這裡；語意檢查（id 撞名、密鑰、字串涵蓋、
 * 統計鍵與成就宣告的合法性）在載入時做，見平台核心的 `loadExternalGames`。
 * 外接遊戲沒有前端 bundle，所以自帶繁中與英文的顯示字串。密鑰不放在這裡，只寫環境變數的名稱。
 */
export const externalGameDescriptor = z.strictObject({
  protocol: z.literal(EXTERNAL_PROTOCOL_VERSION),
  /** 與託管遊戲相同的格式；也是網址的一段，不能與平台路徑撞名 */
  id: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
  rulesVersion: text,
  /** 開局通知的網址（平台 → 遊戲伺服器，POST，簽章） */
  startUrl: z.url(),
  /** 玩家頁面的網址：嵌入對局頁面，入場憑證經 bridge 交給它（EXT-13） */
  playUrl: z.url(),
  /** 保存共用密鑰的環境變數名稱；至少 32 字元 */
  secretEnv: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  rulesets: z
    .array(
      z.strictObject({
        id: text,
        family: text,
        nameKey: text,
        seats: z.strictObject({ min: z.int().min(1), max: z.int().min(1) }).refine((s) => s.max >= s.min, 'seats.max must be at least seats.min'),
      }),
    )
    .min(1),
  statKeys: z.array(z.strictObject({ key: text, kind: z.enum(['category', 'number']), labelKey: text })).default([]),
  achievements: z.array(achievement).default([]),
  messages: z.strictObject({ 'zh-TW': strings, en: strings }),
});
export type ExternalGameDescriptor = z.infer<typeof externalGameDescriptor>;

/** 開局通知（EXT-04）：平台 → 遊戲伺服器。外接遊戲沒有電腦座位，座位名單只有真人 */
export const externalStartRequest = z.strictObject({
  protocol: z.literal(EXTERNAL_PROTOCOL_VERSION),
  matchId: text,
  gameId: text,
  rulesVersion: text,
  rulesetId: text,
  options: z.unknown(),
  category: z.enum(['versus', 'other']),
  startedAt: z.int().min(0),
  /** 這個時間之前沒有報告，平台會把對局作廢（EXT-09） */
  expiresAt: z.int().min(0),
  seats: z.array(z.strictObject({ seat: z.int().min(0), userId: text, name: z.string() })).min(1),
});
export type ExternalStartRequest = z.infer<typeof externalStartRequest>;

/** 入場憑證的內容（EXT-05）：`base64url(JSON)` 加 `.` 加 HMAC；遊戲伺服器用同一把密鑰驗證 */
export const externalEntryClaims = z.strictObject({
  v: z.literal(1),
  matchId: text,
  userId: text,
  seat: z.int().min(0),
  /** 到期時間（毫秒） */
  exp: z.int().min(0),
});
export type ExternalEntryClaims = z.infer<typeof externalEntryClaims>;

export const externalReportResponse = z.strictObject({
  ok: z.literal(true),
  /** 結算序號（REPORT-12） */
  seq: z.int().min(1),
  /** 相同內容的報告重送時為 true（REPORT-05） */
  duplicate: z.boolean(),
});
export type ExternalReportResponse = z.infer<typeof externalReportResponse>;

/** 報告送入的錯誤碼；回應是 `{ error: <碼> }` */
export const EXTERNAL_ERROR_CODES = [
  'unknown-server',
  'bad-signature',
  'stale-timestamp',
  'bad-request',
  'unsupported-format',
  'bad-report',
  'undeclared-stat',
  'report-conflict',
  'match-not-found',
  'match-closed',
  'wrong-server',
  'report-mismatch',
  'ranked-not-allowed',
] as const;
export const externalError = z.strictObject({ error: z.enum(EXTERNAL_ERROR_CODES) });
export type ExternalErrorCode = (typeof EXTERNAL_ERROR_CODES)[number];

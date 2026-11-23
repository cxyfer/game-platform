import { createHmac, timingSafeEqual } from 'node:crypto';
import { EXTERNAL_HEADERS, externalEntryClaims, type ExternalEntryClaims } from '@platform/protocol';

/** 簽章與現在的時間差上限（EXT-06） */
export const SIGNATURE_WINDOW_MS = 5 * 60_000;

const mac = (secret: string, data: string | Uint8Array): Buffer => createHmac('sha256', secret).update(data).digest();

/**
 * 簽章：HMAC-SHA256，對象是 `<時間戳>.<原始內容位元組>`（EXT-06）。對原始位元組計算，不對重新序列化的 JSON 計算：
 * 簽章者與驗證者看到的位元組必須相同，重新排版也算改動。
 */
export function sign(secret: string, timestamp: number, body: string | Uint8Array): string {
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  return `sha256=${mac(secret, Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), bytes])).toString('hex')}`;
}

/** 平台送出請求（開局通知）時帶的標頭 */
export function signedHeaders(serverId: string, secret: string, timestamp: number, body: string | Uint8Array): Record<string, string> {
  return { [EXTERNAL_HEADERS.server]: serverId, [EXTERNAL_HEADERS.timestamp]: String(timestamp), [EXTERNAL_HEADERS.signature]: sign(secret, timestamp, body) };
}

export type AuthResult = { ok: true; serverId: string } | { ok: false; code: 'unknown-server' | 'bad-signature' | 'stale-timestamp' };

const safeEqual = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * 驗證外接伺服器送來的請求（EXT-06）：伺服器已註冊、簽章正確、時間戳在窗口內。
 * 順序固定：先驗簽章再看時間戳，簽章無效的請求拿不到「時間戳是否過期」這類資訊。
 */
export function authenticate(opts: { headers: (name: string) => string | undefined; body: string | Uint8Array; now: number; secretOf: (serverId: string) => string | undefined }): AuthResult {
  const serverId = opts.headers(EXTERNAL_HEADERS.server);
  const secret = serverId ? opts.secretOf(serverId) : undefined;
  if (!serverId || !secret) return { ok: false, code: 'unknown-server' };
  const ts = opts.headers(EXTERNAL_HEADERS.timestamp);
  const given = opts.headers(EXTERNAL_HEADERS.signature);
  const timestamp = ts !== undefined && /^\d{1,16}$/.test(ts) ? Number(ts) : NaN;
  if (!given || Number.isNaN(timestamp) || !safeEqual(given, sign(secret, timestamp, opts.body))) return { ok: false, code: 'bad-signature' };
  if (Math.abs(opts.now - timestamp) > SIGNATURE_WINDOW_MS) return { ok: false, code: 'stale-timestamp' };
  return { ok: true, serverId };
}

/** 簽發入場憑證（EXT-05）：`base64url(JSON)` 加 `.` 加 HMAC；遊戲伺服器用同一把密鑰驗證 */
export function issueEntry(secret: string, claims: ExternalEntryClaims): string {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  return `${payload}.${mac(secret, payload).toString('base64url')}`;
}

/** 驗證入場憑證：簽章正確、格式正確、未到期才回傳內容（到期時間當下仍有效） */
export function verifyEntry(secret: string, token: string, now: number): ExternalEntryClaims | null {
  const [payload, given, ...rest] = token.split('.');
  if (!payload || !given || rest.length) return null;
  if (!safeEqual(given, mac(secret, payload).toString('base64url'))) return null;
  try {
    const claims = externalEntryClaims.safeParse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
    return claims.success && claims.data.exp >= now ? claims.data : null;
  } catch {
    return null;
  }
}

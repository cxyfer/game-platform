import { EXTERNAL_HEADERS } from '@platform/protocol';
import { describe, expect, it } from 'vitest';
import { authenticate, issueEntry, SIGNATURE_WINDOW_MS, sign, signedHeaders, verifyEntry } from './external-auth';

const SECRET = 'k'.repeat(32);
const secretOf = (id: string) => (id === 'arena' ? SECRET : undefined);
const NOW = 1_700_000_000_000;

const request = (over: { id?: string; secret?: string; ts?: number; body?: string; sent?: string } = {}) => {
  const body = over.body ?? '{"a":1}';
  const headers = signedHeaders(over.id ?? 'arena', over.secret ?? SECRET, over.ts ?? NOW, body);
  const h = new Map(Object.entries(headers));
  return { headers: (n: string) => h.get(n), body: over.sent ?? body };
};
const check = (r: ReturnType<typeof request>, now = NOW) => authenticate({ ...r, now, secretOf });

describe('伺服器之間的簽章（EXT-06）', () => {
  it('[EXT-06] 正確的簽章通過，回傳伺服器 id；簽章是 sha256=<hex>', () => {
    expect(check(request())).toEqual({ ok: true, serverId: 'arena' });
    expect(sign(SECRET, NOW, 'x')).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(sign(SECRET, NOW, 'x')).toBe(sign(SECRET, NOW, new TextEncoder().encode('x')));
  });

  it('[EXT-06] 簽章對原始內容計算：內容被改動，或只是重新排版（空白、鍵順序）都不通過', () => {
    expect(check(request({ sent: '{"a":2}' }))).toEqual({ ok: false, code: 'bad-signature' });
    expect(check(request({ body: '{"a":1,"b":2}', sent: '{"b":2,"a":1}' }))).toEqual({ ok: false, code: 'bad-signature' });
    expect(check(request({ body: '{"a":1}', sent: '{ "a": 1 }' }))).toEqual({ ok: false, code: 'bad-signature' });
  });

  it('[EXT-06] 錯誤的密鑰、未註冊的伺服器、缺少標頭都被拒絕', () => {
    expect(check(request({ secret: 'z'.repeat(32) }))).toEqual({ ok: false, code: 'bad-signature' });
    expect(check(request({ id: 'ghost' }))).toEqual({ ok: false, code: 'unknown-server' });
    const noHeaders = { headers: () => undefined, body: '{}' };
    expect(check(noHeaders)).toEqual({ ok: false, code: 'unknown-server' });
    const r = request();
    expect(check({ ...r, headers: (n) => (n === EXTERNAL_HEADERS.signature ? undefined : r.headers(n)) })).toEqual({ ok: false, code: 'bad-signature' });
    expect(check({ ...r, headers: (n) => (n === EXTERNAL_HEADERS.timestamp ? 'abc' : r.headers(n)) })).toEqual({ ok: false, code: 'bad-signature' });
  });

  it('[EXT-06] 時間戳與現在相差超過 5 分鐘（過去或未來）被拒絕，剛好 5 分鐘通過；簽章無效時優先回報簽章錯誤', () => {
    expect(SIGNATURE_WINDOW_MS).toBe(5 * 60_000);
    expect(check(request({ ts: NOW - SIGNATURE_WINDOW_MS }))).toMatchObject({ ok: true });
    expect(check(request({ ts: NOW - SIGNATURE_WINDOW_MS - 1 }))).toEqual({ ok: false, code: 'stale-timestamp' });
    expect(check(request({ ts: NOW + SIGNATURE_WINDOW_MS + 1 }))).toEqual({ ok: false, code: 'stale-timestamp' });
    expect(check(request({ ts: NOW - SIGNATURE_WINDOW_MS - 1, secret: 'z'.repeat(32) }))).toEqual({ ok: false, code: 'bad-signature' });
  });
});

describe('入場憑證（EXT-05）', () => {
  const claims = { v: 1 as const, matchId: 'm1', userId: 'u1', seat: 2, exp: NOW + 60_000 };

  it('[EXT-05] 遊戲伺服器用自己的密鑰驗證憑證，取回對局、使用者、座位與到期時間', () => {
    const token = issueEntry(SECRET, claims);
    expect(token).toMatch(/^[\w-]+\.[\w-]+$/);
    expect(verifyEntry(SECRET, token, NOW)).toEqual(claims);
  });

  it('[EXT-05] 密鑰不同、內容被改、格式錯誤、已經到期的憑證都驗證不過', () => {
    const token = issueEntry(SECRET, claims);
    expect(verifyEntry('z'.repeat(32), token, NOW)).toBeNull();
    const [payload, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ ...claims, seat: 0 })).toString('base64url');
    expect(verifyEntry(SECRET, `${forged}.${mac}`, NOW)).toBeNull();
    expect(verifyEntry(SECRET, `${payload}`, NOW)).toBeNull();
    expect(verifyEntry(SECRET, 'not a token', NOW)).toBeNull();
    expect(verifyEntry(SECRET, '', NOW)).toBeNull();
    expect(verifyEntry(SECRET, token, claims.exp + 1)).toBeNull();
    expect(verifyEntry(SECRET, token, claims.exp)).toEqual(claims);
  });
});

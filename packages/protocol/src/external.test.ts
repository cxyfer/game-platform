import { describe, expect, it } from 'vitest';
import { EXTERNAL_PROTOCOL_VERSION, externalEntryClaims, externalGameDescriptor, externalReportResponse, externalStartRequest } from './external';

const descriptor = () => ({
  protocol: EXTERNAL_PROTOCOL_VERSION,
  id: 'arena',
  rulesVersion: '1',
  startUrl: 'https://arena.example/platform/start',
  playUrl: 'https://arena.example/play',
  secretEnv: 'EXT_SECRET_ARENA',
  rulesets: [{ id: 'arena/ffa@1', family: 'arena/ffa', nameKey: 'arena.ffa', seats: { min: 2, max: 8 } }],
  statKeys: [{ key: 'kills', kind: 'number', labelKey: 'arena.kills' }],
  achievements: [{ id: 'slayer', nameKey: 'arena.ach.slayer', descriptionKey: 'arena.ach.slayer.desc', categories: ['versus'], counter: { kind: 'sum', stat: 'kills' }, tiers: [10, 100] }],
  messages: { 'zh-TW': { 'arena.ffa': '混戰' }, en: { 'arena.ffa': 'Free for all' } },
});

describe('外接遊戲的協定（EXT-12）', () => {
  it('[EXT-12] 協定版本是 1；描述資料宣告其他版本時不通過', () => {
    expect(EXTERNAL_PROTOCOL_VERSION).toBe(1);
    expect(externalGameDescriptor.safeParse(descriptor()).success).toBe(true);
    expect(externalGameDescriptor.safeParse({ ...descriptor(), protocol: 2 }).success).toBe(false);
    const { protocol: _p, ...none } = descriptor();
    expect(externalGameDescriptor.safeParse(none).success).toBe(false);
  });

  it('[EXT-01a] 描述資料的形狀：id、密鑰環境變數名稱、網址、座位數、多餘的欄位都有限制', () => {
    const bad = (patch: Record<string, unknown>) => externalGameDescriptor.safeParse({ ...descriptor(), ...patch }).success;
    expect(bad({ id: 'Arena' })).toBe(false);
    expect(bad({ id: 'a' })).toBe(false);
    expect(bad({ secretEnv: 'lower' })).toBe(false);
    expect(bad({ startUrl: 'not a url' })).toBe(false);
    expect(bad({ rulesets: [] })).toBe(false);
    expect(bad({ rulesets: [{ id: 'x', family: 'x', nameKey: 'x', seats: { min: 3, max: 2 } }] })).toBe(false);
    expect(bad({ extra: 1 })).toBe(false);
    expect(bad({ messages: { 'zh-TW': {} } })).toBe(false);
  });

  it('[EXT-12] 開局通知、入場憑證內容、報告送入的回應', () => {
    const start = { protocol: 1, matchId: 'm1', gameId: 'arena', rulesVersion: '1', rulesetId: 'arena/ffa@1', options: {}, category: 'versus', startedAt: 1, expiresAt: 2, seats: [{ seat: 0, userId: 'u1', name: 'A' }] };
    expect(externalStartRequest.safeParse(start).success).toBe(true);
    expect(externalStartRequest.safeParse({ ...start, protocol: 9 }).success).toBe(false);
    expect(externalEntryClaims.safeParse({ v: 1, matchId: 'm1', userId: 'u1', seat: 0, exp: 5 }).success).toBe(true);
    expect(externalReportResponse.safeParse({ ok: true, seq: 3, duplicate: false }).success).toBe(true);
  });
});

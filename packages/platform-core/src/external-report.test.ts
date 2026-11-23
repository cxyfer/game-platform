import type { MatchReport, RoomSettings } from '@platform/protocol';
import { sql } from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import { ExternalError } from './external-matches';
import { profileOf, replayOf } from './records';
import { guest, makeReport, Recorder, registerArena, settleNow, world, type World } from './testkit';

const arena = (): RoomSettings => ({ gameId: 'arena', rulesetId: 'arena/ffa@1', seats: 2, visibility: 'public', ranked: false, timing: 'standard', windowMode: 'standard', botFill: null, spectators: true, gameOptions: {} });

/** 兩位玩家入座、準備並由房主開始的外接對局 */
async function startMatch(w: World) {
  const users = [await guest(w), await guest(w)];
  const room = await w.lobby.create(users[0]!, arena());
  for (const u of users) w.lobby.join(room.id, u, new Recorder(u.id));
  for (const u of users) await w.lobby.ready(room.id, u.id, true);
  const matchId = await w.lobby.start(room.id, users[0]!.id);
  return { room, users, matchId };
}

type Started = Awaited<ReturnType<typeof startMatch>>;

/** 與開局紀錄一致的報告；`over` 覆寫欄位以製造各種不一致 */
function reportOf(m: Started, w: World, over: Partial<MatchReport> = {}): MatchReport {
  return {
    format: 1,
    matchId: m.matchId,
    gameId: 'arena',
    rulesVersion: '1',
    rulesetId: 'arena/ffa@1',
    options: {},
    startedAt: w.clock.now(),
    endedAt: w.clock.now() + 60_000,
    endReason: 'completed',
    ranked: false,
    ladder: null,
    category: 'versus',
    seats: m.users.map((u, seat) => ({ seat, participant: { kind: 'user' as const, userId: u.id }, result: seat === 0 ? ('win' as const) : ('loss' as const), team: `p${seat}`, stats: { kills: seat === 0 ? 12 : 3 } })),
    ...over,
  };
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ExternalError);
    return (e as ExternalError).code;
  }
  return 'ok';
};

const count = async (w: World, table: 'match_reports' | 'report_seats' | 'achievement_progress' | 'achievement_unlocks' | 'rating_events') => (await w.db.selectFrom(table).selectAll().execute()).length;
const statusOf = async (w: World, id: string) => (await w.db.selectFrom('external_matches').select('status').where('id', '=', id).executeTakeFirstOrThrow()).status;
const nothingWritten = async (w: World, m: Started) => {
  expect(await count(w, 'match_reports')).toBe(0);
  expect(await count(w, 'report_seats')).toBe(0);
  expect(await count(w, 'achievement_progress')).toBe(0);
  expect(await count(w, 'rating_events')).toBe(0);
  expect(await statusOf(w, m.matchId)).toBe('playing');
};

describe('外接報告送入（EXT-07）', () => {
  it('[EXT-07] 被指派的伺服器送入一致的報告：結算戰績與成就、對局結束、房間結束對局；重送回傳相同序號並標示重複', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    const report = reportOf(m, w);

    const first = await w.external.acceptReport('arena', report);
    expect(first).toEqual({ seq: expect.any(Number), duplicate: false });
    expect(await statusOf(w, m.matchId)).toBe('finished');
    expect(await w.db.selectFrom('match_reports').select(['game_id', 'category', 'void', 'seq']).executeTakeFirstOrThrow()).toMatchObject({ game_id: 'arena', category: 'versus', void: 0, seq: first.seq });
    expect(await count(w, 'report_seats')).toBe(2);
    // 座位 0 擊倒 12 次，達到「殺手」第一級（累計 10）
    const unlocked = await w.db.selectFrom('achievement_unlocks').select(['user_id', 'achievement_id', 'tier']).where('achievement_id', '=', 'arena:slayer').execute();
    expect(unlocked).toEqual([{ user_id: m.users[0]!.id, achievement_id: 'arena:slayer', tier: 1 }]);
    expect(w.external.activeOf(m.users[0]!.id)).toBeNull();
    await vi.waitFor(() => expect(w.lobby.get(m.room.id)).toMatchObject({ state: 'finished', matchId: null }));

    // 相同內容重送：相同序號、標示重複，沒有新增資料
    const unlocks = await count(w, 'achievement_unlocks');
    expect(await w.external.acceptReport('arena', report)).toEqual({ seq: first.seq, duplicate: true });
    expect(await count(w, 'match_reports')).toBe(1);
    expect(await count(w, 'achievement_unlocks')).toBe(unlocks);
  });

  it('[EXT-07] 內容不是物件或沒有對局 id：bad-request；格式版本不支援：unsupported-format；內容不符契約：bad-report', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    expect(await codeOf(w.external.acceptReport('arena', 'nope'))).toBe('bad-request');
    expect(await codeOf(w.external.acceptReport('arena', { ...reportOf(m, w), matchId: undefined }))).toBe('bad-request');
    expect(await codeOf(w.external.acceptReport('arena', { ...reportOf(m, w), format: 99 }))).toBe('unsupported-format');
    expect(await codeOf(w.external.acceptReport('arena', { ...reportOf(m, w), endReason: 'finished' }))).toBe('bad-report');
    await nothingWritten(w, m);
  });
});

describe('外接報告的結算是原子的（EXT-08）', () => {
  it('[EXT-08] 結算入口拒絕（未宣告的統計鍵）時，請求被拒絕、對局仍進行中、沒有報告、戰績與成就', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    const bad = reportOf(m, w);
    bad.seats[0]!.stats = { kills: 12, secret: 1 };
    expect(await codeOf(w.external.acceptReport('arena', bad))).toBe('undeclared-stat');
    await nothingWritten(w, m);
    expect(w.external.activeOf(m.users[0]!.id)).toMatchObject({ matchId: m.matchId });
    expect(w.lobby.get(m.room.id)).toMatchObject({ state: 'playing', matchId: m.matchId });

    // 修正後的報告仍然可以送入
    expect((await w.external.acceptReport('arena', reportOf(m, w))).duplicate).toBe(false);
  });

  it('[EXT-08] 標記對局結束這一步失敗時，已寫入的報告、戰績與成就一起回滾', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    // 用資料庫觸發器讓「標記為已結束」失敗：結算已經先寫入，之後這一步才出錯
    await sql`CREATE TRIGGER fail_finish BEFORE UPDATE ON external_matches WHEN NEW.status = 'finished' BEGIN SELECT RAISE(ABORT, 'boom'); END`.execute(w.db);
    await expect(w.external.acceptReport('arena', reportOf(m, w))).rejects.toThrow();
    await nothingWritten(w, m);
    expect(w.external.activeOf(m.users[0]!.id)).toMatchObject({ matchId: m.matchId });
  });
});

describe('外接報告必須由被指派的伺服器送出（REPORT-11）', () => {
  it('[REPORT-11] 另一台已註冊的伺服器送入這場對局的報告：整份被拒絕，沒有任何資料寫入', async () => {
    const w = await world();
    registerArena(w, { duel: true });
    const m = await startMatch(w);
    expect(await codeOf(w.external.acceptReport('duel', reportOf(m, w)))).toBe('wrong-server');
    await nothingWritten(w, m);
    // 被指派的伺服器仍可送入
    expect((await w.external.acceptReport('arena', reportOf(m, w))).duplicate).toBe(false);
  });
});

describe('外接報告必須與開局紀錄一致（REPORT-11a）', () => {
  it('[REPORT-11a] 規則組、遊戲、規則版本、選項、座位使用者、座位數、分類任一不同：整份被拒絕，沒有任何資料寫入', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    const stranger = await guest(w);
    const base = reportOf(m, w);
    const swapped = reportOf(m, w);
    swapped.seats[1] = { ...swapped.seats[1]!, participant: { kind: 'user', userId: stranger.id } };
    const bot = reportOf(m, w);
    bot.seats[1] = { ...bot.seats[1]!, participant: { kind: 'bot', level: 'easy' } };
    const reordered = reportOf(m, w);
    reordered.seats = [{ ...base.seats[0]!, participant: base.seats[1]!.participant }, { ...base.seats[1]!, participant: base.seats[0]!.participant }];
    const fewer = reportOf(m, w, { seats: [base.seats[0]!] });
    const more = reportOf(m, w, { seats: [...base.seats, { seat: 2, participant: { kind: 'user', userId: stranger.id }, result: 'loss', team: 'p2', stats: { kills: 0 } }] });

    const cases: Array<[string, MatchReport]> = [
      ['規則組', reportOf(m, w, { rulesetId: 'arena/other@1' })],
      ['遊戲', reportOf(m, w, { gameId: 'sample' })],
      ['規則版本', reportOf(m, w, { rulesVersion: '2' })],
      ['選項', reportOf(m, w, { options: { mode: 'hard' } })],
      ['座位使用者', swapped],
      ['電腦座位', bot],
      ['座位順序', reordered],
      ['座位數較少', fewer],
      ['座位數較多', more],
      ['分類', reportOf(m, w, { category: 'other' })],
    ];
    for (const [name, report] of cases) expect(await codeOf(w.external.acceptReport('arena', report)), name).toBe('report-mismatch');
    await nothingWritten(w, m);
  });
});

describe('外接報告不能是積分局（REPORT-11b）', () => {
  it('[REPORT-11b] ranked 為 true 並帶天梯的報告：整份被拒絕，沒有任何積分、戰績與成就被寫入', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    const ranked = reportOf(m, w, { ranked: true, ladder: { family: 'arena/ffa', seasonId: 's1' } });
    expect(await codeOf(w.external.acceptReport('arena', ranked))).toBe('ranked-not-allowed');
    await nothingWritten(w, m);
  });
});

describe('外接報告的對局必須存在、屬於外接且進行中（REPORT-11c）', () => {
  it('[REPORT-11c] 對局不存在、託管對局的 id：match-not-found', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    expect(await codeOf(w.external.acceptReport('arena', reportOf(m, w, { matchId: 'no-such-match' })))).toBe('match-not-found');
    // 託管對局不在外接對局表裡
    await w.db.insertInto('matches').values({ id: 'hosted-1', room_id: 'r', game_id: 'sample', rules_version: '1', ruleset_id: 'sample/solo@1', options: '{}', seed: 's', status: 'playing', ranked: 0, version: 0, started_at: 1 }).execute();
    expect(await codeOf(w.external.acceptReport('arena', reportOf(m, w, { matchId: 'hosted-1' })))).toBe('match-not-found');
    await nothingWritten(w, m);
  });

  it('[REPORT-11c] 已作廢、開局失敗、尚未開局完成的對局，與已有一份內容不同報告的對局：都被拒絕，沒有新增資料', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    for (const status of ['aborted', 'failed', 'starting'] as const) {
      await w.db.updateTable('external_matches').set({ status }).where('id', '=', m.matchId).execute();
      expect(await codeOf(w.external.acceptReport('arena', reportOf(m, w))), status).toBe('match-closed');
    }
    expect(await count(w, 'match_reports')).toBe(0);

    await w.db.updateTable('external_matches').set({ status: 'playing' }).where('id', '=', m.matchId).execute();
    await w.external.acceptReport('arena', reportOf(m, w));
    const different = reportOf(m, w);
    different.seats[0]!.stats = { kills: 99 };
    expect(await codeOf(w.external.acceptReport('arena', different))).toBe('report-conflict');
    expect(await count(w, 'match_reports')).toBe(1);
  });
});

describe('逾時作廢（EXT-09）', () => {
  const TTL = 24 * 3600_000;

  it('[EXT-09] 到期仍沒有報告：結算作廢報告、狀態為已作廢、房間結束對局；之後遊戲伺服器送來的報告被拒絕', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    await w.clock.advance(TTL - 1);
    expect(await w.external.reapExpired()).toBe(0);
    expect(await statusOf(w, m.matchId)).toBe('playing');

    await w.clock.advance(1);
    expect(await w.external.reapExpired()).toBe(1);
    expect(await statusOf(w, m.matchId)).toBe('aborted');
    expect(await w.db.selectFrom('match_reports').select(['void', 'category']).executeTakeFirstOrThrow()).toEqual({ void: 1, category: 'versus' });
    expect(await count(w, 'achievement_unlocks')).toBe(0);
    expect(w.external.activeOf(m.users[0]!.id)).toBeNull();
    await vi.waitFor(() => expect(w.lobby.get(m.room.id)).toMatchObject({ state: 'finished', matchId: null }));

    expect(await codeOf(w.external.acceptReport('arena', reportOf(m, w)))).toBe('match-closed');
    expect(await count(w, 'match_reports')).toBe(1);
    // 再執行一次不會重複作廢
    expect(await w.external.reapExpired()).toBe(0);
  });

  it('[EXT-09] 報告先到，作廢步驟看到對局已結束就略過', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    await w.external.acceptReport('arena', reportOf(m, w));
    await w.clock.advance(TTL);
    expect(await w.external.reapExpired()).toBe(0);
    expect(await w.db.selectFrom('match_reports').select('void').executeTakeFirstOrThrow()).toEqual({ void: 0 });
    expect(await statusOf(w, m.matchId)).toBe('finished');
  });

  it('[EXT-09] 報告與逾時處理同時發生：只有一份報告被結算，對局狀態與那份報告一致', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    await w.clock.advance(TTL);
    const [report, reaped] = await Promise.allSettled([w.external.acceptReport('arena', reportOf(m, w)), w.external.reapExpired()]);
    const rows = await w.db.selectFrom('match_reports').select(['void']).execute();
    expect(rows).toHaveLength(1);
    if (rows[0]!.void === 1) {
      expect(await statusOf(w, m.matchId)).toBe('aborted');
      expect(report.status).toBe('rejected');
      expect(reaped).toMatchObject({ status: 'fulfilled', value: 1 });
    } else {
      expect(await statusOf(w, m.matchId)).toBe('finished');
      expect(report.status).toBe('fulfilled');
      expect(reaped).toMatchObject({ status: 'fulfilled', value: 0 });
    }
  });

  it('[EXT-09] 重啟後（記憶體索引不在）仍能把過期的對局作廢', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    await w.clock.advance(TTL);
    await w.external.recover();
    expect(await w.external.reapExpired()).toBe(1);
    expect(await statusOf(w, m.matchId)).toBe('aborted');
  });
});

describe('外接對局沒有平台重播（EXT-10）', () => {
  it('[EXT-10] 個人頁最近對局把外接對局標示為不可重播，託管對局仍可重播；重播查詢找不到外接對局', async () => {
    const w = await world();
    registerArena(w);
    const m = await startMatch(w);
    await w.external.acceptReport('arena', reportOf(m, w));
    // 同一位玩家另有一場結算過的託管遊戲報告
    await settleNow(w, makeReport({ matchId: 'hosted-1', users: [m.users[0]!.id, m.users[1]!.id], endedAt: w.clock.now() - 1000 }));

    const profile = await profileOf(w.db, w.registry, m.users[0]!.id);
    const byMatch = new Map(profile!.recent.map((r) => [r.matchId, r.replayable]));
    expect(byMatch.get(m.matchId)).toBe(false);
    expect(byMatch.get('hosted-1')).toBe(true);
    expect(await replayOf(w.db, w.deps.cipher, m.matchId)).toBeNull();
  });
});

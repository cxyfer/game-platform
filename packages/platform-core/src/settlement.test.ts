import { describe, expect, it } from 'vitest';
import { displayScore, PLACEMENT_GAMES } from './rating';
import { SettleError } from './settlement';
import { makeReport, SAMPLE_LADDER, settleCtx, settleNow, usersWithLadder, world, type World } from './testkit';

const LADDER = SAMPLE_LADDER;
const report = makeReport;
const ctxOf = settleCtx;
const settle = settleNow;
const err = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof SettleError) return e.code;
    throw e;
  }
  return null;
};

const users = usersWithLadder;

const counts = async (w: World, withEvents = true) => ({
  reports: (await w.db.selectFrom('match_reports').select('match_id').execute()).length,
  seats: (await w.db.selectFrom('report_seats').select('match_id').execute()).length,
  events: withEvents ? (await w.db.selectFrom('rating_events').select('match_id').execute()).length : 0,
  ratings: (await w.db.selectFrom('ratings').select('user_id').execute()).length,
  counter: Number((await w.db.selectFrom('platform_counters').select('value').where('name', '=', 'settlement').executeTakeFirstOrThrow()).value),
});
const NOTHING = { reports: 0, seats: 0, events: 0, ratings: 0, counter: 0 };

describe('結算入口：拒絕不合法的報告', () => {
  it('[REPORT-10] 未知的版本與沒有版本的報告都以 unsupported-format 拒絕，沒有任何資料被寫入', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const ok = report({ users: [a!, b!] });
    const { format: _f, ...noFormat } = ok;
    expect(await err(settle(w, { ...ok, format: 999 }))).toBe('unsupported-format');
    expect(await err(settle(w, noFormat))).toBe('unsupported-format');
    expect(await err(settle(w, null))).toBe('unsupported-format');
    expect(await counts(w)).toEqual(NOTHING);
  });

  it('[REPORT-12] 報告自帶結算序號、結算時間或積分變化都以 bad-report 拒絕，沒有任何資料被寫入', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    for (const extra of [{ seq: 5 }, { settledAt: 1 }, { ratings: [] }]) expect(await err(settle(w, { ...report({ users: [a!, b!] }), ...extra }))).toBe('bad-report');
    expect(await counts(w)).toEqual(NOTHING);
  });

  it('[REPORT-04] 未宣告的統計鍵與種類不符的值都以 undeclared-stat 拒絕，沒有任何資料被寫入', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    expect(await err(settle(w, report({ users: [a!, b!], stats: [{ score: 1, extra: 2 }, { score: 0 }] })))).toBe('undeclared-stat');
    expect(await err(settle(w, report({ users: [a!, b!], stats: [{ score: 'high' }, { score: 0 }] })))).toBe('undeclared-stat');
    expect(await err(settle(w, report({ users: [a!, b!], stats: [{ score: 1 }, { score: Number.NaN }] })))).toBeTruthy();
    expect(await counts(w)).toEqual(NOTHING);
  });

  it('[REPORT-04] 宣告過、種類相符的統計通過；沒有統計也通過', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    expect(await err(settle(w, report({ users: [a!, b!], stats: [{ score: 5 }, {}] })))).toBeNull();
  });
});

describe('結算入口：序號、冪等與原子性', () => {
  it('[REPORT-12] 依序結算：序號遞增，結算時間是各自結算當下的時間', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const first = await settle(w, report({ matchId: 'm1', users: [a!, b!] }));
    w.clock.t += 5000;
    const second = await settle(w, report({ matchId: 'm2', users: [a!, b!] }));
    expect(second.seq).toBeGreaterThan(first.seq);
    expect(first.settledAt).toBe(w.clock.t - 5000);
    expect(second.settledAt).toBe(w.clock.t);
    const rows = await w.db.selectFrom('match_reports').select(['match_id', 'seq', 'settled_at']).orderBy('seq').execute();
    expect(rows.map((r) => [r.match_id, Number(r.seq), Number(r.settled_at)])).toEqual([
      ['m1', first.seq, first.settledAt],
      ['m2', second.seq, second.settledAt],
    ]);
  });

  it('[REPORT-05] 相同內容重送：回傳與第一次相同的序號與積分變化，資料都不再改變', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const r = report({ users: [a!, b!], ranked: true });
    const first = await settle(w, r);
    const before = await counts(w);
    const ratingsBefore = await w.db.selectFrom('ratings').selectAll().orderBy('user_id').execute();
    w.clock.t += 9999;
    const again = await settle(w, structuredClone(r));
    expect(again).toMatchObject({ seq: first.seq, settledAt: first.settledAt, duplicate: true });
    expect(again.ratings).toEqual(first.ratings);
    expect(await counts(w)).toEqual(before);
    expect(await w.db.selectFrom('ratings').selectAll().orderBy('user_id').execute()).toEqual(ratingsBefore);
  });

  it('[REPORT-05] 不同內容重送（座位 0 的結果被改成負）以 report-conflict 拒絕，原本的報告、戰績與積分都不變', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await settle(w, report({ users: [a!, b!], ranked: true }));
    const before = await counts(w);
    const ratingsBefore = await w.db.selectFrom('ratings').selectAll().orderBy('user_id').execute();
    expect(await err(settle(w, report({ users: [a!, b!], ranked: true, results: ['loss', 'win'] })))).toBe('report-conflict');
    expect(await counts(w)).toEqual(before);
    expect(await w.db.selectFrom('ratings').selectAll().orderBy('user_id').execute()).toEqual(ratingsBefore);
  });

  it('[REPORT-06] 積分寫入失敗：整個交易回滾，沒有報告、戰績、積分變化，連結算序號也沒有被消耗', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await w.db.schema.dropTable('rating_events').execute();
    await expect(settle(w, report({ users: [a!, b!], ranked: true }))).rejects.toThrow();
    expect(await counts(w, false)).toEqual(NOTHING);
  });
});

describe('結算入口：戰績與積分', () => {
  it('[RATE-01] 休閒局不改變積分；積分局改變積分並在同一個交易內寫入報告、戰績投影與積分', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await settle(w, report({ matchId: 'casual', users: [a!, b!], ranked: false }));
    expect(await counts(w)).toMatchObject({ reports: 1, seats: 2, events: 0, ratings: 0 });

    const res = await settle(w, report({ matchId: 'ranked', users: [a!, b!], ranked: true }));
    expect(await counts(w)).toMatchObject({ reports: 2, seats: 4, events: 2, ratings: 2 });
    const byUser = Object.fromEntries(res.ratings.map((x) => [x.userId, x]));
    expect(byUser[a!]!.after).toBeGreaterThan(byUser[a!]!.before);
    expect(byUser[b!]!.after).toBeLessThan(byUser[b!]!.before);
    expect(byUser[a!]).toMatchObject({ before: 1000, ladderId: 'sample/solo:s1', provisional: true });
  });

  it('[RATE-01][REPORT-08] 作廢的積分局：保存作廢報告，所有玩家的積分、局數與積分紀錄都不變', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const res = await settle(w, report({ users: [a!, b!], ranked: true, void: true }));
    expect(res.ratings).toEqual([]);
    expect(await counts(w)).toMatchObject({ reports: 1, seats: 2, events: 0, ratings: 0 });
    const row = await w.db.selectFrom('match_reports').selectAll().executeTakeFirstOrThrow();
    expect(row).toMatchObject({ void: 1, ranked: 1, ladder_id: 'sample/solo:s1' });
    const seats = await w.db.selectFrom('report_seats').select(['result', 'team']).orderBy('seat').execute();
    expect(seats).toEqual([{ result: 'none', team: null }, { result: 'none', team: null }]);
  });

  it('[RATE-06] 積分紀錄含結算序號、結算前後的 μ、σ 與結算後局數；結算前的值等於這場之前的積分', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const first = await settle(w, report({ matchId: 'm1', users: [a!, b!], ranked: true }));
    const second = await settle(w, report({ matchId: 'm2', users: [a!, b!], ranked: true }));
    const events = await w.db.selectFrom('rating_events').selectAll().where('user_id', '=', a!).orderBy('seq').execute();
    expect(events.map((e) => [Number(e.seq), e.games_after, e.match_id])).toEqual([
      [first.seq, 1, 'm1'],
      [second.seq, 2, 'm2'],
    ]);
    expect(events[1]!.mu_before).toBe(events[0]!.mu_after);
    expect(events[1]!.sigma_before).toBe(events[0]!.sigma_after);
    const row = await w.db.selectFrom('ratings').selectAll().where('user_id', '=', a!).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ mu: events[1]!.mu_after, sigma: events[1]!.sigma_after, games: 2, wins: 2 });
  });

  it('[RATE-02a] 全部和局的積分局：積分與局數不變，沒有積分紀錄，但報告與戰績投影照常保存', async () => {
    const w = await world();
    const [a, b, c] = await users(w, 3);
    const res = await settle(w, report({ users: [a!, b!, c!], ranked: true, results: ['draw', 'draw', 'draw'] }));
    expect(res.ratings).toEqual([]);
    expect(await counts(w)).toMatchObject({ reports: 1, seats: 3, events: 0, ratings: 0 });
  });

  it('[RATE-02b] 所有座位同一隊：局數各加一、各有一筆積分紀錄，積分沒有變化', async () => {
    const w = await world();
    const [a, b, c] = await users(w, 3);
    const res = await settle(w, report({ users: [a!, b!, c!], ranked: true, results: ['win', 'win', 'win'], teams: ['t', 't', 't'] }));
    expect(res.ratings).toHaveLength(3);
    for (const x of res.ratings) expect(x.before).toBe(x.after);
    expect(await counts(w)).toMatchObject({ events: 3, ratings: 3 });
    const rows = await w.db.selectFrom('ratings').select('games').execute();
    expect(rows.map((r) => r.games)).toEqual([1, 1, 1]);
  });

  it('[REPORT-12a] 同一位玩家的積分紀錄依結算序號排序後首尾相接', async () => {
    const w = await world();
    const [a, b, c] = await users(w, 3);
    await settle(w, report({ matchId: 'm1', users: [a!, b!], ranked: true }));
    await settle(w, report({ matchId: 'm2', users: [b!, c!], ranked: true, results: ['loss', 'win'] }));
    await settle(w, report({ matchId: 'm3', users: [a!, b!, c!], ranked: true, results: ['loss', 'win', 'loss'] }));
    for (const u of [a!, b!, c!]) {
      const ev = await w.db.selectFrom('rating_events').selectAll().where('user_id', '=', u).orderBy('seq').execute();
      for (let i = 1; i < ev.length; i++) {
        expect(ev[i]!.mu_before).toBe(ev[i - 1]!.mu_after);
        expect(ev[i]!.sigma_before).toBe(ev[i - 1]!.sigma_after);
        expect(ev[i]!.games_after).toBe(ev[i - 1]!.games_after + 1);
      }
    }
  });

  it('[REPORT-12a] 兩場有同一位玩家的積分局在同一個時間點並行結算：紀錄首尾相接，最終積分等於依序套用兩場結果', async () => {
    const w = await world();
    const [a, b, c] = await users(w, 3);
    await Promise.all([settle(w, report({ matchId: 'x1', users: [a!, b!], ranked: true })), settle(w, report({ matchId: 'x2', users: [a!, c!], ranked: true }))]);
    const ev = await w.db.selectFrom('rating_events').selectAll().where('user_id', '=', a!).orderBy('seq').execute();
    expect(ev).toHaveLength(2);
    expect(ev[1]!.mu_before).toBe(ev[0]!.mu_after);
    expect(ev[1]!.sigma_before).toBe(ev[0]!.sigma_after);
    const row = await w.db.selectFrom('ratings').selectAll().where('user_id', '=', a!).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ mu: ev[1]!.mu_after, sigma: ev[1]!.sigma_after, games: 2 });
  });

  it('[RATE-04] 局數達 PLACEMENT_GAMES 前 provisional 為 true，達到後為 false；顯示分數用 displayScore', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    let last;
    for (let i = 0; i < PLACEMENT_GAMES; i++) last = await settle(w, report({ matchId: `g${i}`, users: [a!, b!], ranked: true }));
    expect(PLACEMENT_GAMES).toBe(10);
    const row = await w.db.selectFrom('ratings').selectAll().where('user_id', '=', a!).executeTakeFirstOrThrow();
    const mine = last!.ratings.find((x) => x.userId === a!)!;
    expect(mine.provisional).toBe(false);
    expect(mine.after).toBe(displayScore(row.mu, row.sigma));
  });
});

import { matchReport, type MatchReport } from '@platform/protocol';
import { sampleBots } from '@sample/bots';
import { sample } from '@sample/rules';
import { describe, expect, it } from 'vitest';
import { nextSeason } from '../rating';
import { guest, Recorder, world, type World } from '../testkit';
import type { Logger } from '../util';
import type { MatchActor, MatchSeat, MatchSettings } from './actor';

const CASUAL: MatchSettings = { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true };
const RANKED: MatchSettings = { ...CASUAL, ranked: true };
// 真人離線後立刻由電腦代打、電腦不等待，對局很快跑完；不要在跑完前被「所有真人離線」中止
const FAST = { graceMs: 1, abandonMs: 1e12, botDecision: [0, 0] as [number, number], botWindow: [0, 0] as [number, number] };

const human = (seat: number, userId: string): MatchSeat => ({ seat, userId, bot: null, name: `u${seat}` });
const bot = (seat: number): MatchSeat => ({ seat, userId: null, bot: 'easy', name: `bot-${seat}` });

async function humans(w: World, n: number): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push((await guest(w)).id);
  return out;
}

const start = (w: World, seats: MatchSeat[], settings = CASUAL, rulesetId = 'sample/solo@1', gameId = 'sample') =>
  w.matches.create({ roomId: 'room', gameId, rulesetId, gameOptions: {}, seats, settings });

/** 讓所有真人離線（由電腦代打）並推進時間直到對局結束 */
async function playOut(w: World, m: MatchActor) {
  for (const s of m.humanSeats) await m.setConnected(s.userId!, false);
  for (let i = 0; i < 3000 && m.status === 'playing'; i++) await w.clock.advance(1_000);
  expect(m.status).toBe('finished');
}

async function reportOf(w: World, matchId: string): Promise<MatchReport> {
  const row = await w.db.selectFrom('match_reports').selectAll().where('match_id', '=', matchId).executeTakeFirstOrThrow();
  return matchReport.parse(JSON.parse(row.body));
}

function recordingLog() {
  const lines: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = [];
  const log: Logger = {
    info: (msg, data) => lines.push({ level: 'info', msg, data }),
    warn: (msg, data) => lines.push({ level: 'warn', msg, data }),
    error: (msg, data) => lines.push({ level: 'error', msg, data }),
  };
  return { log, lines };
}

describe('對局結束產生報告', () => {
  it('[REPORT-01][REPORT-02][REPORT-03] 正常結束：報告的基本欄位與每個座位的參與者、結果、隊伍、統計都與對局一致', async () => {
    const w = await world(FAST);
    const [a, b] = await humans(w, 2);
    const m = await start(w, [human(0, a!), human(1, b!), bot(2)]);
    await playOut(w, m);

    const row = await w.db.selectFrom('matches').selectAll().where('id', '=', m.id).executeTakeFirstOrThrow();
    const outcome = JSON.parse(row.outcome!) as { seats: Array<{ seat: number; result: string; team: string }>; stats: Record<string, Record<string, number>> };
    const report = await reportOf(w, m.id);
    expect(report).toMatchObject({
      format: 1,
      matchId: m.id,
      gameId: 'sample',
      rulesVersion: '1',
      rulesetId: 'sample/solo@1',
      options: {},
      startedAt: m.startedAt,
      endedAt: Number(row.ended_at),
      endReason: 'completed',
      ranked: false,
      ladder: null,
    });
    expect(report.seats.map((s) => s.participant)).toEqual([{ kind: 'user', userId: a }, { kind: 'user', userId: b }, { kind: 'bot', level: 'easy' }]);
    for (const s of report.seats) {
      const o = outcome.seats.find((x) => x.seat === s.seat)!;
      expect(s).toMatchObject({ result: o.result, team: o.team, stats: outcome.stats[s.seat] });
    }
    // 對局紀錄與報告各有一份、同一個結算序號
    const stored = await w.db.selectFrom('match_reports').select(['seq', 'settled_at']).where('match_id', '=', m.id).executeTakeFirstOrThrow();
    expect(Number(stored.seq)).toBe(1);
    expect(Number(stored.settled_at)).toBe(Number(row.ended_at));
  });

  it('[REPORT-07] 對局分類：至少兩位真人且沒有電腦座位是「真人對戰」，其餘是「其他」', async () => {
    const w = await world(FAST);
    const ids = await humans(w, 4);
    const cases: Array<{ name: string; seats: MatchSeat[]; ruleset?: string; expected: string }> = [
      { name: '三位真人', seats: [human(0, ids[0]!), human(1, ids[1]!), human(2, ids[2]!)], expected: 'versus' },
      { name: '兩位真人加一個電腦', seats: [human(0, ids[0]!), human(1, ids[1]!), bot(2)], expected: 'other' },
      { name: '一位真人加兩個電腦', seats: [human(0, ids[0]!), bot(1), bot(2)], expected: 'other' },
      { name: '四位真人', seats: ids.map((id, i) => human(i, id)), ruleset: 'sample/teams@1', expected: 'versus' },
    ];
    for (const c of cases) {
      const m = await start(w, c.seats, CASUAL, c.ruleset);
      await playOut(w, m);
      expect((await reportOf(w, m.id)).category, c.name).toBe(c.expected);
    }
  });

  it('[REPORT-02a] 積分局：天梯在開局時決定；對局進行中換季，結束後仍結算進開局時的賽季', async () => {
    const w = await world(FAST);
    const ids = await humans(w, 3);
    const m = await start(w, ids.map((id, i) => human(i, id)), RANKED);
    const started = await w.db.selectFrom('matches').select('ladder_id').where('id', '=', m.id).executeTakeFirstOrThrow();
    expect(started.ladder_id).toBe('sample/solo:s1');

    expect(await nextSeason(w.db, 'sample', w.clock.now(), null)).toBe('sample:s2');
    await playOut(w, m);

    const report = await reportOf(w, m.id);
    expect(report).toMatchObject({ ranked: true, ladder: { family: 'sample/solo', seasonId: 'sample:s1' } });
    const events = await w.db.selectFrom('rating_events').select(['ladder_id']).where('match_id', '=', m.id).execute();
    expect(new Set(events.map((e) => e.ladder_id))).toEqual(new Set(['sample/solo:s1']));
    // 第 2 季的天梯沒有這一局造成的變化
    const s2 = await w.db.selectFrom('ratings').selectAll().where('ladder_id', '=', 'sample/solo:s2').execute();
    expect(s2.filter((r) => r.games > 0)).toEqual([]);
    const s1 = await w.db.selectFrom('ratings').selectAll().where('ladder_id', '=', 'sample/solo:s1').execute();
    expect(s1.length).toBeGreaterThan(0);
  });

  it('[REPORT-02a] 休閒局：報告標示非積分局，沒有天梯與賽季', async () => {
    const w = await world(FAST);
    const [a, b, c] = await humans(w, 3);
    const m = await start(w, [human(0, a!), human(1, b!), human(2, c!)]);
    expect((await w.db.selectFrom('matches').select('ladder_id').where('id', '=', m.id).executeTakeFirstOrThrow()).ladder_id).toBeNull();
    await playOut(w, m);
    expect(await reportOf(w, m.id)).toMatchObject({ ranked: false, ladder: null });
    expect(await w.db.selectFrom('rating_events').select('match_id').execute()).toEqual([]);
  });

  it('[REPORT-02a] 伺服器重啟後恢復的積分局，仍使用開局時決定的天梯', async () => {
    const w = await world(FAST);
    const ids = await humans(w, 3);
    const m = await start(w, ids.map((id, i) => human(i, id)), RANKED);
    await nextSeason(w.db, 'sample', w.clock.now(), null);
    const row = await w.db.selectFrom('matches').selectAll().where('id', '=', m.id).executeTakeFirstOrThrow();
    const { MatchActor } = await import('./actor');
    const loaded = await MatchActor.load(w.deps, {}, row);
    expect(loaded.ladder).toEqual({ id: 'sample/solo:s1', family: 'sample/solo', seasonId: 'sample:s1' });
  });

  it('[REPORT-04a] 遊戲回報了未宣告的統計鍵：丟棄並記錄錯誤，對局照常結算', async () => {
    const w = await world(FAST);
    const { log, lines } = recordingLog();
    w.deps.log = log;
    const leaky = {
      ...sample,
      id: 'sample-x',
      outcome: (s: Parameters<typeof sample.outcome>[0]) => {
        const o = sample.outcome(s);
        return o && { ...o, stats: Object.fromEntries(Object.entries(o.stats ?? {}).map(([seat, st]) => [seat, { ...st, extra: 2, score: 'high' }])) };
      },
    };
    w.registry.register(leaky, { ...sampleBots, gameId: 'sample-x' });
    const m = await start(w, [bot(0), bot(1), bot(2)], CASUAL, 'sample/solo@1', 'sample-x');
    for (let i = 0; i < 3000 && m.status === 'playing'; i++) await w.clock.advance(1_000);
    expect(m.status).toBe('finished');
    const report = await reportOf(w, m.id);
    // `extra` 沒有宣告、`score` 的種類不符（宣告為數值，這裡是字串）：兩者都被丟棄
    for (const s of report.seats) expect(s.stats).toEqual({});
    expect(lines.some((l) => l.level === 'error' && /stat/.test(l.msg))).toBe(true);
  });

  it('[REPORT-04b] 結果的隊伍代號是空字串、類別統計值超過 64 字元：正規化後對局照常結算', async () => {
    const w = await world(FAST);
    const { log, lines } = recordingLog();
    w.deps.log = log;
    const sloppy = {
      ...sample,
      id: 'sample-y',
      statKeys: [...(sample.statKeys ?? []), { key: 'style', kind: 'category' as const, labelKey: 'sample.stat.style' }],
      outcome: (s: Parameters<typeof sample.outcome>[0]) => {
        const o = sample.outcome(s);
        return (
          o && {
            ...o,
            seats: o.seats.map((x) => ({ ...x, team: '' })),
            stats: Object.fromEntries(Object.entries(o.stats ?? {}).map(([seat, st]) => [seat, { ...st, style: 'x'.repeat(65) }])),
          }
        );
      },
    };
    w.registry.register(sloppy, { ...sampleBots, gameId: 'sample-y' });
    const m = await start(w, [bot(0), bot(1), bot(2)], CASUAL, 'sample/solo@1', 'sample-y');
    for (let i = 0; i < 3000 && m.status === 'playing'; i++) await w.clock.advance(1_000);
    expect(m.status).toBe('finished');
    const report = await reportOf(w, m.id);
    expect(report.endReason).toBe('completed');
    for (const s of report.seats) {
      expect(s.team).toBe(`seat:${s.seat}`);
      expect(s.stats).not.toHaveProperty('style');
      expect(s.stats).toHaveProperty('score'); // 合法的統計保留
    }
    expect(lines.some((l) => l.level === 'error')).toBe(true);
  });
});

describe('對局作廢', () => {
  it('[REPORT-01][REPORT-08] 作廢的積分局：保存作廢報告，每個座位無結果，積分、局數與積分紀錄都不變', async () => {
    const w = await world(FAST);
    const ids = await humans(w, 3);
    const m = await start(w, ids.map((id, i) => human(i, id)), RANKED);
    await m.abort('abandoned');
    expect(m.status).toBe('aborted');

    const report = await reportOf(w, m.id);
    expect(report).toMatchObject({ endReason: 'abandoned', ranked: true, ladder: { family: 'sample/solo', seasonId: 'sample:s1' } });
    expect(report.seats.map((s) => [s.result, s.team])).toEqual([['none', null], ['none', null], ['none', null]]);
    const row = await w.db.selectFrom('match_reports').select(['void', 'seq']).where('match_id', '=', m.id).executeTakeFirstOrThrow();
    expect(row.void).toBe(1);
    expect(await w.db.selectFrom('rating_events').select('match_id').execute()).toEqual([]);
    expect(await w.db.selectFrom('ratings').select('user_id').execute()).toEqual([]);
    expect((await w.db.selectFrom('matches').select('status').where('id', '=', m.id).executeTakeFirstOrThrow()).status).toBe('aborted');
  });

  it('[REPORT-08] 作廢的休閒局也保存作廢報告', async () => {
    const w = await world(FAST);
    const [a, b, c] = await humans(w, 3);
    const m = await start(w, [human(0, a!), human(1, b!), human(2, c!)]);
    await m.abort('abandoned');
    expect(await reportOf(w, m.id)).toMatchObject({ endReason: 'abandoned', ranked: false });
  });

  it('[REPORT-08] 同一場對局不會因為重複中止而產生兩份報告', async () => {
    const w = await world(FAST);
    const [a, b, c] = await humans(w, 3);
    const m = await start(w, [human(0, a!), human(1, b!), human(2, c!)]);
    await m.abort('abandoned');
    await m.abort('abandoned');
    expect((await w.db.selectFrom('match_reports').select('match_id').execute()).length).toBe(1);
  });
});

describe('積分局結算', () => {
  it('[RATE-07] 中途離開、由電腦代打到結束的玩家，照實際結果計分', async () => {
    // sample 的種子每局隨機：最高分並列時沒有贏家（領先者和局、其餘落敗），所有隊伍名次相同、積分不動（RATE-02b）；
    // 三人全部同分則整局和局、沒有積分紀錄（RATE-02a）。這裡要驗的是「離開的座位照實際結果計分」，
    // 所以重開到出現有贏家的結果為止；那時離開的座位只會是勝或負，方向斷言才是確定的。
    for (let attempt = 0; attempt < 50; attempt++) {
      const w = await world(FAST);
      const ids = await humans(w, 3);
      const m = await start(w, ids.map((id, i) => human(i, id)), RANKED);
      await m.leave(ids[1]!);
      await playOut(w, m);

      const report = await reportOf(w, m.id);
      if (!report.seats.some((s) => s.result === 'win')) continue;

      const events = await w.db.selectFrom('rating_events').selectAll().where('match_id', '=', m.id).execute();
      // 離開的玩家也有積分紀錄，方向與該座位的實際結果一致
      expect(events).toHaveLength(3);
      const mine = events.find((e) => e.user_id === ids[1])!;
      expect(mine).toBeDefined();
      const result = report.seats[1]!.result;
      expect(['win', 'loss']).toContain(result);
      if (result === 'win') expect(mine.mu_after).toBeGreaterThan(mine.mu_before);
      else expect(mine.mu_after).toBeLessThan(mine.mu_before);
      return;
    }
    throw new Error('重開 50 局都沒有出現有贏家的結果');
  });
});

describe('成就通知與計算時機', () => {
  it('[ACH-10] 對局結束時每位玩家只收到自己解鎖的成就，觀戰者與作廢的對局收到空清單', async () => {
    const w = await world(FAST);
    const [a, b] = await humans(w, 2);
    const m = await start(w, [human(0, a!), human(1, b!), bot(2)]);
    const ra = new Recorder(a!);
    const rb = new Recorder(b!);
    const spectator = new Recorder(null);
    for (const r of [ra, rb, spectator]) await m.subscribe(r);
    await playOut(w, m);

    const rows = await w.db.selectFrom('achievement_unlocks').selectAll().where('match_id', '=', m.id).execute();
    const idsOf = (userId: string) => rows.filter((r) => r.user_id === userId).map((r) => `${r.achievement_id}#${r.tier}`).sort();
    const noticeIds = (r: Recorder) => r.last('match.end')!.achievements.map((x) => `${x.achievementId}#${x.tier}`).sort();
    expect(noticeIds(ra)).toEqual(idsOf(a!));
    expect(noticeIds(rb)).toEqual(idsOf(b!));
    expect(noticeIds(ra)).toContain('platform:games-played#1');
    expect(noticeIds(rb)).toContain('platform:games-played#1');
    expect(spectator.last('match.end')!.achievements).toEqual([]);
    // 通知帶有顯示用的資訊：名稱 key、第幾級與總級數
    expect(ra.last('match.end')!.achievements.find((x) => x.achievementId === 'platform:games-played')).toMatchObject({ scope: 'platform', gameId: null, nameKey: 'ach.platform.games-played', tier: 1, tiers: 3 });
  });

  it('[ACH-10] 作廢的對局：通知是空清單', async () => {
    const w = await world(FAST);
    const [a, b, c] = await humans(w, 3);
    const m = await start(w, [human(0, a!), human(1, b!), human(2, c!)]);
    const r = new Recorder(a!);
    await m.subscribe(r);
    await m.abort('abandoned');
    expect(r.last('match.end')).toMatchObject({ status: 'aborted', achievements: [] });
  });

  it('[ACH-05] 對局進行中不計算成就；結束的那個交易才寫入', async () => {
    const w = await world(FAST);
    const [a, b] = await humans(w, 2);
    const m = await start(w, [human(0, a!), human(1, b!), bot(2)]);
    expect(await w.db.selectFrom('achievement_progress').select('user_id').execute()).toEqual([]);
    for (const s of m.humanSeats) await m.setConnected(s.userId!, false);
    for (let i = 0; i < 3000 && m.status === 'playing'; i++) {
      await w.clock.advance(1_000);
      if (m.status === 'playing') expect(await w.db.selectFrom('achievement_unlocks').select('user_id').execute()).toEqual([]);
    }
    expect(m.status).toBe('finished');
    expect((await w.db.selectFrom('achievement_progress').select('user_id').execute()).length).toBeGreaterThan(0);
  });
});

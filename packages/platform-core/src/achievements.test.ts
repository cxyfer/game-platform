import type { AchievementDef } from '@platform/game-sdk';
import type { MatchReport } from '@platform/protocol';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { advance, buildCatalog, catalogFingerprint, PLATFORM_ACHIEVEMENTS, replayAchievements, settleAchievements, type AchState, type CatalogEntry } from './achievements';

const DAY = 86_400_000;

type SeatSpec = { userId?: string; bot?: boolean; result?: 'win' | 'loss' | 'draw'; stats?: Record<string, string | number> };

function report(id: string, seats: SeatSpec[], o: { gameId?: string; category?: 'versus' | 'other'; void?: boolean } = {}): MatchReport {
  const voided = o.void ?? false;
  return {
    format: 1,
    matchId: id,
    gameId: o.gameId ?? 'sample',
    rulesVersion: '1',
    rulesetId: 'sample/solo@1',
    options: {},
    startedAt: 1,
    endedAt: 2,
    endReason: voided ? 'abandoned' : 'completed',
    ranked: false,
    ladder: null,
    category: o.category ?? 'versus',
    seats: seats.map((s, i) => ({
      seat: i,
      participant: s.bot ? { kind: 'bot' as const, level: 'easy' as const } : { kind: 'user' as const, userId: s.userId ?? `u${i}` },
      result: voided ? ('none' as const) : (s.result ?? 'win'),
      team: voided ? null : `t${i}`,
      stats: s.stats ?? {},
    })),
  };
}

const def = (counter: CatalogEntry['counter'], tiers: number[] = [1], o: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id: 'sample:a',
  scope: 'game',
  gameId: 'sample',
  nameKey: 'n',
  descriptionKey: 'd',
  categories: ['versus', 'other'],
  counter,
  tiers,
  ...o,
});

/** 對單一成就依序餵入多場對局，回傳每場之後的計數器值 */
function values(entry: CatalogEntry, reports: Array<{ r: MatchReport; at?: number }>, user = 'u0'): number[] {
  const out: number[] = [];
  let state: AchState | null = null;
  reports.forEach(({ r, at }, i) => {
    const res = settleAchievements([entry], r, i + 1, at ?? 1000 + i, (u) => ({ state: u === user ? state : null, unlocked: new Set<number>() }));
    const upd = res.progress.find((p) => p.userId === user);
    if (upd) state = upd.state;
    out.push(state?.value ?? 0);
  });
  return out;
}

describe('計數器（ACH-02）', () => {
  it('[ACH-02a] 累計：逐局加總數值統計，沒有該鍵的對局不增加', () => {
    const e = def({ kind: 'sum', stat: 'score' }, [10]);
    expect(values(e, [{ r: report('1', [{ stats: { score: 5 } }]) }, { r: report('2', [{ stats: { score: 3 } }]) }, { r: report('3', [{ stats: {} }]) }])).toEqual([5, 8, 8]);
  });

  it('[ACH-02b] 單局最佳：取最大值，沒有該鍵的對局不改變', () => {
    const e = def({ kind: 'best', stat: 'score' }, [10]);
    expect(values(e, [5, 9, 3].map((score, i) => ({ r: report(String(i), [{ stats: { score } }]) })))).toEqual([5, 9, 9]);
    expect(values(e, [{ r: report('x', [{ stats: { score: 4 } }]) }, { r: report('y', [{ stats: {} }]) }])).toEqual([4, 4]);
  });

  it('[ACH-02c] 次數：有條件只算符合的，沒有條件每局都算', () => {
    const rs = (['win', 'loss', 'win'] as const).map((result, i) => ({ r: report(String(i), [{ result }]) }));
    expect(values(def({ kind: 'count', when: { result: 'win' } }), rs)).toEqual([1, 1, 2]);
    expect(values(def({ kind: 'count' }), rs)).toEqual([1, 2, 3]);
  });

  it('[ACH-02c] 次數：類別統計等於某值', () => {
    const e = def({ kind: 'count', when: { stat: 'style', equals: 'a' } });
    expect(values(e, [{ r: report('1', [{ stats: { style: 'a' } }]) }, { r: report('2', [{ stats: { style: 'b' } }]) }])).toEqual([1, 1]);
  });

  it('[ACH-02d] 連續：符合加 1，不符合（含和局）歸零', () => {
    const e = def({ kind: 'streak', when: { result: 'win' } }, [2]);
    const rs = (['win', 'win', 'draw', 'win'] as const).map((result, i) => ({ r: report(String(i), [{ result }]) }));
    expect(values(e, rs)).toEqual([1, 2, 0, 1]);
  });

  it('[ACH-02e] 去重：玩過的不同遊戲個數；同一個 UTC 日只算一天', () => {
    const games = def({ kind: 'distinct', of: 'game' }, [2], { scope: 'platform', gameId: null });
    expect(values(games, [{ r: report('1', [{}], { gameId: 'sample' }) }, { r: report('2', [{}], { gameId: 'sample' }) }, { r: report('3', [{}], { gameId: 'other-game' }) }])).toEqual([1, 1, 2]);
    const days = def({ kind: 'distinct', of: 'day' }, [2], { scope: 'platform', gameId: null });
    expect(values(days, [{ r: report('1', [{}]), at: 5 * DAY }, { r: report('2', [{}]), at: 5 * DAY + DAY - 1 }, { r: report('3', [{}]), at: 6 * DAY }])).toEqual([1, 1, 2]);
  });
});

describe('哪些對局計入', () => {
  it('[ACH-01a] 遊戲成就只看該遊戲的報告', () => {
    const e = def({ kind: 'count' });
    expect(values(e, [{ r: report('1', [{}], { gameId: 'other-game' }) }, { r: report('2', [{}], { gameId: 'sample' }) }])).toEqual([0, 1]);
  });

  it('[ACH-04] 分類：只看 versus 的成就不計入 other 的對局', () => {
    const e = def({ kind: 'count' }, [1], { categories: ['versus'] });
    expect(values(e, [{ r: report('1', [{}], { category: 'other' }) }, { r: report('2', [{}], { category: 'versus' }) }])).toEqual([0, 1]);
  });

  it('[ACH-04a] 分類不符與作廢的對局不改變連續數', () => {
    const e = def({ kind: 'streak', when: { result: 'win' } }, [3], { categories: ['versus'] });
    expect(
      values(e, [
        { r: report('1', [{ result: 'win' }]) },
        { r: report('2', [{ result: 'loss' }], { category: 'other' }) },
        { r: report('3', [{}], { void: true }) },
        { r: report('4', [{ result: 'win' }]) },
      ]),
    ).toEqual([1, 1, 1, 2]);
  });

  it('[ACH-05] 作廢的報告不改變任何成就', () => {
    const entries = buildCatalog([]);
    const res = settleAchievements(entries, report('v', [{}, {}], { void: true }), 1, 1000, () => ({ state: null, unlocked: new Set() }));
    expect(res).toEqual({ progress: [], unlocks: [] });
  });

  it('[ACH-13] 電腦座位不累計；同一位玩家的多個座位只計第一個座位', () => {
    const e = def({ kind: 'count', when: { result: 'win' } });
    const res = settleAchievements([e], report('1', [{ bot: true }, { userId: 'p', result: 'win' }, { userId: 'p', result: 'loss' }]), 1, 1000, () => ({ state: null, unlocked: new Set() }));
    expect(res.progress.map((p) => [p.userId, p.state.value])).toEqual([['p', 1]]);
    const total = settleAchievements([def({ kind: 'count' })], report('2', [{ userId: 'p', result: 'win' }, { userId: 'p', result: 'loss' }]), 1, 1000, () => ({ state: null, unlocked: new Set() }));
    expect(total.progress.map((p) => p.state.value)).toEqual([1]);
  });
});

describe('解鎖', () => {
  const none = () => ({ state: null, unlocked: new Set<number>() });

  it('[ACH-02][ACH-07] 達到門檻解鎖該級，解鎖紀錄含對局、序號與結算時間', () => {
    const e = def({ kind: 'count' }, [3]);
    const res = settleAchievements([e], report('m3', [{ userId: 'p' }]), 9, 4242, () => ({ state: { value: 2 }, unlocked: new Set() }));
    expect(res.unlocks).toEqual([{ userId: 'p', achievementId: 'sample:a', tier: 1, matchId: 'm3', seq: 9, unlockedAt: 4242 }]);
    expect(settleAchievements([e], report('m2', [{ userId: 'p' }]), 8, 1, () => ({ state: { value: 1 }, unlocked: new Set() })).unlocks).toEqual([]);
  });

  it('[ACH-03] 一次越過兩級：兩級同時解鎖，對局與時間相同；已解鎖的級別不重複', () => {
    const e = def({ kind: 'sum', stat: 'score' }, [10, 20, 30]);
    const res = settleAchievements([e], report('m', [{ userId: 'p', stats: { score: 25 } }]), 3, 777, none);
    expect(res.unlocks.map((u) => [u.tier, u.matchId, u.unlockedAt])).toEqual([[1, 'm', 777], [2, 'm', 777]]);
    const again = settleAchievements([e], report('m2', [{ userId: 'p', stats: { score: 6 } }]), 4, 888, () => ({ state: { value: 25 }, unlocked: new Set([1, 2]) }));
    expect(again.unlocks.map((u) => u.tier)).toEqual([3]);
  });

  it('[ACH-02d] 連續中斷後解鎖仍保留，再次達到不重複解鎖', () => {
    const e = def({ kind: 'streak', when: { result: 'win' } }, [2]);
    const unlocked = new Set<number>([1]);
    const lost = settleAchievements([e], report('m', [{ userId: 'p', result: 'loss' }]), 1, 1, () => ({ state: { value: 2 }, unlocked }));
    expect(lost.progress[0]!.state.value).toBe(0);
    expect(lost.unlocks).toEqual([]);
    const regained = settleAchievements([e], report('m2', [{ userId: 'p', result: 'win' }]), 2, 2, () => ({ state: { value: 1 }, unlocked }));
    expect(regained.unlocks).toEqual([]);
  });

  it('沒有變化的計數器不產生進度更新', () => {
    const e = def({ kind: 'count', when: { result: 'win' } });
    expect(settleAchievements([e], report('m', [{ userId: 'p', result: 'loss' }]), 1, 1, none).progress).toEqual([]);
  });
});

describe('平台成就與目錄', () => {
  it('[ACH-01] 識別字：平台成就是 platform:<id>，遊戲成就是 <遊戲 id>:<id>', () => {
    const streak: AchievementDef = { id: 'winning-streak', nameKey: 'n', descriptionKey: 'd', categories: ['versus'], counter: { kind: 'streak', when: { result: 'win' } }, tiers: [2] };
    const ids = buildCatalog([{ id: 'sample', achievements: [streak] }, { id: 'plain' }]).map((e) => e.id);
    expect(ids).toContain('platform:games-played');
    expect(ids).toContain('sample:winning-streak');
    expect(ids.filter((id) => id.startsWith('plain:'))).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('[ACH-08] 平台成就涵蓋總局數、玩過的遊戲數、勝場數與活躍天數', () => {
    const by = Object.fromEntries(PLATFORM_ACHIEVEMENTS.map((e) => [e.id, e.counter]));
    expect(by['platform:games-played']).toEqual({ kind: 'count' });
    expect(by['platform:wins']).toEqual({ kind: 'count', when: { result: 'win' } });
    expect(by['platform:games-variety']).toEqual({ kind: 'distinct', of: 'game' });
    expect(by['platform:active-days']).toEqual({ kind: 'distinct', of: 'day' });
    expect(PLATFORM_ACHIEVEMENTS.every((e) => e.scope === 'platform' && e.gameId === null)).toBe(true);
  });

  it('[ACH-08][ACH-08a] 跨遊戲跨日：總局數、玩過的遊戲數、勝場數、活躍天數；午夜前後算兩天', () => {
    const history = [
      { seq: 1, settledAt: 10 * DAY + DAY - 60_000, report: report('1', [{ userId: 'p', result: 'win' }], { gameId: 'sample' }) },
      { seq: 2, settledAt: 11 * DAY + 60_000, report: report('2', [{ userId: 'p', result: 'win' }], { gameId: 'other-game' }) },
      { seq: 3, settledAt: 11 * DAY + 120_000, report: report('3', [{ userId: 'p', result: 'loss' }], { gameId: 'sample' }) },
    ];
    const r = replayAchievements(PLATFORM_ACHIEVEMENTS, history);
    const v = (id: string) => r.progress.find((p) => p.userId === 'p' && p.achievementId === id)?.state.value;
    expect([v('platform:games-played'), v('platform:games-variety'), v('platform:wins'), v('platform:active-days')]).toEqual([3, 2, 2, 2]);
  });

  it('[ACH-08a] 同一個 UTC 日內的兩份報告只算一天', () => {
    const history = [1, 2].map((n) => ({ seq: n, settledAt: 20 * DAY + n * 1000, report: report(String(n), [{ userId: 'p' }]) }));
    const r = replayAchievements(PLATFORM_ACHIEVEMENTS, history);
    expect(r.progress.find((p) => p.achievementId === 'platform:active-days')!.state.value).toBe(1);
  });

  it('指紋：內容相同就相同、與順序無關；任何定義改變就不同', () => {
    const a = buildCatalog([]);
    expect(catalogFingerprint(a)).toBe(catalogFingerprint([...a].reverse()));
    const changed = a.map((e, i) => (i === 0 ? { ...e, tiers: [...e.tiers, 999] } : e));
    expect(catalogFingerprint(changed)).not.toBe(catalogFingerprint(a));
  });
});

describe('重播（ACH-11）', () => {
  it('[ACH-11] 逐場即時結算的結果等於從空狀態重播（property）', () => {
    const entries = [
      def({ kind: 'sum', stat: 'score' }, [5, 12]),
      def({ kind: 'best', stat: 'score' }, [3, 6], { id: 'sample:best' }),
      def({ kind: 'streak', when: { result: 'win' } }, [2, 3], { id: 'sample:streak', categories: ['versus'] }),
      def({ kind: 'count', when: { stat: 'style', equals: 'a' } }, [1, 2], { id: 'sample:style' }),
      ...PLATFORM_ACHIEVEMENTS,
    ];
    const seatArb = fc.record({
      userId: fc.constantFrom('a', 'b', 'c'),
      bot: fc.boolean(),
      result: fc.constantFrom('win' as const, 'loss' as const, 'draw' as const),
      stats: fc.record({ score: fc.integer({ min: 0, max: 8 }), style: fc.constantFrom('a', 'b') }, { requiredKeys: [] }),
    });
    const reportArb = fc.record({
      seats: fc.array(seatArb, { minLength: 1, maxLength: 4 }),
      gameId: fc.constantFrom('sample', 'other-game'),
      category: fc.constantFrom('versus' as const, 'other' as const),
      void: fc.boolean(),
      dt: fc.integer({ min: 0, max: DAY * 2 }),
    });
    fc.assert(
      fc.property(fc.array(reportArb, { minLength: 0, maxLength: 25 }), (specs) => {
        // 即時：每場只讀「目前」的狀態與解鎖
        const states = new Map<string, AchState>();
        const unlocked = new Map<string, Set<number>>();
        const liveUnlocks: unknown[] = [];
        let at = 100 * DAY;
        const history: Array<{ seq: number; settledAt: number; report: MatchReport }> = [];
        specs.forEach((s, i) => {
          at += s.dt;
          const r = report(`m${i}`, s.seats, { gameId: s.gameId, category: s.category, void: s.void });
          history.push({ seq: i + 1, settledAt: at, report: r });
          const res = settleAchievements(entries, r, i + 1, at, (u, a) => ({ state: states.get(`${u}|${a}`) ?? null, unlocked: unlocked.get(`${u}|${a}`) ?? new Set() }));
          for (const p of res.progress) states.set(`${p.userId}|${p.achievementId}`, p.state);
          for (const u of res.unlocks) {
            const k = `${u.userId}|${u.achievementId}`;
            unlocked.set(k, (unlocked.get(k) ?? new Set()).add(u.tier));
            liveUnlocks.push(u);
          }
        });
        const replayed = replayAchievements(entries, history);
        const live = [...states].map(([k, state]) => ({ k, state })).sort((a, b) => a.k.localeCompare(b.k));
        const re = replayed.progress.map((p) => ({ k: `${p.userId}|${p.achievementId}`, state: p.state })).sort((a, b) => a.k.localeCompare(b.k));
        expect(re).toEqual(live);
        expect(replayed.unlocks).toEqual(liveUnlocks);
      }),
      { numRuns: 60 },
    );
  });
});

describe('advance 的防呆', () => {
  it('[ACH-02a] 統計值不是有限數字時視為沒有該值（不丟錯）', () => {
    const e = def({ kind: 'sum', stat: 'score' });
    const seat = { seat: 0, participant: { kind: 'user' as const, userId: 'p' }, result: 'win' as const, team: 't', stats: { score: 'high' } };
    expect(advance(e, { value: 2 }, seat, { gameId: 'sample', settledAt: 0 })).toEqual({ value: 2 });
    expect(advance(e, { value: 2 }, { ...seat, stats: { score: Number.NaN } }, { gameId: 'sample', settledAt: 0 })).toEqual({ value: 2 });
    // 累加溢位成無限大：保持原值，後續的比較與序列化不會丟錯
    expect(advance(e, { value: 1.7e308 }, { ...seat, stats: { score: 1.7e308 } }, { gameId: 'sample', settledAt: 0 })).toEqual({ value: 1.7e308 });
  });
});

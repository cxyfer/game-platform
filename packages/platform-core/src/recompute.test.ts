import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { nextSeason } from './rating';
import { recomputeRatings, RecomputeError } from './recompute';
import { makeReport, settleNow, usersWithLadder, world, type World } from './testkit';

const SOLO = 'sample/solo';
const TEAMS = 'sample/teams';
const ladderOf = (family: string, n: number) => ({ family, seasonId: `sample:s${n}` });

const dump = async (w: World) => ({
  ratings: await w.db.selectFrom('ratings').selectAll().orderBy('ladder_id').orderBy('user_id').execute(),
  events: await w.db.selectFrom('rating_events').selectAll().orderBy('seq').orderBy('user_id').execute(),
});

/** 兩個天梯上的多場積分局、一次換季、換季後的多場積分局；最後一位玩家只在第 1 季打過 */
async function scenario(w: World) {
  const [a, b, c, d] = await usersWithLadder(w, 4);
  const ranked = (matchId: string, users: string[], family: string, n: number, results?: Array<'win' | 'loss' | 'draw'>) =>
    settleNow(w, makeReport({ matchId, users, ranked: true, ladder: ladderOf(family, n), results }));
  await ranked('m1', [a!, b!, c!], SOLO, 1);
  await ranked('m2', [b!, c!, d!], SOLO, 1, ['loss', 'win', 'loss']);
  await ranked('m3', [a!, b!], TEAMS, 1);
  w.clock.t += 1000;
  await nextSeason(w.db, 'sample', w.clock.now(), null);
  await ranked('m4', [a!, b!, c!], SOLO, 2, ['draw', 'win', 'loss']);
  await ranked('m5', [a!, c!], TEAMS, 2);
  return { a: a!, b: b!, c: c!, d: d! };
}

describe('積分重算', () => {
  it('[REPORT-09] 重算與當初結算一致（只比對），積分與積分紀錄都沒有被改動', async () => {
    const w = await world();
    await scenario(w);
    const before = await dump(w);
    const r = await recomputeRatings(w.db, { apply: false });
    expect(r).toEqual({ applied: false, legacy: false, count: 0, mismatches: [] });
    expect(await dump(w)).toEqual(before);
  });

  it('[REPORT-13] 在新賽季沒有任何對局的玩家，重算後的新賽季積分與換季當下軟重置的結果一致', async () => {
    const w = await world();
    const { d } = await scenario(w);
    const reset = await w.db.selectFrom('ratings').selectAll().where('user_id', '=', d).where('ladder_id', '=', 'sample/solo:s2').executeTakeFirstOrThrow();
    expect(reset.games).toBe(0);
    expect(await recomputeRatings(w.db, { apply: false })).toMatchObject({ count: 0 });
    await recomputeRatings(w.db, { apply: true });
    const after = await w.db.selectFrom('ratings').selectAll().where('user_id', '=', d).where('ladder_id', '=', 'sample/solo:s2').executeTakeFirstOrThrow();
    expect(after).toMatchObject({ mu: reset.mu, sigma: reset.sigma, games: 0, wins: 0 });
  });

  it('[REPORT-09] 積分被改成與歷史不符：只比對的重算回報不一致且不改動資料，套用的重算把它改回由歷史重算出的值', async () => {
    const w = await world();
    const { a } = await scenario(w);
    const good = await dump(w);
    await w.db.updateTable('ratings').set({ mu: 99 }).where('user_id', '=', a).where('ladder_id', '=', 'sample/solo:s1').execute();
    const tampered = await dump(w);

    const dry = await recomputeRatings(w.db, { apply: false });
    expect(dry).toMatchObject({ applied: false, count: 1 });
    expect(dry.mismatches[0]).toMatchObject({ kind: 'rating', key: `sample/solo:s1|${a}` });
    expect(await dump(w)).toEqual(tampered);

    const applied = await recomputeRatings(w.db, { apply: true });
    expect(applied).toMatchObject({ applied: true, count: 1 });
    expect((await dump(w)).ratings.map(({ updated_at: _u, ...r }) => r)).toEqual(good.ratings.map(({ updated_at: _u, ...r }) => r));
    expect(await recomputeRatings(w.db, { apply: false })).toMatchObject({ count: 0 });
  });

  it('[REPORT-09] 計算規則改變後重算：積分紀錄也依歷史重寫（被竄改的積分紀錄被修正）', async () => {
    const w = await world();
    await scenario(w);
    const good = await dump(w);
    await w.db.updateTable('rating_events').set({ mu_after: 1 }).where('match_id', '=', 'm1').execute();
    expect(await recomputeRatings(w.db, { apply: false })).toMatchObject({ count: 3 });
    await recomputeRatings(w.db, { apply: true });
    expect((await dump(w)).events.map(({ created_at: _c, ...e }) => e)).toEqual(good.events.map(({ created_at: _c, ...e }) => e));
  });

  it('[REPORT-09a] 有沒有對應報告的積分紀錄（結算序號為 0）時拒絕套用，積分不變；只比對仍可執行並標示歷史不完整', async () => {
    const w = await world();
    const { a } = await scenario(w);
    await w.db
      .insertInto('rating_events')
      .values({ seq: 0, games_after: 1, match_id: 'legacy', user_id: a, ladder_id: 'sample/solo:s1', mu_before: 25, sigma_before: 8, mu_after: 26, sigma_after: 7, created_at: 1 })
      .execute();
    const before = await dump(w);
    await expect(recomputeRatings(w.db, { apply: true })).rejects.toMatchObject({ code: 'legacy-history' });
    await expect(recomputeRatings(w.db, { apply: true })).rejects.toBeInstanceOf(RecomputeError);
    expect(await dump(w)).toEqual(before);
    expect(await recomputeRatings(w.db, { apply: false })).toMatchObject({ applied: false, legacy: true });
  });

  it('[REPORT-09][REPORT-12a] 隨機的報告與換季序列（含全和局、單一隊伍、同名次、換季後才結算進舊賽季的對局）：重算與即時結算相同，同一位玩家的紀錄首尾相接', async () => {
    const op = fc.oneof(
      { weight: 1, arbitrary: fc.constant({ t: 'season' as const }) },
      {
        weight: 5,
        arbitrary: fc.record({
          t: fc.constant('match' as const),
          seats: fc.uniqueArray(fc.integer({ min: 0, max: 3 }), { minLength: 2, maxLength: 4 }),
          results: fc.array(fc.constantFrom('win' as const, 'loss' as const, 'draw' as const), { minLength: 4, maxLength: 4 }),
          sameTeam: fc.boolean(),
          family: fc.constantFrom(SOLO, TEAMS),
          late: fc.boolean(),
        }),
      },
    );
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 14 }), async (ops) => {
        const w = await world();
        const users = await usersWithLadder(w, 4);
        let season = 1;
        let n = 0;
        for (const o of ops) {
          w.clock.t += 1000;
          if (o.t === 'season') {
            await nextSeason(w.db, 'sample', w.clock.now(), null);
            season++;
            continue;
          }
          // late：模擬對局在換季前開局、換季後才結算（REPORT-02a）
          const seasonOf = o.late && season > 1 ? season - 1 : season;
          await settleNow(
            w,
            makeReport({
              matchId: `m${n++}`,
              users: o.seats.map((i) => users[i]!),
              ranked: true,
              ladder: ladderOf(o.family, seasonOf),
              results: o.results.slice(0, o.seats.length),
              teams: o.sameTeam ? o.seats.map(() => 't') : undefined,
            }),
          );
        }
        // 不斷言和局該不該動積分（design 第 5 點）：只斷言重算與即時結算相同
        const r = await recomputeRatings(w.db, { apply: false });
        expect(r.mismatches).toEqual([]);
        expect(r.count).toBe(0);
        for (const u of users) {
          const ev = await w.db.selectFrom('rating_events').selectAll().where('user_id', '=', u).orderBy('ladder_id').orderBy('seq').execute();
          for (let i = 1; i < ev.length; i++) {
            if (ev[i]!.ladder_id !== ev[i - 1]!.ladder_id) continue;
            expect(ev[i]!.mu_before).toBe(ev[i - 1]!.mu_after);
            expect(ev[i]!.sigma_before).toBe(ev[i - 1]!.sigma_after);
          }
        }
      }),
      { numRuns: 30 },
    );
  });
});

import { describe, expect, it } from 'vitest';
import { DEFAULT_SIGMA, leaderboard, nextSeason } from './rating';
import { makeReport, settleNow, usersWithLadder, world } from './testkit';

const S2 = { family: 'sample/solo', seasonId: 'sample:s2' };

describe('換季', () => {
  it('[REPORT-13] 換季記錄成換季紀錄，與報告共用同一個結算序號序列：報告 → 換季 → 報告的序號依序遞增', async () => {
    const w = await world();
    const [a, b] = await usersWithLadder(w, 2);
    const first = await settleNow(w, makeReport({ matchId: 'm1', users: [a!, b!], ranked: true }));
    expect(await nextSeason(w.db, 'sample', w.clock.now(), null)).toBe('sample:s2');
    const second = await settleNow(w, makeReport({ matchId: 'm2', users: [a!, b!], ranked: true, ladder: S2 }));

    const change = await w.db.selectFrom('season_changes').selectAll().executeTakeFirstOrThrow();
    expect(change).toMatchObject({ game_id: 'sample', from_season_id: 'sample:s1', to_season_id: 'sample:s2', at: w.clock.now() });
    expect(Number(change.seq)).toBeGreaterThan(first.seq);
    expect(second.seq).toBeGreaterThan(Number(change.seq));
    // 序號是同一個序列：沒有兩筆（報告或換季紀錄）用到同一個序號
    const seqs = [...(await w.db.selectFrom('match_reports').select('seq').execute()), ...(await w.db.selectFrom('season_changes').select('seq').execute())].map((r) => Number(r.seq));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('[RATE-05] 換季後每位在舊賽季有積分的玩家都得到新賽季的積分：μ 保留、σ 提高、局數與勝場歸零，不在新賽季排行榜上', async () => {
    const w = await world();
    const [a] = await usersWithLadder(w, 1);
    await w.db.insertInto('ratings').values({ user_id: a!, ladder_id: 'sample/solo:s1', mu: 30, sigma: 3, games: 12, wins: 5, updated_at: 1 }).execute();
    await nextSeason(w.db, 'sample', w.clock.now(), null);
    const row = await w.db.selectFrom('ratings').selectAll().where('user_id', '=', a!).where('ladder_id', '=', 'sample/solo:s2').executeTakeFirstOrThrow();
    expect(row).toMatchObject({ mu: 30, games: 0, wins: 0 });
    expect(row.sigma).toBeCloseTo(5.134, 3);
    expect(row.sigma).toBeLessThanOrEqual(DEFAULT_SIGMA);
    expect(await leaderboard(w.db, 'sample/solo:s2')).toEqual([]);
    // 舊賽季的積分原封不動
    expect(await w.db.selectFrom('ratings').selectAll().where('ladder_id', '=', 'sample/solo:s1').executeTakeFirstOrThrow()).toMatchObject({ mu: 30, sigma: 3, games: 12 });
  });

  it('[RATE-05] 換季後賽季列表：舊賽季停用、新賽季啟用', async () => {
    const w = await world();
    expect(await nextSeason(w.db, 'sample', w.clock.now(), null)).toBe('sample:s2');
    const seasons = await w.db.selectFrom('seasons').selectAll().orderBy('id').execute();
    expect(seasons.map((s) => [s.id, s.active])).toEqual([
      ['sample:s1', 0],
      ['sample:s2', 1],
    ]);
  });

  it('[RATE-05a] 換季後新開的積分局計入新賽季（即使玩家已有由舊賽季軟重置出來的列）；舊賽季的排行榜保持原樣', async () => {
    const w = await world();
    const [a, b] = await usersWithLadder(w, 2);
    for (let i = 0; i < 10; i++) await settleNow(w, makeReport({ matchId: `s1-${i}`, users: [a!, b!], ranked: true }));
    const before = await leaderboard(w.db, 'sample/solo:s1');
    expect(before).toHaveLength(2);

    await nextSeason(w.db, 'sample', w.clock.now(), null);
    // 換季後新開的積分局（報告的天梯是開局時決定的第 2 季）：玩家在第 2 季已有軟重置出來的列，第一場照常寫入
    await settleNow(w, makeReport({ matchId: 's2-0', users: [a!, b!], ranked: true, ladder: S2, results: ['loss', 'win'] }));

    expect(await leaderboard(w.db, 'sample/solo:s1')).toEqual(before);
    const s2 = await w.db.selectFrom('ratings').selectAll().where('ladder_id', '=', 'sample/solo:s2').orderBy('user_id').execute();
    expect(s2.map((r) => r.games)).toEqual([1, 1]);
    // 第 2 季只有 1 局，還在定級中，不在榜上
    expect(await leaderboard(w.db, 'sample/solo:s2')).toEqual([]);
  });
});

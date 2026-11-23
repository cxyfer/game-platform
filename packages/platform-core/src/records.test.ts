import { sampleBots } from '@sample/bots';
import { sample } from '@sample/rules';
import { describe, expect, it } from 'vitest';
import { leaderboard } from './rating';
import { profileOf, purgeOldMatches, replayOf, CASUAL_RETENTION_MS } from './records';
import { makeReport, settleNow, usersWithLadder, world, type World } from './testkit';

const DAY = 24 * 3600_000;

/** 另一款遊戲：宣告類別統計鍵 style 與數值統計鍵 score */
function withCategoryGame(w: World) {
  const game = {
    ...sample,
    id: 'sample-c',
    statKeys: [
      { key: 'style', kind: 'category' as const, labelKey: 'sample-c.style' },
      { key: 'score', kind: 'number' as const, labelKey: 'sample-c.score' },
    ],
  };
  w.registry.register(game, { ...sampleBots, gameId: 'sample-c' });
}

const profile = (w: World, userId: string) => profileOf(w.db, w.registry, userId).then((p) => p!);

describe('個人戰績', () => {
  it('[RATE-08] 依遊戲宣告的類別統計鍵分項：總局數、勝率與每個值的局數與勝場', async () => {
    const w = await world();
    withCategoryGame(w);
    const [u, o] = await usersWithLadder(w, 2);
    await settleNow(w, makeReport({ matchId: 'a', gameId: 'sample-c', users: [u!, o!], stats: [{ style: 'a', score: 3 }, { style: 'b', score: 1 }] }));
    await settleNow(w, makeReport({ matchId: 'b', gameId: 'sample-c', users: [o!, u!], stats: [{ style: 'a', score: 3 }, { style: 'b', score: 1 }] }));
    const p = await profile(w, u!);
    // 第一場 u 的 style = a 且獲勝；第二場 u 在座位 1，style = b 且落敗
    expect(p.totals).toEqual({ games: 2, wins: 1 });
    expect(p.byStat).toEqual([{ gameId: 'sample-c', key: 'style', labelKey: 'sample-c.style', values: { a: { games: 1, wins: 1 }, b: { games: 1, wins: 0 } } }]);
  });

  it('[RATE-08] 沒有宣告類別統計鍵的遊戲：總局數與勝率照常，沒有任何分項（數值統計鍵不分項）', async () => {
    const w = await world();
    const [u, o] = await usersWithLadder(w, 2);
    await settleNow(w, makeReport({ users: [u!, o!], stats: [{ score: 4 }, { score: 1 }] }));
    const p = await profile(w, u!);
    expect(p.totals).toEqual({ games: 1, wins: 1 });
    expect(p.byStat).toEqual([]);
  });

  it('[RATE-08][REPORT-08] 作廢的報告不計入總局數、勝率與分項，只出現在最近對局清單並標示作廢', async () => {
    const w = await world();
    withCategoryGame(w);
    const [u, o] = await usersWithLadder(w, 2);
    await settleNow(w, makeReport({ matchId: 'ok', gameId: 'sample-c', users: [u!, o!], stats: [{ style: 'a' }, { style: 'b' }], endedAt: 2000 }));
    await settleNow(w, makeReport({ matchId: 'void', gameId: 'sample-c', users: [u!, o!], void: true, endedAt: 3000 }));
    const p = await profile(w, u!);
    expect(p.totals).toEqual({ games: 1, wins: 1 });
    expect(p.byStat[0]!.values).toEqual({ a: { games: 1, wins: 1 } });
    expect(p.recent.map((r) => [r.matchId, r.status, r.result])).toEqual([
      ['void', 'aborted', null],
      ['ok', 'finished', 'win'],
    ]);
    expect(p.recent[0]).toMatchObject({ gameId: 'sample-c', ranked: false });
  });

  it('[RATE-08] 只計入該玩家自己的座位：同場對局的其他玩家與電腦不影響他的戰績', async () => {
    const w = await world();
    const [u, o, x] = await usersWithLadder(w, 3);
    await settleNow(w, makeReport({ users: [o!, u!, x!], results: ['win', 'loss', 'loss'] }));
    expect((await profile(w, u!)).totals).toEqual({ games: 1, wins: 0 });
    expect((await profile(w, o!)).totals).toEqual({ games: 1, wins: 1 });
  });
});

describe('排行榜與定級', () => {
  it('[RATE-04] 完成第 9 局時不在排行榜上、個人頁標示定級中；完成第 10 局後上榜並不再標示', async () => {
    const w = await world();
    const [u, o] = await usersWithLadder(w, 2);
    for (let i = 0; i < 9; i++) await settleNow(w, makeReport({ matchId: `g${i}`, users: [u!, o!], ranked: true }));
    expect(await leaderboard(w.db, 'sample/solo:s1')).toEqual([]);
    expect((await profile(w, u!)).ratings).toMatchObject([{ ladderId: 'sample/solo:s1', games: 9, provisional: true }]);

    await settleNow(w, makeReport({ matchId: 'g9', users: [u!, o!], ranked: true }));
    const board = await leaderboard(w.db, 'sample/solo:s1');
    expect(board.map((r) => [r.rank, r.userId, r.games])).toEqual([
      [1, u, 10],
      [2, o, 10],
    ]);
    expect((await profile(w, u!)).ratings).toMatchObject([{ games: 10, provisional: false }]);
  });

  it('[RATE-03] 不同的規則組家族分開計算：家族 A 的積分局不會出現在家族 B 的天梯', async () => {
    const w = await world();
    const [u, o] = await usersWithLadder(w, 2);
    await settleNow(w, makeReport({ users: [u!, o!], ranked: true }));
    const mine = (await profile(w, u!)).ratings;
    expect(mine.map((r) => r.family)).toEqual(['sample/solo']);
    expect(await w.db.selectFrom('ratings').select('ladder_id').where('ladder_id', '=', 'sample/teams:s1').execute()).toEqual([]);
    expect(await leaderboard(w.db, 'sample/teams:s1')).toEqual([]);
  });
});

describe('保存期限', () => {
  /** 手動建立一場已結束的對局（matches、match_seats），再結算它的報告 */
  async function endedMatch(w: World, id: string, users: string[], ranked: boolean, endedAt: number) {
    await w.db
      .insertInto('matches')
      .values({ id, room_id: 'r', game_id: 'sample', rules_version: '1', ruleset_id: 'sample/solo@1', options: '{"gameOptions":{}}', seed: w.deps.cipher.encrypt(new Uint8Array(32)), status: 'finished', ranked: ranked ? 1 : 0, ladder_id: ranked ? 'sample/solo:s1' : null, version: 0, outcome: '{}', started_at: endedAt - 1000, ended_at: endedAt })
      .execute();
    await w.db.insertInto('match_seats').values(users.map((u, seat) => ({ match_id: id, seat, user_id: u, name: u, attributes: '{}' }))).execute();
    await settleNow(w, makeReport({ matchId: id, users, ranked, endedAt }));
  }

  it('[REC-05] 休閒局結束 90 天後清除對局資料（重播不再提供），積分局的對局資料永久保存', async () => {
    const w = await world();
    const [u, o] = await usersWithLadder(w, 2);
    const t0 = w.clock.now();
    await endedMatch(w, 'casual', [u!, o!], false, t0 - 91 * DAY);
    await endedMatch(w, 'ranked', [u!, o!], true, t0 - 91 * DAY);
    expect(await replayOf(w.db, w.deps.cipher, 'casual')).not.toBeNull();

    expect(CASUAL_RETENTION_MS).toBe(90 * DAY);
    expect(await purgeOldMatches(w.db, t0)).toBe(1);
    expect(await replayOf(w.db, w.deps.cipher, 'casual')).toBeNull();
    expect(await replayOf(w.db, w.deps.cipher, 'ranked')).not.toBeNull();
    expect(await w.db.selectFrom('match_seats').select('match_id').where('match_id', '=', 'casual').execute()).toEqual([]);
  });

  it('[REC-05] 90 天內的休閒局不清除', async () => {
    const w = await world();
    const [u, o] = await usersWithLadder(w, 2);
    const t0 = w.clock.now();
    await endedMatch(w, 'recent', [u!, o!], false, t0 - 89 * DAY);
    expect(await purgeOldMatches(w.db, t0)).toBe(0);
    expect(await replayOf(w.db, w.deps.cipher, 'recent')).not.toBeNull();
  });

  it('[REC-05a] 清除之後報告、戰績與積分都還在：個人頁的總局數與勝場不變', async () => {
    const w = await world();
    const [u, o] = await usersWithLadder(w, 2);
    const t0 = w.clock.now();
    await endedMatch(w, 'old-casual', [u!, o!], false, t0 - 100 * DAY);
    await endedMatch(w, 'old-ranked', [u!, o!], true, t0 - 100 * DAY);
    const before = await profile(w, u!);
    expect(before.totals).toEqual({ games: 2, wins: 2 });

    await purgeOldMatches(w.db, t0);
    const after = await profile(w, u!);
    expect(after.totals).toEqual(before.totals);
    expect(after.ratings).toEqual(before.ratings);
    expect(await w.db.selectFrom('match_reports').select('match_id').orderBy('match_id').execute()).toEqual([{ match_id: 'old-casual' }, { match_id: 'old-ranked' }]);
    expect((await w.db.selectFrom('report_seats').select('match_id').execute()).length).toBe(4);
    expect((await w.db.selectFrom('rating_events').select('match_id').execute()).length).toBe(2);
  });
});

describe('個人頁的成就', () => {
  const find = (p: Awaited<ReturnType<typeof profile>>, id: string) => p.achievements.find((a) => a.id === id)!;

  it('[ACH-09] 列出所有成就：已解鎖的級別有解鎖時間與對局，未解鎖的有目前進度與各級門檻', async () => {
    const w = await world();
    const [u, o] = await usersWithLadder(w, 2);
    await settleNow(w, makeReport({ matchId: 'a', users: [u!, o!] }));
    const p = await profile(w, u!);
    expect(find(p, 'platform:games-played')).toMatchObject({
      scope: 'platform',
      gameId: null,
      nameKey: 'ach.platform.games-played',
      descriptionKey: 'ach.platform.games-played.desc',
      progress: 1,
      tiers: [
        { threshold: 1, unlockedAt: w.clock.now(), matchId: 'a' },
        { threshold: 10, unlockedAt: null, matchId: null },
        { threshold: 100, unlockedAt: null, matchId: null },
      ],
    });
    // 輸家：勝場數進度為 0，沒有任何解鎖
    const loser = await profile(w, o!);
    expect(find(loser, 'platform:wins')).toMatchObject({ progress: 0, tiers: [{ unlockedAt: null }, { unlockedAt: null }, { unlockedAt: null }] });
    // 遊戲宣告的成就與平台成就並列
    expect(p.achievements.map((a) => a.id)).toEqual(expect.arrayContaining(['platform:wins', 'platform:active-days', 'sample:winning-streak', 'sample:high-score']));
    expect(find(p, 'sample:winning-streak')).toMatchObject({ scope: 'game', gameId: 'sample' });
  });

  it('[ACH-09] 連續型顯示目前的連續數：中斷後歸零，已解鎖的級別保留', async () => {
    const w = await world();
    const [u, o] = await usersWithLadder(w, 2);
    for (const id of ['a', 'b']) await settleNow(w, makeReport({ matchId: id, users: [u!, o!] }));
    let p = await profile(w, u!);
    expect(find(p, 'sample:winning-streak')).toMatchObject({ progress: 2, tiers: [{ threshold: 2, matchId: 'b' }, { unlockedAt: null }, { unlockedAt: null }] });
    expect(find(p, 'sample:winning-streak').tiers[0]!.unlockedAt).not.toBeNull();
    await settleNow(w, makeReport({ matchId: 'c', users: [u!, o!], results: ['loss', 'win'] }));
    p = await profile(w, u!);
    expect(find(p, 'sample:winning-streak').progress).toBe(0);
    expect(find(p, 'sample:winning-streak').tiers[0]!.unlockedAt).not.toBeNull();
  });

  it('[ACH-11a] 定義已經不存在的成就不顯示（解鎖紀錄仍保留）', async () => {
    const w = await world();
    const [u] = await usersWithLadder(w, 1);
    await w.db.insertInto('achievement_unlocks').values({ user_id: u!, achievement_id: 'gone:thing', tier: 1, match_id: 'x', seq: 1, unlocked_at: 1 }).execute();
    const p = await profile(w, u!);
    expect(p.achievements.some((a) => a.id === 'gone:thing')).toBe(false);
    expect((await w.db.selectFrom('achievement_unlocks').select('user_id').execute()).length).toBe(1);
  });
});

import type { AchievementDef } from '@platform/game-sdk';
import { describe, expect, it } from 'vitest';
import { buildCatalog, type CatalogEntry } from './achievements';
import { nextSeason } from './rating';
import { settleReport } from './settlement';
import { guest, makeReport, settleCtx, world, type World } from './testkit';

const DAY = 86_400_000;

const defs: AchievementDef[] = [
  { id: 'played', nameKey: 'n', descriptionKey: 'd', categories: ['versus', 'other'], counter: { kind: 'count' }, tiers: [2] },
  { id: 'points', nameKey: 'n', descriptionKey: 'd', categories: ['versus', 'other'], counter: { kind: 'sum', stat: 'score' }, tiers: [10, 20] },
];
const CATALOG: CatalogEntry[] = buildCatalog([{ id: 'sample', achievements: defs }]);

const users = async (w: World, n: number) => {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push((await guest(w)).id);
  return out;
};

const settle = (w: World, report: unknown, now = w.clock.now(), catalog: readonly CatalogEntry[] = CATALOG) =>
  w.db.transaction().execute((tx) => settleReport(tx, report, { ...settleCtx(w), now, catalog }));

const progressOf = async (w: World, userId: string, id: string) => {
  const row = await w.db.selectFrom('achievement_progress').selectAll().where('user_id', '=', userId).where('achievement_id', '=', id).executeTakeFirst();
  return row ? (JSON.parse(row.state) as { value: number }).value : null;
};
const unlocksOf = (w: World) => w.db.selectFrom('achievement_unlocks').selectAll().orderBy('user_id').orderBy('achievement_id').orderBy('tier').execute();
const snapshot = async (w: World) => ({
  progress: await w.db.selectFrom('achievement_progress').selectAll().orderBy('user_id').orderBy('achievement_id').execute(),
  unlocks: await unlocksOf(w),
});

describe('結算時更新成就', () => {
  it('[ACH-02][ACH-07] 達到門檻時解鎖，解鎖紀錄含級別、對局、序號與該報告的結算時間', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await settle(w, makeReport({ matchId: 'm1', users: [a!, b!] }), 1000);
    expect(await progressOf(w, a!, 'sample:played')).toBe(1);
    expect((await unlocksOf(w)).filter((u) => u.achievement_id === 'sample:played')).toEqual([]);
    await settle(w, makeReport({ matchId: 'm2', users: [a!, b!] }), 2000);
    const rows = (await unlocksOf(w)).filter((u) => u.achievement_id === 'sample:played');
    expect(rows.map((u) => [u.user_id, u.tier, u.match_id, Number(u.unlocked_at), Number(u.seq)]).sort()).toEqual([[a, 1, 'm2', 2000, 2], [b, 1, 'm2', 2000, 2]].sort());
  });

  it('[ACH-03] 一場對局越過兩級：同時解鎖，對局與時間相同', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await settle(w, makeReport({ matchId: 'm1', users: [a!, b!], stats: [{ score: 25 }, { score: 1 }] }), 3000);
    const mine = (await unlocksOf(w)).filter((u) => u.user_id === a && u.achievement_id === 'sample:points');
    expect(mine.map((u) => [u.tier, u.match_id, Number(u.unlocked_at)])).toEqual([[1, 'm1', 3000], [2, 'm1', 3000]]);
    expect(await progressOf(w, b!, 'sample:points')).toBe(1);
  });

  it('[ACH-01a] 遊戲成就不看其他遊戲的報告，平台成就看所有遊戲', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await settle(w, makeReport({ matchId: 'm1', gameId: 'other-game', users: [a!, b!], stats: [{}, {}] }), 1000);
    expect(await progressOf(w, a!, 'sample:played')).toBeNull();
    expect(await progressOf(w, a!, 'platform:games-played')).toBe(1);
  });

  it('[ACH-05] 作廢的報告不改變任何成就', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await settle(w, makeReport({ matchId: 'v1', users: [a!, b!], void: true }), 1000);
    expect(await snapshot(w)).toEqual({ progress: [], unlocks: [] });
  });

  it('[ACH-06] 同一份報告重複結算：計數器與解鎖紀錄都不變', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const r = makeReport({ matchId: 'm1', users: [a!, b!], stats: [{ score: 25 }, { score: 1 }] });
    await settle(w, r, 1000);
    const before = await snapshot(w);
    expect(before.unlocks.length).toBeGreaterThan(0);
    const again = await settle(w, r, 9999);
    expect(again.duplicate).toBe(true);
    expect(await snapshot(w)).toEqual(before);
  });

  it('[ACH-10a] 結算回傳的解鎖內容取自解鎖紀錄；重複結算回傳相同的內容', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const r = makeReport({ matchId: 'm1', users: [a!, b!], stats: [{ score: 25 }, { score: 1 }] });
    const first = await settle(w, r, 1000);
    const rows = await unlocksOf(w);
    expect(first.unlocks.length).toBe(rows.length);
    expect(first.unlocks.map((u) => [u.userId, u.achievementId, u.tier, u.matchId, u.unlockedAt]).sort()).toEqual(rows.map((u) => [u.user_id, u.achievement_id, u.tier, u.match_id, Number(u.unlocked_at)]).sort());
    const second = await settle(w, r, 5000);
    expect(second.duplicate).toBe(true);
    expect(second.unlocks).toEqual(first.unlocks);
    // 沒有解鎖任何遊戲成就的對局：回傳的解鎖只含平台成就
    const later = await settle(w, makeReport({ matchId: 'm2', users: [b!, a!], stats: [{ score: 0 }, { score: 0 }] }), 2000);
    expect(later.unlocks.filter((u) => u.achievementId.startsWith('sample:') && u.achievementId !== 'sample:played')).toEqual([]);
    expect(later.unlocks.every((u) => u.matchId === 'm2')).toBe(true);
  });

  it('[ACH-13] 電腦座位不產生進度；同一位玩家的多個座位只計第一個座位', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const r = makeReport({ matchId: 'm1', users: [a!, b!, a!], results: ['win', 'loss', 'loss'] });
    r.seats[1] = { ...r.seats[1]!, participant: { kind: 'bot', level: 'easy' } };
    await settle(w, r, 1000);
    expect(await progressOf(w, a!, 'platform:games-played')).toBe(1);
    expect(await progressOf(w, a!, 'platform:wins')).toBe(1);
    expect(await w.db.selectFrom('achievement_progress').select('user_id').where('user_id', '=', b!).execute()).toEqual([]);
  });

  it('[ACH-14] 換季不改變成就的進度與解鎖紀錄', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await settle(w, makeReport({ matchId: 'm1', users: [a!, b!], stats: [{ score: 25 }, { score: 1 }] }), 1000);
    const before = await snapshot(w);
    await nextSeason(w.db, 'sample', 5000, null);
    expect(await snapshot(w)).toEqual(before);
  });

  it('[ACH-08][ACH-08a] 平台成就：跨遊戲跨日累計總局數、玩過的遊戲數、勝場數與活躍天數', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await settle(w, makeReport({ matchId: 'm1', gameId: 'sample', users: [a!, b!] }), 10 * DAY + DAY - 1000);
    await settle(w, makeReport({ matchId: 'm2', gameId: 'other-game', users: [a!, b!], stats: [{}, {}] }), 11 * DAY + 1000);
    await settle(w, makeReport({ matchId: 'm3', gameId: 'sample', users: [b!, a!] }), 11 * DAY + 2000);
    const v = (id: string) => progressOf(w, a!, id);
    expect([await v('platform:games-played'), await v('platform:games-variety'), await v('platform:wins'), await v('platform:active-days')]).toEqual([3, 2, 2, 2]);
  });

  it('壞掉的進度資料不會讓結算丟錯：視為沒有進度重新累計', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await settle(w, makeReport({ matchId: 'm1', users: [a!, b!] }), 1000);
    await w.db.updateTable('achievement_progress').set({ state: 'not json' }).execute();
    await settle(w, makeReport({ matchId: 'm2', users: [a!, b!] }), 2000);
    expect(await progressOf(w, a!, 'platform:games-played')).toBe(1);
  });
});

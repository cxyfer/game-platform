import type { AchievementDef } from '@platform/game-sdk';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildCatalog, catalogFingerprint, PLATFORM_ACHIEVEMENTS, type CatalogEntry } from './achievements';
import { ensureAchievements, recomputeAchievements } from './achievements-recompute';
import { settleReport } from './settlement';
import { guest, makeReport, settleCtx, world, type World } from './testkit';

const def = (tiers: number[], counter: AchievementDef['counter'] = { kind: 'count' }): AchievementDef => ({ id: 'played', nameKey: 'n', descriptionKey: 'd', categories: ['versus', 'other'], counter, tiers });
const catalogOf = (...defs: AchievementDef[]): CatalogEntry[] => buildCatalog([{ id: 'sample', achievements: defs }]);

const settle = (w: World, report: unknown, now: number, catalog: readonly CatalogEntry[]) => w.db.transaction().execute((tx) => settleReport(tx, report, { ...settleCtx(w), now, catalog }));
const users = async (w: World, n: number) => {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push((await guest(w)).id);
  return out;
};
const snapshot = async (w: World) => ({
  progress: (await w.db.selectFrom('achievement_progress').selectAll().orderBy('user_id').orderBy('achievement_id').execute()).map((r) => ({ ...r, updated_seq: Number(r.updated_seq) })),
  unlocks: (await w.db.selectFrom('achievement_unlocks').selectAll().orderBy('user_id').orderBy('achievement_id').orderBy('tier').execute()).map((r) => ({ ...r, seq: Number(r.seq), unlocked_at: Number(r.unlocked_at) })),
});

describe('重算（ACH-11）', () => {
  it('[ACH-11] 即時逐場結算的進度與解鎖紀錄，等於從歷史報告重算的結果（property）', async () => {
    const catalog = catalogOf(def([2, 4]), { ...def([3, 6], { kind: 'sum', stat: 'score' }), id: 'points' }, { ...def([2], { kind: 'streak', when: { result: 'win' } }), id: 'streak', categories: ['versus'] });
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            users: fc.shuffledSubarray([0, 1, 2], { minLength: 1, maxLength: 3 }),
            void: fc.boolean(),
            gameId: fc.constantFrom('sample', 'other-game'),
            results: fc.array(fc.constantFrom('win' as const, 'loss' as const, 'draw' as const), { minLength: 3, maxLength: 3 }),
            scores: fc.array(fc.integer({ min: 0, max: 5 }), { minLength: 3, maxLength: 3 }),
            dt: fc.integer({ min: 0, max: 2 * 86_400_000 }),
          }),
          { maxLength: 14 },
        ),
        async (specs) => {
          const w = await world();
          const ids = await users(w, 3);
          let at = 50 * 86_400_000;
          for (const [i, s] of specs.entries()) {
            at += s.dt;
            const us = s.users.map((n) => ids[n]!);
            const r = makeReport({
              matchId: `m${i}`,
              gameId: s.gameId,
              users: us,
              void: s.void,
              results: s.results,
              stats: s.users.map((_, k): Record<string, number> => (s.gameId === 'sample' ? { score: s.scores[k]! } : {})),
            });
            await settle(w, r, at, catalog);
          }
          const live = await snapshot(w);
          const res = await recomputeAchievements(w.db, catalog);
          expect(await snapshot(w)).toEqual(live);
          expect(res.addedUnlocks).toBe(0);
        },
      ),
      { numRuns: 25 },
    );
  });

  it('[ACH-11a] 門檻調高：進度不變、既有的解鎖紀錄與時間都不變', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const old = catalogOf(def([3]));
    for (const [i, at] of [1000, 2000, 3000].entries()) await settle(w, makeReport({ matchId: `m${i}`, users: [a!, b!] }), at, old);
    const before = await snapshot(w);
    const res = await recomputeAchievements(w.db, catalogOf(def([5])));
    expect(res.addedUnlocks).toBe(0);
    expect(await snapshot(w)).toEqual(before);
  });

  it('[ACH-11a] 門檻調低：新增解鎖，對局與時間是歷史上第一次達到門檻的那份報告', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const old = catalogOf(def([5]));
    for (const [i, at] of [1000, 2000, 3000].entries()) await settle(w, makeReport({ matchId: `m${i}`, users: [a!, b!] }), at, old);
    expect((await snapshot(w)).unlocks.filter((u) => u.achievement_id === 'sample:played')).toEqual([]);
    await recomputeAchievements(w.db, catalogOf(def([3])));
    const mine = (await snapshot(w)).unlocks.filter((u) => u.achievement_id === 'sample:played' && u.user_id === a);
    expect(mine).toEqual([{ user_id: a, achievement_id: 'sample:played', tier: 1, match_id: 'm2', seq: 3, unlocked_at: 3000 }]);
  });

  it('[ACH-11a] 定義被移除：進度刪除，解鎖紀錄保留', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const old = catalogOf(def([1]));
    await settle(w, makeReport({ matchId: 'm1', users: [a!, b!] }), 1000, old);
    const hadUnlock = (await snapshot(w)).unlocks.some((u) => u.achievement_id === 'sample:played');
    expect(hadUnlock).toBe(true);
    await recomputeAchievements(w.db, buildCatalog([]));
    const after = await snapshot(w);
    expect(after.progress.some((p) => p.achievement_id === 'sample:played')).toBe(false);
    expect(after.unlocks.some((u) => u.achievement_id === 'sample:played')).toBe(true);
  });

  it('[ACH-11] 重算略過換季紀錄與其他玩家無關的資料：歷史為空時不產生任何進度', async () => {
    const w = await world();
    const res = await recomputeAchievements(w.db, buildCatalog([]));
    expect(res).toEqual({ progressRows: 0, addedUnlocks: 0 });
  });
});

describe('啟動時補算（ACH-12）', () => {
  it('[ACH-12] 第一次啟動：既有的報告被補算，解鎖時間是各報告的結算時間，並記錄指紋', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    // 模擬部署前就結算過的報告：結算時沒有任何成就定義
    for (const [i, at] of [1000, 2000, 3000].entries()) await settle(w, makeReport({ matchId: `m${i}`, users: [a!, b!] }), at, []);
    expect((await snapshot(w)).progress).toEqual([]);
    const catalog = catalogOf(def([2]));
    const res = await ensureAchievements(w.db, catalog);
    expect(res.recomputed).toBe(true);
    const snap = await snapshot(w);
    expect(snap.unlocks.find((u) => u.user_id === a && u.achievement_id === 'sample:played')).toMatchObject({ tier: 1, match_id: 'm1', unlocked_at: 2000 });
    const meta = await w.db.selectFrom('achievement_meta').selectAll().where('name', '=', 'fingerprint').executeTakeFirstOrThrow();
    expect(meta.value).toBe(catalogFingerprint(catalog));
  });

  it('[ACH-12] 定義沒有改變：再次啟動不重算，進度與解鎖紀錄保持原狀', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    const catalog = catalogOf(def([2]));
    await settle(w, makeReport({ matchId: 'm1', users: [a!, b!] }), 1000, []);
    await ensureAchievements(w.db, catalog);
    await w.db.updateTable('achievement_progress').set({ state: '{"value":99}' }).where('user_id', '=', a!).where('achievement_id', '=', 'sample:played').execute();
    const tampered = await snapshot(w);
    const res = await ensureAchievements(w.db, catalog);
    expect(res.recomputed).toBe(false);
    expect(await snapshot(w)).toEqual(tampered);
  });

  it('[ACH-12] 定義改變：再次啟動重算並更新指紋', async () => {
    const w = await world();
    const [a, b] = await users(w, 2);
    await settle(w, makeReport({ matchId: 'm1', users: [a!, b!] }), 1000, []);
    await ensureAchievements(w.db, catalogOf(def([2])));
    const next = catalogOf(def([2]), { ...def([1]), id: 'extra' });
    const res = await ensureAchievements(w.db, next);
    expect(res.recomputed).toBe(true);
    expect((await snapshot(w)).progress.some((p) => p.achievement_id === 'sample:extra')).toBe(true);
    expect((await w.db.selectFrom('achievement_meta').select('value').where('name', '=', 'fingerprint').executeTakeFirstOrThrow()).value).toBe(catalogFingerprint(next));
  });

  it('[ACH-12] 平台成就的目錄本身也納入指紋', () => {
    expect(catalogFingerprint(PLATFORM_ACHIEVEMENTS)).not.toBe(catalogFingerprint(PLATFORM_ACHIEVEMENTS.slice(1)));
  });
});

import { canonical } from '@platform/game-sdk';
import type { MatchReport } from '@platform/protocol';
import { catalogFingerprint, replayAchievements, type CatalogEntry } from './achievements';
import type { Db, Tx } from './db/schema';
import { lockSettlement } from './sequence';

/**
 * 成就重算（ACH-11、ACH-11a、ACH-12）：依結算序號把歷史報告重播一遍，用目前的成就定義從空狀態重算進度與解鎖。
 * 重播與即時結算共用 `settleAchievements`，所以定義沒有改變時結果一定一致。
 * - 進度整批取代；定義被移除的成就，進度隨之刪除。
 * - 解鎖與既有的紀錄取聯集：已存在的（玩家、成就、級別）不動，沒有的新增；從不撤銷、不改時間。
 * - 換季紀錄不影響成就（ACH-14），所以不是輸入。變更 4 之前沒有報告的歷史不在其中（與 RATE-08 一致）。
 */

export interface RecomputeAchievementsResult {
  /** 重算後寫入的進度列數 */
  progressRows: number;
  /** 新增的解鎖列數（既有的不計） */
  addedUnlocks: number;
}

const CHUNK = 100;

async function recomputeIn(tx: Tx, catalog: readonly CatalogEntry[]): Promise<RecomputeAchievementsResult> {
  const reports = await tx.selectFrom('match_reports').select(['seq', 'settled_at', 'body']).orderBy('seq').execute();
  const replayed = replayAchievements(
    catalog,
    reports.map((r) => ({ seq: Number(r.seq), settledAt: Number(r.settled_at), report: JSON.parse(r.body) as MatchReport })),
  );

  await tx.deleteFrom('achievement_progress').execute();
  const progress = replayed.progress.map((p) => ({ user_id: p.userId, achievement_id: p.achievementId, state: canonical(p.state), updated_seq: p.seq }));
  for (let i = 0; i < progress.length; i += CHUNK) await tx.insertInto('achievement_progress').values(progress.slice(i, i + CHUNK)).execute();

  const existing = new Set((await tx.selectFrom('achievement_unlocks').select(['user_id', 'achievement_id', 'tier']).execute()).map((r) => `${r.user_id}|${r.achievement_id}|${r.tier}`));
  const added = replayed.unlocks.filter((u) => !existing.has(`${u.userId}|${u.achievementId}|${u.tier}`));
  const rows = added.map((u) => ({ user_id: u.userId, achievement_id: u.achievementId, tier: u.tier, match_id: u.matchId, seq: u.seq, unlocked_at: u.unlockedAt }));
  for (let i = 0; i < rows.length; i += CHUNK) await tx.insertInto('achievement_unlocks').values(rows.slice(i, i + CHUNK)).execute();
  return { progressRows: progress.length, addedUnlocks: rows.length };
}

/** 重算：在一個交易內鎖住結算序號，不與結算、換季交易交錯（ACH-11） */
export function recomputeAchievements(db: Db, catalog: readonly CatalogEntry[]): Promise<RecomputeAchievementsResult> {
  return db.transaction().execute(async (tx) => {
    await lockSettlement(tx);
    return recomputeIn(tx, catalog);
  });
}

/**
 * 啟動時呼叫，必須在接受結算之前（ACH-12）：目前成就定義的指紋與記錄的不同（含從來沒有記錄）就重算並記錄指紋，相同就什麼都不做。
 * 在鎖住結算序號的同一個交易內完成，所以不會有結算穿插在「檢查指紋」與「重算」之間。
 * 沒有這一步，部署後、重算前結算的對局會從 0 開始累計，並寫下之後不能撤銷的解鎖，時間與對局永遠是錯的。
 */
export function ensureAchievements(db: Db, catalog: readonly CatalogEntry[]): Promise<RecomputeAchievementsResult & { recomputed: boolean }> {
  return db.transaction().execute(async (tx) => {
    await lockSettlement(tx);
    const fingerprint = catalogFingerprint(catalog);
    const meta = await tx.selectFrom('achievement_meta').select('value').where('name', '=', 'fingerprint').executeTakeFirst();
    if (meta?.value === fingerprint) return { recomputed: false, progressRows: 0, addedUnlocks: 0 };
    const res = await recomputeIn(tx, catalog);
    await tx
      .insertInto('achievement_meta')
      .values({ name: 'fingerprint', value: fingerprint })
      .onConflict((oc) => oc.column('name').doUpdateSet({ value: fingerprint }))
      .execute();
    return { recomputed: true, ...res };
  });
}

import { canonical } from '@platform/game-sdk';
import type { MatchReport } from '@platform/protocol';
import { humanSeats, settleAchievements, type AchState, type CatalogEntry, type Unlock } from './achievements';
import type { DbOrTx, Tx } from './db/schema';

/** 進度欄位解析：壞掉的資料視為沒有進度（不丟錯，丟錯會使結算交易回滾） */
export function parseState(json: string): AchState | null {
  try {
    const v = JSON.parse(json) as Partial<AchState> | null;
    if (!v || typeof v.value !== 'number' || !Number.isFinite(v.value)) return null;
    return { value: v.value, ...(Array.isArray(v.seen) ? { seen: v.seen as Array<string | number> } : {}) };
  } catch {
    return null;
  }
}

/**
 * 結算時計算成就（ACH-05）：在結算交易內、取得結算序號之後呼叫（序號同時是全平台的鎖，同一位玩家的進度讀寫不會交錯）。
 * 作廢的報告不計入；進度與解鎖由 `settleAchievements` 決定，這裡只負責讀寫。
 */
export async function applyAchievements(tx: Tx, report: MatchReport, seq: number, settledAt: number, catalog: readonly CatalogEntry[]): Promise<void> {
  if (report.endReason !== 'completed') return;
  const userIds = humanSeats(report).map((x) => x.userId);
  if (!userIds.length) return;
  const states = new Map<string, AchState | null>();
  for (const r of await tx.selectFrom('achievement_progress').selectAll().where('user_id', 'in', userIds).execute()) states.set(`${r.user_id}|${r.achievement_id}`, parseState(r.state));
  const unlocked = new Map<string, Set<number>>();
  for (const r of await tx.selectFrom('achievement_unlocks').select(['user_id', 'achievement_id', 'tier']).where('user_id', 'in', userIds).execute()) {
    const k = `${r.user_id}|${r.achievement_id}`;
    unlocked.set(k, (unlocked.get(k) ?? new Set()).add(r.tier));
  }
  const res = settleAchievements(catalog, report, seq, settledAt, (u, a) => ({ state: states.get(`${u}|${a}`) ?? null, unlocked: unlocked.get(`${u}|${a}`) ?? new Set() }));
  for (const p of res.progress) {
    const state = canonical(p.state);
    await tx
      .insertInto('achievement_progress')
      .values({ user_id: p.userId, achievement_id: p.achievementId, state, updated_seq: p.seq })
      .onConflict((oc) => oc.columns(['user_id', 'achievement_id']).doUpdateSet({ state, updated_seq: p.seq }))
      .execute();
  }
  for (const u of res.unlocks) {
    await tx
      .insertInto('achievement_unlocks')
      .values({ user_id: u.userId, achievement_id: u.achievementId, tier: u.tier, match_id: u.matchId, seq: u.seq, unlocked_at: u.unlockedAt })
      .onConflict((oc) => oc.columns(['user_id', 'achievement_id', 'tier']).doNothing())
      .execute();
  }
}

/** 一場對局解鎖的成就，取自解鎖紀錄（ACH-10a）；重複結算與重送得到同樣的內容 */
export async function unlocksOfMatch(db: DbOrTx, matchId: string): Promise<Unlock[]> {
  const rows = await db.selectFrom('achievement_unlocks').selectAll().where('match_id', '=', matchId).orderBy('user_id').orderBy('achievement_id').orderBy('tier').execute();
  return rows.map((r) => ({ userId: r.user_id, achievementId: r.achievement_id, tier: r.tier, matchId: r.match_id, seq: Number(r.seq), unlockedAt: Number(r.unlocked_at) }));
}

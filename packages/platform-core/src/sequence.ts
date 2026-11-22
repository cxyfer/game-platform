import type { Tx } from './db/schema';

/**
 * 取得下一個結算序號。**必須在結算（與換季）交易讀任何 `ratings` 之前取得，寫報告與積分之前也一樣。**
 *
 * 這個 UPDATE 同時是全平台的鎖：交易提交前，其他想結算的交易會卡在這一步。Postgres 預設的 READ COMMITTED 下，
 * 同一位玩家同時有兩場對局結算時，只有先拿鎖、後讀積分，後者讀到的才是前者提交後的值，積分紀錄才會首尾相接（REPORT-12a）。
 * SQLite 只有單一寫入者，測試抓不到順序錯誤，所以這件事只能靠這裡的順序保證。序號在交易內取得，交易回滾時序號一起回滾，所以沒有缺號。
 */
export async function nextSettlementSeq(tx: Tx): Promise<number> {
  const row = await tx
    .updateTable('platform_counters')
    .set((eb) => ({ value: eb('value', '+', 1) }))
    .where('name', '=', 'settlement')
    .returning('value')
    .executeTakeFirstOrThrow();
  return Number(row.value);
}

/**
 * 鎖住結算序號，但不消耗序號：重算套用積分時用（recompute.ts），讓它與結算、換季交易互斥。
 * 與 nextSettlementSeq 同一列、同一種鎖。
 */
export async function lockSettlement(tx: Tx): Promise<void> {
  await tx
    .updateTable('platform_counters')
    .set((eb) => ({ value: eb.ref('value') }))
    .where('name', '=', 'settlement')
    .execute();
}

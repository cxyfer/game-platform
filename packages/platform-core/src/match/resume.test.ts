// 續玩與到期作廢（match spec：MATCH-35、35a、37、38）。
import { stateHash } from '@platform/game-sdk';
import { describe, expect, it } from 'vitest';
import { replayOf } from '../records';
import { Recorder, type World } from '../testkit';
import { ResumeError } from './manager';
import { startToy, suspendWorld } from './suspend-kit';
import { TIMING, TIME_BANK_MS } from './timing';
import { TOY_SUSPEND_ID } from './toy-game';

const DAY = 24 * 3600_000;
const TTL = 30 * DAY;

const rowOf = (w: World, id: string) => w.db.selectFrom('matches').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const reports = (w: World) => w.db.selectFrom('match_reports').selectAll().execute();
const suspensions = (w: World, id: string) => w.db.selectFrom('match_suspensions').selectAll().where('match_id', '=', id).orderBy('suspended_at').execute();
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ResumeError);
    return (e as ResumeError).code;
  }
  return 'ok';
};

/** 一場兩位真人、座位 0 已打完第一手、剛暫存的對局 */
async function suspended(w: World, opts: { n?: number; limit?: number } = {}) {
  const { m, r } = await startToy(w, { n: opts.n ?? 2, limit: opts.limit });
  await m.submit(r[0]!, { commandId: crypto.randomUUID(), expectedVersion: 0, payload: { t: 'end' } });
  await m.idle();
  return { m, r, ...(await suspend(w, m, r)) };
}

async function suspend(w: World, m: Awaited<ReturnType<typeof startToy>>['m'], r: Recorder[]) {
  await m.suspendAction(r[0]!, 'propose');
  for (const rec of r.slice(1)) await m.suspendAction(rec, 'agree');
  expect(m.status).toBe('suspended');
  return { version: m.version, hash: stateHash(m.stateForTest()), at: w.clock.now() };
}

describe('暫存的保存期限（MATCH-35）', () => {
  it('[MATCH-35] 暫存超過保存期限：結算作廢報告、狀態為已中止、不計戰績與積分；之後不能續玩', async () => {
    const w = await suspendWorld();
    const { m } = await suspended(w);
    await w.clock.advance(TTL - 1);
    expect(await w.matches.reapSuspended()).toBe(0);
    expect((await rowOf(w, m.id)).status).toBe('suspended');

    await w.clock.advance(1);
    expect(await w.matches.reapSuspended()).toBe(1);
    expect(await rowOf(w, m.id)).toMatchObject({ status: 'aborted', ended_at: w.clock.now() });
    expect(await reports(w)).toEqual([expect.objectContaining({ match_id: m.id, void: 1, category: 'versus', ranked: 0 })]);
    expect(await w.db.selectFrom('rating_events').selectAll().execute()).toEqual([]);
    expect(await w.db.selectFrom('report_seats').select('result').execute()).toEqual([{ result: 'none' }, { result: 'none' }]);
    expect(await codeOf(w.matches.resume(m.id))).toBe('not-suspended');
    // 再執行不會重複作廢
    expect(await w.matches.reapSuspended()).toBe(0);
  });

  it('[MATCH-35] 保存期限可以設定', async () => {
    const w = await suspendWorld();
    w.deps.suspendTtlMs = 2 * DAY;
    const { m } = await suspended(w);
    await w.clock.advance(2 * DAY);
    expect(await w.matches.reapSuspended()).toBe(1);
    expect((await rowOf(w, m.id)).status).toBe('aborted');
  });
});

describe('續玩與到期作廢不會交錯（MATCH-35a）', () => {
  it('[MATCH-35a] 剛好到期時兩者同時執行：只有一邊成功，狀態與報告一致', async () => {
    const w = await suspendWorld();
    const { m } = await suspended(w);
    await w.clock.advance(TTL);
    const [resumed, reaped] = await Promise.allSettled([w.matches.resume(m.id), w.matches.reapSuspended()]);
    const row = await rowOf(w, m.id);
    if (row.status === 'aborted') {
      expect(resumed.status).toBe('rejected');
      expect(reaped).toMatchObject({ status: 'fulfilled', value: 1 });
      expect(await reports(w)).toHaveLength(1);
      expect(w.matches.activeMatchOf('u0')).toBeNull();
    } else {
      expect(row.status).toBe('playing');
      expect(resumed.status).toBe('fulfilled');
      expect(reaped).toMatchObject({ status: 'fulfilled', value: 0 });
      expect(await reports(w)).toEqual([]);
      expect(w.matches.activeMatchOf('u0')?.id).toBe(m.id);
    }
  });

  it('[MATCH-35a] 先續玩再到期：作廢步驟看到對局已不是暫存，略過；先作廢再續玩：續玩被拒絕', async () => {
    const w = await suspendWorld();
    const { m } = await suspended(w);
    await w.matches.resume(m.id);
    // 續玩之後 suspended_at 已清除，不會被當成到期（期限設為 0 讓任何暫存時間都算過期；
    // 不推進時鐘，因為續玩後沒有真人連線，計時器會讓電腦代打到結束）
    w.deps.suspendTtlMs = 0;
    expect(await w.matches.reapSuspended()).toBe(0);
    expect(await reports(w)).toEqual([]);
    expect((await rowOf(w, m.id)).status).toBe('playing');
  });
});

describe('續玩從暫存時的狀態繼續（MATCH-37）', () => {
  it('[MATCH-37] 同一個對局 id、同樣的版本與狀態、剩餘的時間銀行；續玩後可以繼續打並只有一份報告', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w, { n: 2, limit: 3 });
    // 座位 0 想了超過基本時間 20 秒才出手：時間銀行用掉 20 秒
    await w.clock.advance(TIMING.relaxed.base.turn + 20_000);
    await m.submit(r[0]!, { commandId: crypto.randomUUID(), expectedVersion: 0, payload: { t: 'end' } });
    await m.idle();
    expect(r[0]!.last('view')!.banks).toMatchObject({ 0: TIME_BANK_MS - 20_000, 1: TIME_BANK_MS });
    const startedAt = (await rowOf(w, m.id)).started_at;
    const before = await suspend(w, m, r);

    await w.clock.advance(3 * DAY);
    const resumed = await w.matches.resume(m.id);
    expect(resumed.id).toBe(m.id);
    expect(resumed.status).toBe('playing');
    expect(resumed.version).toBe(before.version);
    expect(stateHash(resumed.stateForTest())).toBe(before.hash);
    expect(w.matches.activeMatchOf('u0')?.id).toBe(m.id);
    expect(await rowOf(w, m.id)).toMatchObject({ status: 'playing', suspended_at: null });
    expect(await suspensions(w, m.id)).toEqual([expect.objectContaining({ reason: 'agreed', resumed_at: w.clock.now() })]);

    // 時間銀行沒有補滿，暫存的三天也沒有被計入
    const again = [new Recorder('u0'), new Recorder('u1')];
    for (const rec of again) await resumed.subscribe(rec);
    expect(again[0]!.last('view')!.banks).toMatchObject({ 0: TIME_BANK_MS - 20_000, 1: TIME_BANK_MS });
    // 真人保持連線、沒有被當成離線代打
    await w.clock.advance(60_000);
    expect(again[0]!.last('presence')?.seats ?? []).toEqual([]);
    expect(resumed.status).toBe('playing');

    // 打完：座位 1、座位 0 各結束一手 → 第 3 手後遊戲結束，這個 id 只有一份報告
    await resumed.submit(again[1]!, { commandId: crypto.randomUUID(), expectedVersion: resumed.version, payload: { t: 'end' } });
    await resumed.idle();
    await resumed.submit(again[0]!, { commandId: crypto.randomUUID(), expectedVersion: resumed.version, payload: { t: 'end' } });
    await resumed.idle();
    expect(resumed.status).toBe('finished');
    const rep = await reports(w);
    expect(rep).toHaveLength(1);
    expect(JSON.parse(rep[0]!.body)).toMatchObject({ matchId: m.id, startedAt: Number(startedAt), endReason: 'completed' });
  });

  it('[MATCH-37] 暫存時已離開房間的座位續玩後仍由電腦代打，其餘座位保持連線', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w, { n: 3 });
    await m.leave('u2');
    const before = await suspend(w, m, r.slice(0, 2));
    const resumed = await w.matches.resume(m.id);
    expect(resumed.version).toBe(before.version);
    const rec = new Recorder('u0');
    await resumed.subscribe(rec);
    await w.clock.advance(60_000);
    const presence = (resumed as unknown as { presenceList(): Array<{ seat: number; connected: boolean; autopilot: boolean; left: boolean }> }).presenceList();
    expect(presence).toEqual([
      { seat: 0, connected: true, autopilot: false, left: false },
      { seat: 1, connected: true, autopilot: false, left: false },
      { seat: 2, connected: true, autopilot: true, left: true },
    ]);
  });

  it('[MATCH-37] 對局開局時的規則版本不可用時，續玩被拒絕，資料庫狀態不變，對局維持暫存', async () => {
    const w = await suspendWorld();
    const { m } = await suspended(w);
    const before = await rowOf(w, m.id);
    await w.db.updateTable('matches').set({ rules_version: '999' }).where('id', '=', m.id).execute();
    expect(await codeOf(w.matches.resume(m.id))).toBe('rules-unavailable');
    expect(await rowOf(w, m.id)).toMatchObject({ status: 'suspended', suspended_at: before.suspended_at, rules_version: '999' });
    expect(await suspensions(w, m.id)).toEqual([expect.objectContaining({ resumed_at: null })]);
    expect(w.matches.get(m.id)).toBeNull();
  });

  it('[MATCH-37] 不是暫存中的對局不能續玩', async () => {
    const w = await suspendWorld();
    const { m } = await startToy(w);
    expect(await codeOf(w.matches.resume(m.id))).toBe('not-suspended');
    expect(await codeOf(w.matches.resume('nope'))).toBe('not-suspended');
  });
});

describe('對局紀錄標記暫存與續玩（MATCH-38）', () => {
  it('[MATCH-38] 重播是一場連續的對局，帶有每一次暫存與續玩的時間與原因', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w, { n: 2, limit: 3 });
    await m.submit(r[0]!, { commandId: crypto.randomUUID(), expectedVersion: 0, payload: { t: 'end' } });
    await m.idle();
    const first = await suspend(w, m, r);
    await w.clock.advance(DAY);
    const resumed = await w.matches.resume(m.id);
    const rec = [new Recorder('u0'), new Recorder('u1')];
    for (const x of rec) await resumed.subscribe(x);
    const second = await suspend(w, resumed, rec);
    expect(second.at).toBeGreaterThan(first.at);
    await w.clock.advance(DAY);
    const again = await w.matches.resume(m.id);
    const last = [new Recorder('u0'), new Recorder('u1')];
    for (const x of last) await again.subscribe(x);
    for (const [i, seat] of [1, 0].entries()) {
      await again.submit(last[seat]!, { commandId: crypto.randomUUID(), expectedVersion: again.version, payload: { t: 'end' } });
      await again.idle();
      expect(i).toBeLessThan(2);
    }
    expect(again.status).toBe('finished');
    const replay = await replayOf(w.db, w.deps.cipher, m.id);
    expect(replay).toMatchObject({ matchId: m.id, gameId: TOY_SUSPEND_ID, status: 'finished' });
    expect(replay!.commands.map((c) => c.version)).toEqual([1, 2, 3]);
    expect(replay!.suspensions).toEqual([
      { suspendedAt: first.at, resumedAt: first.at + DAY, reason: 'agreed' },
      { suspendedAt: second.at, resumedAt: second.at + DAY, reason: 'agreed' },
    ]);
  });
});

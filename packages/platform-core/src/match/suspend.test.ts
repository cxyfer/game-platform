// 暫存（match spec：MATCH-30～34a）。用 toy 遊戲：`toySuspend` 宣告暫存續玩，`toyTiming` 沒有宣告（不支援）。
import { describe, expect, it } from 'vitest';
import { replayOf } from '../records';
import { Recorder, type World } from '../testkit';
import { MatchManager } from './manager';
import { humanSeats, startToy, suspendWorld } from './suspend-kit';

const suspensions = (w: World, id: string) => w.db.selectFrom('match_suspensions').selectAll().where('match_id', '=', id).execute();
const rowOf = (w: World, id: string) => w.db.selectFrom('matches').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const lastState = (rec: Recorder) => rec.last('match.suspend.state');
const errorCode = (rec: Recorder) => rec.last('error')?.code;

describe('暫存的前提（MATCH-30、MATCH-31）', () => {
  it('[MATCH-30] 沒有宣告續玩層級的遊戲：暫存提案被拒絕，對局繼續', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w, { plain: true });
    await m.suspendAction(r[0]!, 'propose');
    expect(errorCode(r[0]!)).toBe('suspend-unsupported');
    expect(lastState(r[0]!)).toBeUndefined();
    expect(m.status).toBe('playing');
  });

  it('[MATCH-31] 積分局：不論遊戲宣告暫存續玩，暫存提案被拒絕', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w, { settings: { timing: 'standard', ranked: true } });
    await m.suspendAction(r[0]!, 'propose');
    expect(errorCode(r[0]!)).toBe('suspend-ranked');
    expect(m.status).toBe('playing');
  });
});

describe('手動暫存（MATCH-32）', () => {
  it('[MATCH-32] 兩位真人都在線：發起後全體同意才暫存', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w);
    await m.suspendAction(r[0]!, 'propose');
    expect(m.status).toBe('playing');
    expect(lastState(r[1]!)?.proposal).toMatchObject({ proposedBy: 'u0', agreed: ['u0'], required: ['u0', 'u1'], expiresAt: w.clock.now() + 60_000 });
    await m.suspendAction(r[1]!, 'agree');
    expect(m.status).toBe('suspended');
    for (const rec of r) expect(rec.last('match.suspended')).toEqual({ type: 'match.suspended', matchId: m.id });
    const row = await rowOf(w, m.id);
    expect(row).toMatchObject({ status: 'suspended', suspended_at: w.clock.now() });
    expect(await suspensions(w, m.id)).toEqual([expect.objectContaining({ match_id: m.id, reason: 'agreed', resumed_at: null, left_seats: '[]', suspended_at: w.clock.now() })]);
  });

  it('[MATCH-32] 只有一位真人時，發起即暫存', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w, { seats: [humanSeats(1)[0]!, { seat: 1, userId: null, bot: 'easy', name: 'bot-1' }] });
    await m.suspendAction(r[0]!, 'propose');
    expect(m.status).toBe('suspended');
  });

  it('[MATCH-32] 有一位真人離線時，發起被拒絕（寬限期中也算離線）', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w);
    await m.setConnected('u1', false);
    await m.suspendAction(r[0]!, 'propose');
    expect(errorCode(r[0]!)).toBe('suspend-offline');
    expect(m.status).toBe('playing');
  });

  it('[MATCH-32] 已離開房間的真人不需要同意，也不必在線', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w, { n: 3 });
    await m.leave('u2');
    await m.setConnected('u2', false);
    await m.suspendAction(r[0]!, 'propose');
    expect(lastState(r[1]!)?.proposal?.required).toEqual(['u0', 'u1']);
    await m.suspendAction(r[1]!, 'agree');
    expect(m.status).toBe('suspended');
    expect(JSON.parse((await suspensions(w, m.id))[0]!.left_seats)).toEqual([2]);
  });

  it('[MATCH-32] 不在座位上的人、已離開的人不能發起或同意', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w, { n: 3 });
    const spy = new Recorder('stranger');
    await m.subscribe(spy);
    await m.suspendAction(spy, 'propose');
    expect(errorCode(spy)).toBe('not-seated');
    await m.leave('u2');
    await m.suspendAction(r[2]!, 'propose');
    expect(errorCode(r[2]!)).toBe('not-seated');
    await m.suspendAction(r[0]!, 'propose');
    await m.suspendAction(spy, 'agree');
    expect(m.status).toBe('playing');
  });
});

describe('暫存提案的取消（MATCH-32a）', () => {
  const cancelled = (rec: Recorder, reason: string) => expect(lastState(rec)).toEqual({ type: 'match.suspend.state', matchId: expect.any(String), proposal: null, reason });

  it('[MATCH-32a] 有人拒絕、發起者撤回：提案取消並通知所有在場的人，對局沒有暫存', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w);
    await m.suspendAction(r[0]!, 'propose');
    await m.suspendAction(r[1]!, 'decline');
    for (const rec of r) cancelled(rec, 'declined');
    await m.suspendAction(r[0]!, 'propose');
    // 只有發起者能撤回
    await m.suspendAction(r[1]!, 'cancel');
    expect(lastState(r[0]!)?.proposal).not.toBeNull();
    await m.suspendAction(r[0]!, 'cancel');
    for (const rec of r) cancelled(rec, 'withdrawn');
    expect(m.status).toBe('playing');
    // 取消後可以再發起
    await m.suspendAction(r[1]!, 'propose');
    expect(lastState(r[0]!)?.proposal?.proposedBy).toBe('u1');
  });

  it('[MATCH-32a] 60 秒內沒有全體同意：提案取消；提案期間對局照常進行', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w);
    await m.suspendAction(r[0]!, 'propose');
    // 提案期間座位 0 仍然可以行動
    await m.submit(r[0]!, { commandId: crypto.randomUUID(), expectedVersion: 0, payload: { t: 'end' } });
    await m.idle();
    expect(m.version).toBe(1);
    await w.clock.advance(59_000);
    expect(lastState(r[1]!)?.proposal).not.toBeNull();
    await w.clock.advance(2_000);
    for (const rec of r) cancelled(rec, 'expired');
    expect(m.status).toBe('playing');
  });

  it('[MATCH-32a] 提案期間必要的真人斷線或離開：提案取消', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w, { n: 3 });
    await m.suspendAction(r[0]!, 'propose');
    await m.setConnected('u1', false);
    cancelled(r[0]!, 'absent');
    await m.setConnected('u1', true);
    await m.suspendAction(r[0]!, 'propose');
    await m.leave('u2');
    cancelled(r[0]!, 'absent');
    expect(m.status).toBe('playing');
  });
});

describe('自動暫存（MATCH-33）', () => {
  it('[MATCH-33] 所有真人離線超過時限：支援暫存的休閒局暫存，不作廢、沒有報告', async () => {
    const w = await suspendWorld({ abandonMs: 60_000 });
    const { m } = await startToy(w);
    await m.setConnected('u0', false);
    await m.setConnected('u1', false);
    await w.clock.advance(59_000);
    expect(m.status).toBe('playing');
    await w.clock.advance(2_000);
    expect(m.status).toBe('suspended');
    expect(await suspensions(w, m.id)).toEqual([expect.objectContaining({ reason: 'abandoned' })]);
    expect(await w.db.selectFrom('match_reports').selectAll().execute()).toEqual([]);
    expect((await rowOf(w, m.id)).status).toBe('suspended');
  });

  it('[MATCH-33] 離線與離開混合（至少一位沒離開）：暫存，離開的座位記錄在暫存紀錄裡', async () => {
    const w = await suspendWorld({ abandonMs: 60_000 });
    const { m } = await startToy(w);
    await m.leave('u1');
    await m.setConnected('u0', false);
    await w.clock.advance(61_000);
    expect(m.status).toBe('suspended');
    expect(JSON.parse((await suspensions(w, m.id))[0]!.left_seats)).toEqual([1]);
  });

  it('[MATCH-33] 所有真人都已離開房間：沒有人會回來，照舊作廢、不暫存', async () => {
    const w = await suspendWorld({ abandonMs: 60_000 });
    const { m } = await startToy(w);
    await m.leave('u0');
    await m.leave('u1');
    await w.clock.advance(61_000);
    expect(m.status).toBe('aborted');
    expect(await w.db.selectFrom('match_reports').select('void').execute()).toEqual([{ void: 1 }]);
    expect(await suspensions(w, m.id)).toEqual([]);
  });
});

describe('暫存之後（MATCH-34、MATCH-34a）', () => {
  it('[MATCH-34] 停止計時與電腦、不產生報告、不算進行中、重啟不載入、原房間收到暫存通知', async () => {
    const w = await suspendWorld({ abandonMs: 60_000 });
    const { m, r } = await startToy(w, { seats: [humanSeats(1)[0]!, { seat: 1, userId: null, bot: 'easy', name: 'bot-1' }] });
    expect(w.matches.activeMatchOf('u0')?.id).toBe(m.id);
    await m.suspendAction(r[0]!, 'propose');
    expect(m.status).toBe('suspended');
    const rows = async () => (await w.db.selectFrom('match_commands').select('version').where('match_id', '=', m.id).execute()).length;
    const before = await rows();
    // 暫存的對局不算進行中，也不在 manager 裡；很久之後沒有任何指令（逾時、代打、電腦都停了），也沒有報告
    expect(w.matches.activeMatchOf('u0')).toBeNull();
    expect(w.matches.get(m.id)).toBeNull();
    await w.clock.advance(24 * 3600_000);
    expect(await rows()).toBe(before);
    expect(await w.db.selectFrom('match_reports').selectAll().execute()).toEqual([]);
    // 快照停在暫存時的版本
    expect((await w.db.selectFrom('match_snapshots').select('version').where('match_id', '=', m.id).execute()).map((x) => x.version)).toContain(m.version);
    // 重啟：recover 不載入暫存的對局
    const restarted = new MatchManager(w.deps);
    expect(await restarted.recover()).toEqual([]);
    expect(restarted.activeMatchOf('u0')).toBeNull();
  });

  it('[MATCH-34a] 暫存中的對局沒有 seed 與重播', async () => {
    const w = await suspendWorld();
    const { m, r } = await startToy(w, { n: 1 });
    await m.suspendAction(r[0]!, 'propose');
    expect(m.status).toBe('suspended');
    expect(await replayOf(w.db, w.deps.cipher, m.id)).toBeNull();
  });
});


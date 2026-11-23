// 對局 actor 的指令處理與斷線規則（match spec：MATCH-01～06、MATCH-20～24，遷移自 Fogport platform/SPEC.md §5.1、§5.3）。
// 用 toy-game 精確控制回合與窗口，時間一律用假時鐘。
import { stateHash } from '@platform/game-sdk';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { ensureSeason } from '../rating';
import { Recorder, world, type World } from '../testkit';
import { MatchActor, type MatchSeat, type MatchSettings } from './actor';
import { toyBots, toyTiming, TOY_ID, TOY_RULESET, type ToyCmd } from './toy-game';
import type { PacingSpec } from './timing';

const SETTINGS: MatchSettings = { timing: 'relaxed', windowMode: 'standard', ranked: false, spectators: true };

async function toyWorld(pacing: Partial<PacingSpec> = {}): Promise<World> {
  const w = await world(pacing);
  w.registry.register(toyTiming, toyBots);
  await ensureSeason(w.db, TOY_ID, [TOY_ID], w.clock.now());
  return w;
}

const humans = (n: number): MatchSeat[] => Array.from({ length: n }, (_, i) => ({ seat: i, userId: `u${i}`, bot: null, name: `P${i}` }));

/** 兩位真人（回合制，座位 0 先手），訂閱者各一個 */
async function start(w: World, settings: Partial<MatchSettings> = {}, options: Record<string, unknown> = {}) {
  const m = await w.matches.create({ roomId: 'room-1', gameId: TOY_ID, rulesetId: TOY_RULESET, gameOptions: options, seats: humans(2), settings: { ...SETTINGS, ...settings } });
  const r = [new Recorder('u0'), new Recorder('u1')];
  for (const rec of r) await m.subscribe(rec);
  return { m, r };
}

const send = (m: MatchActor, rec: Recorder, cmd: ToyCmd, expectedVersion = m.version, commandId = crypto.randomUUID()) => m.submit(rec, { commandId, expectedVersion, payload: cmd }).then(() => m.idle());
const commandRows = (w: World, id: string) => w.db.selectFrom('match_commands').selectAll().where('match_id', '=', id).orderBy('version').execute();
const reportOf = (w: World, id: string) => w.db.selectFrom('match_reports').selectAll().where('match_id', '=', id).executeTakeFirst();

describe('指令處理（MATCH-01～04）', () => {
  it('[MATCH-01] 同一個 commandId 重送回傳原結果，對局只記錄一筆', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w);
    const id = crypto.randomUUID();
    await send(m, r[0]!, { t: 'end' }, 0, id);
    const first = r[0]!.last('ack')!;
    await send(m, r[0]!, { t: 'end' }, 0, id);
    expect(r[0]!.last('ack')).toEqual(first);
    expect((await commandRows(w, m.id)).filter((c) => c.command_id === id)).toHaveLength(1);
    expect(m.version).toBe(1);
  });

  it('[MATCH-02] 預期版本號與目前版本不符的指令被拒絕並要求重新同步，狀態不變', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w);
    await send(m, r[0]!, { t: 'end' }, 0);
    await send(m, r[1]!, { t: 'end' }, 0); // 對局已在版本 1
    expect(r[1]!.last('reject')).toMatchObject({ code: 'stale-version', resync: true });
    expect(m.version).toBe(1);
    expect(await commandRows(w, m.id)).toHaveLength(1);
  });

  it('[MATCH-03] 違反規則的指令被拒絕並帶有錯誤碼與顯示文字 key，版本與紀錄不變', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w);
    const before = stateHash(m.stateForTest());
    await send(m, r[0]!, { t: 'block' });
    expect(r[0]!.last('reject')).toMatchObject({ code: 'illegal', messageKey: `${TOY_ID}.err.illegal`, resync: false });
    expect(m.version).toBe(0);
    expect(stateHash(m.stateForTest())).toBe(before);
    expect(await commandRows(w, m.id)).toEqual([]);
  });

  it('[MATCH-04] 指令保存失敗時，沒有任何人收到新版本的畫面或事件，對局版本與狀態不變', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w);
    const before = stateHash(m.stateForTest());
    const seen = r.map((x) => x.msgs.length);
    // 讓保存指令的交易失敗：結算之前的新狀態不能被推送
    await sql`CREATE TRIGGER fail_commands BEFORE INSERT ON match_commands BEGIN SELECT RAISE(ABORT, 'disk full'); END`.execute(w.db);
    await m.submit(r[0]!, { commandId: crypto.randomUUID(), expectedVersion: 0, payload: { t: 'end' } }).catch(() => undefined);
    await m.idle();
    expect(r.map((x) => x.msgs.length)).toEqual(seen);
    expect(m.version).toBe(0);
    expect(stateHash(m.stateForTest())).toBe(before);
    expect(await commandRows(w, m.id)).toEqual([]);
  });
});

describe('重連（MATCH-23）', () => {
  it('[MATCH-23] 重連時補送漏掉的事件與最新畫面；差距太大、記憶中已沒有所有漏掉的版本時只送完整的畫面', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, {}, { limit: 1000 });
    // 輪流結束回合：每個指令一個版本
    for (let i = 0; i < 3; i++) await send(m, r[i % 2]!, { t: 'end' });
    const back = new Recorder('u0');
    await m.subscribe(back, { resumeFrom: 1 });
    expect(back.msgs.map((x) => x.type)).toEqual(['events', 'view']);
    expect(back.last('events')).toMatchObject({ fromVersion: 2, toVersion: 3 });
    expect(back.last('view')!.version).toBe(3);

    // 超過記憶中保留的 200 個版本：已無法補送，只送完整的畫面
    for (let i = 3; i < 230; i++) await send(m, r[i % 2]!, { t: 'end' });
    const late = new Recorder('u0');
    await m.subscribe(late, { resumeFrom: 3 });
    expect(late.msgs.map((x) => x.type)).toEqual(['view']);
    expect(late.last('view')!.version).toBe(m.version);
  });
});

describe('所有真人離線超過時限（MATCH-24）', () => {
  it('[MATCH-24] 不支援暫存的遊戲：離線超過時限，對局中止並保存作廢報告，沒有戰績與積分', async () => {
    const w = await toyWorld({ abandonMs: 60_000 });
    const { m } = await start(w);
    await m.setConnected('u0', false);
    await m.setConnected('u1', false);
    await w.clock.advance(59_000);
    expect(m.status).toBe('playing');
    await w.clock.advance(2_000);
    expect(m.status).toBe('aborted');
    expect(await reportOf(w, m.id)).toMatchObject({ void: 1, ranked: 0 });
    expect(await w.db.selectFrom('rating_events').selectAll().execute()).toEqual([]);
    expect((await w.db.selectFrom('matches').select('status').where('id', '=', m.id).executeTakeFirstOrThrow()).status).toBe('aborted');
  });

  it('[MATCH-24] 積分局同樣作廢：離線超過時限，不計分', async () => {
    const w = await toyWorld({ abandonMs: 60_000 });
    const { m } = await start(w, { timing: 'standard', ranked: true });
    await m.setConnected('u0', false);
    await m.setConnected('u1', false);
    await w.clock.advance(61_000);
    expect(m.status).toBe('aborted');
    expect(await reportOf(w, m.id)).toMatchObject({ void: 1, ranked: 1 });
    expect(await w.db.selectFrom('rating_events').selectAll().execute()).toEqual([]);
  });

  it('[MATCH-24] 時限前有人重新連線，對局繼續，離線的計時被取消', async () => {
    const w = await toyWorld({ abandonMs: 60_000 });
    const { m } = await start(w);
    await m.setConnected('u0', false);
    await m.setConnected('u1', false);
    await w.clock.advance(40_000);
    await m.setConnected('u1', true);
    await w.clock.advance(120_000);
    expect(m.status).toBe('playing');
    expect(await reportOf(w, m.id)).toBeUndefined();
  });
});

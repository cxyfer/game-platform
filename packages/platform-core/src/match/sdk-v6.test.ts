import { seatViewer, type BotDecision, type BotProvider, type GameModule, type Pending, type Viewer } from '@platform/game-sdk';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { InlineBotRunner, runBot, type BotRunner } from '../bots';
import { GameRegistry } from '../registry';
import { Recorder, world, type World } from '../testkit';
import { MatchActor, type MatchSeat } from './actor';
import { MatchManager } from './manager';
import { TIME_BANK_MS } from './timing';

interface V6State {
  turn: number;
  step: number;
  optionalOpen: boolean;
  window: boolean;
  done: boolean;
}

type V6Cmd = { t: 'act'; note?: string } | { t: 'opt' } | { t: 'open' } | { t: 'resp'; ok: boolean } | { t: 'end' };
type V6Event = { kind: 'pub'; by: number; step: number } | { kind: 'secret'; owner: number; secret?: string };

const V6_ID = 'toy-v6';
const V6_RULESET_LONG = 'toy-v6/long@1';
const V6_RULESET_DEFAULT = 'toy-v6/default@1';

const v6Schema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('act'), note: z.string().optional() }),
  z.object({ t: z.literal('opt') }),
  z.object({ t: z.literal('open') }),
  z.object({ t: z.literal('resp'), ok: z.boolean() }),
  z.object({ t: z.literal('end') }),
]);

function makeV6Module(opts: { omitLegal?: boolean } = {}): GameModule<V6State, V6Cmd, { turn: number; optionalOpen: boolean }, V6Event> {
  const mod: GameModule<V6State, V6Cmd, { turn: number; optionalOpen: boolean }, V6Event> = {
    id: V6_ID,
    rulesVersion: '1',
    rulesets: [
      {
        id: V6_RULESET_LONG,
        family: V6_ID,
        nameKey: 'v6.long',
        seats: { min: 2, max: 3 },
        options: z.object({}),
        rankedEligible: false,
        botLevels: ['easy', 'normal'],
        defaultTiming: 'untimed',
        timeBankMs: 300_000,
        graceMs: 120_000,
      },
      {
        id: V6_RULESET_DEFAULT,
        family: V6_ID,
        nameKey: 'v6.default',
        seats: { min: 2, max: 3 },
        options: z.object({}),
        rankedEligible: false,
      },
    ],
    commandSchema: v6Schema,
    setup: () => ({ turn: 0, step: 0, optionalOpen: true, window: false, done: false }),
    pending(s): Pending[] {
      if (s.done) return [];
      if (s.window) {
        return [
          { seat: 0, kind: 'resp', window: 'response', windowId: `w${s.step}`, timeoutClass: 'response' },
          { seat: 1, kind: 'resp', window: 'response', windowId: `w${s.step}`, timeoutClass: 'response' },
        ];
      }
      const list: Pending[] = [{ seat: s.turn, kind: 'main', timeoutClass: 'turn' }];
      if (s.optionalOpen) list.push({ seat: (s.turn + 1) % 2, kind: 'trade', timeoutClass: 'decision', optional: true });
      return list;
    },
    apply(prev, seat, cmd) {
      if (prev.done) return { ok: false, code: 'done', messageKey: 'v6.done' };
      const s = structuredClone(prev);
      if (s.window) {
        if (cmd.t !== 'resp' || !cmd.ok) return { ok: false, code: 'illegal', messageKey: 'v6.err.illegal' };
        s.step++;
        if (s.step % 2 === 0) s.window = false;
        return { ok: true, state: s, events: [{ kind: 'pub', by: seat, step: s.step }] };
      }
      if (cmd.t === 'opt') {
        if (!s.optionalOpen || seat === s.turn) return { ok: false, code: 'illegal', messageKey: 'v6.err.illegal' };
        s.step++;
        return { ok: true, state: s, events: [{ kind: 'secret', owner: seat, secret: `s-${s.step}` }] };
      }
      if (seat !== s.turn) return { ok: false, code: 'not-turn', messageKey: 'v6.err.not-turn' };
      if (cmd.t === 'open') {
        s.window = true;
        return { ok: true, state: s, events: [{ kind: 'pub', by: seat, step: s.step }] };
      }
      if (cmd.t === 'act') {
        s.step++;
        return {
          ok: true,
          state: s,
          events: [
            { kind: 'pub', by: seat, step: s.step },
            { kind: 'secret', owner: seat, secret: `tok-${seat}-${s.step}` },
          ],
        };
      }
      if (cmd.t === 'end') {
        s.step++;
        s.turn = (s.turn + 1) % 2;
        if (s.step >= 8) s.done = true;
        return { ok: true, state: s, events: [{ kind: 'pub', by: seat, step: s.step }] };
      }
      return { ok: false, code: 'illegal', messageKey: 'v6.err.illegal' };
    },
    view: (s) => ({ turn: s.turn, optionalOpen: s.optionalOpen }),
    redact(e, viewer: Viewer) {
      if (e.kind === 'pub') return e;
      if (viewer.kind === 'omniscient' || (viewer.kind === 'seat' && viewer.seat === e.owner)) return e;
      return { kind: 'secret', owner: e.owner };
    },
    sampleCommand: (v, seat) => (seat === v.turn ? { t: 'act' } : { t: 'opt' }),
    onTimeout: (_s, p) => (p.window === 'response' ? { t: 'resp', ok: true } : { t: 'end' }),
    outcome: (s) => (s.done ? { seats: [{ seat: 0, result: 'draw', team: 'p0' }, { seat: 1, result: 'draw', team: 'p1' }], summaryKey: 'v6.done' } : null),
    hiddenFacts: () => [],
  };
  if (!opts.omitLegal) {
    mod.legal = (v, seat) => (seat === v.turn ? [{ t: 'act' }, { t: 'open' }, { t: 'end' }] : v.optionalOpen ? [{ t: 'opt' }] : []);
  }
  return mod;
}

const humans = (n: number): MatchSeat[] => Array.from({ length: n }, (_, i) => ({ seat: i, userId: `u${i}`, bot: null, name: `P${i}` }));

describe('SDK v6 對局引擎行為', () => {
  it('[SDK-10] 省略 legal 的模組在一般階段與回應窗口都能運作，回應窗口不自動略過並以 apply 預檢', async () => {
    const w = await world();
    const bots: BotProvider<{ turn: number; optionalOpen: boolean }, V6Cmd, V6Event> = {
      gameId: V6_ID,
      policies: { normal: { level: 'normal', decide: () => ({ t: 'end' }) } },
    };
    w.registry.register(makeV6Module({ omitLegal: true }), bots);
    const m = await w.matches.create({
      roomId: 'r1',
      gameId: V6_ID,
      rulesetId: V6_RULESET_DEFAULT,
      gameOptions: {},
      seats: humans(2),
      settings: { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true },
    });
    const r0 = new Recorder('u0');
    const r1 = new Recorder('u1');
    await m.subscribe(r0);
    await m.subscribe(r1);

    await m.submit(r0, { commandId: 'open-1', expectedVersion: m.version, payload: { t: 'open' } });
    // 不自動略過：兩個座位都在回應窗口等待中
    expect(r0.last('view')!.pending).toHaveLength(1);
    expect(r1.last('view')!.pending).toHaveLength(1);

    // 預檢 apply 失敗被拒絕（不佔用提交名額）
    await m.submit(r0, { commandId: 'bad-resp', expectedVersion: m.version, payload: { t: 'resp', ok: false } });
    expect(r0.last('reject')?.code).toBe('illegal');

    // 之後再送合法回應依然可以被排入並結算
    await m.submit(r0, { commandId: 'ok-resp-0', expectedVersion: m.version, payload: { t: 'resp', ok: true } });
    await m.submit(r1, { commandId: 'ok-resp-1', expectedVersion: m.version, payload: { t: 'resp', ok: true } });
    await w.clock.advance(3_000);
    expect(m.version).toBeGreaterThan(1);
  });

  it('[SDK-11][MATCH-39][MATCH-39a] optional 待決座位可提交指令、非待決座位被拒，且選答座位不設截止時間、不扣時間銀行、不觸發逾時', async () => {
    const w = await world();
    const bots: BotProvider<{ turn: number; optionalOpen: boolean }, V6Cmd, V6Event> = {
      gameId: V6_ID,
      policies: { normal: { level: 'normal', decide: () => ({ cmd: null }) } },
    };
    w.registry.register(makeV6Module(), bots);
    const seats: MatchSeat[] = [
      { seat: 0, userId: 'u0', bot: null, name: 'P0' },
      { seat: 1, userId: 'u1', bot: null, name: 'P1' },
      { seat: 2, userId: 'u2', bot: null, name: 'P2' },
    ];
    const m = await w.matches.create({
      roomId: 'r1',
      gameId: V6_ID,
      rulesetId: V6_RULESET_DEFAULT,
      gameOptions: {},
      seats,
      settings: { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true },
    });
    const recs = [new Recorder('u0'), new Recorder('u1'), new Recorder('u2')];
    for (const rec of recs) await m.subscribe(rec);

    // 座位 1 為 optional，沒有截止時間；只有座位 0 有截止時間
    expect(recs[1]!.last('view')!.pending).toMatchObject([{ seat: 1, optional: true }]);
    expect(recs[0]!.last('view')!.deadlines).toEqual({ 0: w.clock.now() + 40_000 });

    // 座位 1（optional）可送指令；座位 2（非待決）被拒絕
    await m.submit(recs[1]!, { commandId: 'opt-1', expectedVersion: m.version, payload: { t: 'opt' } });
    expect(recs[1]!.last('ack')?.version).toBe(1);
    await m.submit(recs[2]!, { commandId: 'ghost-1', expectedVersion: m.version, payload: { t: 'opt' } });
    expect(recs[2]!.last('reject')?.code).toBe('not-pending');

    // 超過基本回合時間（45 秒），座位 1 不扣銀行也沒有逾時指令
    await w.clock.advance(45_000);
    expect(recs[1]!.last('view')!.banks[1]).toBe(TIME_BANK_MS);
    const timeouts = await w.db.selectFrom('match_commands').selectAll().where('match_id', '=', m.id).where('source', '=', 'timeout').execute();
    expect(timeouts).toEqual([]);
  });

  it('[MATCH-39a] 回應窗口同時存在必答與 optional: true 座位時，不對選答座位設截止時間、呼叫 onTimeout 或阻塞窗口關閉', async () => {
    const w = await world();
    const base = makeV6Module({ omitLegal: true });
    const timeoutSeats: number[] = [];
    const withOptionalInWindow: typeof base = {
      ...base,
      pending(s) {
        if (s.done || !s.window) return base.pending(s);
        return [
          { seat: 0, kind: 'resp', window: 'response', windowId: `w${s.step}`, timeoutClass: 'response' },
          { seat: 1, kind: 'resp', window: 'response', windowId: `w${s.step}`, timeoutClass: 'response', optional: true },
        ];
      },
      onTimeout(s, p) {
        timeoutSeats.push(p.seat);
        if (p.optional) throw new Error('onTimeout must not be called for optional seat');
        return base.onTimeout(s, p);
      },
    };
    w.registry.register(withOptionalInWindow, { gameId: V6_ID, policies: {} });
    const m = await w.matches.create({
      roomId: 'r-win-opt',
      gameId: V6_ID,
      rulesetId: V6_RULESET_DEFAULT,
      gameOptions: {},
      seats: humans(2),
      settings: { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true },
    });
    const r0 = new Recorder('u0');
    const r1 = new Recorder('u1');
    await m.subscribe(r0);
    await m.subscribe(r1);

    await m.submit(r0, { commandId: 'open-opt-win', expectedVersion: m.version, payload: { t: 'open' } });
    // 只對必答座位 0 設截止時間，不對 optional 座位 1 設截止時間，也不呼叫其 onTimeout
    expect(Object.keys(r0.last('view')!.deadlines)).toEqual(['0']);
    expect(r1.last('view')!.deadlines[1]).toBeUndefined();
    expect(timeoutSeats).not.toContain(1);

    // 只有必答座位 0 提交並過最短持續時間後，窗口即關閉（不等待座位 1）；僅有 2 筆指令，無超時提交
    await m.submit(r0, { commandId: 'r0-ok', expectedVersion: m.version, payload: { t: 'resp', ok: true } });
    expect(r0.of('reject')).toEqual([]);
    await w.clock.advance(3_000);
    expect(r0.last('ack')?.version).toBe(2);
    expect(m.version).toBe(2);
    expect(timeoutSeats).not.toContain(1);
    const cmds = await w.db.selectFrom('match_commands').selectAll().where('match_id', '=', m.id).orderBy('version').execute();
    expect(cmds.map((c) => [c.seat, c.source])).toEqual([
      [0, 'player'],
      [0, 'player'],
    ]);

    // 續開的 w1 若無人提交並超過回應截止時間（8 秒）：windowDeadline 只對必答座位 0 送出逾時，絕不呼叫座位 1 的 onTimeout
    await w.clock.advance(9_000);
    expect(m.version).toBe(3);
    expect(timeoutSeats).not.toContain(1);
    const afterDeadline = await w.db.selectFrom('match_commands').selectAll().where('match_id', '=', m.id).orderBy('version').execute();
    expect(afterDeadline.map((c) => [c.seat, c.source])).toEqual([
      [0, 'player'],
      [0, 'player'],
      [0, 'timeout'],
    ]);
  });

  it('[MATCH-40] 非回應窗口的一般與選答指令進入 apply 前必先通過 commandSchema 驗證', async () => {
    const w = await world();
    const mod = makeV6Module();
    const applySpy = vi.spyOn(mod, 'apply');
    w.registry.register(mod, { gameId: V6_ID, policies: {} });
    const m = await w.matches.create({
      roomId: 'r1',
      gameId: V6_ID,
      rulesetId: V6_RULESET_DEFAULT,
      gameOptions: {},
      seats: humans(2),
      settings: { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true },
    });
    const r0 = new Recorder('u0');
    await m.subscribe(r0);

    await m.submit(r0, { commandId: 'bad-1', expectedVersion: m.version, payload: { t: 'act', note: 123 } });
    expect(r0.last('reject')).toMatchObject({ code: 'bad-command', messageKey: `${V6_ID}.err.bad-command` });
    expect(applySpy).not.toHaveBeenCalled();
    expect(m.version).toBe(0);
  });

  it('[SDK-12][MATCH-41][MATCH-41a][BOT-02] 電腦策略取得依座位遮蔽的歷史事件，且快照恢復後可接續累積事件', async () => {
    const w = await world({ snapshotEvery: 2 });
    const seenEvents: Array<{ seat: number; events: readonly unknown[] | undefined }> = [];
    const bots: BotProvider<{ turn: number; optionalOpen: boolean }, V6Cmd, V6Event> = {
      gameId: V6_ID,
      policies: {
        normal: {
          level: 'normal',
          decide: ({ view, seat, events }) => {
            if (view.turn !== seat) return { cmd: null };
            seenEvents.push({ seat, events });
            return { t: 'end' };
          },
        },
      },
    };
    w.registry.register(makeV6Module(), bots);
    const seats: MatchSeat[] = [
      { seat: 0, userId: 'u0', bot: null, name: 'P0' },
      { seat: 1, userId: null, bot: 'normal', name: 'bot-1' },
    ];
    const m = await w.matches.create({
      roomId: 'r1',
      gameId: V6_ID,
      rulesetId: V6_RULESET_DEFAULT,
      gameOptions: {},
      seats,
      settings: { timing: 'untimed', windowMode: 'standard', ranked: false, spectators: true },
    });
    const r0 = new Recorder('u0');
    await m.subscribe(r0);
    // 推播給玩家的 view 不含歷史清單
    expect('events' in (r0.last('view') as unknown as Record<string, unknown>)).toBe(false);

    // 座位 0 行動一次（產生 pub 與屬於座位 0 的 secret 事件），再結束回合交給電腦座位 1
    await m.submit(r0, { commandId: 'a1', expectedVersion: m.version, payload: { t: 'act' } });
    await m.submit(r0, { commandId: 'e1', expectedVersion: m.version, payload: { t: 'end' } });
    await w.clock.advance(2_000);
    // 電腦座位 1 收到開局後兩筆事件，且座位 0 的 secret 明細已被 redact 剝除
    expect(seenEvents.length).toBeGreaterThan(0);
    const first = seenEvents[0]!;
    expect(first.seat).toBe(1);
    expect(first.events).toEqual([
      { kind: 'pub', by: 0, step: 1 },
      { kind: 'secret', owner: 0 },
      { kind: 'pub', by: 0, step: 2 },
    ]);

    // 寫入快照後重新載入：不因缺快照前事件中斷，恢復後的新事件照常累積
    await m.shutdown();
    const row = await w.db.selectFrom('matches').selectAll().where('id', '=', m.id).executeTakeFirstOrThrow();
    const loaded = await MatchActor.load(w.deps, {}, row);
    await loaded.start();
    const r0Again = new Recorder('u0');
    await loaded.subscribe(r0Again);
    seenEvents.length = 0;
    await loaded.submit(r0Again, { commandId: 'a2', expectedVersion: loaded.version, payload: { t: 'act' } });
    await loaded.submit(r0Again, { commandId: 'e2', expectedVersion: loaded.version, payload: { t: 'end' } });
    await w.clock.advance(2_000);
    expect(seenEvents.length).toBeGreaterThan(0);
    expect(seenEvents[0]!.events?.some((e) => (e as { by?: number }).by === 0)).toBe(true);
  });

  it('[SDK-12a][MATCH-42][BOT-03a] 電腦延遲重查在版本未變時定時喚醒，版本前進後舊排程失效；必答回傳空指令退回逾時', async () => {
    const w = await world();
    let calls = 0;
    let mode: 'delay-then-act' | 'delay-forever' | 'null-no-recheck' = 'delay-then-act';
    const bots: BotProvider<{ turn: number; optionalOpen: boolean }, V6Cmd, V6Event> = {
      gameId: V6_ID,
      policies: {
        normal: {
          level: 'normal',
          decide: ({ view, seat }): BotDecision<V6Cmd> => {
            if (view.turn !== seat) return { cmd: null };
            calls++;
            if (mode === 'delay-then-act') return calls === 1 ? { cmd: null, recheckAfterMs: 6_000 } : { t: 'end' };
            if (mode === 'delay-forever') return { cmd: null, recheckAfterMs: 6_000 };
            return { cmd: null };
          },
        },
      },
    };
    w.registry.register(makeV6Module(), bots);
    const seats: MatchSeat[] = [
      { seat: 0, userId: null, bot: 'normal', name: 'bot-0' },
      { seat: 1, userId: 'u1', bot: null, name: 'P1' },
    ];
    const m = await w.matches.create({
      roomId: 'r1',
      gameId: V6_ID,
      rulesetId: V6_RULESET_DEFAULT,
      gameOptions: {},
      seats,
      settings: { timing: 'untimed', windowMode: 'standard', ranked: false, spectators: true },
    });
    const r1 = new Recorder('u1');
    await m.subscribe(r1);

    // 第一次呼叫回傳 6s 重查：版本未前進、未誤送逾時
    await w.clock.advance(2_000);
    expect(calls).toBe(1);
    expect(m.version).toBe(0);
    // 6s 後重新喚醒並提交 end
    await w.clock.advance(8_000);
    expect(calls).toBe(2);
    expect(m.version).toBe(1);

    // 換回座位 0：先延遲 6s，期間座位 1 以 optional 指令推進版本 → 舊重查失效
    mode = 'delay-forever';
    calls = 0;
    await m.submit(r1, { commandId: 'u1-end', expectedVersion: m.version, payload: { t: 'end' } });
    await w.clock.advance(2_000);
    expect(calls).toBe(1);
    const vBefore = m.version;
    await m.submit(r1, { commandId: 'u1-opt', expectedVersion: m.version, payload: { t: 'opt' } });
    expect(m.version).toBe(vBefore + 1);
    await w.clock.advance(2_000);
    // 版本變動後立即重新觸發的是新版本呼叫，舊 6s 計時器不應再額外觸發
    const callsAfterNewVersion = calls;
    await w.clock.advance(4_000);
    expect(calls).toBe(callsAfterNewVersion);

    // 必答座位回 { cmd: null } 且無 recheckAfterMs → 退回 onTimeout（BOT-03a）
    mode = 'null-no-recheck';
    await m.submit(r1, { commandId: 'u1-opt-2', expectedVersion: m.version, payload: { t: 'opt' } });
    await w.clock.advance(2_000);
    const timeoutCmds = await w.db.selectFrom('match_commands').selectAll().where('match_id', '=', m.id).where('seat', '=', 0).execute();
    expect(timeoutCmds.some((c) => JSON.parse(c.payload).t === 'end')).toBe(true);
  });

  it('[SDK-12a] 連續延遲重查派發至無狀態 runner 實例依序收到 recheckAttempt 0 -> 1 -> 2，選答推進版本後重設為 0', async () => {
    const w = await world();
    const mod = makeV6Module();
    const observed: Array<{ worker: number; attempt: number | undefined }> = [];
    const makeStatelessBots = (worker: number): BotProvider<{ turn: number; optionalOpen: boolean }, V6Cmd, V6Event> => ({
      gameId: V6_ID,
      policies: {
        normal: {
          level: 'normal',
          decide: ({ view, seat, recheckAttempt }): BotDecision<V6Cmd> => {
            if (view.turn !== seat) return { cmd: null };
            observed.push({ worker, attempt: recheckAttempt });
            return (recheckAttempt ?? 0) < 2 ? { cmd: null, recheckAfterMs: 6_000 } : { t: 'end' };
          },
        },
      },
    });

    // runBot 省略 recheckAttempt 時向後相容預設為 0
    const compatReg = new GameRegistry();
    compatReg.register(mod, makeStatelessBots(99));
    expect(
      runBot(compatReg, {
        gameId: V6_ID,
        rulesVersion: '1',
        rulesetId: V6_RULESET_DEFAULT,
        level: 'normal',
        view: { turn: 0, optionalOpen: true },
        seat: 0,
        legal: [],
        budgetMs: 200,
        rngSeed: [1, 2, 3, 4],
      }),
    ).toEqual({ cmd: null, recheckAfterMs: 6_000 });
    expect(observed.pop()).toEqual({ worker: 99, attempt: 0 });

    // 兩個彼此無共享閉包狀態的 worker runner 輪流處理同場對局的連續重查
    w.registry.register(mod, { gameId: V6_ID, policies: {} });
    const workers = [0, 1].map((worker) => {
      const reg = new GameRegistry();
      reg.register(mod, makeStatelessBots(worker));
      return new InlineBotRunner(reg);
    });
    let rr = 0;
    const poolRunner: BotRunner = {
      decide: (req) => workers[rr++ % workers.length]!.decide(req),
      close: async () => {
        await Promise.all(workers.map((x) => x.close()));
      },
    };
    const poolMatches = new MatchManager({ ...w.deps, bots: poolRunner });
    const seats: MatchSeat[] = [
      { seat: 0, userId: null, bot: 'normal', name: 'bot-0' },
      { seat: 1, userId: 'u1', bot: null, name: 'P1' },
    ];
    const m = await poolMatches.create({
      roomId: 'r-recheck-attempt',
      gameId: V6_ID,
      rulesetId: V6_RULESET_DEFAULT,
      gameOptions: {},
      seats,
      settings: { timing: 'untimed', windowMode: 'standard', ranked: false, spectators: true },
    });
    const r1 = new Recorder('u1');
    await m.subscribe(r1);

    // 同一 (version, window) 下跨 worker 連續重查：0 -> 1 -> 2 才送出 end
    await w.clock.advance(2_000);
    expect(m.version).toBe(0);
    await w.clock.advance(8_000);
    expect(m.version).toBe(0);
    await w.clock.advance(8_000);
    expect(m.version).toBe(1);
    expect(observed).toEqual([
      { worker: 0, attempt: 0 },
      { worker: 1, attempt: 1 },
      { worker: 0, attempt: 2 },
    ]);

    // 換回座位 0 先重查到 attempt 1，接著由選答（optional）座位提交 opt 推進版本 → 下一次評估重設回 0
    await m.submit(r1, { commandId: 'u1-turn-back', expectedVersion: m.version, payload: { t: 'end' } });
    await w.clock.advance(2_000);
    await w.clock.advance(8_000);
    expect(observed.slice(3)).toEqual([
      { worker: 1, attempt: 0 },
      { worker: 0, attempt: 1 },
    ]);
    expect(m.version).toBe(2);

    await m.submit(r1, { commandId: 'u1-opt-advance', expectedVersion: m.version, payload: { t: 'opt' } });
    expect(m.version).toBe(3);
    await w.clock.advance(2_000);
    expect(observed[5]).toEqual({ worker: 1, attempt: 0 });
    await w.clock.advance(8_000);
    await w.clock.advance(8_000);
    expect(m.version).toBe(4);
    expect(observed.slice(5)).toEqual([
      { worker: 1, attempt: 0 },
      { worker: 0, attempt: 1 },
      { worker: 1, attempt: 2 },
    ]);
  });

  it('[MATCH-43][MATCH-43a][MATCH-43b][BOT-04] 規則組覆寫時間銀行、寬限期、預設計時與限制電腦難度等級', async () => {
    const w = await world();
    const calledLevels: string[] = [];
    const bots: BotProvider<{ turn: number; optionalOpen: boolean }, V6Cmd, V6Event> = {
      gameId: V6_ID,
      policies: {
        easy: { level: 'easy', decide: () => (calledLevels.push('easy'), { t: 'end' }) },
        normal: { level: 'normal', decide: () => (calledLevels.push('normal'), { t: 'end' }) },
        hard: { level: 'hard', decide: () => (calledLevels.push('hard'), { t: 'end' }) },
      },
    };
    w.registry.register(makeV6Module(), bots);

    // 1. 預設不計時（未指定 settings.timing 時採用 defaultTiming: 'untimed'）
    const untimedMatch = await w.matches.create({
      roomId: 'r-untimed',
      gameId: V6_ID,
      rulesetId: V6_RULESET_LONG,
      gameOptions: {},
      seats: humans(2),
      settings: { windowMode: 'standard', ranked: false, spectators: true },
    });
    const recU = new Recorder('u0');
    await untimedMatch.subscribe(recU);
    expect(untimedMatch.settings.timing).toBe('untimed');
    expect(recU.last('view')).toMatchObject({ deadlines: {}, banks: {}, timeBankMs: 300_000 });

    // 2. 開啟計時後使用 300_000 時間銀行與 120_000 寬限期，且 hard 電腦受限於規則組降為 normal（BOT-04）
    const timedLong = await w.matches.create({
      roomId: 'r-long',
      gameId: V6_ID,
      rulesetId: V6_RULESET_LONG,
      gameOptions: {},
      seats: [
        { seat: 0, userId: 'u0', bot: null, name: 'P0' },
        { seat: 1, userId: null, bot: 'hard', name: 'bot-1' },
      ],
      settings: { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true },
    });
    const recL = new Recorder('u0');
    await timedLong.subscribe(recL);
    expect(recL.last('view')!.banks).toEqual({ 0: 300_000, 1: 300_000 });
    expect(recL.last('view')!.timeBankMs).toBe(300_000);

    await timedLong.setConnected('u0', false);
    await w.clock.advance(35_000);
    expect(recL.last('presence')?.seats[0]!.autopilot).toBe(false);
    await w.clock.advance(85_100);
    expect(recL.last('presence')?.seats[0]!.autopilot).toBe(true);

    // 輪到座位 1（要求 hard，但 V6_RULESET_LONG 只允許 easy/normal）
    await timedLong.setConnected('u0', true);
    await timedLong.submit(recL, { commandId: 'end-to-bot', expectedVersion: timedLong.version, payload: { t: 'end' } });
    await w.clock.advance(2_000);
    expect(calledLevels).toContain('normal');
    expect(calledLevels).not.toContain('hard');
  });

  it('[SDK-12a][BOT-03] 指令形狀為 { cmd } 時不誤拆包且 single-legal shortcut 正常推進；必答電腦指令被拒時退回 onTimeout', async () => {
    const w = await world();
    type CmdKeyCmd = { cmd: 'step' | 'end' };
    const cmdKeySchema = z.object({ cmd: z.enum(['step', 'end']) });
    let returnInvalidOnce = false;
    const cmdKeyMod: GameModule<{ step: number; done: boolean }, CmdKeyCmd, { step: number; done: boolean }, never> = {
      id: 'cmd-key',
      rulesVersion: '1',
      rulesets: [{ id: 'cmd-key@1', family: 'cmd-key', nameKey: 'cmd.key', seats: { min: 2, max: 2 }, options: z.object({}), rankedEligible: false }],
      commandSchema: cmdKeySchema,
      setup: () => ({ step: 0, done: false }),
      pending: (s) => (s.done ? [] : [{ seat: 0, kind: 'main', timeoutClass: 'turn' }]),
      apply(prev, seat, cmd) {
        if (prev.done || seat !== 0) return { ok: false, code: 'illegal', messageKey: 'cmd-key.err.illegal' };
        if (prev.step === 0 && cmd.cmd === 'end') return { ok: false, code: 'need-step', messageKey: 'cmd-key.err.need-step' };
        const next = { step: prev.step + 1, done: cmd.cmd === 'end' };
        return { ok: true, state: next, events: [] };
      },
      view: (s) => ({ step: s.step, done: s.done }),
      redact: (e) => e,
      // step === 0 時只有 1 個合法指令 { cmd: 'step' }（走 shortcut）；step >= 1 有 2 個合法指令（走 decide）
      legal: (v) => (v.done ? [] : v.step === 0 ? [{ cmd: 'step' }] : [{ cmd: 'step' }, { cmd: 'end' }]),
      onTimeout: (s) => (s.step === 0 ? { cmd: 'step' } : { cmd: 'end' }),
      outcome: (s) => (s.done ? { seats: [{ seat: 0, result: 'draw', team: 'p0' }, { seat: 1, result: 'draw', team: 'p1' }], summaryKey: 'cmd-key.done' } : null),
      hiddenFacts: () => [],
    };
    const bots: BotProvider<{ step: number; done: boolean }, CmdKeyCmd> = {
      gameId: 'cmd-key',
      policies: {
        normal: {
          level: 'normal',
          decide: () => {
            if (returnInvalidOnce) {
              returnInvalidOnce = false;
              return { bogus: true } as unknown as CmdKeyCmd;
            }
            return { cmd: 'end' };
          },
        },
      },
    };
    w.registry.register(cmdKeyMod, bots);

    // 1. 不計時對局：step 0 走 single-legal shortcut 提交 { cmd: 'step' }；step 1 走 decide 直接回 { cmd: 'end' } 順利結束
    const m = await w.matches.create({
      roomId: 'r-cmd-key',
      gameId: 'cmd-key',
      rulesetId: 'cmd-key@1',
      gameOptions: {},
      seats: [
        { seat: 0, userId: null, bot: 'normal', name: 'bot-0' },
        { seat: 1, userId: 'u1', bot: null, name: 'P1' },
      ],
      settings: { timing: 'untimed', windowMode: 'standard', ranked: false, spectators: true },
    });
    await w.clock.advance(4_000);
    expect(m.status).toBe('finished');
    expect(m.version).toBe(2);

    // 2. 若 decide 回傳會被 input() 拒絕的非法指令（如壞格式），必答座位必須退回 onTimeout 而不卡死
    returnInvalidOnce = true;
    const m2 = await w.matches.create({
      roomId: 'r-cmd-key-2',
      gameId: 'cmd-key',
      rulesetId: 'cmd-key@1',
      gameOptions: {},
      seats: [
        { seat: 0, userId: null, bot: 'normal', name: 'bot-0' },
        { seat: 1, userId: 'u1', bot: null, name: 'P1' },
      ],
      settings: { timing: 'untimed', windowMode: 'standard', ranked: false, spectators: true },
    });
    await w.clock.advance(4_000);
    expect(m2.status).toBe('finished');
    expect(m2.version).toBe(2);
  });
});

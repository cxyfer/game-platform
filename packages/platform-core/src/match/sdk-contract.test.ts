// SDK 契約在平台側的行為（sdk spec：SDK-03～05）。用 toy-game 精確控制窗口與電腦，時間一律用假時鐘。
import type { BotProvider } from '@platform/game-sdk';
import { describe, expect, it } from 'vitest';
import { Recorder, world, type World } from '../testkit';
import type { MatchActor, MatchSeat, MatchSettings } from './actor';
import { toyBots, toyTiming, TOY_ID, TOY_RULESET, type ToyCmd, type ToyView } from './toy-game';

const S = 1000;
const SETTINGS: MatchSettings = { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true };

const humans = (n: number): MatchSeat[] => Array.from({ length: n }, (_, i) => ({ seat: i, userId: `u${i}`, bot: null, name: `P${i}` }));
const bots = (n: number, level: MatchSeat['bot'] = 'easy'): MatchSeat[] => Array.from({ length: n }, (_, i) => ({ seat: i, userId: null, bot: level, name: `bot-${i}` }));

async function toyWorld(provider: BotProvider<ToyView, ToyCmd> = toyBots): Promise<World> {
  const w = await world();
  w.registry.register(toyTiming, provider);
  return w;
}

async function create(w: World, seats: MatchSeat[]): Promise<MatchActor> {
  return w.matches.create({ roomId: 'room-1', gameId: TOY_ID, rulesetId: TOY_RULESET, gameOptions: {}, seats, settings: SETTINGS });
}

async function act(m: MatchActor, rec: Recorder, cmd: ToyCmd): Promise<void> {
  await m.submit(rec, { commandId: crypto.randomUUID(), expectedVersion: m.version, payload: cmd });
  await m.idle();
}

const commands = (w: World, matchId: string) => w.db.selectFrom('match_commands').selectAll().where('match_id', '=', matchId).orderBy('version').execute();

describe('[SDK-03] 回應窗口以 windowId 辨識', () => {
  async function twoHumans() {
    const w = await toyWorld();
    const seats = humans(2);
    const m = await create(w, seats);
    const r = seats.map((s) => new Recorder(s.userId));
    for (const rec of r) await m.subscribe(rec);
    return { w, m, r };
  }

  it('連續兩個 windowId 不同的窗口：後者被視為新窗口，最短持續時間與截止時間都從後者開啟時重算', async () => {
    const { w, m, r } = await twoHumans();
    // 第一個窗口
    await act(m, r[0]!, { t: 'open' });
    expect(r[0]!.last('view')!.pending.map((p) => p.windowId)).toEqual(['w1']);
    await act(m, r[0]!, { t: 'pass' });
    await act(m, r[1]!, { t: 'pass' });
    await w.clock.advance(2.5 * S);
    expect(m.version).toBe(3);
    // 第二個窗口：座位 0 仍是回合行動者，再開一次
    await w.clock.advance(7 * S);
    await act(m, r[0]!, { t: 'open' });
    const openedAt = w.clock.now();
    expect(r[0]!.last('view')!.pending.map((p) => p.windowId)).toEqual(['w2']);
    expect(r[0]!.last('view')!.deadlines).toEqual({ 0: openedAt + 8 * S, 1: openedAt + 8 * S });
    await act(m, r[0]!, { t: 'pass' });
    await act(m, r[1]!, { t: 'pass' });
    const before = m.version;
    await w.clock.advance(2.5 * S - 50);
    expect(m.version).toBe(before);
    await w.clock.advance(100);
    expect(m.version).toBe(before + 2);
    expect(Number((await commands(w, m.id)).at(-1)!.created_at) - openedAt).toBe(2.5 * S);
  });

  it('窗口內有人提交、windowId 不變：仍是同一個窗口，截止時間與最短持續時間都不重算', async () => {
    const { w, m, r } = await twoHumans();
    await act(m, r[0]!, { t: 'open' });
    const openedAt = w.clock.now();
    await w.clock.advance(1 * S);
    await act(m, r[1]!, { t: 'pass' });
    // 還有座位 0 沒提交：窗口與截止時間不變
    expect(r[0]!.last('view')!.pending.map((p) => p.windowId)).toEqual(['w1']);
    expect(r[0]!.last('view')!.deadlines[0]).toBe(openedAt + 8 * S);
    await w.clock.advance(1 * S);
    await act(m, r[0]!, { t: 'pass' });
    const before = m.version;
    // 最短持續時間從窗口開啟起算（2.5 秒），不是從最後一次提交起算
    await w.clock.advance(0.5 * S - 50);
    expect(m.version).toBe(before);
    await w.clock.advance(100);
    expect(m.version).toBe(before + 2);
    expect(Number((await commands(w, m.id)).at(-1)!.created_at) - openedAt).toBe(2.5 * S);
  });
});

describe('[SDK-04a][BOT-03] 電腦超過預算或出錯時改送逾時指令', () => {
  it('策略拋出錯誤：平台替該座位送出逾時指令，對局繼續進行', async () => {
    const w = await toyWorld();
    w.deps.bots.decide = async () => {
      throw new Error('boom');
    };
    const m = await create(w, bots(2));
    await w.clock.advance(1 * S);
    const rows = await commands(w, m.id);
    expect(rows.length).toBeGreaterThan(1);
    // 回合類待決行動的逾時指令是結束回合
    expect(rows.every((c) => c.source === 'bot' && JSON.parse(c.payload).t === 'end')).toBe(true);
    // 兩個座位輪流被代打：對局確實往下走
    expect(new Set(rows.map((c) => c.seat))).toEqual(new Set([0, 1]));
  });

  it('策略永遠不回應：思考預算（初級 50 毫秒）再加 2 秒後，改送逾時指令', async () => {
    const w = await toyWorld();
    w.deps.bots.decide = () => new Promise(() => {});
    const t0 = w.clock.now();
    const m = await create(w, bots(2));
    await w.clock.advance(2 * S);
    expect(m.version).toBe(0);
    await w.clock.advance(100);
    const first = (await commands(w, m.id))[0]!;
    expect(first).toMatchObject({ seat: 0, source: 'bot' });
    expect(JSON.parse(first.payload)).toEqual({ t: 'end' });
    expect(Number(first.created_at) - t0).toBe(50 + 2 * S);
  });
});

describe('[SDK-04b][BOT-04] 缺少的電腦等級退到較低的等級', () => {
  /** 記下被呼叫的策略等級的提供者；優先結束回合，避免零延遲的全電腦對局一直開窗口而不前進 */
  function recording(levels: Array<'easy' | 'normal' | 'hard'>, calls: string[]): BotProvider<ToyView, ToyCmd> {
    const policies: BotProvider<ToyView, ToyCmd>['policies'] = {};
    for (const level of levels) policies[level] = { level, decide: ({ legal }) => (calls.push(level), legal.find((c) => c.t === 'end') ?? legal[0]!) };
    return { gameId: TOY_ID, policies };
  }

  it('遊戲只提供初級策略，房間要求高級：使用初級策略', async () => {
    const calls: string[] = [];
    const w = await toyWorld(recording(['easy'], calls));
    await create(w, bots(2, 'hard'));
    await w.clock.advance(1 * S);
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls)).toEqual(new Set(['easy']));
  });

  it('遊戲提供普通與初級，房間要求高級：使用普通策略', async () => {
    const calls: string[] = [];
    const w = await toyWorld(recording(['easy', 'normal'], calls));
    await create(w, bots(2, 'hard'));
    await w.clock.advance(1 * S);
    expect(new Set(calls)).toEqual(new Set(['normal']));
  });

  it('遊戲沒有任何策略：平台送出該待決行動的逾時指令', async () => {
    const w = await toyWorld(recording([], []));
    const m = await create(w, bots(2, 'hard'));
    await w.clock.advance(1 * S);
    const rows = await commands(w, m.id);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((c) => c.source === 'bot' && JSON.parse(c.payload).t === 'end')).toBe(true);
  });
});

describe('[SDK-05] 新對局使用最新的規則版本', () => {
  it('依序提供 v1、v2：新對局用 v2，進行中的對局仍用 v1 並照常進行', async () => {
    const w = await toyWorld();
    const seats = humans(2);
    const old = await create(w, seats);
    const rec = new Recorder('u0');
    await old.subscribe(rec);
    expect(old.rulesVersion).toBe('1');

    w.registry.register({ ...toyTiming, rulesVersion: '2' }, toyBots);
    const fresh = await create(w, humans(2));
    expect(fresh.rulesVersion).toBe('2');
    expect(w.registry.current(TOY_ID)!.module.rulesVersion).toBe('2');

    // 進行中的對局固定在開局版本：畫面標示 v1，指令仍由 v1 的模組處理
    expect(rec.last('view')!.rulesVersion).toBe('1');
    expect(old.rulesVersion).toBe('1');
    await act(old, rec, { t: 'end' });
    expect(old.version).toBe(1);
    expect(w.registry.get(TOY_ID, '1')!.module.rulesVersion).toBe('1');
  });
});

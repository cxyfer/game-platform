// 計時與回應窗口的時間行為（match spec：MATCH-10～18）。
// 用 toy-game 精確控制「誰有合法回應」與「有沒有同時進行的待決行動」，時間一律用假時鐘。
import { describe, expect, it } from 'vitest';
import { Recorder, world, type World } from '../testkit';
import { MatchActor, type MatchSeat, type MatchSettings } from './actor';
import { toyBots, toyTiming, TOY_ID, TOY_RULESET, type ToyCmd } from './toy-game';
import type { PacingSpec } from './timing';

const S = 1000;
const SETTINGS: MatchSettings = { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true };

async function toyWorld(pacing: Partial<PacingSpec> = {}): Promise<World> {
  const w = await world(pacing);
  w.registry.register(toyTiming, toyBots);
  return w;
}

const humans = (n: number): MatchSeat[] => Array.from({ length: n }, (_, i) => ({ seat: i, userId: `u${i}`, bot: null, name: `P${i}` }));
const bot = (seat: number): MatchSeat => ({ seat, userId: null, bot: 'easy', name: `bot-${seat}` });

interface Started {
  w: World;
  m: MatchActor;
  /** 每個真人座位的訂閱者；r[i] 是座位 i */
  r: Recorder[];
  /** 觀戰者 */
  spy: Recorder;
  t0: number;
}

async function start(
  w: World,
  opts: { seats?: MatchSeat[]; n?: number; options?: Record<string, unknown>; settings?: Partial<MatchSettings> } = {},
): Promise<Started> {
  const seats = opts.seats ?? humans(opts.n ?? 2);
  const m = await w.matches.create({ roomId: 'room-1', gameId: TOY_ID, rulesetId: TOY_RULESET, gameOptions: opts.options ?? {}, seats, settings: { ...SETTINGS, ...opts.settings } });
  const r = seats.map((s) => new Recorder(s.userId));
  const spy = new Recorder(null);
  for (const rec of r) if (rec.userId) await m.subscribe(rec);
  await m.subscribe(spy);
  return { w, m, r, spy, t0: w.clock.now() };
}

/** 真人送出指令（用目前版本）並等工作做完 */
async function act(m: MatchActor, rec: Recorder, cmd: ToyCmd): Promise<void> {
  await m.submit(rec, { commandId: crypto.randomUUID(), expectedVersion: m.version, payload: cmd });
  await m.idle();
}

const commands = (w: World, matchId: string) => w.db.selectFrom('match_commands').selectAll().where('match_id', '=', matchId).orderBy('version').execute();
const bySource = async (w: World, matchId: string, source: string) => (await commands(w, matchId)).filter((c) => c.source === source);
const view = (rec: Recorder) => rec.last('view')!;

describe('[MATCH-10] 計時對局的待決行動有截止時間', () => {
  const TABLE = {
    fast: { turn: 25 * S, decision: 12 * S, response: 5 * S },
    standard: { turn: 40 * S, decision: 20 * S, response: 8 * S },
    relaxed: { turn: 70 * S, decision: 35 * S, response: 12 * S },
  } as const;

  for (const [timing, base] of Object.entries(TABLE) as Array<[keyof typeof TABLE, (typeof TABLE)[keyof typeof TABLE]]>) {
    it(`${timing} 檔位：回合 ${base.turn / S} 秒、決策 ${base.decision / S} 秒、回應 ${base.response / S} 秒`, async () => {
      const w = await toyWorld();
      const { m, r, t0 } = await start(w, { n: 2, options: { parallel: true }, settings: { timing } });
      // 座位 0 是回合類、座位 1 是決策類，同時進行
      expect(view(r[0]!).deadlines).toEqual({ 0: t0 + base.turn, 1: t0 + base.decision });
      await act(m, r[1]!, { t: 'open' });
      // 回應窗口：所有座位共用同一個截止時間
      const opened = w.clock.now();
      expect(view(r[0]!).deadlines).toEqual({ 0: opened + base.response, 1: opened + base.response });
    });
  }
});

describe('[MATCH-10a] 時間到時送出逾時指令', () => {
  it('時間銀行用完以後，回合類待決行動超過基本時間就由系統送出逾時指令，來源標記為逾時', async () => {
    const w = await toyWorld();
    const { m, r, t0 } = await start(w, { n: 2 });
    // 第一次：基本 40 秒＋銀行 60 秒用完才逾時
    await w.clock.advance(99 * S);
    expect(await bySource(w, m.id, 'timeout')).toHaveLength(0);
    await w.clock.advance(1 * S);
    const first = await bySource(w, m.id, 'timeout');
    expect(first.map((c) => [c.seat, Number(c.created_at) - t0])).toEqual([[0, 100 * S]]);
    expect(view(r[0]!).banks[0]).toBe(0);
    // 輪到座位 1，他立刻結束回合；回到座位 0 時銀行是 0，所以只等基本時間
    await act(m, r[1]!, { t: 'end' });
    const back = w.clock.now();
    await w.clock.advance(39 * S);
    expect(await bySource(w, m.id, 'timeout')).toHaveLength(1);
    await w.clock.advance(1 * S);
    const second = await bySource(w, m.id, 'timeout');
    expect(second.map((c) => [c.seat, Number(c.created_at) - back])).toEqual([[0, Number(first[0]!.created_at) - back], [0, 40 * S]]);
  });
});

describe('[MATCH-10b] 回應窗口的截止時間不使用時間銀行', () => {
  it('還有時間銀行的座位沒有回應：窗口開啟後 8 秒逾時關閉，時間銀行仍是 60 秒', async () => {
    const w = await toyWorld();
    // 座位 0 開窗口；座位 1 有合法回應、沒有自己進行中的回合
    const { m, r } = await start(w, { n: 2, options: { resp: [false, true] } });
    await act(m, r[0]!, { t: 'open' });
    const opened = w.clock.now();
    const before = m.version;
    await w.clock.advance(8 * S - 50);
    expect(m.version).toBe(before);
    await w.clock.advance(100);
    expect(m.version).toBeGreaterThan(before);
    const timed = await bySource(w, m.id, 'timeout');
    expect(timed.map((c) => [c.seat, Number(c.created_at) - opened])).toEqual([[1, 8 * S]]);
    expect(view(r[1]!).banks[1]).toBe(60 * S);
  });
});

describe('[MATCH-10b] 回應窗口的截止時間不使用時間銀行（窗口與進行中的回合交錯）', () => {
  it('回合中開啟的窗口不扣行動者的時間銀行；回到回合時剩餘的基本時間是 1 秒', async () => {
    const w = await toyWorld();
    // 兩個座位都有合法回應；座位 0 的回合在窗口結束後繼續
    const { m, r, t0 } = await start(w, { n: 2, options: { resp: [true, true] } });
    await w.clock.advance(39 * S);
    await act(m, r[0]!, { t: 'open' });
    expect(w.clock.now() - t0).toBe(39 * S);
    await w.clock.advance(8 * S);
    // 窗口逾時關閉：時間銀行仍是 60 秒，截止時間是「窗口關閉＋剩下的 1 秒基本時間」
    const closed = w.clock.now();
    expect(view(r[0]!).banks[0]).toBe(60 * S);
    expect(view(r[0]!).deadlines[0]).toBe(closed + 1 * S);
    // 回到回合後再過 1 秒基本時間＋60 秒銀行才逾時
    const endTimeouts = async () => (await bySource(w, m.id, 'timeout')).filter((c) => JSON.parse(c.payload).t === 'end');
    await w.clock.advance(61 * S - 50);
    expect(await endTimeouts()).toHaveLength(0);
    await w.clock.advance(100);
    expect((await endTimeouts()).map((c) => Number(c.created_at) - closed)).toEqual([61 * S]);
  });

  it('窗口開啟前已超時的部分照扣：只扣窗口開啟前超過基本時間的 1 秒，回到回合後再過 59 秒才逾時', async () => {
    const w = await toyWorld();
    // 座位 0 的回合與座位 1 的決策同時進行；座位 1 的行動開一個座位 0 也有合法回應的窗口
    const { m, r } = await start(w, { n: 2, options: { parallel: true, resp: [true, true] } });
    await w.clock.advance(41 * S);
    await act(m, r[1]!, { t: 'open' });
    await w.clock.advance(8 * S);
    const closed = w.clock.now();
    expect(view(r[0]!).banks[0]).toBe(59 * S);
    const endTimeouts = async () => (await bySource(w, m.id, 'timeout')).filter((c) => JSON.parse(c.payload).t === 'end');
    await w.clock.advance(59 * S - 50);
    expect(await endTimeouts()).toHaveLength(0);
    await w.clock.advance(100);
    expect((await endTimeouts()).map((c) => Number(c.created_at) - closed)).toEqual([59 * S]);
  });

  it('同一回合中途已扣過的時間不能再從截止點扣一次：第 45 秒提交（扣 5 秒）、第 50 秒再開窗，窗口結束後仍以回合開始時的 60 秒銀行計算截止點', async () => {
    const w = await toyWorld();
    const { m, r, t0 } = await start(w, { n: 2, options: { resp: [true, true], limit: 99 } });
    await w.clock.advance(45 * S);
    // 窗口 1：第 45 秒開，兩個座位立刻略過，最短持續時間 2.5 秒後在第 47.5 秒關閉
    await act(m, r[0]!, { t: 'open' });
    await act(m, r[0]!, { t: 'pass' });
    await act(m, r[1]!, { t: 'pass' });
    await w.clock.advance(5 * S);
    // 窗口 2：第 50 秒開，沒有人回應，8 秒後逾時關閉
    await act(m, r[0]!, { t: 'open' });
    await w.clock.advance(8 * S);
    // 回合時鐘實際只走了 58 − 2.5 − 8 = 47.5 秒，超過基本時間 7.5 秒
    expect(view(r[0]!).banks[0]).toBe(52.5 * S);
    // 截止點 ＝ 回合開始 ＋ 暫停的 10.5 秒 ＋ 基本 40 秒 ＋ 回合開始時的銀行 60 秒 ＝ 第 110.5 秒
    const endTimeouts = async () => (await bySource(w, m.id, 'timeout')).filter((c) => JSON.parse(c.payload).t === 'end');
    await w.clock.advance(t0 + 110.5 * S - w.clock.now() - 50);
    expect(await endTimeouts()).toHaveLength(0);
    await w.clock.advance(100);
    expect((await endTimeouts()).map((c) => Number(c.created_at) - t0)).toEqual([110.5 * S]);
  });
});

describe('[MATCH-11] 每局 60 秒的時間銀行', () => {
  it('開局時每個座位的時間銀行都是 60 秒', async () => {
    const w = await toyWorld();
    const { r } = await start(w, { n: 3 });
    for (const rec of r) expect(view(rec).banks).toEqual({ 0: 60 * S, 1: 60 * S, 2: 60 * S });
  });
});

describe('[MATCH-11a] 超過基本時間的部分扣時間銀行', () => {
  it('回合開始後第 50 秒才提交：指令被接受，時間銀行剩 50 秒', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 2 });
    await w.clock.advance(50 * S);
    const before = m.version;
    await act(m, r[0]!, { t: 'end' });
    expect(m.version).toBe(before + 1);
    expect(view(r[0]!).banks[0]).toBe(50 * S);
  });
});

describe('[MATCH-12] 回應窗口對所有有資格的座位開啟', () => {
  it('只有一個座位有合法回應時，三個座位仍然收到同一個窗口（同一個截止時間）', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 3, options: { resp: [false, true, false] } });
    await act(m, r[0]!, { t: 'open' });
    const opened = w.clock.now();
    for (const rec of r) expect(view(rec).deadlines).toEqual({ 0: opened + 8 * S, 1: opened + 8 * S, 2: opened + 8 * S });
    expect(view(r[1]!).pending.map((p) => [p.seat, p.window])).toEqual([[1, 'response']]);
  });
});

describe('[MATCH-12a] 沒有合法回應的座位自動略過', () => {
  it('座位只能略過：系統替他提交略過（來源 auto），他不需要操作', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 3, options: { resp: [false, true, false] } });
    await act(m, r[0]!, { t: 'open' });
    // 座位 0 與 2 的畫面沒有待決行動
    expect(view(r[0]!).pending).toEqual([]);
    expect(view(r[2]!).pending).toEqual([]);
    await act(m, r[1]!, { t: 'pass' });
    await w.clock.advance(2.5 * S);
    const auto = await bySource(w, m.id, 'auto');
    expect(auto.map((c) => c.seat).sort()).toEqual([0, 2]);
  });
});

describe('[MATCH-13] 回應窗口的最短持續時間', () => {
  it('所有座位都在 0.5 秒內略過：窗口在開啟後第 2.5 秒才關閉', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 2 });
    await act(m, r[0]!, { t: 'open' });
    const opened = w.clock.now();
    const before = m.version;
    await w.clock.advance(100);
    await act(m, r[0]!, { t: 'pass' });
    await w.clock.advance(300);
    await act(m, r[1]!, { t: 'pass' });
    await w.clock.advance(2.5 * S - 400 - 50);
    expect(m.version).toBe(before);
    await w.clock.advance(100);
    expect(m.version).toBeGreaterThan(before);
    const rows = (await commands(w, m.id)).filter((c) => c.version > before);
    expect(rows.every((c) => Number(c.created_at) - opened === 2.5 * S)).toBe(true);
  });

  it('標準模式下沒有人能回應：所有座位被自動略過，窗口仍在開啟後第 2.5 秒才關閉', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 2, options: { resp: [false, false] } });
    const before = m.version;
    await act(m, r[0]!, { t: 'open' });
    const opened = w.clock.now();
    await w.clock.advance(2.5 * S - 50);
    expect(m.version).toBe(before + 1);
    await w.clock.advance(100);
    expect(m.version).toBe(before + 1 + 2);
    expect(Number((await commands(w, m.id)).at(-1)!.created_at) - opened).toBe(2.5 * S);
  });
});

describe('[MATCH-13a] 回應窗口提前關閉的條件', () => {
  it('窗口已開啟 4 秒、過了最短持續時間：最後一個座位提交略過就立即關閉', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 2 });
    await act(m, r[0]!, { t: 'open' });
    const opened = w.clock.now();
    await act(m, r[0]!, { t: 'pass' });
    await w.clock.advance(4 * S);
    const before = m.version;
    await act(m, r[1]!, { t: 'pass' });
    // 沒有再推進時鐘，窗口就已結算
    expect(m.version).toBe(before + 2);
    expect(Number((await commands(w, m.id)).at(-1)!.created_at) - opened).toBe(4 * S);
  });
});

describe('[MATCH-13b] 不洩漏其他座位是否已略過', () => {
  it('座位 0 略過後，座位 1 與觀戰者在窗口關閉前沒有收到任何推播', async () => {
    const w = await toyWorld();
    const { m, r, spy } = await start(w, { n: 2 });
    await act(m, r[0]!, { t: 'open' });
    r[1]!.clear();
    spy.clear();
    const mine = view(r[0]!).version;
    await act(m, r[0]!, { t: 'pass' });
    expect(r[1]!.msgs).toEqual([]);
    expect(spy.msgs).toEqual([]);
    // 自己的畫面標示已送出，但截止時間與其他人一樣，沒有透露給別人
    expect(view(r[0]!).version).toBe(mine);
    expect(view(r[0]!).deadlines).toEqual({ 0: view(r[0]!).deadlines[1], 1: view(r[0]!).deadlines[1] });
  });
});

describe('[MATCH-14] 電腦的回應時間與手牌無關', () => {
  /**
   * 為什麼用 fast 檔位：標準檔位的最短持續時間 2.5 秒比電腦最多 2.4 秒的延遲長，
   * 窗口關閉時間會被最短持續時間蓋住，看不出電腦的延遲。需求本身沒有限定檔位。
   * 真人座位在窗口開啟當下就略過，所以窗口的結算時間（指令寫入時間）就等於電腦排定的延遲。
   */
  async function reactionMs(random: number, choice: ToyCmd): Promise<number> {
    const w = await toyWorld();
    w.deps.random = () => random;
    w.deps.bots.decide = async () => choice;
    const { m, r } = await start(w, { seats: [humans(1)[0]!, bot(1)], settings: { timing: 'fast' }, options: { resp: [true, true] } });
    await act(m, r[0]!, { t: 'open' });
    const opened = w.clock.now();
    await act(m, r[0]!, { t: 'pass' });
    await w.clock.advance(5 * S);
    const rows = await commands(w, m.id);
    const bots = rows.filter((c) => c.seat === 1 && c.version > 1);
    expect(bots).toHaveLength(1);
    expect(JSON.parse(bots[0]!.payload)).toEqual(choice);
    return Number(bots[0]!.created_at) - opened;
  }

  it('決定回應或略過，排定的反應延遲完全相同，而且都在 1.2 到 2.4 秒之間', async () => {
    for (const r of [0.3, 0.5, 0.75, 0.99]) {
      const [block, pass] = [await reactionMs(r, { t: 'block' }), await reactionMs(r, { t: 'pass' })];
      expect(block).toBe(pass);
      expect(block).toBeGreaterThanOrEqual(1200);
      expect(block).toBeLessThanOrEqual(2400);
      expect(block).toBe(Math.floor(1200 + r * 1200));
    }
  });

  it('計時窗口剩 1 秒時才由電腦代打：排定的延遲是 0.7 秒，不論決定回應或略過', async () => {
    const closeAfter = async (choice: ToyCmd) => {
      // 離線座位的寬限期 7 秒，剛好在標準檔位 8 秒的窗口剩 1 秒時到期
      const w = await toyWorld({ graceMs: 7 * S });
      w.deps.random = () => 0.5;
      w.deps.bots.decide = async () => choice;
      const { m, r } = await start(w, { n: 3, options: { resp: [true, true, true] } });
      await m.setConnected('u1', false);
      await act(m, r[0]!, { t: 'open' });
      const opened = w.clock.now();
      await act(m, r[0]!, { t: 'pass' });
      await act(m, r[2]!, { t: 'pass' });
      await w.clock.advance(7 * S + 650);
      const before = m.version;
      expect(m.status).toBe('playing');
      await w.clock.advance(100);
      expect(m.version).toBeGreaterThan(before);
      return Number((await commands(w, m.id)).at(-1)!.created_at) - opened;
    };
    expect(await closeAfter({ t: 'block' })).toBe(7 * S + 700);
    expect(await closeAfter({ t: 'pass' })).toBe(7 * S + 700);
  });
});

describe('[MATCH-15] 自動略過所有回應', () => {
  it('開啟自動略過：窗口開啟當下替他提交略過，窗口關閉時間與手動略過相同', async () => {
    const closeAt = async (auto: boolean) => {
      const w = await toyWorld();
      const { m, r } = await start(w, { n: 2 });
      if (auto) await m.setAutopass('u1', true);
      await act(m, r[0]!, { t: 'open' });
      const opened = w.clock.now();
      if (!auto) await act(m, r[1]!, { t: 'pass' });
      await act(m, r[0]!, { t: 'pass' });
      await w.clock.advance(3 * S);
      const rows = await commands(w, m.id);
      if (auto) expect(rows.filter((c) => c.source === 'auto').map((c) => c.seat)).toEqual([1]);
      return Number(rows.at(-1)!.created_at) - opened;
    };
    expect(await closeAt(true)).toBe(2.5 * S);
    expect(await closeAt(false)).toBe(2.5 * S);
  });
});

describe('[MATCH-16] 休閒房的極速模式', () => {
  it('沒有任何座位有合法回應：窗口立即關閉，不等最短持續時間', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 2, options: { resp: [false, false] }, settings: { windowMode: 'turbo' } });
    const before = m.version;
    await act(m, r[0]!, { t: 'open' });
    const opened = w.clock.now();
    // 沒有推進時鐘：開窗口、兩個自動略過都已經結算
    expect(m.version).toBe(before + 1 + 2);
    expect(Number((await commands(w, m.id)).at(-1)!.created_at)).toBe(opened);
  });

  it('只要有任何座位有合法回應，極速模式也照最短持續時間', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 2, options: { resp: [false, true] }, settings: { windowMode: 'turbo' } });
    await act(m, r[0]!, { t: 'open' });
    await act(m, r[1]!, { t: 'pass' });
    const before = m.version;
    await w.clock.advance(2.5 * S - 50);
    expect(m.version).toBe(before);
    await w.clock.advance(100);
    expect(m.version).toBeGreaterThan(before);
  });
});

describe('不計時對局', () => {
  const UNTIMED = { timing: 'untimed' } as const;
  const MINUTES = 60 * S;

  it('[MATCH-17a] 玩家 10 分鐘都沒有行動：對局仍在等待該座位，紀錄中沒有逾時指令', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 2, settings: UNTIMED });
    await w.clock.advance(10 * MINUTES);
    expect(m.status).toBe('playing');
    expect(m.version).toBe(0);
    expect(await commands(w, m.id)).toEqual([]);
    // 仍然輪到座位 0，他可以照常行動
    expect(view(r[0]!).pending.map((p) => p.seat)).toEqual([0]);
    await act(m, r[0]!, { t: 'end' });
    expect(m.version).toBe(1);
  });

  it('[MATCH-17a] 不計時的回合中，另一個同時進行的決策也不會逾時', async () => {
    const w = await toyWorld();
    const { m } = await start(w, { n: 2, options: { parallel: true }, settings: UNTIMED });
    await w.clock.advance(10 * MINUTES);
    expect(m.version).toBe(0);
    expect(w.clock.pendingTimers()).toBe(0);
  });

  it('[MATCH-17b] 座位與觀戰者收到的畫面，截止時間與時間銀行都是空的（含窗口與重新同步）', async () => {
    const w = await toyWorld();
    const { m, r, spy } = await start(w, { n: 2, settings: UNTIMED });
    await act(m, r[0]!, { t: 'open' });
    await act(m, r[0]!, { t: 'pass' });
    await w.clock.advance(5 * S);
    await act(m, r[1]!, { t: 'pass' });
    await w.clock.advance(3 * S);
    const views = [...r, spy].flatMap((rec) => rec.of('view'));
    expect(views.length).toBeGreaterThan(4);
    for (const v of views) expect({ deadlines: v.deadlines, banks: v.banks }).toEqual({ deadlines: {}, banks: {} });
  });

  it('[MATCH-17c] 一位在線的真人座位遲遲不回應：10 分鐘後窗口仍然開啟，沒有被自動略過', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 2, settings: UNTIMED });
    await act(m, r[0]!, { t: 'open' });
    await act(m, r[0]!, { t: 'pass' });
    const before = m.version;
    await w.clock.advance(10 * MINUTES);
    expect(m.version).toBe(before);
    expect(view(r[1]!).pending.map((p) => [p.seat, p.window])).toEqual([[1, 'response']]);
    expect(await bySource(w, m.id, 'timeout')).toEqual([]);
    expect(await bySource(w, m.id, 'auto')).toEqual([]);
  });

  it('[MATCH-17c] 窗口已開啟 10 分鐘，最後一位提交略過：窗口立即關閉，以所有座位的提交結算', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 2, settings: UNTIMED });
    await act(m, r[0]!, { t: 'open' });
    const opened = w.clock.now();
    await act(m, r[0]!, { t: 'pass' });
    await w.clock.advance(10 * MINUTES);
    const before = m.version;
    await act(m, r[1]!, { t: 'pass' });
    expect(m.version).toBe(before + 2);
    const rows = (await commands(w, m.id)).filter((c) => c.version > before);
    expect(rows.map((c) => [c.seat, c.source])).toEqual([[0, 'player'], [1, 'player']]);
    expect(Number(rows[0]!.created_at) - opened).toBe(10 * MINUTES);
  });

  it('[MATCH-13] 不計時的回應窗口最短持續時間是 2.5 秒：所有座位立刻略過，仍在第 2.5 秒才關閉', async () => {
    const w = await toyWorld();
    const { m, r } = await start(w, { n: 2, settings: UNTIMED });
    await act(m, r[0]!, { t: 'open' });
    const opened = w.clock.now();
    await act(m, r[0]!, { t: 'pass' });
    await act(m, r[1]!, { t: 'pass' });
    const before = m.version;
    await w.clock.advance(2.5 * S - 50);
    expect(m.version).toBe(before);
    await w.clock.advance(100);
    expect(m.version).toBe(before + 2);
    expect(Number((await commands(w, m.id)).at(-1)!.created_at) - opened).toBe(2.5 * S);
  });

  it('不計時對局中斷線的座位，過了寬限期一樣由電腦代打（P-MATCH-20）', async () => {
    const w = await toyWorld({ graceMs: 30 * S });
    const { m } = await start(w, { seats: [humans(1)[0]!, bot(1)], settings: UNTIMED });
    await m.setConnected('u0', false);
    await w.clock.advance(29 * S);
    expect(await bySource(w, m.id, 'autopilot')).toEqual([]);
    await w.clock.advance(2 * S);
    expect((await bySource(w, m.id, 'autopilot')).length).toBeGreaterThan(0);
  });

  it('[MATCH-17a] 伺服器重啟恢復的不計時對局也沒有計時器：10 分鐘後仍沒有逾時，畫面沒有截止時間', async () => {
    const w = await toyWorld();
    const { m } = await start(w, { n: 2, settings: UNTIMED });
    await m.shutdown();
    const row = await w.db.selectFrom('matches').selectAll().where('id', '=', m.id).executeTakeFirstOrThrow();
    const loaded = await MatchActor.load(w.deps, {}, row);
    await loaded.start();
    const rec = new Recorder('u0');
    await loaded.subscribe(rec);
    await w.clock.advance(10 * MINUTES);
    expect(loaded.version).toBe(0);
    expect(await commands(w, m.id)).toEqual([]);
    expect(view(rec)).toMatchObject({ deadlines: {}, banks: {} });
  });
});

// 只給測試使用：可以精確控制「誰有合法回應」「有沒有同時進行的待決行動」的小遊戲，
// 用來驗證計時與回應窗口的時間行為（MATCH-10～18）。不會被 index.ts 匯出。
import type { ApplyResult, BotProvider, GameModule, Pending } from '@platform/game-sdk';
import { z } from 'zod';

export interface ToyState {
  n: number;
  /** 每個座位在回應窗口中有沒有合法回應（除了略過）；省略＝全部都有 */
  resp: boolean[];
  /** true：座位 0 的「回合」與座位 1 的「決策」同時進行，座位 1 的行動會開回應窗口 */
  parallel: boolean;
  turn: number;
  turns: number;
  limit: number;
  window: { id: number; waiting: number[] } | null;
  wid: number;
  blocks: number;
  /** 同時進行模式：座位 1 的決策只能用一次 */
  used: boolean;
  done: boolean;
}

export type ToyCmd = { t: 'open' } | { t: 'end' } | { t: 'pass' } | { t: 'block' };
export interface ToyView {
  seat: number | null;
  n: number;
  turn: number;
  turns: number;
  parallel: boolean;
  used: boolean;
  resp: boolean[];
  window: { id: number; waiting: number[] } | null;
  done: boolean;
}

export const TOY_ID = 'toy-timing';
export const TOY_RULESET = 'toy-timing@1';

const err = (code: string): ApplyResult<ToyState, never> => ({ ok: false, code, messageKey: `${TOY_ID}.err.${code}` });

export const toyTiming: GameModule<ToyState, ToyCmd, ToyView, never> = {
  id: TOY_ID,
  rulesVersion: '1',
  rulesets: [{ id: TOY_RULESET, family: TOY_ID, nameKey: 'toy', seats: { min: 2, max: 4 }, options: z.object({}), rankedEligible: true }],
  commandSchema: z.discriminatedUnion('t', [z.object({ t: z.literal('open') }), z.object({ t: z.literal('end') }), z.object({ t: z.literal('pass') }), z.object({ t: z.literal('block') })]),
  setup(_r, options, n) {
    const o = (options ?? {}) as { resp?: boolean[]; parallel?: boolean; limit?: number };
    return { n, resp: o.resp ?? Array(n).fill(true), parallel: o.parallel ?? false, turn: 0, turns: 0, limit: o.limit ?? 50, window: null, wid: 0, blocks: 0, used: false, done: false };
  },
  pending(s): Pending[] {
    if (s.done) return [];
    if (s.window) return s.window.waiting.map((seat) => ({ seat, kind: 'respond', window: 'response' as const, windowId: `w${s.window!.id}`, timeoutClass: 'response' as const }));
    if (s.parallel) return s.used ? [{ seat: 0, kind: 'main', timeoutClass: 'turn' }] : [{ seat: 0, kind: 'main', timeoutClass: 'turn' }, { seat: 1, kind: 'act', timeoutClass: 'decision' }];
    return [{ seat: s.turn, kind: 'main', timeoutClass: 'turn' }];
  },
  apply(prev, seat, cmd) {
    if (prev.done) return err('game-over');
    const s = structuredClone(prev);
    if (s.window) {
      if (!s.window.waiting.includes(seat)) return err('not-pending');
      if (cmd.t === 'block') {
        if (!s.resp[seat]) return err('illegal');
        s.blocks++;
      } else if (cmd.t !== 'pass') return err('illegal');
      s.window.waiting = s.window.waiting.filter((x) => x !== seat);
      if (s.window.waiting.length === 0) s.window = null;
      return { ok: true, state: s, events: [] };
    }
    const opener = s.parallel ? 1 : s.turn;
    if (cmd.t === 'open' && seat === opener && !(s.parallel && s.used)) {
      s.used = s.parallel;
      s.wid++;
      s.window = { id: s.wid, waiting: Array.from({ length: s.n }, (_, i) => i) };
      return { ok: true, state: s, events: [] };
    }
    const ender = s.parallel ? 0 : s.turn;
    if (cmd.t === 'end' && seat === ender) {
      s.turns++;
      if (!s.parallel) s.turn = (s.turn + 1) % s.n;
      if (s.turns >= s.limit) s.done = true;
      return { ok: true, state: s, events: [] };
    }
    return err('illegal');
  },
  view: (s, v) => ({ seat: v.kind === 'seat' ? v.seat : null, n: s.n, turn: s.turn, turns: s.turns, parallel: s.parallel, used: s.used, resp: s.resp, window: s.window, done: s.done }),
  redact: (e) => e,
  legal(v, seat): ToyCmd[] {
    if (v.done || v.seat !== seat) return [];
    if (v.window) return v.window.waiting.includes(seat) ? [{ t: 'pass' }, ...(v.resp[seat] ? [{ t: 'block' } as const] : [])] : [];
    // 同時進行時：座位 0 只能結束回合，座位 1 只能開窗口
    if (v.parallel) return seat === 0 ? [{ t: 'end' }] : seat === 1 && !v.used ? [{ t: 'open' }] : [];
    return v.turn === seat ? [{ t: 'open' }, { t: 'end' }] : [];
  },
  onTimeout: (_s, p) => (p.window === 'response' ? { t: 'pass' } : p.kind === 'act' ? { t: 'open' } : { t: 'end' }),
  outcome: (s) => (s.done ? { seats: Array.from({ length: s.n }, (_, seat) => ({ seat, result: 'draw' as const, team: `p${seat}` })), summaryKey: 'toy.done' } : null),
  hiddenFacts: () => [],
};

export const toyBots: BotProvider<ToyView, ToyCmd> = {
  gameId: TOY_ID,
  // 電腦預設選第一個合法指令（回應窗口＝略過）；需要指定時由測試改寫 deps.bots.decide
  policies: { easy: { level: 'easy', decide: ({ legal }) => legal[0]! }, normal: { level: 'normal', decide: ({ legal }) => legal[0]! } },
};

/** 宣告暫存續玩的玩具遊戲（SDK-09）：規則與 `toyTiming` 相同，只有 id 與續玩層級不同 */
export const TOY_SUSPEND_ID = 'toy-suspend';
export const TOY_SUSPEND_RULESET = 'toy-suspend@1';
export const toySuspend: GameModule<ToyState, ToyCmd, ToyView, never> = {
  ...toyTiming,
  id: TOY_SUSPEND_ID,
  resume: 'suspend',
  rulesets: [{ ...toyTiming.rulesets[0]!, id: TOY_SUSPEND_RULESET, family: TOY_SUSPEND_ID }],
};
export const toySuspendBots: BotProvider<ToyView, ToyCmd> = { ...toyBots, gameId: TOY_SUSPEND_ID };

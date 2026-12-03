import {
  makeRng,
  rngStateFromSeed,
  type ApplyResult,
  type GameModule,
  type HiddenFact,
  type Outcome,
  type Pending,
  type RulesetDef,
  type SeatId,
  type SeatInit,
  type Viewer,
} from '@platform/game-sdk';
import { commandSchema, optionsSchema } from './schema';
import {
  COPIES,
  HAND_SIZE,
  MAX_PLAYS,
  VALUES,
  valueOf,
  type Card,
  type RulesetKind,
  type SampleCmd,
  type SampleEvent,
  type SampleState,
  type SampleView,
} from './types';

export const RULES_VERSION = '1';

const LETTERS = 'abcdef';

export const RULESETS: RulesetDef[] = [
  { id: 'sample/solo@1', family: 'sample/solo', nameKey: 'sample.ruleset.solo', seats: { min: 3, max: 5 }, options: optionsSchema, rankedEligible: true },
  { id: 'sample/teams@1', family: 'sample/teams', nameKey: 'sample.ruleset.teams', seats: { min: 4, max: 4 }, options: optionsSchema, rankedEligible: false },
];

const err = (code: string): ApplyResult<SampleState, SampleEvent> => ({ ok: false, code, messageKey: `sample.err.${code}` });

function kindOf(rulesetId: string): RulesetKind {
  const r = RULESETS.find((x) => x.id === rulesetId);
  if (!r) throw new Error(`unknown ruleset ${rulesetId}`);
  return r.id === 'sample/teams@1' ? 'teams' : 'solo';
}

function setup(rulesetId: string, _options: unknown, seatCount: number, seed: Uint8Array, seats?: SeatInit[]): SampleState {
  const kind = kindOf(rulesetId);
  const def = RULESETS.find((r) => r.id === rulesetId)!;
  if (seatCount < def.seats.min || seatCount > def.seats.max) throw new Error(`bad seat count ${seatCount} for ${rulesetId}`);
  const rng = makeRng(rngStateFromSeed(seed));
  const cards: Card[] = VALUES.flatMap((v) => Array.from({ length: COPIES }, (_, c) => `${v}${LETTERS[c]}`));
  const deck = rng.shuffle(cards);
  const hands: Card[][] = Array.from({ length: seatCount }, () => []);
  for (let i = 0; i < HAND_SIZE; i++) for (let seat = 0; seat < seatCount; seat++) hands[seat]!.push(deck.pop()!);
  return {
    kind,
    n: seatCount,
    genders: Array.from({ length: seatCount }, (_, i) => seats?.[i]?.attributes.gender ?? null),
    hands,
    deck,
    discard: [],
    scores: Array(seatCount).fill(0),
    turn: 0,
    plays: 0,
    window: null,
    windows: 0,
    done: false,
  };
}

function pending(s: SampleState): Pending[] {
  if (s.done) return [];
  if (s.window) {
    return s.window.waiting.map((seat) => ({ seat, kind: 'respond', window: 'response' as const, windowId: `w${s.window!.id}`, timeoutClass: 'response' as const }));
  }
  return [{ seat: s.turn, kind: 'main', timeoutClass: 'turn' }];
}

/** 回合結束：抽一張牌換下一位；牌堆沒牌可抽時對局結束 */
function endTurn(s: SampleState, events: SampleEvent[]): void {
  if (s.deck.length === 0) {
    s.done = true;
    events.push({ t: 'ended' });
    return;
  }
  const card = s.deck.pop()!;
  s.hands[s.turn]!.push(card);
  events.push({ t: 'drew', seat: s.turn, card });
  s.turn = (s.turn + 1) % s.n;
  s.plays = 0;
  events.push({ t: 'turn', seat: s.turn });
}

/** 窗口內所有座位都回應了：從出牌者的下一位起，第一個擋下的人生效 */
function resolveWindow(s: SampleState, events: SampleEvent[]): void {
  const w = s.window!;
  s.window = null;
  const dist = (seat: SeatId) => (seat - w.actor - 1 + s.n) % s.n;
  const first = [...w.blocks].sort((a, b) => dist(a.seat) - dist(b.seat))[0];
  if (first) {
    const hand = s.hands[first.seat]!;
    hand.splice(hand.indexOf(first.card), 1);
    s.discard.push(first.card);
    s.scores[first.seat]! += 1;
    events.push({ t: 'blocked', seat: first.seat, actor: w.actor, card: first.card });
    events.push({ t: 'scored', seat: first.seat, points: 1 });
  } else {
    const points = valueOf(w.card);
    s.scores[w.actor]! += points;
    events.push({ t: 'scored', seat: w.actor, points });
  }
  if (s.plays >= MAX_PLAYS) endTurn(s, events);
}

function apply(prev: SampleState, seat: SeatId, cmd: SampleCmd): ApplyResult<SampleState, SampleEvent> {
  if (prev.done) return err('game-over');
  const s = structuredClone(prev);
  const events: SampleEvent[] = [];

  if (s.window) {
    const w = s.window;
    if (!w.waiting.includes(seat)) return err('not-pending');
    if (cmd.t === 'block') {
      const hand = s.hands[seat]!;
      if (!hand.includes(cmd.card) || valueOf(cmd.card) !== valueOf(w.card)) return err('illegal');
      w.blocks.push({ seat, card: cmd.card });
    } else if (cmd.t !== 'pass') {
      return err('illegal');
    }
    w.waiting = w.waiting.filter((x) => x !== seat);
    if (w.waiting.length === 0) resolveWindow(s, events);
    return { ok: true, state: s, events };
  }

  if (seat !== s.turn) return err('not-pending');
  if (cmd.t === 'play') {
    const hand = s.hands[seat]!;
    if (s.plays >= MAX_PLAYS || !hand.includes(cmd.card)) return err('illegal');
    hand.splice(hand.indexOf(cmd.card), 1);
    s.discard.push(cmd.card);
    s.plays += 1;
    s.windows += 1;
    s.window = { id: s.windows, actor: seat, card: cmd.card, waiting: Array.from({ length: s.n }, (_, i) => i), blocks: [] };
    events.push({ t: 'played', seat, card: cmd.card });
    return { ok: true, state: s, events };
  }
  if (cmd.t === 'end') {
    endTurn(s, events);
    return { ok: true, state: s, events };
  }
  return err('illegal');
}

function view(s: SampleState, viewer: Viewer): SampleView {
  const seat = viewer.kind === 'seat' ? viewer.seat : null;
  return {
    ruleset: s.kind,
    seat,
    n: s.n,
    turn: s.turn,
    plays: s.plays,
    deckCount: s.deck.length,
    discard: [...s.discard],
    scores: [...s.scores],
    handCounts: s.hands.map((h) => h.length),
    hand: seat === null ? [] : [...s.hands[seat]!],
    hands: viewer.kind === 'omniscient' ? s.hands.map((h) => [...h]) : null,
    window: s.window ? { id: s.window.id, actor: s.window.actor, card: s.window.card, waiting: [...s.window.waiting] } : null,
    done: s.done,
  };
}

function redact(e: SampleEvent, viewer: Viewer): SampleEvent | null {
  if (e.t !== 'drew') return e;
  if (viewer.kind === 'omniscient' || (viewer.kind === 'seat' && viewer.seat === e.seat)) return e;
  return { ...e, card: null };
}

function legal(v: SampleView, seat: SeatId): SampleCmd[] {
  if (v.done || v.seat !== seat) return [];
  if (v.window) {
    if (!v.window.waiting.includes(seat)) return [];
    const out: SampleCmd[] = [{ t: 'pass' }];
    for (const card of v.hand) if (valueOf(card) === valueOf(v.window.card)) out.push({ t: 'block', card });
    return out;
  }
  if (v.turn !== seat) return [];
  const out: SampleCmd[] = [];
  if (v.plays < MAX_PLAYS) for (const card of v.hand) out.push({ t: 'play', card });
  out.push({ t: 'end' });
  return out;
}

function onTimeout(s: SampleState, p: Pending): SampleCmd {
  void s;
  return p.window === 'response' ? { t: 'pass' } : { t: 'end' };
}

function outcome(s: SampleState): Outcome | null {
  if (!s.done) return null;
  const stats = Object.fromEntries(s.scores.map((score, seat) => [seat, { score }]));
  if (s.kind === 'teams') {
    const sum = (parity: number) => s.scores.reduce((acc, x, seat) => (seat % 2 === parity ? acc + x : acc), 0);
    const [a, b] = [sum(0), sum(1)];
    return {
      seats: s.scores.map((_, seat) => ({
        seat,
        team: seat % 2 === 0 ? 'a' : 'b',
        result: a === b ? ('draw' as const) : (seat % 2 === 0) === a > b ? ('win' as const) : ('loss' as const),
      })),
      stats,
      summaryKey: 'sample.end.score',
    };
  }
  const best = Math.max(...s.scores);
  const leaders = s.scores.filter((x) => x === best).length;
  return {
    seats: s.scores.map((score, seat) => ({
      seat,
      team: `p${seat}`,
      result: score !== best ? ('loss' as const) : leaders === 1 ? ('win' as const) : ('draw' as const),
    })),
    stats,
    summaryKey: 'sample.end.score',
  };
}

function hiddenFacts(s: SampleState): HiddenFact[] {
  const facts: HiddenFact[] = [];
  s.hands.forEach((hand, seat) => {
    for (const card of hand) facts.push({ id: `hand:${seat}:${card}`, token: card, visibleTo: [seat] });
  });
  for (const card of s.deck) facts.push({ id: `deck:${card}`, token: card, visibleTo: [] });
  return facts;
}

/** 驗證遊戲：小型手牌遊戲，用來證明「照 SDK 做就能接上平台」，也當平台測試的對手 */
export const sample: GameModule<SampleState, SampleCmd, SampleView, SampleEvent> & { legal(v: SampleView, seat: SeatId): SampleCmd[] } = {
  id: 'sample',
  rulesVersion: RULES_VERSION,
  rulesets: RULESETS,
  // 驗證遊戲宣告一個單選欄位（SDK-06），走完設定 → 快照 → 開局 → 重播的整條路徑
  // 對局結果回報每個座位的得分（SDK-07）
  statKeys: [{ key: 'score', kind: 'number', labelKey: 'sample.stat.score' }],
  // 驗證遊戲支援暫存續玩（SDK-09）：休閒局可以暫存，以後由同一批真人續玩
  resume: 'suspend',
  achievements: [
    { id: 'winning-streak', nameKey: 'sample.ach.winning-streak', descriptionKey: 'sample.ach.winning-streak.desc', categories: ['versus', 'other'], counter: { kind: 'streak', when: { result: 'win' } }, tiers: [2, 3, 5] },
    { id: 'high-score', nameKey: 'sample.ach.high-score', descriptionKey: 'sample.ach.high-score.desc', categories: ['versus', 'other'], counter: { kind: 'best', stat: 'score' }, tiers: [3, 5, 8] },
  ],
  playerFields: [{ key: 'gender', options: ['male', 'female'], labelKey: 'sample.field.gender', hintKey: 'sample.field.gender.hint' }],
  commandSchema,
  setup,
  pending,
  apply,
  view,
  redact,
  legal,
  onTimeout,
  outcome,
  hiddenFacts,
};

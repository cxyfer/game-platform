import { canonical, deepFreeze, stateHash } from '../canonical';
import { makeRng, rngFromInt, type Rng } from '../rng';
import type { GameModule, Pending, SeatId, SeatInit } from '../types';
import { seatViewer } from '../types';
import { describeStatProblem, isReportText, REPORT_TEXT_MAX, statProblems } from '../stats';
import { checkRedaction } from './redaction';
import { replay, type LoggedCommand, type MatchSpec } from './replay';

export interface FuzzFailure {
  invariant: string;
  game: number;
  step: number;
  detail: string;
  /** 開啟 capture 時附上：失敗前的 state、該步指令與事件 */
  context?: { state: unknown; seat: SeatId; cmd: unknown; events: unknown[] };
}

export interface FuzzOptions<S, C> {
  games: number;
  /** 整數種子；同一個種子會得到相同的整批對局 */
  seed?: number;
  rulesetIds: string[];
  seatCounts: number[];
  options?: unknown;
  /**
   * 選用：產生每局的座位快照（傳給 setup 的第 5 個參數，replay 也用同一份）。
   * 每局呼叫一次；`rng` 與整批對局共用，所以只有提供此選項時才會影響隨機序列。
   * 省略時不傳，行為與既有測試完全相同。
   */
  seats?: (ctx: { seatCount: number; rng: Rng }) => SeatInit[];
  /** SDK-INV-07 的步數上限 */
  maxSteps?: number;
  /** 每幾步做一次隱藏資訊檢查；0 表示不檢查 */
  redactionEvery?: number;
  /** 每步抽幾個合法指令試跑（SDK-INV-04 正向） */
  legalSamples?: number;
  /** 每步產生幾個非法指令（SDK-INV-04 反向） */
  illegalSamples?: number;
  /** 是否檢查純函式（SDK-INV-01：凍結輸入、禁止 Math.random 與 Date.now） */
  purity?: boolean;
  /** 是否每步檢查 state 可序列化（SDK-INV-03），預設開啟 */
  serializable?: boolean;
  /** 是否用 replay 驗證確定性（SDK-INV-02） */
  determinism?: boolean;
  /** 自訂選擇策略；預設在合法指令中隨機挑 */
  choose?: (ctx: { state: S; seat: SeatId; pending: Pending; legal: C[]; rng: Rng }) => C;
  /** 額外檢查，回傳字串表示失敗 */
  extraCheck?: (s: S) => string | null;
  /** 遇到第一個失敗就停止 */
  stopOnFailure?: boolean;
  /** 失敗時附上除錯上下文 */
  capture?: boolean;
}

export interface FuzzReport {
  games: number;
  steps: number;
  failures: FuzzFailure[];
  /** 以 outcome.summaryKey 統計 */
  summaries: Record<string, number>;
  /** 每局步數 */
  stepCounts: number[];
}

function isJsonSafe(x: unknown, path = '$'): string | null {
  if (x === null) return null;
  switch (typeof x) {
    case 'string':
    case 'boolean':
      return null;
    case 'number':
      return Number.isFinite(x) ? null : `${path} is non-finite`;
    case 'object': {
      if (Array.isArray(x)) {
        for (let i = 0; i < x.length; i++) {
          if (x[i] === undefined) return `${path}[${i}] is undefined`;
          const e = isJsonSafe(x[i], `${path}[${i}]`);
          if (e) return e;
        }
        return null;
      }
      const proto = Object.getPrototypeOf(x);
      if (proto !== Object.prototype && proto !== null) return `${path} is not a plain object`;
      for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
        if (v === undefined) continue;
        const e = isJsonSafe(v, `${path}.${k}`);
        if (e) return e;
      }
      return null;
    }
    default:
      return `${path} has type ${typeof x}`;
  }
}

/** 在呼叫期間禁止讀取時間與 Math.random，用來抓出非純函式 */
function guarded<T>(enabled: boolean, fn: () => T): T {
  if (!enabled) return fn();
  const rand = Math.random;
  const now = Date.now;
  Math.random = () => {
    throw new Error('impure: Math.random');
  };
  Date.now = () => {
    throw new Error('impure: Date.now');
  };
  try {
    return fn();
  } finally {
    Math.random = rand;
    Date.now = now;
  }
}

export function seedBytes(n: number): Uint8Array {
  const r = rngFromInt(n);
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) b[i] = r.u32() & 0xff;
  return b;
}

/** 大量隨機對局，自動檢查 SDK-INV-01～08，以及結果的統計鍵宣告（SDK-07a） */
export function fuzz<S, C, V, E>(m: GameModule<S, C, V, E>, opts: FuzzOptions<S, C>): FuzzReport {
  const rng = rngFromInt(opts.seed ?? 1);
  const maxSteps = opts.maxSteps ?? 5000;
  const purity = opts.purity ?? true;
  const report: FuzzReport = { games: 0, steps: 0, failures: [], summaries: {}, stepCounts: [] };

  for (let g = 0; g < opts.games; g++) {
    if (opts.stopOnFailure && report.failures.length) break;
    const rulesetId = rng.pick(opts.rulesetIds);
    const ruleset = m.rulesets.find((r) => r.id === rulesetId);
    if (!ruleset) throw new Error(`unknown ruleset ${rulesetId}`);
    const counts = opts.seatCounts.filter((n) => n >= ruleset.seats.min && n <= ruleset.seats.max);
    const seatCount = rng.pick(counts.length ? counts : [ruleset.seats.min]);
    const spec: MatchSpec<S> = { rulesetId, options: opts.options ?? {}, seatCount, seed: seedBytes(rng.u32()) };
    if (opts.seats) spec.seats = opts.seats({ seatCount, rng });
    const fail = (invariant: string, step: number, detail: string) =>
      report.failures.push({ invariant, game: g, step, detail: `[${rulesetId} ${seatCount}p] ${detail}` });

    let s: S;
    try {
      s = m.setup(spec.rulesetId, spec.options, spec.seatCount, spec.seed, spec.seats);
    } catch (e) {
      fail('setup', 0, String(e));
      continue;
    }
    const log: LoggedCommand<C>[] = [];
    let step = 0;
    let finished = false;

    gameLoop: while (step < maxSteps) {
      const jsonErr = (opts.serializable ?? true) ? isJsonSafe(s) : null;
      if (jsonErr) {
        fail('SDK-INV-03', step, jsonErr);
        break;
      }
      if (purity) deepFreeze(s);

      let outcome;
      let pending: Pending[];
      try {
        outcome = guarded(purity, () => m.outcome(s));
        pending = guarded(purity, () => m.pending(s));
      } catch (e) {
        fail('SDK-INV-01', step, String(e));
        break;
      }
      if (outcome) {
        if (pending.length) fail('SDK-INV-08', step, `outcome set but ${pending.length} pending`);
        report.summaries[outcome.summaryKey] = (report.summaries[outcome.summaryKey] ?? 0) + 1;
        // 統計鍵與報告欄位長度檢查（SDK-07a、SDK-07d）：獨立的名稱，不併入 SDK-INV 表
        for (const o of outcome.seats) {
          if (!isReportText(o.team)) fail('SDK-STAT', step, `seat ${o.seat} team must be 1 to ${REPORT_TEXT_MAX} characters (seed ${opts.seed ?? 1}, game ${g})`);
        }
        for (const [seat, stats] of Object.entries(outcome.stats ?? {})) {
          const problems = statProblems(m.statKeys, stats);
          if (problems.length) fail('SDK-STAT', step, `seat ${seat} stats: ${problems.map(describeStatProblem).join(', ')} (seed ${opts.seed ?? 1}, game ${g})`);
        }
        finished = true;
        break;
      }
      if (!pending.length) {
        fail('SDK-INV-07', step, 'no outcome and no pending');
        break;
      }
      const mandatory = pending.filter((x) => !x.optional);
      if (!mandatory.length) {
        fail('SDK-INV-07', step, 'only optional pending in non-terminal state');
        break;
      }
      if (!m.legal && !m.sampleCommand) {
        fail('SDK-INV-07', step, 'module needs legal or sampleCommand');
        break;
      }

      const probe = (target: Pending): { ok: true; legal: C[]; sampled: C[] } | { ok: false } => {
        if (m.legal) {
          let list: C[];
          try {
            list = guarded(purity, () => m.legal!(m.view(s, seatViewer(target.seat)), target.seat));
          } catch (e) {
            fail('SDK-INV-01', step, `legal/view threw: ${String(e)}`);
            return { ok: false };
          }
          if (!list.length) {
            if (!target.optional) {
              fail('SDK-INV-07', step, `pending seat ${target.seat} (${target.kind}) has no legal commands`);
              return { ok: false };
            }
            return { ok: true, legal: [], sampled: [] };
          }
          return { ok: true, legal: list, sampled: [] };
        }
        const n = Math.max(1, opts.legalSamples ?? 2);
        const picks: C[] = [];
        for (let i = 0; i < n; i++) {
          let c: C | null;
          try {
            c = guarded(purity, () => m.sampleCommand!(m.view(s, seatViewer(target.seat)), target.seat, rng));
          } catch (e) {
            fail('SDK-INV-01', step, `sampleCommand/view threw: ${String(e)}`);
            return { ok: false };
          }
          if (c === null) {
            if (i === 0 && !target.optional) {
              fail('SDK-INV-07', step, `pending seat ${target.seat} (${target.kind}) sampled null`);
              return { ok: false };
            }
            break;
          }
          picks.push(c);
        }
        return { ok: true, legal: [], sampled: picks };
      };

      let p = rng.pick(pending);
      const firstProbe = probe(p);
      if (!firstProbe.ok) break;
      let legal = firstProbe.legal;
      let sampled = firstProbe.sampled;
      if (p.optional && (m.legal ? legal.length === 0 : sampled.length === 0)) {
        p = rng.pick(mandatory);
        const fallbackProbe = probe(p);
        if (!fallbackProbe.ok) break;
        legal = fallbackProbe.legal;
        sampled = fallbackProbe.sampled;
      }
      if (m.legal ? !legal.length : !sampled.length) break;

      // SDK-INV-05：僅檢查必答待決行動的逾時指令（選答型跳過）
      const timeoutTarget = p.optional ? rng.pick(mandatory) : p;
      try {
        const t = guarded(purity, () => m.onTimeout(s, timeoutTarget));
        if (m.legal) {
          const tl =
            timeoutTarget === p
              ? legal
              : guarded(purity, () => m.legal!(m.view(s, seatViewer(timeoutTarget.seat)), timeoutTarget.seat));
          const legalKeys = new Set(tl.map((c) => canonical(c)));
          if (!legalKeys.has(canonical(t))) fail('SDK-INV-05', step, `onTimeout ${canonical(t)} not legal for ${timeoutTarget.kind}`);
        } else {
          if (!m.commandSchema.safeParse(t).success) {
            fail('SDK-INV-05', step, `onTimeout ${canonical(t)} failed commandSchema for ${timeoutTarget.kind}`);
          } else {
            const r = guarded(purity, () => m.apply(s, timeoutTarget.seat, t));
            if (!r.ok) fail('SDK-INV-05', step, `onTimeout ${canonical(t)} rejected (${r.code}) for ${timeoutTarget.kind}`);
          }
        }
      } catch (e) {
        fail('SDK-INV-05', step, `onTimeout threw: ${String(e)}`);
      }

      // SDK-INV-04 正向：抽樣幾個合法指令試跑
      if (m.legal) {
        const samples = Math.min(opts.legalSamples ?? 2, legal.length);
        for (let i = 0; i < samples; i++) {
          const c = rng.pick(legal);
          try {
            const r = guarded(purity, () => m.apply(s, p.seat, c));
            if (!r.ok) fail('SDK-INV-04', step, `legal ${canonical(c)} rejected: ${r.code}`);
          } catch (e) {
            fail('SDK-INV-04', step, `legal ${canonical(c)} threw: ${String(e)}`);
          }
        }
      } else {
        for (const c of sampled) {
          if (!m.commandSchema.safeParse(c).success) {
            fail('SDK-INV-04', step, `sampled ${canonical(c)} failed commandSchema`);
            continue;
          }
          try {
            const r = guarded(purity, () => m.apply(s, p.seat, c));
            if (!r.ok) fail('SDK-INV-04', step, `sampled ${canonical(c)} rejected: ${r.code}`);
          } catch (e) {
            fail('SDK-INV-04', step, `sampled ${canonical(c)} threw: ${String(e)}`);
          }
        }
      }

      // SDK-INV-04 反向：其他座位的合法指令、歷史指令，只要不在該座位的合法集合內就必須失敗
      const illegalN = opts.illegalSamples ?? 2;
      for (let i = 0; i < illegalN; i++) {
        const seat = rng.int(seatCount);
        const candidates: C[] = [...(m.legal ? legal : sampled), ...log.slice(-30).map((l) => l.cmd)];
        const c = rng.pick(candidates);
        const pendingSeat = pending.some((x) => x.seat === seat);
        if (m.legal) {
          let seatLegal: Set<string>;
          try {
            seatLegal = new Set(m.legal(m.view(s, seatViewer(seat)), seat).map((x) => canonical(x)));
          } catch {
            seatLegal = new Set();
          }
          if (pendingSeat && seatLegal.has(canonical(c))) continue;
        } else if (pendingSeat) {
          continue;
        }
        try {
          const r = guarded(purity, () => m.apply(s, seat, c));
          if (r.ok) fail('SDK-INV-04', step, `illegal ${canonical(c)} accepted for seat ${seat}`);
        } catch (e) {
          fail('SDK-INV-04', step, `illegal ${canonical(c)} threw: ${String(e)}`);
        }
      }

      const pool = m.legal ? legal : sampled;
      const cmd = opts.choose ? opts.choose({ state: s, seat: p.seat, pending: p, legal: pool, rng }) : rng.pick(pool);
      let r;
      try {
        r = guarded(purity, () => m.apply(s, p.seat, cmd));
      } catch (e) {
        fail('SDK-INV-04', step, `chosen ${canonical(cmd)} threw: ${String(e)}`);
        break;
      }
      if (!r.ok) {
        fail('SDK-INV-04', step, `chosen ${canonical(cmd)} rejected: ${r.code}`);
        break;
      }
      log.push({ seat: p.seat, cmd });
      const prev = s;
      s = r.state;
      step++;

      if (opts.redactionEvery && step % opts.redactionEvery === 0) {
        const leaks = checkRedaction(m, s, { seatCount, events: r.events });
        if (leaks.length) {
          fail('SDK-INV-06', step, leaks.slice(0, 5).map((l) => `${l.viewer} ${l.where} ${l.factId}`).join('; '));
          if (opts.capture) report.failures[report.failures.length - 1]!.context = { state: prev, seat: p.seat, cmd, events: r.events };
          if (opts.stopOnFailure) break gameLoop;
        }
      }
      if (opts.extraCheck) {
        const e = opts.extraCheck(s);
        if (e) {
          fail('extra', step, e);
          break;
        }
      }
    }

    if (!finished && step >= maxSteps) fail('SDK-INV-07', step, `exceeded ${maxSteps} steps`);
    if (finished && (opts.determinism ?? true)) {
      try {
        const again = replay(m, spec, log);
        if (stateHash(again) !== stateHash(s)) fail('SDK-INV-02', step, 'replay hash mismatch');
      } catch (e) {
        fail('SDK-INV-02', step, String(e));
      }
    }
    report.games++;
    report.steps += step;
    report.stepCounts.push(step);
  }
  return report;
}

export { makeRng };

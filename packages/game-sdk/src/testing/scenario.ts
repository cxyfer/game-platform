import { canonical } from '../canonical';
import type { GameModule, SeatId } from '../types';
import { setupMatch, type MatchSpec } from './replay';

export interface ScenarioStep<C> {
  seat: SeatId;
  cmd: C;
  /** 預設 'ok'；給 { code } 表示預期被拒絕且錯誤碼相符 */
  expect?: 'ok' | { code: string };
  note?: string;
}

export interface ScenarioResult<S, E> {
  state: S;
  /** 每一步的事件 */
  events: E[][];
  /** 全部事件攤平 */
  all: E[];
}

/** 規則 fixture：依序套用指令，結果與預期不符就拋錯，錯誤訊息帶步驟編號與備註 */
export function runScenario<S, C, V, E>(
  m: GameModule<S, C, V, E>,
  spec: MatchSpec<S> & { steps: ScenarioStep<C>[]; from?: S },
): ScenarioResult<S, E> {
  let s = spec.from ?? setupMatch(m, spec);
  const events: E[][] = [];
  spec.steps.forEach((step, i) => {
    const r = m.apply(s, step.seat, step.cmd);
    const expect = step.expect ?? 'ok';
    const label = `step #${i}${step.note ? ` (${step.note})` : ''} seat ${step.seat} ${canonical(step.cmd)}`;
    if (expect === 'ok') {
      if (!r.ok) {
        const legal = m.legal ? m.legal(m.view(s, { kind: 'seat', seat: step.seat }), step.seat) : [];
        const hint = m.legal ? `\nlegal: ${legal.map((c) => canonical(c)).join('\n       ')}` : '';
        throw new Error(`${label}: expected ok, got ${r.code}${hint}`);
      }
      s = r.state;
      events.push(r.events);
    } else {
      if (r.ok) throw new Error(`${label}: expected ${expect.code}, got ok`);
      if (r.code !== expect.code) throw new Error(`${label}: expected ${expect.code}, got ${r.code}`);
      events.push([]);
    }
  });
  return { state: s, events, all: events.flat() };
}

import type { GameModule, SeatId, SeatInit } from '../types';

export interface LoggedCommand<C> {
  seat: SeatId;
  cmd: C;
}

export interface MatchSpec<S> {
  rulesetId: string;
  options?: unknown;
  seatCount: number;
  seed: Uint8Array;
  /** 選用：開局時的座位快照（長度須等於 seatCount）；省略時不傳給 setup */
  seats?: SeatInit[];
  /** 選用：開局後調整 state（例如指定牌序），只用於 fixture */
  prepare?: (s: S) => S;
}

export function setupMatch<S, C, V, E>(m: GameModule<S, C, V, E>, spec: MatchSpec<S>): S {
  const s0 = m.setup(spec.rulesetId, spec.options ?? {}, spec.seatCount, spec.seed, spec.seats);
  return spec.prepare ? spec.prepare(s0) : s0;
}

/** 用 seed 與指令日誌重建 state；`upTo` 為要套用的指令數（預設全部） */
export function replay<S, C, V, E>(
  m: GameModule<S, C, V, E>,
  spec: MatchSpec<S>,
  commands: LoggedCommand<C>[],
  upTo = commands.length,
): S {
  let s = setupMatch(m, spec);
  for (let i = 0; i < upTo; i++) {
    const c = commands[i]!;
    const r = m.apply(s, c.seat, c.cmd);
    if (!r.ok) throw new Error(`replay: command #${i} rejected (${r.code})`);
    s = r.state;
  }
  return s;
}

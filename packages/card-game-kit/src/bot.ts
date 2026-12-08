import type {
  BotDecision,
  BotInput,
  BotLevel,
  BotPolicy,
  BotProvider,
  Rng,
} from '@platform/game-sdk';

/**
 * 依評分函式於合法指令中選出最高分者；同分時僅使用傳入之確定性 `rng` 打破平手。
 * 候選清單為空時回傳 `null`。
 */
export function scoreAndPick<C>(
  legal: readonly C[],
  scoreFn: (cmd: C) => number,
  rng: Rng,
): C | null {
  if (legal.length === 0) return null;
  let bestScore = -Infinity;
  let best: C[] = [];

  for (const cmd of legal) {
    const raw = scoreFn(cmd);
    const score = Number.isNaN(raw) ? -Infinity : raw;
    if (score > bestScore) {
      bestScore = score;
      best = [cmd];
    } else if (score === bestScore) {
      best.push(cmd);
    }
  }

  if (best.length === 0) return legal[0]!;
  return best.length === 1 ? best[0]! : rng.pick(best);
}

/**
 * 安全退避輔助：
 * - 合法候選為空時，回傳逾時預設指令；
 * - 若已選出非 null 指令則採用該指令，否則安全退回 `legal[0]`。
 */
export function fallbackLegal<C>(
  legal: readonly C[],
  timeoutDefault: C | (() => C),
  chosen?: C | null,
): C {
  if (legal.length === 0) {
    return typeof timeoutDefault === 'function'
      ? (timeoutDefault as () => C)()
      : timeoutDefault;
  }
  if (chosen !== undefined && chosen !== null) {
    return chosen;
  }
  return legal[0]!;
}

/** 結合 `scoreAndPick` 與 `fallbackLegal` 的一站式評分擇優與退避輔助 */
export function pickOrFallback<C>(
  legal: readonly C[],
  scoreFn: (cmd: C) => number,
  rng: Rng,
  timeoutDefault: C | (() => C),
): C {
  return fallbackLegal(legal, timeoutDefault, scoreAndPick(legal, scoreFn, rng));
}

export type BotDecideFn<V, C, E = unknown, D extends BotDecision<C> = BotDecision<C>> = (
  input: BotInput<V, C, E>,
) => D;

export type BotPolicySpec<V, C, E = unknown> =
  | BotPolicy<V, C, E, BotDecision<C>>
  | BotDecideFn<V, C, E>;

/** 快速建構 `@platform/game-sdk` `BotProvider`（每個等級可傳完整 `BotPolicy` 或純 `decide` 函式） */
export function createBotProvider<V, C, E = unknown>(
  gameId: string,
  specs: Partial<Record<BotLevel, BotPolicySpec<V, C, E>>>,
): BotProvider<V, C, E> {
  const policies: Partial<Record<BotLevel, BotPolicy<V, C, E, BotDecision<C>>>> = {};
  for (const level of ['easy', 'normal', 'hard'] as const) {
    const spec = specs[level];
    if (!spec) continue;
    policies[level] = typeof spec === 'function' ? { level, decide: spec } : spec;
  }
  return { gameId, policies };
}

/** 以純 fold 摺疊 `BotInput.events` 歷史事件（供高級電腦記牌／狀態推論使用） */
export function foldBotEvents<TAcc, E>(
  events: readonly E[] | undefined,
  initial: TAcc,
  reducer: (acc: TAcc, event: E, index: number) => TAcc,
): TAcc {
  if (!events || events.length === 0) return initial;
  let acc = initial;
  for (let i = 0; i < events.length; i++) {
    acc = reducer(acc, events[i]!, i);
  }
  return acc;
}

/** 自歷史事件中蒐集已見過的所有實體牌識別符集合 */
export function collectSeenIds<E>(
  events: readonly E[] | undefined,
  extract: (event: E) => readonly string[] | string | null | undefined,
): Set<string> {
  return foldBotEvents(events, new Set<string>(), (acc, ev) => {
    const found = extract(ev);
    if (!found) return acc;
    if (typeof found === 'string') {
      acc.add(found);
    } else {
      for (const id of found) acc.add(id);
    }
    return acc;
  });
}

/** 自歷史事件中累計各面值已公開出現的張數（適合麻將計張、撲克記牌） */
export function countSeenFaces<E>(
  events: readonly E[] | undefined,
  extract: (event: E) => readonly string[] | string | null | undefined,
): Record<string, number> {
  return foldBotEvents<Record<string, number>, E>(events, {}, (acc, ev) => {
    const found = extract(ev);
    if (!found) return acc;
    if (typeof found === 'string') {
      acc[found] = (acc[found] ?? 0) + 1;
    } else {
      for (const face of found) {
        acc[face] = (acc[face] ?? 0) + 1;
      }
    }
    return acc;
  });
}

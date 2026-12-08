import {
  canonical,
  rngFromInt,
  seatViewer,
  type BotDecision,
  type BotLevel,
  type BotProvider,
  type GameModule,
  type SeatInit,
} from '@platform/game-sdk';
import {
  checkRedaction,
  fuzz,
  seedBytes,
  type FuzzOptions,
  type FuzzReport,
  type Leak,
} from '@platform/game-sdk/testing';

export interface VerifyCardGameOptions<S, C, V, E> {
  /** 待驗證的規則組 ID 清單；省略時驗證模組宣告的全部規則組 */
  rulesetIds?: string[];
  /** 待驗證的座位數清單；省略時涵蓋規則組允許的 `[min, max]` 邊界 */
  seatCounts?: number[];
  /** 傳入 `setup` 的規則組選項（預設 `{}`） */
  options?: unknown;
  /** 選用座位快照產生器 */
  seats?: FuzzOptions<S, C>['seats'];
  /** 隨機對局 fuzz 局數（預設 20） */
  fuzzGames?: number;
  /** fuzz 隨機種子（預設 1） */
  seed?: number;
  /** 單局步數上限（SDK-INV-07，預設 5000） */
  maxSteps?: number;
  /** 每幾步檢查一次隱藏資訊（預設 1，逐回合檢查） */
  redactionEvery?: number;
  /** 開局狀態（step 0）隱藏資訊檢查的種子數（預設 3） */
  initialRedactionSeeds?: number;
  /** 額外狀態不變式檢查 */
  extraCheck?: (state: S) => string | null;
  /** 選用：待驗證的三級電腦 Provider */
  bots?: BotProvider<V, C, E>;
  /** 須驗證的電腦等級清單（預設 `['easy', 'normal', 'hard']`） */
  botLevels?: readonly BotLevel[];
  /** 每個 `(level, rulesetId, seatCount)` 組合執行的全電腦對局局數（預設 2） */
  botGamesPerLevel?: number;
  /** 全電腦對局時每幾步做一次隱藏資訊檢查（預設 0 僅檢開局與終局，>0 則定期檢驗） */
  botRedactionEvery?: number;
  /** 若為 true，有任一失敗立即拋出錯誤 */
  throwOnFailure?: boolean;
}

export interface InitialRedactionLeak {
  rulesetId: string;
  seatCount: number;
  seed: number;
  leaks: Leak[];
}

export interface BotRunResult {
  level: BotLevel;
  rulesetId: string;
  seatCount: number;
  seed: number;
  steps: number;
  ok: boolean;
  error?: string;
}

export interface CardGameVerificationReport {
  ok: boolean;
  failures: string[];
  fuzz: FuzzReport;
  initialRedactionLeaks: InitialRedactionLeak[];
  botRuns: BotRunResult[];
}

function unwrapBotDecision<C>(decision: BotDecision<C>): C | null {
  if (
    decision !== null &&
    typeof decision === 'object' &&
    'cmd' in decision &&
    Object.keys(decision).every((k) => k === 'cmd' || k === 'recheckAfterMs')
  ) {
    return (decision as { cmd: C | null }).cmd;
  }
  return decision as C;
}

function validSeatCountsForRuleset(
  min: number,
  max: number,
  requested?: readonly number[],
): number[] {
  if (requested && requested.length > 0) {
    const filtered = requested.filter((n) => n >= min && n <= max);
    if (filtered.length > 0) return filtered;
  }
  return min === max ? [min] : [min, max];
}

/**
 * 牌桌遊戲模組一站式驗證工具：
 * 1. 開局（step 0）`checkRedaction` 隱藏資訊邊界檢查；
 * 2. `@platform/game-sdk/testing` `fuzz` 全套不變式（`SDK-INV-01`～`08`）；
 * 3. 若提供 `bots`，驗證三級電腦（`easy`/`normal`/`hard`）完整性、合法指令選擇、事件記牌權限與全電腦完賽。
 */
export function verifyCardGameModule<S, C, V, E>(
  module: GameModule<S, C, V, E>,
  opts: VerifyCardGameOptions<S, C, V, E> = {},
): CardGameVerificationReport {
  const rulesetIds =
    opts.rulesetIds && opts.rulesetIds.length > 0
      ? opts.rulesetIds
      : module.rulesets.map((r) => r.id);
  if (rulesetIds.length === 0) {
    throw new Error(`verifyCardGameModule: module ${module.id} has no rulesets to verify`);
  }

  const allSeatCounts = Array.from(
    new Set(
      rulesetIds.flatMap((id) => {
        const rs = module.rulesets.find((r) => r.id === id);
        if (!rs) throw new Error(`verifyCardGameModule: unknown ruleset ${id}`);
        return validSeatCountsForRuleset(rs.seats.min, rs.seats.max, opts.seatCounts);
      }),
    ),
  );

  const failures: string[] = [];
  const initialRedactionLeaks: InitialRedactionLeak[] = [];
  const initialSeeds = opts.initialRedactionSeeds ?? 3;
  const maxSteps = opts.maxSteps ?? 5000;
  const baseSeed = opts.seed ?? 1;

  // 1. 開局（step 0）隱藏資訊檢查（fuzz 僅於每步 apply 之後檢查，因此開局須獨立驗證）
  for (const rulesetId of rulesetIds) {
    const rs = module.rulesets.find((r) => r.id === rulesetId)!;
    const counts = validSeatCountsForRuleset(rs.seats.min, rs.seats.max, opts.seatCounts);
    for (const seatCount of counts) {
      for (let i = 0; i < initialSeeds; i++) {
        const seed = baseSeed + i;
        const initRng = rngFromInt(seed * 97 + seatCount);
        const seats: SeatInit[] | undefined = opts.seats?.({ seatCount, rng: initRng });
        const s = module.setup(rulesetId, opts.options ?? {}, seatCount, seedBytes(seed), seats);
        const leaks = checkRedaction(module, s, { seatCount });
        if (leaks.length > 0) {
          initialRedactionLeaks.push({ rulesetId, seatCount, seed, leaks });
          failures.push(
            `initial redaction leak [${rulesetId} ${seatCount}p seed=${seed}]: ${leaks
              .slice(0, 3)
              .map((l) => `${l.viewer} ${l.where} ${l.factId}`)
              .join('; ')}`,
          );
        }
      }
    }
  }

  // 2. SDK fuzz（SDK-INV-01～08）
  const fuzzReport = fuzz(module, {
    games: opts.fuzzGames ?? 20,
    seed: baseSeed,
    rulesetIds,
    seatCounts: allSeatCounts,
    options: opts.options,
    seats: opts.seats,
    maxSteps,
    redactionEvery: opts.redactionEvery ?? 1,
    extraCheck: opts.extraCheck,
    capture: true,
  });
  for (const f of fuzzReport.failures) {
    failures.push(`fuzz ${f.invariant} (game ${f.game} step ${f.step}): ${f.detail}`);
  }

  // 3. 三級電腦完賽驗證
  const botRuns: BotRunResult[] = [];
  if (opts.bots) {
    const bots = opts.bots;
    if (bots.gameId !== module.id) {
      failures.push(`bots.gameId (${bots.gameId}) does not match module.id (${module.id})`);
    }
    const levels = opts.botLevels ?? (['easy', 'normal', 'hard'] as const);
    const botGames = opts.botGamesPerLevel ?? 2;
    const botRedactionEvery = opts.botRedactionEvery ?? 0;

    for (const level of levels) {
      const policy = bots.policies[level];
      if (!policy) {
        failures.push(`missing bot policy for level "${level}"`);
        continue;
      }
      if (policy.level !== level) {
        failures.push(`bot policy level mismatch: expected "${level}", got "${policy.level}"`);
      }

      for (const rulesetId of rulesetIds) {
        const rs = module.rulesets.find((r) => r.id === rulesetId)!;
        const counts = validSeatCountsForRuleset(rs.seats.min, rs.seats.max, opts.seatCounts);
        for (const seatCount of counts) {
          for (let g = 0; g < botGames; g++) {
            const seed = baseSeed + g * 13 + 1;
            const run = runBotMatch(
              module,
              policy,
              level,
              rulesetId,
              seatCount,
              seed,
              opts.options ?? {},
              opts.seats,
              maxSteps,
              botRedactionEvery,
            );
            botRuns.push(run);
            if (!run.ok) {
              failures.push(
                `bot ${level} [${rulesetId} ${seatCount}p seed=${seed}]: ${run.error ?? 'failed'}`,
              );
            }
          }
        }
      }
    }
  }

  const report: CardGameVerificationReport = {
    ok: failures.length === 0,
    failures,
    fuzz: fuzzReport,
    initialRedactionLeaks,
    botRuns,
  };

  if (opts.throwOnFailure && !report.ok) {
    throw new Error(`verifyCardGameModule(${module.id}) failed:\n${failures.join('\n')}`);
  }

  return report;
}

function runBotMatch<S, C, V, E>(
  module: GameModule<S, C, V, E>,
  policy: NonNullable<BotProvider<V, C, E>['policies'][BotLevel]>,
  level: BotLevel,
  rulesetId: string,
  seatCount: number,
  seed: number,
  options: unknown,
  seatsGen: FuzzOptions<S, C>['seats'] | undefined,
  maxSteps: number,
  redactionEvery: number,
): BotRunResult {
  const rng = rngFromInt(seed * 31 + level.length);
  const seats = seatsGen?.({ seatCount, rng });
  let state = module.setup(rulesetId, options, seatCount, seedBytes(seed), seats);
  const eventsBySeat: E[][] = Array.from({ length: seatCount }, () => []);
  let steps = 0;

  while (!module.outcome(state)) {
    if (steps >= maxSteps) {
      return { level, rulesetId, seatCount, seed, steps, ok: false, error: `exceeded maxSteps (${maxSteps})` };
    }
    const pendingList = module.pending(state);
    const mandatory = pendingList.filter((p) => !p.optional);
    if (mandatory.length === 0) {
      return { level, rulesetId, seatCount, seed, steps, ok: false, error: 'no mandatory pending in non-terminal state' };
    }

    const target = mandatory[0]!;
    const view = module.view(state, seatViewer(target.seat));
    const legal = module.legal ? module.legal(view, target.seat) : [];
    const budgetMs = level === 'easy' ? 50 : level === 'normal' ? 200 : 1500;
    const rawDecision = policy.decide({
      view,
      seat: target.seat,
      legal,
      budgetMs,
      rng,
      events: eventsBySeat[target.seat]!,
      recheckAttempt: 0,
    });
    const cmd = unwrapBotDecision(rawDecision);
    if (cmd === null) {
      return { level, rulesetId, seatCount, seed, steps, ok: false, error: `bot returned null cmd for mandatory seat ${target.seat}` };
    }
    if (module.legal) {
      const legalKeys = new Set(legal.map((c) => canonical(c)));
      if (!legalKeys.has(canonical(cmd))) {
        return {
          level,
          rulesetId,
          seatCount,
          seed,
          steps,
          ok: false,
          error: `bot returned illegal cmd ${canonical(cmd)} for seat ${target.seat}`,
        };
      }
    }

    const applied = module.apply(state, target.seat, cmd);
    if (!applied.ok) {
      return {
        level,
        rulesetId,
        seatCount,
        seed,
        steps,
        ok: false,
        error: `apply rejected ${canonical(cmd)}: ${applied.code}`,
      };
    }

    state = applied.state;
    steps += 1;

    for (let s = 0; s < seatCount; s++) {
      const viewer = seatViewer(s);
      for (const ev of applied.events) {
        const redacted = module.redact(ev, viewer);
        if (redacted !== null) eventsBySeat[s]!.push(redacted);
      }
    }

    if (redactionEvery > 0 && steps % redactionEvery === 0) {
      const leaks = checkRedaction(module, state, { seatCount, events: applied.events });
      if (leaks.length > 0) {
        return {
          level,
          rulesetId,
          seatCount,
          seed,
          steps,
          ok: false,
          error: `redaction leak at step ${steps}: ${leaks[0]!.viewer} ${leaks[0]!.factId}`,
        };
      }
    }
  }

  return { level, rulesetId, seatCount, seed, steps, ok: true };
}

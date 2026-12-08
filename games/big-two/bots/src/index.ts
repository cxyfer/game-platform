import {
  cardRankOf,
  collectSeenIds,
  createBotProvider,
  fallbackLegal,
  parseCardId,
  rankValue,
  scoreAndPick,
  suitValue,
  type CardId,
} from '@platform/card-game-kit';
import type { BotInput, BotLevel, BotPolicy, BotProvider } from '@platform/game-sdk';
import {
  SEAT_COUNT,
  classifyCombo,
  isMonsterCombo,
  type BigTwoCmd,
  type BigTwoCombo,
  type BigTwoEvent,
  type BigTwoView,
} from '@big-two/rules';

type Input = BotInput<BigTwoView, BigTwoCmd, BigTwoEvent>;
type PlayCmd = Extract<BigTwoCmd, { t: 'play' }>;
interface PlayEntry {
  cmd: PlayCmd;
  combo: BigTwoCombo;
}

const FIVE_CARD_ORDER: Readonly<Record<string, number>> = {
  straight: 0,
  flush: 1,
  fullHouse: 2,
  fourOfAKind: 3,
  straightFlush: 4,
};

function countTwos(cards: readonly CardId[]): number {
  let count = 0;
  for (const c of cards) {
    if (cardRankOf(c) === '2') count++;
  }
  return count;
}

/** 計算牌型在大老二體系中的相對強度（數值越小代表越便宜／越低階） */
function comboStrengthRank(combo: BigTwoCombo): number {
  if (combo.kind === 'single' || combo.kind === 'pair') {
    return combo.primaryValue * 10 + combo.secondaryValue;
  }
  const tier = FIVE_CARD_ORDER[combo.kind] ?? 0;
  return 1_000_000 * tier + combo.primaryValue * 4 + combo.secondaryValue;
}

function minOpponentCards(view: BigTwoView, seat: number): number {
  let min = 99;
  for (let s = 0; s < SEAT_COUNT; s++) {
    if (s === seat) continue;
    min = Math.min(min, view.handCounts[s] ?? 13);
  }
  return min;
}

function fallbackForView(view: BigTwoView): BigTwoCmd {
  if (view.currentCombo !== null) return { t: 'pass' };
  const first = view.hand?.[0];
  return first ? { t: 'play', cards: [first] } : { t: 'pass' };
}

function extractPlays(legal: readonly BigTwoCmd[], suitOrder: BigTwoView['options']['suitOrder']): PlayEntry[] {
  const plays: PlayEntry[] = [];
  for (const cmd of legal) {
    if (cmd.t !== 'play') continue;
    const combo = classifyCombo(cmd.cards, suitOrder);
    if (combo) plays.push({ cmd, combo });
  }
  return plays;
}

/** easy：以平台確定性 RNG 隨機挑選合法指令 */
const easy: BotPolicy<BigTwoView, BigTwoCmd, BigTwoEvent> = {
  level: 'easy',
  decide: ({ view, legal, rng }) => {
    if (legal.length === 0) return fallbackForView(view);
    return rng.pick(legal);
  },
};

/**
 * normal：
 * - 能直接出完手牌必出；
 * - 自由領出優先出多張牌型（五張 > 對子 > 單張）並保留 2 與怪物牌型（手牌 >= 10 或他家快出清時放寬）；
 * - 跟牌時選擇最小可壓制的非怪物牌型，保留怪物牌型至必要時刻。
 */
const normal: BotPolicy<BigTwoView, BigTwoCmd, BigTwoEvent> = {
  level: 'normal',
  decide: ({ view, seat, legal, rng }: Input) => {
    if (legal.length === 0) return fallbackForView(view);

    const hand = view.hand ?? [];
    const handLen = hand.length;
    const minOpp = minOpponentCards(view, seat);
    const urgent = handLen >= 10 || minOpp <= 3;

    // 1. 直接出完手牌立即獲勝
    const winning = legal.find((c) => c.t === 'play' && c.cards.length === handLen);
    if (winning) return winning;

    const plays = extractPlays(legal, view.options.suitOrder);
    const passCmd = legal.find((c) => c.t === 'pass');

    if (view.currentCombo === null) {
      // 自由領出：優先五張非怪物 > 對子 > 單張，並保留 2 與怪物牌型
      const picked = scoreAndPick(
        plays,
        ({ combo }) => {
          const twos = countTwos(combo.cards);
          const monster = isMonsterCombo(combo);
          let score = 0;

          if (combo.cards.length === 5 && !monster) score += 500;
          else if (combo.kind === 'pair') score += 300;
          else if (combo.kind === 'single') score += 100;
          else if (monster) score += 50;

          // 保留 2 與怪物牌型（急需降張數時減少懲罰）
          score -= twos * (urgent ? 60 : 260);
          if (monster) score -= urgent ? 80 : 320;

          // 同級牌型出最小的，降低浪費高張
          score -= comboStrengthRank(combo) / 100_000;
          if (combo.kind === 'single' || combo.kind === 'pair') {
            score -= combo.primaryValue * 10 + combo.secondaryValue;
          }
          return score;
        },
        rng,
      );
      return fallbackLegal(legal, fallbackForView(view), picked?.cmd);
    }

    // 跟牌模式：優先最小可壓制非怪物牌型
    const nonMonsterPlays = plays.filter((p) => !isMonsterCombo(p.combo));
    if (nonMonsterPlays.length > 0) {
      const picked = scoreAndPick(
        nonMonsterPlays,
        ({ combo }) => {
          const twos = countTwos(combo.cards);
          let score = 1000 - comboStrengthRank(combo) / 1000;
          if (combo.kind === 'single' || combo.kind === 'pair') {
            score = 1000 - (combo.primaryValue * 10 + combo.secondaryValue);
          }
          // 若非急迫且有不用花 2 的選項，小幅偏好省下 2
          if (!urgent && twos > 0) score -= twos * 15;
          return score;
        },
        rng,
      );
      return fallbackLegal(legal, fallbackForView(view), picked?.cmd);
    }

    // 只剩怪物牌型可壓制：對手剩 <= 5 張、自己手牌 >= 10 張或桌面為高牌時出最小怪物，否則保留過牌
    const tableIsHigh =
      view.currentCombo.cards.length === 5 ||
      view.currentCombo.primaryValue >= rankValue('A', 'bigTwo');
    if (plays.length > 0 && (minOpp <= 5 || urgent || tableIsHigh || !passCmd)) {
      const picked = scoreAndPick(plays, ({ combo }) => -comboStrengthRank(combo), rng);
      return fallbackLegal(legal, passCmd ?? fallbackForView(view), picked?.cmd);
    }

    return passCmd ?? fallbackLegal(legal, fallbackForView(view));
  },
};

/**
 * hard：
 * - 透過 `BotInput.events` 記牌，追蹤已出 `2`/`A` 與高張以推算手中是否握有場上最大單張（控場牌）；
 * - 當任一對手剩 <= 2 張（特別是下家剩 1 張）時，改採頂大防守（出高單張封鎖、優先多張牌型、果斷以怪物截斷）；
 * - 一般局勢兼顧拆牌成本（避免拆散對子／三條）與避免手牌 >= 10 張或卡 `2` 被加倍罰分。
 */
const hard: BotPolicy<BigTwoView, BigTwoCmd, BigTwoEvent> = {
  level: 'hard',
  decide: ({ view, seat, legal, rng, events }: Input) => {
    if (legal.length === 0) return fallbackForView(view);

    const hand = view.hand ?? [];
    const handLen = hand.length;
    const suitOrder = view.options.suitOrder;

    // 1. 直接出完手牌必勝
    const winning = legal.find((c) => c.t === 'play' && c.cards.length === handLen);
    if (winning) return winning;

    // 2. 摺疊事件記牌：統計已出與未見之 2／A 高張
    const seenCards = collectSeenIds(events, (ev) => (ev.t === 'played' ? ev.cards : null));
    for (const c of view.discard) seenCards.add(c);
    const knownCards = new Set<string>([...seenCards, ...hand]);

    let unseenTwos = 0;
    let unseenAces = 0;
    for (const suit of ['C', 'D', 'H', 'S'] as const) {
      if (!knownCards.has(`${suit}2`)) unseenTwos++;
      if (!knownCards.has(`${suit}A`)) unseenAces++;
    }

    // 計算每張手牌是否為目前場上未見最高單張（控場王牌）
    const isBossSingle = (card: CardId): boolean => {
      const p = parseCardId(card);
      if (!p.rank || !p.suit) return false;
      const myR = rankValue(p.rank, 'bigTwo');
      const myS = suitValue(p.suit, suitOrder);
      for (const r of ['2', 'A', 'K'] as const) {
        const rv = rankValue(r, 'bigTwo');
        if (rv < myR) continue;
        for (const s of ['C', 'D', 'H', 'S'] as const) {
          const id = `${s}${r}`;
          if (knownCards.has(id)) continue;
          if (rv > myR || suitValue(s, suitOrder) > myS) return false;
        }
      }
      return myR >= rankValue('K', 'bigTwo');
    };

    // 統計手牌各點數張數，估算拆對／拆三條的結構代價
    const rankFreq = new Map<string, number>();
    for (const c of hand) {
      const r = cardRankOf(c);
      if (r) rankFreq.set(r, (rankFreq.get(r) ?? 0) + 1);
    }

    const nextSeatId = (seat + 1) % SEAT_COUNT;
    const nextOppCards = view.handCounts[nextSeatId] ?? 13;
    const minOpp = minOpponentCards(view, seat);
    const dangerOpp = minOpp <= 2;
    const nextOppOneCard = nextOppCards === 1;
    const avoidPenalty = handLen >= 10 || minOpp <= 4;

    const plays = extractPlays(legal, suitOrder);
    const passCmd = legal.find((c) => c.t === 'pass');

    if (view.currentCombo === null) {
      // 自由領出策略
      const picked = scoreAndPick(
        plays,
        ({ combo }) => {
          const monster = isMonsterCombo(combo);
          const twos = countTwos(combo.cards);
          let score = 0;

          if (combo.cards.length === 5 && !monster) {
            score += nextOppOneCard ? 900 : 600;
          } else if (combo.kind === 'pair') {
            score += nextOppOneCard ? 700 : 380;
          } else if (combo.kind === 'single') {
            if (dangerOpp) {
              // 對手僅剩 <= 2 張且必須出單張：以高單張頂大防守，避免送小單張讓對手出清
              score += 120 + combo.primaryValue * 35 + combo.secondaryValue * 4;
              if (isBossSingle(combo.cards[0]!)) score += 160;
            } else {
              score += 120 - combo.primaryValue * 14 - combo.secondaryValue;
              // 避免拆散對子或三條
              const freq = rankFreq.get(cardRankOf(combo.cards[0]!) ?? '') ?? 1;
              if (freq >= 2) score -= 45 * (freq - 1);
            }
          } else if (monster) {
            score += dangerOpp ? 200 : 40;
          }

          // 若對手非危機且場上還有未出高牌，保留 2 與控場牌；危機或卡 >= 10 張時減輕保留懲罰
          if (!dangerOpp) {
            const twoHoldWeight = avoidPenalty ? 40 : unseenTwos + unseenAces > 0 ? 220 : 140;
            score -= twos * twoHoldWeight;
            if (monster) score -= 280;
          } else if (combo.kind !== 'single') {
            score -= twos * 40;
          }

          if (combo.kind !== 'single') {
            score -= comboStrengthRank(combo) / 200_000;
          }
          return score;
        },
        rng,
      );
      return fallbackLegal(legal, fallbackForView(view), picked?.cmd);
    }

    // 跟牌策略
    const current = view.currentCombo;
    if (plays.length === 0) {
      return passCmd ?? fallbackForView(view);
    }

    // 防守模式：對手剩 <= 2 張時，積極壓制並於單張局頂大封鎖
    if (dangerOpp) {
      const picked = scoreAndPick(
        plays,
        ({ combo }) => {
          const monster = isMonsterCombo(combo);
          if (current.kind === 'single' && combo.kind === 'single') {
            // 單張頂大防守：出高單張（優先 2 / A / 控場大牌）阻止對手出清
            let score = 500 + combo.primaryValue * 40 + combo.secondaryValue * 5;
            if (isBossSingle(combo.cards[0]!)) score += 220;
            return score;
          }
          if (monster) {
            // 場上最後出牌者剩 <= 2 張或桌面無法以一般牌壓制時，果斷使用怪物截斷
            const lastCount =
              view.lastPlaySeat !== null ? (view.handCounts[view.lastPlaySeat] ?? 13) : 13;
            return (lastCount <= 2 ? 900 : 420) - comboStrengthRank(combo) / 100_000;
          }
          // 對子／五張防守：以夠強的牌壓制（優先壓過對手並減少卡 2）
          return 700 + combo.primaryValue * 8 - comboStrengthRank(combo) / 500_000;
        },
        rng,
      );
      return fallbackLegal(legal, passCmd ?? fallbackForView(view), picked?.cmd);
    }

    // 一般跟牌：優先不拆牌、不浪費怪物與 2；若所有對手剩牌充裕且只能花大牌壓低張可戰術性過牌
    type FollowChoice = { cmd: BigTwoCmd; combo: BigTwoCombo | null };
    const choices: FollowChoice[] = plays.map((p) => ({ cmd: p.cmd, combo: p.combo }));
    if (passCmd) choices.push({ cmd: passCmd, combo: null });

    const picked = scoreAndPick(
      choices,
      ({ cmd, combo }) => {
        if (cmd.t === 'pass' || !combo) {
          // 基礎過牌分數：若自己有便宜壓制牌則不會過牌；只剩怪物或必須硬花 2 壓小牌時才過牌
          return avoidPenalty ? 80 : 220;
        }
        const monster = isMonsterCombo(combo);
        const twos = countTwos(combo.cards);

        if (monster) {
          const tableHigh =
            current.cards.length === 5 || current.primaryValue >= rankValue('A', 'bigTwo');
          return (tableHigh || avoidPenalty ? 260 : 50) - comboStrengthRank(combo) / 100_000;
        }

        let score = 600;
        if (combo.kind === 'single') {
          score -= combo.primaryValue * 22 + combo.secondaryValue * 2;
          const freq = rankFreq.get(cardRankOf(combo.cards[0]!) ?? '') ?? 1;
          if (freq >= 2) score -= 35 * (freq - 1);
          if (isBossSingle(combo.cards[0]!) && !avoidPenalty) score -= 120;
        } else if (combo.kind === 'pair') {
          score -= combo.primaryValue * 20 + combo.secondaryValue * 2;
        } else {
          score -= comboStrengthRank(combo) / 50_000;
        }

        // 若未見 2 很少且自己手上有 2，在需要控場或避罰分時較樂意出 2
        if (twos > 0) {
          score -= avoidPenalty ? 10 * twos : (unseenTwos > 0 ? 110 : 60) * twos;
        }
        return score;
      },
      rng,
    );
    return fallbackLegal(legal, fallbackForView(view), picked?.cmd);
  },
};

export const POLICIES: Record<BotLevel, BotPolicy<BigTwoView, BigTwoCmd, BigTwoEvent>> = {
  easy,
  normal,
  hard,
};

export const bigTwoBots: BotProvider<BigTwoView, BigTwoCmd, BigTwoEvent> = createBotProvider(
  'big-two',
  POLICIES,
);

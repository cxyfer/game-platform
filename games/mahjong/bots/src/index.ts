import {
  computeSeatWaits,
  isMenqing,
  type MahjongCmd,
  type MahjongEvent,
  type MahjongView,
  type MeldEntry,
} from '@mahjong/rules';
import {
  createBotProvider,
  faceIndex,
  faceOf,
  fallbackLegal,
  findOpenKong,
  findPongOptions,
  isSimple,
  isTerminalOrHonor,
  nextDoraFace,
  scoreAndPick,
  type MahjongTileId,
} from '@platform/card-game-kit';
import type { BotInput, BotLevel, BotPolicy, BotProvider } from '@platform/game-sdk';
import {
  computeHandShanten,
  computeUkeire,
  hasJp13OpenYakuPath,
  remainingCopiesByFace,
  tileKeepScore,
} from './eval';

type Input = BotInput<MahjongView, MahjongCmd, MahjongEvent>;

function removeHandTiles(
  hand: readonly MahjongTileId[],
  toRemove: readonly MahjongTileId[],
): MahjongTileId[] {
  const next = [...hand];
  for (const t of toRemove) {
    const idx = next.indexOf(t);
    if (idx >= 0) next.splice(idx, 1);
  }
  return next;
}

function defaultFallback(view: MahjongView, legal: readonly MahjongCmd[]): MahjongCmd {
  if (view.window) return { t: 'pass' };
  const disc = legal.find((c) => c.t === 'discard');
  if (disc) return disc;
  const tile = view.lastDrawnTile ?? view.hand?.[view.hand.length - 1] ?? '1m#0';
  return { t: 'discard', tile };
}

function bestBestDiscardAfterClaim(
  handAfterClaim: readonly MahjongTileId[],
  meldsAfterClaim: readonly MeldEntry[],
  ruleset: 'tw16' | 'jp13',
  remainingByIdx: readonly number[],
): number {
  let best = Infinity;
  for (let i = 0; i < handAfterClaim.length; i++) {
    const rem = [...handAfterClaim.slice(0, i), ...handAfterClaim.slice(i + 1)];
    const sh = computeHandShanten(rem, meldsAfterClaim, ruleset);
    if (sh < best) best = sh;
  }
  void remainingByIdx;
  return best;
}

/** easy：必胡（tsumo／hu），其餘於合法指令中依確定性 rng 隨機挑選 */
const easy: BotPolicy<MahjongView, MahjongCmd, MahjongEvent> = {
  level: 'easy',
  decide: ({ view, legal, rng }) => {
    const win = legal.find((c) => c.t === 'tsumo' || c.t === 'hu');
    if (win) return win;
    return fallbackLegal(legal, () => defaultFallback(view, legal), legal.length ? rng.pick(legal) : null);
  },
};

function evaluateResponse(input: Input, isHard: boolean): MahjongCmd {
  const { view, seat, legal, rng, events } = input;
  const win = legal.find((c) => c.t === 'hu');
  if (win) return win;

  const hand = view.hand ?? [];
  const melds = view.melds[seat] ?? [];
  const winInfo = view.window;
  if (!winInfo) return fallbackLegal(legal, { t: 'pass' });

  const remainingByIdx = isHard ? remainingCopiesByFace(view, events) : new Array<number>(34).fill(3);
  const currentShanten = computeHandShanten(hand, melds, view.ruleset);

  // 若場上已有他家立直且自身非聽牌，hard 模式傾向過牌保留防守安全牌
  const someoneRiichi =
    isHard &&
    view.ruleset === 'jp13' &&
    view.riichi.some((r, idx) => r && idx !== seat);
  if (someoneRiichi && currentShanten >= 2) {
    return fallbackLegal(legal, { t: 'pass' }, legal.find((c) => c.t === 'pass'));
  }

  const scored = scoreAndPick(
    legal,
    (cmd) => {
      if (cmd.t === 'pass') return 0;

      if (cmd.t === 'kong') {
        const used = findOpenKong(hand, winInfo.tile);
        if (!used) return -999;
        const postHand = removeHandTiles(hand, used);
        const postMelds: MeldEntry[] = [
          ...melds,
          { kind: 'openKong', tiles: [...used, winInfo.tile], fromSeat: winInfo.discarder, claimedTile: winInfo.tile },
        ];
        if (view.ruleset === 'jp13') {
          if (isMenqing(melds) && currentShanten <= 1) return -200;
          if (!hasJp13OpenYakuPath(postHand, postMelds, view.roundWind, view.seatWinds[seat]!)) {
            return -500;
          }
        }
        return 45;
      }

      if (cmd.t === 'pong') {
        const used = findPongOptions(hand, winInfo.tile);
        if (!used) return -999;
        const postHand = removeHandTiles(hand, used);
        const postMelds: MeldEntry[] = [
          ...melds,
          { kind: 'pong', tiles: [...used, winInfo.tile], fromSeat: winInfo.discarder, claimedTile: winInfo.tile },
        ];
        const postShanten = bestBestDiscardAfterClaim(postHand, postMelds, view.ruleset, remainingByIdx);
        if (view.ruleset === 'jp13') {
          if (!hasJp13OpenYakuPath(postHand, postMelds, view.roundWind, view.seatWinds[seat]!)) {
            return -500;
          }
          // 門清已近聽牌時不輕易破門清（除非聽牌或確定有役牌／對對／混一色）
          if (isMenqing(melds) && currentShanten <= 1 && postShanten > 0) return -100;
        }
        if (postShanten < currentShanten) return 60 + (currentShanten - postShanten) * 20;
        if (postShanten === currentShanten && postShanten === 0) return 15;
        return -50;
      }

      if (cmd.t === 'chow') {
        const postHand = removeHandTiles(hand, cmd.tiles);
        const postMelds: MeldEntry[] = [
          ...melds,
          { kind: 'chow', tiles: [...cmd.tiles, winInfo.tile], fromSeat: winInfo.discarder, claimedTile: winInfo.tile },
        ];
        const postShanten = bestBestDiscardAfterClaim(postHand, postMelds, view.ruleset, remainingByIdx);
        if (view.ruleset === 'jp13') {
          if (!hasJp13OpenYakuPath(postHand, postMelds, view.roundWind, view.seatWinds[seat]!)) {
            return -500;
          }
          if (isMenqing(melds) && currentShanten <= 1 && postShanten > 0) return -120;
        }
        if (postShanten < currentShanten) return 40 + (currentShanten - postShanten) * 20;
        return -80;
      }

      return -100;
    },
    rng,
  );

  return fallbackLegal(legal, { t: 'pass' }, scored);
}

function evaluateMainTurn(input: Input, isHard: boolean): MahjongCmd {
  const { view, seat, legal, rng, events } = input;
  const tsumo = legal.find((c) => c.t === 'tsumo');
  if (tsumo) return tsumo;

  const hand = view.hand ?? [];
  const melds = view.melds[seat] ?? [];
  const remainingByIdx = isHard ? remainingCopiesByFace(view, events) : new Array<number>(34).fill(3);

  // 立直候選（jp13）：選擇聽牌進張最多且非振聽的立直宣言牌
  const riichiCmds = legal.filter((c): c is Extract<MahjongCmd, { t: 'riichi' }> => c.t === 'riichi');
  if (riichiCmds.length > 0) {
    const hist = new Set(view.discardHistory[seat] ?? []);
    const pickedRiichi = scoreAndPick(
      riichiCmds,
      (cmd) => {
        const rem = removeHandTiles(hand, [cmd.tile]);
        const waits = computeSeatWaits(rem, melds, 'jp13');
        const furitenPenalty = waits.some((w) => hist.has(w)) ? -500 : 0;
        const availWaits = waits.reduce((acc, w) => acc + remainingByIdx[faceIndex(w)]!, 0);
        return 1000 + availWaits * 20 + waits.length * 10 + furitenPenalty;
      },
      rng,
    );
    if (pickedRiichi) return pickedRiichi;
  }

  // 防守偵測（僅 hard 在日本 13 張他家立直且我方非聽牌時啟用）
  const riichiOpponents =
    isHard && view.ruleset === 'jp13'
      ? view.riichi
          .map((r, idx) => (r && idx !== seat ? idx : -1))
          .filter((idx) => idx >= 0)
      : [];
  const ownShanten = computeHandShanten(hand, melds, view.ruleset);
  const defensiveMode = riichiOpponents.length > 0 && ownShanten >= 2;
  const genbutsuFaces = new Set(
    riichiOpponents.flatMap((opp) => view.discardHistory[opp] ?? []),
  );

  // 由事件累積檢查哪些牌為最近他家安全捨牌（輔助現物／字牌安全評估）
  const doraFaces = new Set(view.doraIndicators.map((ind) => nextDoraFace(ind)));
  const currentShanten14 = ownShanten;

  const picked = scoreAndPick(
    legal,
    (cmd) => {
      if (cmd.t === 'closedKong' || cmd.t === 'addedKong') {
        if (defensiveMode) return -400;
        if (view.riichi[seat]) return 250;
        // 避免於立直前拆掉低向聽純數牌結構，若已有高向聽或確定加台／寶牌則開槓
        if (view.ruleset === 'jp13' && currentShanten14 <= 1 && isMenqing(melds)) return 20;
        return 120;
      }

      if (cmd.t === 'discard') {
        const face = faceOf(cmd.tile);
        const rem = removeHandTiles(hand, [cmd.tile]);
        const postShanten = computeHandShanten(rem, melds, view.ruleset);

        if (defensiveMode) {
          let safeScore = 0;
          if (genbutsuFaces.has(face)) safeScore += 5000;
          const seenCopies = 4 - remainingByIdx[faceIndex(face)]!;
          if (isTerminalOrHonor(face)) safeScore += 200 + seenCopies * 120;
          else if (!isSimple(face)) safeScore += 50;
          else safeScore -= 300;
          if (doraFaces.has(face)) safeScore -= 150;
          return safeScore - postShanten * 30;
        }

        const ukeire = isHard
          ? computeUkeire(rem, melds, view.ruleset, remainingByIdx)
          : 0;
        const keepPenalty = tileKeepScore(cmd.tile, hand, view, seat, remainingByIdx);
        let furitenPenalty = 0;
        if (view.ruleset === 'jp13' && postShanten === 0) {
          const waits = computeSeatWaits(rem, melds, 'jp13');
          const hist = new Set(view.discardHistory[seat] ?? []);
          if (waits.some((w) => hist.has(w))) furitenPenalty = -300;
        }
        return -postShanten * 1000 + ukeire * 18 - keepPenalty + furitenPenalty;
      }

      return -2000;
    },
    rng,
  );

  return fallbackLegal(legal, () => defaultFallback(view, legal), picked);
}

const normal: BotPolicy<MahjongView, MahjongCmd, MahjongEvent> = {
  level: 'normal',
  decide: (input) => (input.view.window ? evaluateResponse(input, false) : evaluateMainTurn(input, false)),
};

const hard: BotPolicy<MahjongView, MahjongCmd, MahjongEvent> = {
  level: 'hard',
  decide: (input) => (input.view.window ? evaluateResponse(input, true) : evaluateMainTurn(input, true)),
};

export const POLICIES: Record<BotLevel, BotPolicy<MahjongView, MahjongCmd, MahjongEvent>> = {
  easy,
  normal,
  hard,
};

export const mahjongBots: BotProvider<MahjongView, MahjongCmd, MahjongEvent> = createBotProvider<
  MahjongView,
  MahjongCmd,
  MahjongEvent
>('mahjong', POLICIES);

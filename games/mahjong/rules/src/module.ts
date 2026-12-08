import {
  MAHJONG_WIND_FACES,
  claimWindowPending,
  collectZoneHiddenFacts,
  createMahjongDeck,
  dealHands,
  drawFromBack,
  drawFromDeck,
  faceOf,
  findAddedKongs,
  findChowOptions,
  findClosedKongs,
  findOpenKong,
  findPongOptions,
  isClaimWindowReady,
  isSequence,
  nextSeat,
  openClaimWindow,
  projectTableView,
  rankOutcomeByScore,
  redactPrivateEvent,
  resolveClaimWindow,
  seatOrderFrom,
  shuffleDeck,
  sortMahjongTiles,
  submitClaim,
  type MahjongFace,
  type MahjongTileId,
} from '@platform/card-game-kit';
import {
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
  computeSeatWaits,
  evaluateJp13Win,
  evaluateTw16Win,
  isMenqing,
  settleJp13Win,
  settleTw16Win,
  type WinEvalResult,
} from './scoring';
import {
  JP13_DEAD_WALL_HIDDEN_SIZE,
  JP13_DORA_INDICATOR_COUNT,
  JP13_HAND_SIZE,
  JP13_TENPAI_POOL,
  MAX_KONGS_PER_HAND,
  RIICHI_MIN_LIVE_WALL,
  SEAT_COUNT,
  TW16_DEAD_WALL_SIZE,
  TW16_HAND_SIZE,
  type MahjongCmd,
  type MahjongEvent,
  type MahjongRulesetKind,
  type MahjongState,
  type MahjongView,
  type MahjongWinResult,
  type MeldEntry,
} from './types';

export const RULES_VERSION = '1';

export const RULESETS: RulesetDef[] = [
  {
    id: 'mahjong/tw16@1',
    family: 'mahjong/tw16',
    nameKey: 'mahjong.ruleset.tw16',
    seats: { min: SEAT_COUNT, max: SEAT_COUNT },
    options: optionsSchema,
    rankedEligible: true,
  },
  {
    id: 'mahjong/jp13@1',
    family: 'mahjong/jp13',
    nameKey: 'mahjong.ruleset.jp13',
    seats: { min: SEAT_COUNT, max: SEAT_COUNT },
    options: optionsSchema,
    rankedEligible: true,
  },
];

const err = (code: string): ApplyResult<MahjongState, MahjongEvent> => ({
  ok: false,
  code,
  messageKey: `mahjong.err.${code}`,
});

function kindOf(rulesetId: string): MahjongRulesetKind {
  if (rulesetId === 'mahjong/tw16@1') return 'tw16';
  if (rulesetId === 'mahjong/jp13@1') return 'jp13';
  throw new Error(`unknown ruleset ${rulesetId}`);
}

function sameFaces(a: readonly MahjongFace[], b: readonly MahjongFace[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function removeTiles(
  hand: readonly MahjongTileId[],
  toRemove: readonly MahjongTileId[],
): MahjongTileId[] | null {
  const copy = [...hand];
  for (const tile of toRemove) {
    const idx = copy.indexOf(tile);
    if (idx < 0) return null;
    copy.splice(idx, 1);
  }
  return copy;
}

function isFuriten(
  hand: readonly MahjongTileId[],
  melds: readonly MeldEntry[],
  discardHistory: readonly MahjongFace[],
): boolean {
  const waits = computeSeatWaits(hand, melds, 'jp13');
  if (waits.length === 0) return false;
  const hist = new Set(discardHistory);
  return waits.some((w) => hist.has(w));
}

function evaluateWinForSeat(
  ruleset: MahjongRulesetKind,
  params: {
    handFaces: readonly MahjongFace[];
    melds: readonly MeldEntry[];
    winFace: MahjongFace;
    isTsumo: boolean;
    isRiichi: boolean;
    isDealer: boolean;
    roundWind: MahjongState['roundWind'];
    seatWind: MahjongState['seatWinds'][number];
    lastDrawWasKong: boolean;
    doraIndicators: readonly MahjongTileId[];
  },
): WinEvalResult | null {
  return ruleset === 'tw16'
    ? evaluateTw16Win(params)
    : evaluateJp13Win(params);
}

function canRiichiClosedKong(
  hand: readonly MahjongTileId[],
  melds: readonly MeldEntry[],
  lastDrawnTile: MahjongTileId | null,
  kongTiles: readonly MahjongTileId[],
): boolean {
  if (!lastDrawnTile) return false;
  if (faceOf(kongTiles[0]!) !== faceOf(lastDrawnTile)) return false;
  const preHand = removeTiles(hand, [lastDrawnTile]);
  if (!preHand) return false;
  const preWaits = computeSeatWaits(preHand, melds, 'jp13');
  if (preWaits.length === 0) return false;
  const postHand = removeTiles(hand, kongTiles);
  if (!postHand) return false;
  const postWaits = computeSeatWaits(
    postHand,
    [...melds, { kind: 'closedKong', tiles: [...kongTiles] }],
    'jp13',
  );
  return sameFaces(preWaits, postWaits);
}

/** 槓後牌尾補牌：tw16 由活牌堆尾端 drawFromBack 補張；jp13 由王牌暗牌 drawFromBack 補張並自活牌堆轉入 1 張維持 14 張王牌 */
function drawKongReplacement(s: MahjongState, seat: SeatId, events: MahjongEvent[]): void {
  let drawnTile: MahjongTileId;
  if (s.ruleset === 'tw16') {
    const res = drawFromBack(s.liveWall, 1);
    if (res.drawn.length === 0) throw new Error('drawKongReplacement: tw16 liveWall is empty');
    drawnTile = res.drawn[0]!;
    s.liveWall = res.deck;
  } else {
    const deadRes = drawFromBack(s.deadWallHidden, 1);
    const liveRes = drawFromBack(s.liveWall, 1);
    if (deadRes.drawn.length === 0 || liveRes.drawn.length === 0) {
      throw new Error('drawKongReplacement: jp13 wall is empty');
    }
    drawnTile = deadRes.drawn[0]!;
    s.deadWallHidden = [liveRes.drawn[0]!, ...deadRes.deck];
    s.liveWall = liveRes.deck;
  }
  s.hands[seat] = [...sortMahjongTiles(s.hands[seat]!), drawnTile];
  s.turn = seat;
  s.lastDrawnTile = drawnTile;
  s.lastDrawWasKong = true;
  s.canSelfAction = true;
  events.push({ t: 'drew', seat, tile: drawnTile, isKongReplacement: true });
}

function finalizeWin(
  s: MahjongState,
  winner: SeatId,
  fromSeat: SeatId | null,
  winTile: MahjongTileId,
  evalResult: WinEvalResult,
  events: MahjongEvent[],
): void {
  const result: MahjongWinResult =
    s.ruleset === 'tw16'
      ? settleTw16Win({ winner, fromSeat, winTile, evalResult, seatCount: SEAT_COUNT })
      : settleJp13Win({
          winner,
          fromSeat,
          winTile,
          isDealer: winner === s.dealer,
          evalResult,
          seatCount: SEAT_COUNT,
          dealer: s.dealer,
        });

  if (fromSeat !== null) {
    // 榮胡牌張併入勝者手牌以於終局倒牌展示（勝者手牌將於 revealedHands 公開，不列於 hiddenFacts）
    const disc = s.discardsBySeat[fromSeat]!;
    const idx = disc.lastIndexOf(winTile);
    if (idx >= 0) disc.splice(idx, 1);
    s.hands[winner] = [...s.hands[winner]!, winTile];
  }

  for (let i = 0; i < SEAT_COUNT; i++) {
    s.scores[i] = s.scores[i]! + result.scoreDelta[i]!;
  }
  s.done = true;
  s.window = null;
  s.lastDrawnTile = null;
  s.result = result;
  events.push({
    t: 'won',
    seat: winner,
    fromSeat,
    winTile,
    totalUnits: result.totalUnits,
    unitKind: result.unitKind,
    items: result.items,
    doraCount: result.doraCount,
    scoreDelta: result.scoreDelta,
  });
}

function finalizeExhaustiveDraw(s: MahjongState, events: MahjongEvent[]): void {
  const tenpaiSeats: SeatId[] = [];
  if (s.ruleset === 'jp13') {
    for (let seat = 0; seat < SEAT_COUNT; seat++) {
      if (computeSeatWaits(s.hands[seat]!, s.melds[seat]!, 'jp13').length > 0) {
        tenpaiSeats.push(seat);
      }
    }
  }

  const scoreDelta = new Array<number>(SEAT_COUNT).fill(0);
  if (s.ruleset === 'jp13' && tenpaiSeats.length > 0 && tenpaiSeats.length < SEAT_COUNT) {
    const winEach = JP13_TENPAI_POOL / tenpaiSeats.length;
    const loseEach = JP13_TENPAI_POOL / (SEAT_COUNT - tenpaiSeats.length);
    for (let seat = 0; seat < SEAT_COUNT; seat++) {
      scoreDelta[seat] = tenpaiSeats.includes(seat) ? winEach : -loseEach;
    }
  }

  for (let seat = 0; seat < SEAT_COUNT; seat++) {
    s.scores[seat] = s.scores[seat]! + scoreDelta[seat]!;
  }

  s.done = true;
  s.window = null;
  s.lastDrawnTile = null;
  s.lastDrawWasKong = false;
  s.canSelfAction = false;
  s.result = {
    kind: 'draw',
    winner: null,
    fromSeat: null,
    winTile: null,
    totalUnits: 0,
    unitKind: s.ruleset === 'tw16' ? 'tai' : 'han',
    items: [],
    doraCount: 0,
    scoreDelta,
    tenpaiSeats,
  };
  events.push({
    t: 'drawGame',
    reason: 'exhaustive',
    tenpaiSeats,
    scoreDelta,
  });
}

function advanceTurnDraw(s: MahjongState, targetSeat: SeatId, events: MahjongEvent[]): void {
  if (s.liveWall.length === 0) {
    finalizeExhaustiveDraw(s, events);
    return;
  }
  const { drawn, deck } = drawFromDeck(s.liveWall, 1);
  const tile = drawn[0]!;
  s.liveWall = deck;
  s.hands[targetSeat] = [...sortMahjongTiles(s.hands[targetSeat]!), tile];
  s.turn = targetSeat;
  s.lastDrawnTile = tile;
  s.lastDrawWasKong = false;
  s.canSelfAction = true;
  events.push({ t: 'drew', seat: targetSeat, tile, isKongReplacement: false });
}

function resolveWindow(s: MahjongState, events: MahjongEvent[]): void {
  const w = s.window!;
  s.window = null;
  const resolution = resolveClaimWindow(w, SEAT_COUNT, { direction: 'cw' });
  const winner = resolution.winner;

  if (!winner) {
    advanceTurnDraw(s, resolution.nextSeat, events);
    return;
  }

  const cSeat = winner.seat;
  const discTile = w.tile;

  if (winner.kind === 'hu') {
    const evalRes = evaluateWinForSeat(s.ruleset, {
      handFaces: [...s.hands[cSeat]!.map(faceOf), faceOf(discTile)],
      melds: s.melds[cSeat]!,
      winFace: faceOf(discTile),
      isTsumo: false,
      isRiichi: s.riichi[cSeat]!,
      isDealer: cSeat === s.dealer,
      roundWind: s.roundWind,
      seatWind: s.seatWinds[cSeat]!,
      lastDrawWasKong: false,
      doraIndicators: s.doraIndicators,
    });
    if (!evalRes) {
      throw new Error(`resolveWindow: invalid hu winner at seat ${cSeat}`);
    }
    finalizeWin(s, cSeat, w.discarder, discTile, evalRes, events);
    return;
  }

  // 從棄牌者面前河底移除被吃／碰／槓之牌張（discardHistory 保留供振聽判定）
  const river = s.discardsBySeat[w.discarder]!;
  const riverIdx = river.lastIndexOf(discTile);
  if (riverIdx >= 0) river.splice(riverIdx, 1);

  if (winner.kind === 'kong') {
    const used = findOpenKong(s.hands[cSeat]!, discTile)!;
    s.hands[cSeat] = sortMahjongTiles(removeTiles(s.hands[cSeat]!, used)!);
    const meldTiles = sortMahjongTiles([...used, discTile]);
    s.melds[cSeat]!.push({
      kind: 'openKong',
      tiles: meldTiles,
      fromSeat: w.discarder,
      claimedTile: discTile,
    });
    s.totalKongs += 1;
    events.push({
      t: 'claimed',
      seat: cSeat,
      fromSeat: w.discarder,
      kind: 'openKong',
      tiles: meldTiles,
      claimedTile: discTile,
    });
    drawKongReplacement(s, cSeat, events);
    return;
  }

  if (winner.kind === 'pong') {
    const used = findPongOptions(s.hands[cSeat]!, discTile)!;
    s.hands[cSeat] = sortMahjongTiles(removeTiles(s.hands[cSeat]!, used)!);
    const meldTiles = sortMahjongTiles([...used, discTile]);
    s.melds[cSeat]!.push({
      kind: 'pong',
      tiles: meldTiles,
      fromSeat: w.discarder,
      claimedTile: discTile,
    });
    s.turn = cSeat;
    s.lastDrawnTile = null;
    s.lastDrawWasKong = false;
    s.canSelfAction = false;
    events.push({
      t: 'claimed',
      seat: cSeat,
      fromSeat: w.discarder,
      kind: 'pong',
      tiles: meldTiles,
      claimedTile: discTile,
    });
    return;
  }

  if (winner.kind === 'chow') {
    const used = winner.payload?.tiles ?? [];
    s.hands[cSeat] = sortMahjongTiles(removeTiles(s.hands[cSeat]!, used)!);
    const meldTiles = sortMahjongTiles([...used, discTile]);
    s.melds[cSeat]!.push({
      kind: 'chow',
      tiles: meldTiles,
      fromSeat: w.discarder,
      claimedTile: discTile,
    });
    s.turn = cSeat;
    s.lastDrawnTile = null;
    s.lastDrawWasKong = false;
    s.canSelfAction = false;
    events.push({
      t: 'claimed',
      seat: cSeat,
      fromSeat: w.discarder,
      kind: 'chow',
      tiles: meldTiles,
      claimedTile: discTile,
    });
  }
}

function setup(
  rulesetId: string,
  _options: unknown,
  seatCount: number,
  seed: Uint8Array,
  _seats?: SeatInit[],
): MahjongState {
  const ruleset = kindOf(rulesetId);
  if (seatCount !== SEAT_COUNT) {
    throw new Error(`bad seat count ${seatCount} for ${rulesetId}`);
  }

  const { deck: shuffled } = shuffleDeck(
    createMahjongDeck({ includeHonors: true, copies: 4 }),
    rngStateFromSeed(seed),
  );

  const handSize = ruleset === 'tw16' ? TW16_HAND_SIZE : JP13_HAND_SIZE;
  const { hands: rawHands, deck: afterDeal } = dealHands(shuffled, SEAT_COUNT, handSize, {
    roundRobin: true,
  });
  const hands = rawHands.map(sortMahjongTiles);

  // 莊家（座位 0）起手先摸第 17 張（tw16）或第 14 張（jp13）
  const firstDraw = drawFromDeck(afterDeal, 1);
  const firstTile = firstDraw.drawn[0]!;
  hands[0] = [...hands[0]!, firstTile];
  const afterFirstDraw = firstDraw.deck;

  let liveWall: MahjongTileId[];
  let deadWallHidden: MahjongTileId[];
  let doraIndicators: MahjongTileId[];

  if (ruleset === 'tw16') {
    const backSplit = drawFromBack(afterFirstDraw, TW16_DEAD_WALL_SIZE);
    liveWall = backSplit.deck;
    deadWallHidden = backSplit.drawn;
    doraIndicators = [];
  } else {
    const totalDead = JP13_DEAD_WALL_HIDDEN_SIZE + JP13_DORA_INDICATOR_COUNT;
    const backSplit = drawFromBack(afterFirstDraw, totalDead);
    liveWall = backSplit.deck;
    doraIndicators = [backSplit.drawn[0]!];
    deadWallHidden = backSplit.drawn.slice(1);
  }

  return {
    ruleset,
    dealer: 0,
    roundWind: 'E',
    seatWinds: [...MAHJONG_WIND_FACES],
    hands,
    melds: Array.from({ length: SEAT_COUNT }, () => []),
    liveWall,
    deadWallHidden,
    doraIndicators,
    discardsBySeat: Array.from({ length: SEAT_COUNT }, () => []),
    discardHistory: Array.from({ length: SEAT_COUNT }, () => []),
    riichi: Array.from({ length: SEAT_COUNT }, () => false),
    riichiTileIds: Array.from({ length: SEAT_COUNT }, () => null),
    scores: Array.from({ length: SEAT_COUNT }, () => 0),
    turn: 0,
    lastDrawnTile: firstTile,
    lastDrawWasKong: false,
    canSelfAction: true,
    totalKongs: 0,
    window: null,
    windowSeq: 0,
    done: false,
    result: null,
  };
}

function pending(s: MahjongState): Pending[] {
  if (s.done) return [];
  if (s.window) {
    return claimWindowPending(s.window, 'respond');
  }
  return [{ seat: s.turn, kind: 'main', timeoutClass: 'turn' }];
}

function apply(
  prev: MahjongState,
  seat: SeatId,
  cmd: MahjongCmd,
): ApplyResult<MahjongState, MahjongEvent> {
  if (prev.done) return err('game-over');
  if (seat < 0 || seat >= SEAT_COUNT) return err('not-pending');

  const s = structuredClone(prev);
  const events: MahjongEvent[] = [];

  if (s.window) {
    const w = s.window;
    if (!w.waitingSeats.includes(seat)) return err('not-pending');
    const hand = s.hands[seat]!;
    const discTile = w.tile;

    if (cmd.t === 'pass') {
      s.window = submitClaim(w, { seat, kind: 'pass' });
    } else if (cmd.t === 'hu') {
      if (s.ruleset === 'jp13' && isFuriten(hand, s.melds[seat]!, s.discardHistory[seat]!)) {
        return err('furiten');
      }
      const evalRes = evaluateWinForSeat(s.ruleset, {
        handFaces: [...hand.map(faceOf), faceOf(discTile)],
        melds: s.melds[seat]!,
        winFace: faceOf(discTile),
        isTsumo: false,
        isRiichi: s.riichi[seat]!,
        isDealer: seat === s.dealer,
        roundWind: s.roundWind,
        seatWind: s.seatWinds[seat]!,
        lastDrawWasKong: false,
        doraIndicators: s.doraIndicators,
      });
      if (!evalRes) return err('illegal');
      s.window = submitClaim(w, { seat, kind: 'hu' });
    } else if (cmd.t === 'kong') {
      if (s.riichi[seat]) return err('riichi-locked');
      if (s.totalKongs >= MAX_KONGS_PER_HAND || s.liveWall.length === 0) return err('illegal');
      if (!findOpenKong(hand, discTile)) return err('illegal');
      s.window = submitClaim(w, { seat, kind: 'kong' });
    } else if (cmd.t === 'pong') {
      if (s.riichi[seat]) return err('riichi-locked');
      if (!findPongOptions(hand, discTile)) return err('illegal');
      s.window = submitClaim(w, { seat, kind: 'pong' });
    } else if (cmd.t === 'chow') {
      if (s.riichi[seat]) return err('riichi-locked');
      if (seat !== nextSeat(w.discarder, SEAT_COUNT, 'cw')) return err('illegal');
      const [tA, tB] = cmd.tiles;
      if (tA === tB || !hand.includes(tA) || !hand.includes(tB)) return err('illegal');
      if (!isSequence([tA, tB, discTile])) return err('illegal');
      s.window = submitClaim(w, { seat, kind: 'chow', payload: { tiles: [tA, tB] } });
    } else {
      return err('illegal');
    }

    if (isClaimWindowReady(s.window)) {
      resolveWindow(s, events);
    }
    return { ok: true, state: s, events };
  }

  if (seat !== s.turn) return err('not-pending');
  const hand = s.hands[seat]!;
  const melds = s.melds[seat]!;

  if (cmd.t === 'tsumo') {
    if (!s.canSelfAction) return err('illegal');
    const winTile = s.lastDrawnTile ?? hand[hand.length - 1];
    if (!winTile) return err('illegal');
    const evalRes = evaluateWinForSeat(s.ruleset, {
      handFaces: hand.map(faceOf),
      melds,
      winFace: faceOf(winTile),
      isTsumo: true,
      isRiichi: s.riichi[seat]!,
      isDealer: seat === s.dealer,
      roundWind: s.roundWind,
      seatWind: s.seatWinds[seat]!,
      lastDrawWasKong: s.lastDrawWasKong,
      doraIndicators: s.doraIndicators,
    });
    if (!evalRes) return err('illegal');
    finalizeWin(s, seat, null, winTile, evalRes, events);
    return { ok: true, state: s, events };
  }

  if (cmd.t === 'closedKong') {
    if (!s.canSelfAction || s.totalKongs >= MAX_KONGS_PER_HAND || s.liveWall.length === 0) {
      return err('illegal');
    }
    const kongGroup = findClosedKongs(hand).find((g) => faceOf(g[0]!) === cmd.face);
    if (!kongGroup) return err('illegal');
    if (s.riichi[seat] && !canRiichiClosedKong(hand, melds, s.lastDrawnTile, kongGroup)) {
      return err('riichi-locked');
    }
    s.hands[seat] = sortMahjongTiles(removeTiles(hand, kongGroup)!);
    const tiles = sortMahjongTiles(kongGroup);
    melds.push({ kind: 'closedKong', tiles });
    s.totalKongs += 1;
    events.push({ t: 'kong', seat, kind: 'closedKong', tiles });
    drawKongReplacement(s, seat, events);
    return { ok: true, state: s, events };
  }

  if (cmd.t === 'addedKong') {
    if (s.riichi[seat]) return err('riichi-locked');
    if (!s.canSelfAction || s.totalKongs >= MAX_KONGS_PER_HAND || s.liveWall.length === 0) {
      return err('illegal');
    }
    const cand = findAddedKongs(hand, melds).find((c) => c.face === cmd.face);
    if (!cand) return err('illegal');
    s.hands[seat] = sortMahjongTiles(removeTiles(hand, [cand.tile])!);
    const targetMeld = melds[cand.meldIndex]!;
    targetMeld.kind = 'addedKong';
    targetMeld.tiles = sortMahjongTiles([...targetMeld.tiles, cand.tile]);
    s.totalKongs += 1;
    events.push({ t: 'kong', seat, kind: 'addedKong', tiles: [...targetMeld.tiles] });
    drawKongReplacement(s, seat, events);
    return { ok: true, state: s, events };
  }

  if (cmd.t === 'riichi') {
    if (s.ruleset !== 'jp13') return err('illegal');
    if (s.riichi[seat]) return err('riichi-locked');
    if (!isMenqing(melds)) return err('illegal');
    if (s.liveWall.length < RIICHI_MIN_LIVE_WALL) return err('illegal');
    if (!hand.includes(cmd.tile)) return err('illegal');
    const remaining = removeTiles(hand, [cmd.tile])!;
    if (computeSeatWaits(remaining, melds, 'jp13').length === 0) return err('illegal');

    s.hands[seat] = sortMahjongTiles(remaining);
    s.riichi[seat] = true;
    s.riichiTileIds[seat] = cmd.tile;
    s.discardsBySeat[seat]!.push(cmd.tile);
    s.discardHistory[seat]!.push(faceOf(cmd.tile));
    s.lastDrawnTile = null;
    s.lastDrawWasKong = false;
    s.canSelfAction = false;
    s.windowSeq += 1;
    s.window = openClaimWindow({
      windowId: `w${s.windowSeq}`,
      discarder: seat,
      tile: cmd.tile,
      seatCount: SEAT_COUNT,
    });
    events.push({ t: 'riichi', seat });
    events.push({ t: 'discarded', seat, tile: cmd.tile, riichi: true });
    return { ok: true, state: s, events };
  }

  if (cmd.t === 'discard') {
    if (!hand.includes(cmd.tile)) return err('illegal');
    if (s.riichi[seat]) {
      const forced = s.lastDrawnTile ?? hand[hand.length - 1];
      if (cmd.tile !== forced) return err('riichi-locked');
    }
    const remaining = removeTiles(hand, [cmd.tile])!;
    s.hands[seat] = sortMahjongTiles(remaining);
    s.discardsBySeat[seat]!.push(cmd.tile);
    s.discardHistory[seat]!.push(faceOf(cmd.tile));
    s.lastDrawnTile = null;
    s.lastDrawWasKong = false;
    s.canSelfAction = false;
    s.windowSeq += 1;
    s.window = openClaimWindow({
      windowId: `w${s.windowSeq}`,
      discarder: seat,
      tile: cmd.tile,
      seatCount: SEAT_COUNT,
    });
    events.push({ t: 'discarded', seat, tile: cmd.tile, riichi: false });
    return { ok: true, state: s, events };
  }

  return err('illegal');
}

function view(s: MahjongState, viewer: Viewer): MahjongView {
  const publicHandSeats =
    s.done && s.result?.kind === 'win' && s.result.winner !== null ? [s.result.winner] : [];
  const zones = projectTableView(
    {
      hands: s.hands,
      deck: s.liveWall,
      hiddenPiles: { deadWallHidden: s.deadWallHidden },
      discardsBySeat: s.discardsBySeat,
    },
    viewer,
    { publicHandSeats },
  );

  const canSeeLastDrawn =
    viewer.kind === 'omniscient' || (viewer.kind === 'seat' && viewer.seat === s.turn);

  return {
    ruleset: s.ruleset,
    seat: viewer.kind === 'seat' ? viewer.seat : null,
    dealer: s.dealer,
    roundWind: s.roundWind,
    seatWinds: [...s.seatWinds],
    turn: s.turn,
    hand: zones.hand,
    hands: zones.hands,
    handCounts: zones.handCounts,
    revealedHands: zones.revealedHands,
    melds: s.melds.map((mList) => mList.map((m) => ({ ...m, tiles: [...m.tiles] }))),
    liveWallCount: zones.deckCount,
    deadWallHiddenCount: zones.hiddenPileCounts.deadWallHidden ?? 0,
    doraIndicators: [...s.doraIndicators],
    discardsBySeat: zones.discardsBySeat ?? [],
    discardHistory: s.discardHistory.map((h) => [...h]),
    riichi: [...s.riichi],
    riichiTileIds: [...s.riichiTileIds],
    scores: [...s.scores],
    lastDrawnTile: canSeeLastDrawn ? s.lastDrawnTile : null,
    lastDrawWasKong: s.lastDrawWasKong,
    canSelfAction: s.canSelfAction,
    totalKongs: s.totalKongs,
    // 窗口未結算前絕不曝光 responses，避免洩漏他家宣告手牌或意圖
    window: s.window
      ? {
          id: s.window.windowId,
          discarder: s.window.discarder,
          tile: s.window.tile,
          waiting: [...s.window.waitingSeats],
        }
      : null,
    done: s.done,
    result: s.result ? structuredClone(s.result) : null,
  };
}

function redact(e: MahjongEvent, viewer: Viewer): MahjongEvent | null {
  if (e.t !== 'drew') return e;
  return redactPrivateEvent(e, viewer, { visibleTo: e.seat });
}

function legal(v: MahjongView, seat: SeatId): MahjongCmd[] {
  if (v.done || v.seat !== seat || !v.hand) return [];
  const hand = v.hand;
  const melds = v.melds[seat]!;
  const isSeatRiichi = v.riichi[seat] ?? false;

  if (v.window) {
    if (!v.window.waiting.includes(seat)) return [];
    const out: MahjongCmd[] = [{ t: 'pass' }];
    const discTile = v.window.tile;
    const discFace = faceOf(discTile);

    const canRonFuritenBlocked =
      v.ruleset === 'jp13' && isFuriten(hand, melds, v.discardHistory[seat]!);
    if (!canRonFuritenBlocked) {
      const winEval = evaluateWinForSeat(v.ruleset, {
        handFaces: [...hand.map(faceOf), discFace],
        melds,
        winFace: discFace,
        isTsumo: false,
        isRiichi: isSeatRiichi,
        isDealer: seat === v.dealer,
        roundWind: v.roundWind,
        seatWind: v.seatWinds[seat]!,
        lastDrawWasKong: false,
        doraIndicators: v.doraIndicators,
      });
      if (winEval) out.push({ t: 'hu' });
    }

    if (!isSeatRiichi) {
      if (
        v.totalKongs < MAX_KONGS_PER_HAND &&
        v.liveWallCount > 0 &&
        findOpenKong(hand, discTile) !== null
      ) {
        out.push({ t: 'kong' });
      }
      if (findPongOptions(hand, discTile) !== null) {
        out.push({ t: 'pong' });
      }
      if (seat === nextSeat(v.window.discarder, SEAT_COUNT, 'cw')) {
        for (const [tA, tB] of findChowOptions(hand, discTile)) {
          out.push({ t: 'chow', tiles: [tA, tB] });
        }
      }
    }
    return out;
  }

  if (v.turn !== seat) return [];
  const out: MahjongCmd[] = [];

  if (v.canSelfAction) {
    const winTile = v.lastDrawnTile ?? hand[hand.length - 1];
    if (winTile) {
      const winEval = evaluateWinForSeat(v.ruleset, {
        handFaces: hand.map(faceOf),
        melds,
        winFace: faceOf(winTile),
        isTsumo: true,
        isRiichi: isSeatRiichi,
        isDealer: seat === v.dealer,
        roundWind: v.roundWind,
        seatWind: v.seatWinds[seat]!,
        lastDrawWasKong: v.lastDrawWasKong,
        doraIndicators: v.doraIndicators,
      });
      if (winEval) out.push({ t: 'tsumo' });
    }

    if (v.totalKongs < MAX_KONGS_PER_HAND && v.liveWallCount > 0) {
      for (const kongGroup of findClosedKongs(hand)) {
        if (!isSeatRiichi || canRiichiClosedKong(hand, melds, v.lastDrawnTile, kongGroup)) {
          out.push({ t: 'closedKong', face: faceOf(kongGroup[0]!) });
        }
      }
      if (!isSeatRiichi) {
        for (const cand of findAddedKongs(hand, melds)) {
          out.push({ t: 'addedKong', face: cand.face });
        }
      }
    }
  }

  if (isSeatRiichi) {
    const forced = v.lastDrawnTile ?? hand[hand.length - 1];
    if (forced) out.push({ t: 'discard', tile: forced });
    return out;
  }

  const canDeclareRiichi =
    v.ruleset === 'jp13' &&
    !isSeatRiichi &&
    isMenqing(melds) &&
    v.liveWallCount >= RIICHI_MIN_LIVE_WALL;

  for (const tile of hand) {
    out.push({ t: 'discard', tile });
    if (canDeclareRiichi) {
      const rem = removeTiles(hand, [tile])!;
      if (computeSeatWaits(rem, melds, 'jp13').length > 0) {
        out.push({ t: 'riichi', tile });
      }
    }
  }

  return out;
}

function onTimeout(s: MahjongState, p: Pending): MahjongCmd {
  if (p.window === 'response' || s.window) {
    return { t: 'pass' };
  }
  const hand = s.hands[p.seat]!;
  const tile = s.lastDrawnTile ?? hand[hand.length - 1]!;
  return { t: 'discard', tile };
}

function outcome(s: MahjongState): Outcome | null {
  if (!s.done || !s.result) return null;
  const res = s.result;
  let summaryKey = 'mahjong.end.draw';
  if (res.kind === 'win') {
    summaryKey = res.fromSeat === null ? 'mahjong.end.tsumo' : 'mahjong.end.ron';
  } else if (s.ruleset === 'jp13' && res.tenpaiSeats.length > 0 && res.tenpaiSeats.length < SEAT_COUNT) {
    summaryKey = 'mahjong.end.draw.tenpai';
  }

  const unitKey = s.ruleset === 'tw16' ? 'tai' : 'han';
  const stats = Object.fromEntries(
    s.scores.map((score, seat) => {
      const entry: Record<string, number> = { score };
      if (res.kind === 'win' && res.winner === seat) {
        entry[unitKey] = res.totalUnits;
      }
      return [seat, entry];
    }),
  );

  return rankOutcomeByScore({
    scores: s.scores,
    summaryKey,
    stats,
  }).outcome;
}

function hiddenFacts(s: MahjongState): HiddenFact[] {
  const publicHandSeats =
    s.done && s.result?.kind === 'win' && s.result.winner !== null ? [s.result.winner] : [];
  // 公開寶牌指示牌（doraIndicators）與公開副露（melds，含暗槓）均不放入任何隱藏區域
  return collectZoneHiddenFacts(
    {
      hands: s.hands,
      deck: s.liveWall,
      hiddenPiles: { deadWallHidden: s.deadWallHidden },
    },
    { publicHandSeats },
  );
}

/** 麻將模組：支援台灣 16 張（mahjong/tw16@1）與日本 13 張立直（mahjong/jp13@1） */
export const mahjong: GameModule<MahjongState, MahjongCmd, MahjongView, MahjongEvent> & {
  legal(v: MahjongView, seat: SeatId): MahjongCmd[];
} = {
  id: 'mahjong',
  rulesVersion: RULES_VERSION,
  rulesets: RULESETS,
  statKeys: [
    { key: 'score', kind: 'number', labelKey: 'mahjong.stat.score' },
    { key: 'tai', kind: 'number', labelKey: 'mahjong.stat.tai' },
    { key: 'han', kind: 'number', labelKey: 'mahjong.stat.han' },
  ],
  resume: 'suspend',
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

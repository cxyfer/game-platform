import {
  decomposeStandardHand,
  faceOf,
  isDragon,
  isHonor,
  isSevenPairs,
  isSimple,
  nextDoraFace,
  numberOf,
  suitOf,
  waitingFaces,
  type MahjongFace,
  type MahjongTileId,
  type MahjongWindFace,
  type StandardHandDecomposition,
} from '@platform/card-game-kit';
import type {
  MahjongRulesetKind,
  MahjongWinResult,
  MeldEntry,
  ScoreBreakdownItem,
} from './types';

export interface WinEvalResult {
  totalUnits: number;
  unitKind: 'tai' | 'han';
  items: ScoreBreakdownItem[];
  doraCount: number;
}

interface NormalizedMeld {
  isSequence: boolean;
  face: MahjongFace;
}

/** 暗槓（closedKong）不破門清 */
export function isMenqing(melds: readonly MeldEntry[]): boolean {
  return melds.every((m) => m.kind === 'closedKong');
}

/** 計算指定座位之聽牌進張面值，排除手牌與自家副露已滿 4 張的面值 */
export function computeSeatWaits(
  hand: readonly MahjongTileId[],
  melds: readonly MeldEntry[],
  ruleset: MahjongRulesetKind,
): MahjongFace[] {
  const targetMelds = (ruleset === 'tw16' ? 5 : 4) - melds.length;
  const handFaces = hand.map(faceOf);
  const rawWaits = waitingFaces(handFaces, targetMelds, {
    allowSevenPairs: ruleset === 'jp13' && melds.length === 0,
  });
  if (rawWaits.length === 0) return rawWaits;

  const totalByFace = new Map<MahjongFace, number>();
  for (const f of handFaces) {
    totalByFace.set(f, (totalByFace.get(f) ?? 0) + 1);
  }
  for (const m of melds) {
    for (const t of m.tiles) {
      const f = faceOf(t);
      totalByFace.set(f, (totalByFace.get(f) ?? 0) + 1);
    }
  }
  return rawWaits.filter((f) => (totalByFace.get(f) ?? 0) < 4);
}

function normalizeMelds(melds: readonly MeldEntry[], decomp: StandardHandDecomposition): NormalizedMeld[] {
  const out: NormalizedMeld[] = [];
  for (const m of melds) {
    out.push({
      isSequence: m.kind === 'chow',
      face: faceOf(m.tiles[0]!),
    });
  }
  for (const m of decomp.melds) {
    out.push({
      isSequence: m.kind === 'sequence',
      face: m.faces[0],
    });
  }
  return out;
}

function isRyanmenWin(decomp: StandardHandDecomposition, winFace: MahjongFace): boolean {
  const winSuit = suitOf(winFace);
  const winNum = numberOf(winFace);
  if (winSuit === 'z' || winNum === null) return false;

  for (const m of decomp.melds) {
    if (m.kind !== 'sequence') continue;
    if (suitOf(m.faces[0]) !== winSuit) continue;
    const nums = m.faces.map((f) => numberOf(f)!);
    const low = Math.min(...nums);
    if ((winNum === low && low <= 6) || (winNum === low + 2 && low >= 2)) {
      return true;
    }
  }
  return false;
}

function analyzeFlush(allFaces: readonly MahjongFace[]): 'full' | 'half' | 'none' {
  const suits = new Set<'m' | 'p' | 's'>();
  let hasHonor = false;
  for (const f of allFaces) {
    const s = suitOf(f);
    if (s === 'z') hasHonor = true;
    else suits.add(s);
  }
  if (suits.size !== 1) return 'none';
  return hasHonor ? 'half' : 'full';
}

function countYakuhaiMelds(
  allMelds: readonly NormalizedMeld[],
  roundWind: MahjongWindFace,
  seatWind: MahjongWindFace,
): { dragons: number; roundWind: number; seatWind: number } {
  let dragons = 0;
  let rw = 0;
  let sw = 0;
  for (const m of allMelds) {
    if (m.isSequence) continue;
    if (isDragon(m.face)) dragons += 1;
    if (m.face === roundWind) rw += 1;
    if (m.face === seatWind) sw += 1;
  }
  return { dragons, roundWind: rw, seatWind: sw };
}

function isHonorOrTableWind(
  face: MahjongFace,
  roundWind: MahjongWindFace,
  seatWind: MahjongWindFace,
): boolean {
  return isDragon(face) || face === roundWind || face === seatWind;
}

function hasIdenticalSequencePair(decomp: StandardHandDecomposition): boolean {
  const seen = new Set<string>();
  for (const m of decomp.melds) {
    if (m.kind !== 'sequence') continue;
    const key = m.faces.join(',');
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

/** 台灣 16 張台型評估（採最高台數分解） */
export function evaluateTw16Win(params: {
  handFaces: readonly MahjongFace[];
  melds: readonly MeldEntry[];
  winFace: MahjongFace;
  isTsumo: boolean;
  isDealer: boolean;
  roundWind: MahjongWindFace;
  seatWind: MahjongWindFace;
  lastDrawWasKong: boolean;
}): WinEvalResult | null {
  const {
    handFaces,
    melds,
    winFace,
    isTsumo,
    isDealer,
    roundWind,
    seatWind,
    lastDrawWasKong,
  } = params;
  const remainingMelds = 5 - melds.length;
  const decomps = decomposeStandardHand(handFaces, remainingMelds);
  if (decomps.length === 0) return null;

  const concealed = isMenqing(melds);
  const allFaces = [...handFaces, ...melds.flatMap((m) => m.tiles.map(faceOf))];
  const flush = analyzeFlush(allFaces);

  let best: WinEvalResult | null = null;
  for (const decomp of decomps) {
    const allMelds = normalizeMelds(melds, decomp);
    const items: ScoreBreakdownItem[] = [];

    if (isDealer) items.push({ key: 'dealer', units: 1 });
    if (concealed && isTsumo) {
      items.push({ key: 'menqingTsumo', units: 3 });
    } else if (concealed) {
      items.push({ key: 'menqing', units: 1 });
    } else if (isTsumo) {
      items.push({ key: 'tsumo', units: 1 });
    }
    if (isTsumo && lastDrawWasKong) {
      items.push({ key: 'rinshan', units: 1 });
    }

    const yakuhai = countYakuhaiMelds(allMelds, roundWind, seatWind);
    if (yakuhai.dragons > 0) items.push({ key: 'dragonTriplet', units: yakuhai.dragons });
    if (yakuhai.roundWind > 0) items.push({ key: 'roundWindTriplet', units: yakuhai.roundWind });
    if (yakuhai.seatWind > 0) items.push({ key: 'seatWindTriplet', units: yakuhai.seatWind });

    const allSeq = allMelds.every((m) => m.isSequence);
    if (
      allSeq &&
      !isTsumo &&
      !isHonorOrTableWind(decomp.pair, roundWind, seatWind) &&
      isRyanmenWin(decomp, winFace)
    ) {
      items.push({ key: 'pinghu', units: 2 });
    }

    if (allMelds.every((m) => !m.isSequence)) {
      items.push({ key: 'allPongs', units: 4 });
    }

    if (flush === 'full') {
      items.push({ key: 'fullFlush', units: 8 });
    } else if (flush === 'half') {
      items.push({ key: 'halfFlush', units: 4 });
    }

    const totalUnits = items.reduce((acc, it) => acc + it.units, 0);
    if (!best || totalUnits > best.totalUnits) {
      best = { totalUnits, unitKind: 'tai', items, doraCount: 0 };
    }
  }

  return best;
}

/** 日本 13 張立直役種與寶牌評估（無役回傳 null；寶牌不計入役） */
export function evaluateJp13Win(params: {
  handFaces: readonly MahjongFace[];
  melds: readonly MeldEntry[];
  winFace: MahjongFace;
  isTsumo: boolean;
  isRiichi: boolean;
  isDealer: boolean;
  roundWind: MahjongWindFace;
  seatWind: MahjongWindFace;
  lastDrawWasKong: boolean;
  doraIndicators: readonly MahjongTileId[];
}): WinEvalResult | null {
  const {
    handFaces,
    melds,
    winFace,
    isTsumo,
    isRiichi,
    roundWind,
    seatWind,
    lastDrawWasKong,
    doraIndicators,
  } = params;

  const remainingMelds = 4 - melds.length;
  const decomps = decomposeStandardHand(handFaces, remainingMelds);
  const sevenPairsOk = melds.length === 0 && isSevenPairs(handFaces);
  if (decomps.length === 0 && !sevenPairsOk) return null;

  const concealed = isMenqing(melds);
  const allFaces = [...handFaces, ...melds.flatMap((m) => m.tiles.map(faceOf))];
  const flush = analyzeFlush(allFaces);
  const tanyao = allFaces.every(isSimple);
  const doraFaces = doraIndicators.map(nextDoraFace);
  let doraCount = 0;
  for (const f of allFaces) {
    for (const df of doraFaces) {
      if (f === df) doraCount += 1;
    }
  }

  const commonItems: ScoreBreakdownItem[] = [];
  if (isRiichi) commonItems.push({ key: 'riichi', units: 1 });
  if (concealed && isTsumo) commonItems.push({ key: 'menzenTsumo', units: 1 });
  if (isTsumo && lastDrawWasKong) commonItems.push({ key: 'rinshan', units: 1 });
  if (tanyao) commonItems.push({ key: 'tanyao', units: 1 });
  if (flush === 'full') commonItems.push({ key: 'chinitsu', units: concealed ? 6 : 5 });
  else if (flush === 'half') commonItems.push({ key: 'honitsu', units: concealed ? 3 : 2 });

  const candidates: Array<{ yakuHan: number; items: ScoreBreakdownItem[] }> = [];

  if (sevenPairsOk) {
    const items = [...commonItems, { key: 'chiitoitsu', units: 2 }];
    const yakuHan = items.reduce((sum, it) => sum + it.units, 0);
    candidates.push({ yakuHan, items });
  }

  for (const decomp of decomps) {
    const allMelds = normalizeMelds(melds, decomp);
    const items = [...commonItems];
    const yakuhai = countYakuhaiMelds(allMelds, roundWind, seatWind);
    if (yakuhai.dragons > 0) items.push({ key: 'dragonTriplet', units: yakuhai.dragons });
    if (yakuhai.roundWind > 0) items.push({ key: 'roundWindTriplet', units: yakuhai.roundWind });
    if (yakuhai.seatWind > 0) items.push({ key: 'seatWindTriplet', units: yakuhai.seatWind });

    if (
      concealed &&
      melds.length === 0 &&
      decomp.melds.every((m) => m.kind === 'sequence') &&
      !isHonorOrTableWind(decomp.pair, roundWind, seatWind) &&
      isRyanmenWin(decomp, winFace)
    ) {
      items.push({ key: 'pinfu', units: 1 });
    }

    if (concealed && melds.length === 0 && hasIdenticalSequencePair(decomp)) {
      items.push({ key: 'iipeikou', units: 1 });
    }

    if (allMelds.every((m) => !m.isSequence)) {
      items.push({ key: 'toitoi', units: 2 });
    }

    const yakuHan = items.reduce((sum, it) => sum + it.units, 0);
    if (yakuHan >= 1) {
      candidates.push({ yakuHan, items });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => b.yakuHan - a.yakuHan);
  const best = candidates[0]!;
  const finalItems = doraCount > 0 ? [...best.items, { key: 'dora', units: doraCount }] : best.items;
  return {
    totalUnits: best.yakuHan + doraCount,
    unitKind: 'han',
    items: finalItems,
    doraCount,
  };
}

/** 台灣 16 張底加台數零和結算：底 3 台，每家 (3 + totalTai) * 100 */
export function settleTw16Win(params: {
  winner: number;
  fromSeat: number | null;
  winTile: MahjongTileId;
  evalResult: WinEvalResult;
  seatCount: number;
}): MahjongWinResult {
  const { winner, fromSeat, winTile, evalResult, seatCount } = params;
  const perLoser = (3 + evalResult.totalUnits) * 100;
  const scoreDelta = new Array<number>(seatCount).fill(0);

  if (fromSeat === null) {
    let gained = 0;
    for (let s = 0; s < seatCount; s++) {
      if (s === winner) continue;
      scoreDelta[s] = -perLoser;
      gained += perLoser;
    }
    scoreDelta[winner] = gained;
  } else {
    scoreDelta[fromSeat] = -perLoser;
    scoreDelta[winner] = perLoser;
  }

  return {
    kind: 'win',
    winner,
    fromSeat,
    winTile,
    totalUnits: evalResult.totalUnits,
    unitKind: 'tai',
    items: evalResult.items,
    doraCount: 0,
    scoreDelta,
    tenpaiSeats: [],
  };
}

function jp13BasePoints(han: number, isDealer: boolean): number {
  if (han <= 1) return isDealer ? 1500 : 1000;
  if (han === 2) return isDealer ? 3000 : 2000;
  if (han === 3) return isDealer ? 6000 : 4000;
  if (han <= 5) return isDealer ? 12000 : 8000;
  if (han <= 7) return isDealer ? 18000 : 12000;
  if (han <= 10) return isDealer ? 24000 : 16000;
  if (han <= 12) return isDealer ? 36000 : 24000;
  return isDealer ? 48000 : 32000;
}

const ceil100 = (n: number): number => Math.ceil(n / 100) * 100;

/** 日本 13 張立直簡化飜數零和結算 */
export function settleJp13Win(params: {
  winner: number;
  fromSeat: number | null;
  winTile: MahjongTileId;
  isDealer: boolean;
  evalResult: WinEvalResult;
  seatCount: number;
  dealer?: number;
}): MahjongWinResult {
  const { winner, fromSeat, winTile, isDealer, evalResult, seatCount, dealer = 0 } = params;
  const basePts = jp13BasePoints(evalResult.totalUnits, isDealer);
  const scoreDelta = new Array<number>(seatCount).fill(0);

  if (fromSeat === null) {
    let gained = 0;
    for (let s = 0; s < seatCount; s++) {
      if (s === winner) continue;
      const pay = isDealer
        ? ceil100(basePts / 3)
        : s === dealer
          ? ceil100(basePts / 2)
          : ceil100(basePts / 4);
      scoreDelta[s] = -pay;
      gained += pay;
    }
    scoreDelta[winner] = gained;
  } else {
    scoreDelta[fromSeat] = -basePts;
    scoreDelta[winner] = basePts;
  }

  return {
    kind: 'win',
    winner,
    fromSeat,
    winTile,
    totalUnits: evalResult.totalUnits,
    unitKind: 'han',
    items: evalResult.items,
    doraCount: evalResult.doraCount,
    scoreDelta,
    tenpaiSeats: [],
  };
}

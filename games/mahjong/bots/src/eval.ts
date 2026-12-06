import {
  MAHJONG_FACES,
  collectSeenIds,
  faceFromIndex,
  faceIndex,
  faceOf,
  isDragon,
  isHonor,
  isSimple,
  isTerminalOrHonor,
  nextDoraFace,
  numberOf,
  suitOf,
  type MahjongFace,
  type MahjongTileId,
  type MahjongWindFace,
} from '@platform/card-game-kit';
import {
  computeSeatWaits,
  isMenqing,
  type MahjongEvent,
  type MahjongView,
  type MeldEntry,
} from '@mahjong/rules';

interface SuitShape {
  m: number;
  t: number;
}

function addSuitShape(list: SuitShape[], m: number, t: number): void {
  for (const existing of list) {
    if (existing.m >= m && existing.t >= t) return;
  }
  for (let i = list.length - 1; i >= 0; i--) {
    if (m >= list[i]!.m && t >= list[i]!.t) {
      list.splice(i, 1);
    }
  }
  list.push({ m, t });
}

function solveSuitShapes(suitCounts: number[]): SuitShape[] {
  const shapes: SuitShape[] = [];

  const dfs = (idx: number, m: number, t: number): void => {
    while (idx < 9 && suitCounts[idx] === 0) idx++;
    if (idx >= 9) {
      addSuitShape(shapes, m, t);
      return;
    }

    const c = suitCounts[idx]!;
    // 刻子
    if (c >= 3) {
      suitCounts[idx]! -= 3;
      dfs(idx, m + 1, t);
      suitCounts[idx]! += 3;
    }
    // 順子
    if (idx <= 6 && suitCounts[idx + 1]! > 0 && suitCounts[idx + 2]! > 0) {
      suitCounts[idx]! -= 1;
      suitCounts[idx + 1]! -= 1;
      suitCounts[idx + 2]! -= 1;
      dfs(idx, m + 1, t);
      suitCounts[idx]! += 1;
      suitCounts[idx + 1]! += 1;
      suitCounts[idx + 2]! += 1;
    }
    // 對子搭子
    if (c >= 2) {
      suitCounts[idx]! -= 2;
      dfs(idx, m, t + 1);
      suitCounts[idx]! += 2;
    }
    // 兩面／邊張搭子
    if (idx <= 7 && suitCounts[idx + 1]! > 0) {
      suitCounts[idx]! -= 1;
      suitCounts[idx + 1]! -= 1;
      dfs(idx, m, t + 1);
      suitCounts[idx]! += 1;
      suitCounts[idx + 1]! += 1;
    }
    // 嵌張搭子
    if (idx <= 6 && suitCounts[idx + 2]! > 0) {
      suitCounts[idx]! -= 1;
      suitCounts[idx + 2]! -= 1;
      dfs(idx, m, t + 1);
      suitCounts[idx]! += 1;
      suitCounts[idx + 2]! += 1;
    }
    // 跳過孤張
    const saved = suitCounts[idx]!;
    suitCounts[idx] = 0;
    dfs(idx + 1, m, t);
    suitCounts[idx] = saved;
  };

  dfs(0, 0, 0);
  return shapes;
}

export function countsFromTiles(tiles: readonly MahjongTileId[]): number[] {
  const counts = new Array<number>(34).fill(0);
  for (const tile of tiles) {
    counts[faceIndex(faceOf(tile))]! += 1;
  }
  return counts;
}

/** 計算標準牌型（targetMelds 組面子＋1 組雀頭）的向聽數（-1=胡牌、0=聽牌） */
export function standardShanten(counts: readonly number[], targetMelds: number): number {
  const work = [...counts];
  let best = 2 * targetMelds;

  const evalWithoutPair = (hasPair: number): void => {
    const s0 = solveSuitShapes(work.slice(0, 9));
    const s1 = solveSuitShapes(work.slice(9, 18));
    const s2 = solveSuitShapes(work.slice(18, 27));
    let hm = 0;
    let ht = 0;
    for (let i = 27; i < 34; i++) {
      const c = work[i]!;
      if (c >= 3) hm += 1;
      else if (c === 2) ht += 1;
    }
    for (const a of s0) {
      for (const b of s1) {
        for (const c of s2) {
          const m = a.m + b.m + c.m + hm;
          const t = a.t + b.t + c.t + ht;
          const usedT = Math.min(t, Math.max(0, targetMelds - m));
          const sh = 2 * targetMelds - 2 * m - usedT - hasPair;
          if (sh < best) best = sh;
        }
      }
    }
  };

  evalWithoutPair(0);
  for (let i = 0; i < 34; i++) {
    if (work[i]! < 2) continue;
    work[i]! -= 2;
    evalWithoutPair(1);
    work[i]! += 2;
  }
  return best;
}

/** 計算日本 13 張七對子向聽數 */
export function sevenPairsShanten(counts: readonly number[]): number {
  let pairs = 0;
  let kinds = 0;
  for (let i = 0; i < 34; i++) {
    const c = counts[i]!;
    if (c >= 1) kinds += 1;
    if (c >= 2) pairs += 1;
  }
  return 6 - pairs + Math.max(0, 7 - kinds);
}

/** 計算目前手牌整體向聽數（支援 tw16 5 面子與 jp13 4 面子／七對子） */
export function computeHandShanten(
  tiles: readonly MahjongTileId[],
  melds: readonly MeldEntry[],
  ruleset: 'tw16' | 'jp13',
): number {
  const counts = countsFromTiles(tiles);
  const targetMelds = (ruleset === 'tw16' ? 5 : 4) - melds.length;
  let best = standardShanten(counts, targetMelds);
  if (ruleset === 'jp13' && melds.length === 0) {
    best = Math.min(best, sevenPairsShanten(counts));
  }
  return best;
}

/** 蒐集場上所有公開與自己可見的實體牌 ID，計算各面值尚餘未知張數（0..4） */
export function remainingCopiesByFace(
  view: MahjongView,
  events: readonly MahjongEvent[] | undefined,
): number[] {
  const seen = collectSeenIds(events, (ev) => {
    switch (ev.t) {
      case 'drew':
        return ev.tile;
      case 'discarded':
        return ev.tile;
      case 'claimed':
        return [...ev.tiles, ev.claimedTile];
      case 'kong':
        return ev.tiles;
      case 'won':
        return ev.winTile;
      default:
        return null;
    }
  });
  for (const t of view.hand ?? []) seen.add(t);
  for (const mList of view.melds) {
    for (const m of mList) {
      for (const t of m.tiles) seen.add(t);
    }
  }
  for (const river of view.discardsBySeat) {
    for (const t of river) seen.add(t);
  }
  for (const ind of view.doraIndicators) seen.add(ind);

  const rem = new Array<number>(34).fill(4);
  for (const id of seen) {
    const idx = faceIndex(faceOf(id));
    rem[idx] = Math.max(0, rem[idx]! - 1);
  }
  return rem;
}

/** 計算 13/16 張（或 3k+1 張）手牌能降低向聽數之有效進張總張數（Ukeire） */
export function computeUkeire(
  tiles: readonly MahjongTileId[],
  melds: readonly MeldEntry[],
  ruleset: 'tw16' | 'jp13',
  remainingByIdx: readonly number[],
): number {
  const counts = countsFromTiles(tiles);
  const targetMelds = (ruleset === 'tw16' ? 5 : 4) - melds.length;
  const baseShanten = computeHandShanten(tiles, melds, ruleset);
  if (baseShanten <= 0) {
    const waits = computeSeatWaits(tiles, melds, ruleset);
    return waits.reduce((sum, w) => sum + remainingByIdx[faceIndex(w)]!, 0);
  }

  let total = 0;
  const checkSeven = ruleset === 'jp13' && melds.length === 0;
  for (let i = 0; i < 34; i++) {
    const avail = remainingByIdx[i]!;
    if (avail <= 0 || counts[i]! >= 4) continue;
    counts[i]! += 1;
    let nextSh = standardShanten(counts, targetMelds);
    if (checkSeven) nextSh = Math.min(nextSh, sevenPairsShanten(counts));
    counts[i]! -= 1;
    if (nextSh < baseShanten) {
      total += avail;
    }
  }
  return total;
}

function isYakuhaiFace(
  face: MahjongFace,
  roundWind: MahjongWindFace,
  seatWind: MahjongWindFace,
): boolean {
  return isDragon(face) || face === roundWind || face === seatWind;
}

/** 檢查日本 13 張副露後是否仍保有明確有役路徑（役牌／斷么／混清一色／對對和） */
export function hasJp13OpenYakuPath(
  handAfterClaim: readonly MahjongTileId[],
  meldsAfterClaim: readonly MeldEntry[],
  roundWind: MahjongWindFace,
  seatWind: MahjongWindFace,
): boolean {
  if (isMenqing(meldsAfterClaim)) return true;

  // 1. 已有役牌刻子或手牌尚存役牌對子
  for (const m of meldsAfterClaim) {
    if (m.kind === 'chow') continue;
    if (isYakuhaiFace(faceOf(m.tiles[0]!), roundWind, seatWind)) return true;
  }
  const counts = countsFromTiles(handAfterClaim);
  for (let i = 27; i < 34; i++) {
    if (counts[i]! >= 2 && isYakuhaiFace(faceFromIndex(i), roundWind, seatWind)) {
      return true;
    }
  }

  // 2. 斷么九路徑：副露均為中張且手牌中么九不超過 2 張
  const openMelds = meldsAfterClaim.filter((m) => m.kind !== 'closedKong');
  const meldsAllSimple = openMelds.every((m) => m.tiles.every((t) => isSimple(t)));
  if (meldsAllSimple) {
    const nonSimples = handAfterClaim.filter((t) => !isSimple(t)).length;
    if (nonSimples <= 2) return true;
  }

  // 3. 混一色／清一色路徑：副露僅含單一數牌花色（或字牌），手牌亦高度集中於該花色
  const meldSuits = new Set<'m' | 'p' | 's'>();
  for (const m of meldsAfterClaim) {
    for (const t of m.tiles) {
      const s = suitOf(t);
      if (s !== 'z') meldSuits.add(s);
    }
  }
  if (meldSuits.size <= 1) {
    const targetSuit = [...meldSuits][0];
    const matchingOrHonor = handAfterClaim.filter((t) => {
      const s = suitOf(t);
      return s === 'z' || (targetSuit ? s === targetSuit : false);
    }).length;
    if (targetSuit && matchingOrHonor >= handAfterClaim.length - 1) return true;
  }

  // 4. 對對和路徑：所有已宣告副露皆為碰／槓，且手牌至少有 3 組對子或刻子
  if (meldsAfterClaim.every((m) => m.kind !== 'chow')) {
    let pairOrTriplet = 0;
    for (let i = 0; i < 34; i++) {
      if (counts[i]! >= 2) pairOrTriplet += 1;
    }
    if (pairOrTriplet >= 3) return true;
  }

  return false;
}

/** 評估手牌單張丟棄優先度（高分＝越該保留；低分＝越該打出） */
export function tileKeepScore(
  tile: MahjongTileId,
  hand: readonly MahjongTileId[],
  view: MahjongView,
  seat: number,
  remainingByIdx: readonly number[],
): number {
  const face = faceOf(tile);
  const idx = faceIndex(face);
  const counts = countsFromTiles(hand);
  const count = counts[idx]!;
  let score = 0;

  // 寶牌（jp13）高度保留
  if (view.ruleset === 'jp13') {
    for (const ind of view.doraIndicators) {
      if (face === nextDoraFace(ind)) score += 35;
    }
  }

  // 對子／刻子保留
  if (count >= 3) score += 45;
  else if (count === 2) score += 24;

  if (isHonor(face)) {
    const isYakuhai = isYakuhaiFace(face, view.roundWind, view.seatWinds[seat]!);
    if (isYakuhai) score += count >= 2 ? 32 : 8;
    else score -= 12;
    // 場上已見越多張越難成刻
    if (count === 1 && remainingByIdx[idx]! <= 1) score -= 20;
    return score;
  }

  const n = numberOf(face)!;
  const s = suitOf(face) as 'm' | 'p' | 's';
  const base = s === 'm' ? 0 : s === 'p' ? 9 : 18;
  const hasAdj1 = (n > 1 && counts[base + n - 2]! > 0) || (n < 9 && counts[base + n]! > 0);
  const hasAdj2 = (n > 2 && counts[base + n - 3]! > 0) || (n < 8 && counts[base + n + 1]! > 0);

  if (hasAdj1) score += 20;
  else if (hasAdj2) score += 10;

  // 中張牌價值高於邊緣么九（尤其斷么潛力）
  if (!isTerminalOrHonor(face)) score += 8;
  if (n === 1 || n === 9) score -= 8;

  // 清一色／混一色傾向加權
  const sameSuitCount = hand.filter((t) => suitOf(t) === s).length;
  if (sameSuitCount >= 7) score += 10;

  return score;
}

export function allFacesList(): readonly MahjongFace[] {
  return MAHJONG_FACES;
}

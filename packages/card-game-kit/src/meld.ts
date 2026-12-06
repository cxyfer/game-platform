import type { Pending, SeatId } from '@platform/game-sdk';
import {
  MAHJONG_FACES,
  faceFromIndex,
  faceIndex,
  faceOf,
  normalizeMahjongFace,
  numberOf,
  suitOf,
  type MahjongFace,
  type MahjongTileId,
} from './mahjong';
import { nextSeat, seatDistance, seatOrderFrom, type TurnDirection } from './turn';

/** 宣告副露種類 */
export type MeldKind = 'chow' | 'pong' | 'openKong' | 'closedKong' | 'addedKong';

export interface DeclaredMeldRef {
  kind: MeldKind;
  tiles: readonly MahjongTileId[];
}

export type HandMeldDecomposition =
  | { kind: 'triplet'; faces: [MahjongFace, MahjongFace, MahjongFace] }
  | { kind: 'sequence'; faces: [MahjongFace, MahjongFace, MahjongFace] };

export interface StandardHandDecomposition {
  pair: MahjongFace;
  melds: HandMeldDecomposition[];
}

export interface AddedKongCandidate {
  meldIndex: number;
  tile: MahjongTileId;
  face: MahjongFace;
}

export interface WaitingFacesOptions {
  /** 是否允許七對子（僅於 13 張手牌且 `meldCount === 4` 時適用）；預設 false */
  allowSevenPairs?: boolean;
  /** 單一面值最大張數上限（預設 4，避免已持 4 張同牌仍算第 5 張進張） */
  maxCopiesPerFace?: number;
}

/** 判斷是否為對子（2 張同面） */
export function isPair(tiles: readonly (MahjongFace | MahjongTileId)[]): boolean {
  if (tiles.length !== 2) return false;
  return normalizeMahjongFace(tiles[0]!) === normalizeMahjongFace(tiles[1]!);
}

/** 判斷是否為刻子（3 張同面） */
export function isTriplet(tiles: readonly (MahjongFace | MahjongTileId)[]): boolean {
  if (tiles.length !== 3) return false;
  const f0 = normalizeMahjongFace(tiles[0]!);
  return normalizeMahjongFace(tiles[1]!) === f0 && normalizeMahjongFace(tiles[2]!) === f0;
}

/** 判斷是否為槓子（4 張同面） */
export function isQuad(tiles: readonly (MahjongFace | MahjongTileId)[]): boolean {
  if (tiles.length !== 4) return false;
  const f0 = normalizeMahjongFace(tiles[0]!);
  return (
    normalizeMahjongFace(tiles[1]!) === f0 &&
    normalizeMahjongFace(tiles[2]!) === f0 &&
    normalizeMahjongFace(tiles[3]!) === f0
  );
}

/** 判斷是否為順子（同花色數牌連續 3 張，如 1m-2m-3m） */
export function isSequence(tiles: readonly (MahjongFace | MahjongTileId)[]): boolean {
  if (tiles.length !== 3) return false;
  const faces = tiles.map((t) => normalizeMahjongFace(t));
  const s0 = suitOf(faces[0]!);
  if (s0 === 'z') return false;
  if (suitOf(faces[1]!) !== s0 || suitOf(faces[2]!) !== s0) return false;
  const nums = faces.map((f) => numberOf(f)!).sort((a, b) => a - b);
  return nums[1] === nums[0]! + 1 && nums[2] === nums[1]! + 1;
}

/** 查詢他家棄牌時可執行明槓的手牌 3 張實體 ID；不可明槓時回傳 null */
export function findOpenKong(
  hand: readonly MahjongTileId[],
  discardTile: MahjongTileId,
): MahjongTileId[] | null {
  const target = faceOf(discardTile);
  const matched = hand.filter((t) => faceOf(t) === target);
  return matched.length >= 3 ? matched.slice(0, 3) : null;
}

/** 查詢手牌中所有可宣告暗槓的 4 張同面實體 ID 群組 */
export function findClosedKongs(hand: readonly MahjongTileId[]): MahjongTileId[][] {
  const byFace = new Map<MahjongFace, MahjongTileId[]>();
  for (const tile of hand) {
    const face = faceOf(tile);
    const list = byFace.get(face);
    if (list) list.push(tile);
    else byFace.set(face, [tile]);
  }
  const out: MahjongTileId[][] = [];
  for (const face of MAHJONG_FACES) {
    const list = byFace.get(face);
    if (list && list.length === 4) {
      out.push([...list]);
    }
  }
  return out;
}

/** 查詢手牌中可對既有碰牌升級為加槓的候選清單 */
export function findAddedKongs(
  hand: readonly MahjongTileId[],
  melds: readonly DeclaredMeldRef[],
): AddedKongCandidate[] {
  const out: AddedKongCandidate[] = [];
  for (let i = 0; i < melds.length; i++) {
    const meld = melds[i]!;
    if (meld.kind !== 'pong' || meld.tiles.length < 3) continue;
    const face = faceOf(meld.tiles[0]!);
    const match = hand.find((t) => faceOf(t) === face);
    if (match) {
      out.push({ meldIndex: i, tile: match, face });
    }
  }
  return out;
}

/** 查詢他家棄牌時可用於碰牌的手牌 2 張實體 ID；不可碰時回傳 null */
export function findPongOptions(
  hand: readonly MahjongTileId[],
  discardTile: MahjongTileId,
): MahjongTileId[] | null {
  const target = faceOf(discardTile);
  const matched = hand.filter((t) => faceOf(t) === target);
  return matched.length >= 2 ? matched.slice(0, 2) : null;
}

/** 查詢他家（通常為上家）棄牌時所有可組成順子的手牌兩張組合（去重同面值） */
export function findChowOptions(
  hand: readonly MahjongTileId[],
  discardTile: MahjongTileId,
): MahjongTileId[][] {
  const face = faceOf(discardTile);
  const suit = suitOf(face);
  if (suit === 'z') return [];
  const n = numberOf(face)!;

  const firstByFace = new Map<MahjongFace, MahjongTileId>();
  for (const t of hand) {
    const f = faceOf(t);
    if (!firstByFace.has(f)) firstByFace.set(f, t);
  }

  const patterns: Array<[number, number]> = [
    [n - 2, n - 1],
    [n - 1, n + 1],
    [n + 1, n + 2],
  ];
  const out: MahjongTileId[][] = [];
  for (const [a, b] of patterns) {
    if (a < 1 || b > 9) continue;
    const fa = `${a}${suit}` as MahjongFace;
    const fb = `${b}${suit}` as MahjongFace;
    const ta = firstByFace.get(fa);
    const tb = firstByFace.get(fb);
    if (ta && tb) out.push([ta, tb]);
  }
  return out;
}

function buildFaceCounts(faces: readonly (MahjongFace | MahjongTileId)[]): number[] {
  const counts = new Array<number>(34).fill(0);
  for (const item of faces) {
    counts[faceIndex(normalizeMahjongFace(item))]! += 1;
  }
  return counts;
}

/** 快速剪枝：字牌必須為 3 的倍數，各數牌花色總數亦必須為 3 的倍數 */
function passesMeldModuloCheck(counts: readonly number[]): boolean {
  for (let h = 27; h < 34; h++) {
    if (counts[h]! % 3 !== 0) return false;
  }
  for (let suitBase = 0; suitBase < 27; suitBase += 9) {
    let sum = 0;
    for (let k = 0; k < 9; k++) sum += counts[suitBase + k]!;
    if (sum % 3 !== 0) return false;
  }
  return true;
}

function canPartitionMelds(counts: number[], remainingMelds: number): boolean {
  if (remainingMelds === 0) return true;
  let i = 0;
  while (i < 34 && counts[i] === 0) i++;
  if (i === 34) return false;

  if (counts[i]! >= 3) {
    counts[i]! -= 3;
    const ok = canPartitionMelds(counts, remainingMelds - 1);
    counts[i]! += 3;
    if (ok) return true;
  }

  if (i < 27 && i % 9 <= 6 && counts[i + 1]! > 0 && counts[i + 2]! > 0) {
    counts[i]! -= 1;
    counts[i + 1]! -= 1;
    counts[i + 2]! -= 1;
    const ok = canPartitionMelds(counts, remainingMelds - 1);
    counts[i]! += 1;
    counts[i + 1]! += 1;
    counts[i + 2]! += 1;
    if (ok) return true;
  }

  return false;
}

function canWinStandardCounts(counts: number[], meldCount: number): boolean {
  if (!Number.isInteger(meldCount) || meldCount < 0) return false;
  let total = 0;
  for (let i = 0; i < 34; i++) total += counts[i]!;
  if (total !== meldCount * 3 + 2) return false;

  for (let pairIdx = 0; pairIdx < 34; pairIdx++) {
    if (counts[pairIdx]! < 2) continue;
    counts[pairIdx]! -= 2;
    const ok = passesMeldModuloCheck(counts) && canPartitionMelds(counts, meldCount);
    counts[pairIdx]! += 2;
    if (ok) return true;
  }
  return false;
}

function isSevenPairsCounts(counts: readonly number[]): boolean {
  let pairs = 0;
  for (let i = 0; i < 34; i++) {
    const c = counts[i]!;
    if (c === 0) continue;
    // 嚴格排除 4 張同牌拆成兩對
    if (c !== 2) return false;
    pairs += 1;
  }
  return pairs === 7;
}

/**
 * 判斷手牌是否符合標準胡牌牌型（`meldCount` 組面子 + 1 組對子）。
 * - 台灣 16 張麻將：`meldCount = 5 - declaredMelds.length`（門清為 5，總手牌 17 張）
 * - 日本 13 張麻將：`meldCount = 4 - declaredMelds.length`（門清為 4，總手牌 14 張）
 */
export function canWinStandardHand(
  faces: readonly (MahjongFace | MahjongTileId)[],
  meldCount: number,
): boolean {
  if (!Number.isInteger(meldCount) || meldCount < 0) return false;
  if (faces.length !== meldCount * 3 + 2) return false;
  const counts = buildFaceCounts(faces);
  return canWinStandardCounts(counts, meldCount);
}

/**
 * 列舉所有互異的標準胡牌分解（不重複相同面子多重集），供平胡／平和／一盃口／對對和等役種判定使用。
 */
export function decomposeStandardHand(
  faces: readonly (MahjongFace | MahjongTileId)[],
  meldCount: number,
): StandardHandDecomposition[] {
  if (!Number.isInteger(meldCount) || meldCount < 0) return [];
  if (faces.length !== meldCount * 3 + 2) return [];
  const counts = buildFaceCounts(faces);
  const results: StandardHandDecomposition[] = [];
  const acc: HandMeldDecomposition[] = [];

  const dfs = (remainingMelds: number, onlySeqAt: number, pairFace: MahjongFace): void => {
    if (remainingMelds === 0) {
      results.push({ pair: pairFace, melds: [...acc] });
      return;
    }
    let i = 0;
    while (i < 34 && counts[i] === 0) i++;
    if (i === 34) return;

    // 同一索引永遠先探索刻子再探索順子，防止相同多重集重複產出
    if (counts[i]! >= 3 && i !== onlySeqAt) {
      const f = faceFromIndex(i);
      counts[i]! -= 3;
      acc.push({ kind: 'triplet', faces: [f, f, f] });
      dfs(remainingMelds - 1, -1, pairFace);
      acc.pop();
      counts[i]! += 3;
    }

    if (i < 27 && i % 9 <= 6 && counts[i + 1]! > 0 && counts[i + 2]! > 0) {
      const f0 = faceFromIndex(i);
      const f1 = faceFromIndex(i + 1);
      const f2 = faceFromIndex(i + 2);
      counts[i]! -= 1;
      counts[i + 1]! -= 1;
      counts[i + 2]! -= 1;
      acc.push({ kind: 'sequence', faces: [f0, f1, f2] });
      dfs(remainingMelds - 1, i, pairFace);
      acc.pop();
      counts[i]! += 1;
      counts[i + 1]! += 1;
      counts[i + 2]! += 1;
    }
  };

  for (let pairIdx = 0; pairIdx < 34; pairIdx++) {
    if (counts[pairIdx]! < 2) continue;
    counts[pairIdx]! -= 2;
    if (passesMeldModuloCheck(counts)) {
      dfs(meldCount, -1, faceFromIndex(pairIdx));
    }
    counts[pairIdx]! += 2;
  }

  return results;
}

/** 判斷是否為七對子（14 張且為 7 組互異面值對子，排除 4 張同牌拆兩對） */
export function isSevenPairs(faces: readonly (MahjongFace | MahjongTileId)[]): boolean {
  if (faces.length !== 14) return false;
  return isSevenPairsCounts(buildFaceCounts(faces));
}

/**
 * 計算手牌的所有聽牌有效進張面值清單（依規範 34 面值排序）。
 * 支援標準 `meldCount` 面子＋1 對子與選用七對子（`allowSevenPairs`）。
 */
export function waitingFaces(
  handFaces: readonly (MahjongFace | MahjongTileId)[],
  meldCount: number,
  options?: WaitingFacesOptions,
): MahjongFace[] {
  if (!Number.isInteger(meldCount) || meldCount < 0) return [];
  const allowSevenPairs = options?.allowSevenPairs ?? false;
  const maxCopies = options?.maxCopiesPerFace ?? 4;
  const canTryStandard = handFaces.length === meldCount * 3 + 1;
  const canTrySevenPairs = allowSevenPairs && handFaces.length === 13;
  if (!canTryStandard && !canTrySevenPairs) return [];

  const counts = buildFaceCounts(handFaces);
  const waits: MahjongFace[] = [];

  for (let i = 0; i < 34; i++) {
    if (counts[i]! >= maxCopies) continue;
    counts[i]! += 1;
    const wins =
      (canTryStandard && canWinStandardCounts(counts, meldCount)) ||
      (canTrySevenPairs && isSevenPairsCounts(counts));
    counts[i]! -= 1;
    if (wins) waits.push(MAHJONG_FACES[i]!);
  }

  return waits;
}

// ---------------------------------------------------------------------------
// 棄牌後多人同時宣告優先權窗口（直接對映 SDK Pending window: 'response'）
// ---------------------------------------------------------------------------

export type ClaimKind = 'hu' | 'kong' | 'pong' | 'chow' | 'pass';

/** 優先權：胡 (3) > 槓／碰 (2) > 吃 (1) > 過 (0) */
export const CLAIM_PRIORITY: Readonly<Record<ClaimKind, number>> = {
  pass: 0,
  chow: 1,
  pong: 2,
  kong: 2,
  hu: 3,
} as const;

export interface ClaimSubmission<TPayload = unknown> {
  seat: SeatId;
  kind: ClaimKind;
  payload?: TPayload;
}

export interface ClaimWindowState<TTile = string, TPayload = unknown> {
  windowId: string;
  discarder: SeatId;
  tile: TTile;
  eligibleSeats: SeatId[];
  waitingSeats: SeatId[];
  /** 已提交緩衝區：窗口未結算前不得在 `view(s, viewer)` 公開給他家 */
  responses: Record<SeatId, ClaimSubmission<TPayload>>;
}

export interface OpenClaimWindowParams<TTile = string> {
  windowId: string;
  discarder: SeatId;
  tile: TTile;
  seatCount: number;
  /** 自訂需回應座位；省略時預設為棄牌者以外的所有座位（依輪轉順序） */
  eligibleSeats?: readonly SeatId[];
  direction?: TurnDirection;
}

export interface ClaimResolution<TPayload = unknown> {
  /** 勝出宣告；若全員過牌則為 null */
  winner: ClaimSubmission<TPayload> | null;
  /** 無人宣告時推算的下一順位座位 */
  nextSeat: SeatId;
}

/** 開啟棄牌同時回應窗口 */
export function openClaimWindow<TTile = string, TPayload = unknown>(
  params: OpenClaimWindowParams<TTile>,
): ClaimWindowState<TTile, TPayload> {
  const direction = params.direction ?? 'cw';
  const eligibleSeats = params.eligibleSeats
    ? [...params.eligibleSeats]
    : seatOrderFrom(params.discarder, params.seatCount, {
        direction,
        includeStart: false,
      });
  return {
    windowId: params.windowId,
    discarder: params.discarder,
    tile: params.tile,
    eligibleSeats,
    waitingSeats: [...eligibleSeats],
    responses: {},
  };
}

/** 記錄單一座位的宣告回應，不修改原窗口狀態 */
export function submitClaim<TTile = string, TPayload = unknown>(
  window: ClaimWindowState<TTile, TPayload>,
  submission: ClaimSubmission<TPayload>,
): ClaimWindowState<TTile, TPayload> {
  if (!window.waitingSeats.includes(submission.seat)) {
    throw new Error(`submitClaim: seat ${submission.seat} is not waiting in window ${window.windowId}`);
  }
  return {
    ...window,
    waitingSeats: window.waitingSeats.filter((s) => s !== submission.seat),
    responses: {
      ...window.responses,
      [submission.seat]: submission,
    },
  };
}

/** 是否所有待回應座位均已提交宣告 */
export function isClaimWindowReady<TTile = string, TPayload = unknown>(
  window: ClaimWindowState<TTile, TPayload>,
): boolean {
  return window.waitingSeats.length === 0;
}

/** 將尚未回應的座位映射為 SDK `Pending[]`（共享同一 `windowId` 與 `window: 'response'`） */
export function claimWindowPending<TTile = string, TPayload = unknown>(
  window: ClaimWindowState<TTile, TPayload>,
  kind = 'respond',
): Pending[] {
  return window.waitingSeats.map((seat) => ({
    seat,
    kind,
    window: 'response',
    windowId: window.windowId,
    timeoutClass: 'response',
  }));
}

/**
 * 結算同時回應窗口：
 * 依 `hu > kong/pong > chow` 比較優先權，同優先級依棄牌者起算順位（距離較近者）勝出；
 * 若全員過牌，`winner` 為 `null` 且 `nextSeat` 指向棄牌者的下一順位。
 */
export function resolveClaimWindow<TTile = string, TPayload = unknown>(
  window: ClaimWindowState<TTile, TPayload>,
  seatCount: number,
  options?: { direction?: TurnDirection },
): ClaimResolution<TPayload> {
  const direction = options?.direction ?? 'cw';
  let winner: ClaimSubmission<TPayload> | null = null;
  let winnerPriority = 0;
  let winnerDist = Infinity;

  for (const sub of Object.values(window.responses)) {
    const priority = CLAIM_PRIORITY[sub.kind];
    if (priority <= 0) continue;
    const dist = seatDistance(window.discarder, sub.seat, seatCount, direction);
    if (priority > winnerPriority || (priority === winnerPriority && dist < winnerDist)) {
      winner = sub;
      winnerPriority = priority;
      winnerDist = dist;
    }
  }

  return {
    winner,
    nextSeat: nextSeat(window.discarder, seatCount, direction),
  };
}

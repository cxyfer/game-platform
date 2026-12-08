import { z } from 'zod';

/** 麻將數牌花色：萬（m）、筒（p）、條（s） */
export type MahjongNumberSuit = 'm' | 'p' | 's';

/** 麻將完整花色分類：數牌 m/p/s 或字牌 z */
export type MahjongSuit = MahjongNumberSuit | 'z';

/** 風牌：東、南、西、北 */
export type MahjongWindFace = 'E' | 'S' | 'W' | 'N';

/** 三元牌：紅中（DR）、青發（DG）、白板（DW）——避免白板與西風 W 碰撞 */
export type MahjongDragonFace = 'DR' | 'DG' | 'DW';

export type MahjongHonorFace = MahjongWindFace | MahjongDragonFace;
export type MahjongNumberFace = `${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}${MahjongNumberSuit}`;
export type MahjongFace = MahjongNumberFace | MahjongHonorFace;

/** 同面四張牌之獨立實體識別符（`<face>#0`..`<face>#3`） */
export type MahjongTileId = `${MahjongFace}#${0 | 1 | 2 | 3}`;

export const MAHJONG_NUMBER_SUITS: readonly MahjongNumberSuit[] = ['m', 'p', 's'] as const;
export const MAHJONG_WIND_FACES: readonly MahjongWindFace[] = ['E', 'S', 'W', 'N'] as const;
export const MAHJONG_DRAGON_FACES: readonly MahjongDragonFace[] = ['DR', 'DG', 'DW'] as const;
export const MAHJONG_HONOR_FACES: readonly MahjongHonorFace[] = [...MAHJONG_WIND_FACES, ...MAHJONG_DRAGON_FACES] as const;

export const MAHJONG_NUMBER_FACES: readonly MahjongNumberFace[] = [
  '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m',
  '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p',
  '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s',
] as const;

/** 標準 34 種互異麻將面值（索引 0..33，供面子計數陣列與排序使用） */
export const MAHJONG_FACES: readonly MahjongFace[] = [
  ...MAHJONG_NUMBER_FACES,
  ...MAHJONG_HONOR_FACES,
] as const;

const FACE_TO_INDEX: ReadonlyMap<string, number> = new Map(
  MAHJONG_FACES.map((face, idx) => [face, idx]),
);

const TILE_ID_RE = /^([1-9][mps]|[ESWN]|D[RGW])#([0-3])$/;

export const mahjongFaceSchema: z.ZodType<MahjongFace> = z
  .string()
  .refine((v): v is MahjongFace => FACE_TO_INDEX.has(v), 'Invalid mahjong tile face');

export const mahjongTileIdSchema: z.ZodType<MahjongTileId> = z
  .string()
  .refine((v): v is MahjongTileId => TILE_ID_RE.test(v), 'Invalid mahjong tile ID');

export function isValidMahjongFace(face: string): face is MahjongFace {
  return FACE_TO_INDEX.has(face);
}

export function isValidMahjongTileId(id: string): id is MahjongTileId {
  return TILE_ID_RE.test(id);
}

/** 取得面值對應之 0..33 規範索引 */
export function faceIndex(face: MahjongFace): number {
  const idx = FACE_TO_INDEX.get(face);
  if (idx === undefined) throw new Error(`Invalid mahjong face: ${face}`);
  return idx;
}

/** 由 0..33 規範索引還原麻將面值 */
export function faceFromIndex(index: number): MahjongFace {
  const f = MAHJONG_FACES[index];
  if (!f) throw new Error(`Invalid mahjong face index: ${index}`);
  return f;
}

/** 由麻將實體識別符解析面值（例如 `'1m#2'` -> `'1m'`、`'DW#0'` -> `'DW'`） */
export function faceOf(id: string): MahjongFace {
  const m = TILE_ID_RE.exec(id);
  if (!m) throw new Error(`Invalid mahjong tile ID: ${id}`);
  return m[1] as MahjongFace;
}

/** 由麻將實體識別符解析複本編號（`0 | 1 | 2 | 3`） */
export function copyOf(id: string): 0 | 1 | 2 | 3 {
  const m = TILE_ID_RE.exec(id);
  if (!m) throw new Error(`Invalid mahjong tile ID: ${id}`);
  return Number(m[2]) as 0 | 1 | 2 | 3;
}

/** 將面值或實體識別符統一正規化為 `MahjongFace` */
export function normalizeMahjongFace(faceOrId: MahjongFace | MahjongTileId | string): MahjongFace {
  if (FACE_TO_INDEX.has(faceOrId)) return faceOrId as MahjongFace;
  return faceOf(faceOrId);
}

export function suitOf(faceOrId: MahjongFace | MahjongTileId): MahjongSuit {
  const face = normalizeMahjongFace(faceOrId);
  const last = face[face.length - 1];
  if (last === 'm' || last === 'p' || last === 's') return last;
  return 'z';
}

export function numberOf(faceOrId: MahjongFace | MahjongTileId): number | null {
  const face = normalizeMahjongFace(faceOrId);
  if (suitOf(face) === 'z') return null;
  return Number(face[0]);
}

export function isNumberTile(faceOrId: MahjongFace | MahjongTileId): boolean {
  return suitOf(faceOrId) !== 'z';
}

export function isHonor(faceOrId: MahjongFace | MahjongTileId): boolean {
  return suitOf(faceOrId) === 'z';
}

export function isWind(faceOrId: MahjongFace | MahjongTileId): boolean {
  const face = normalizeMahjongFace(faceOrId);
  return face === 'E' || face === 'S' || face === 'W' || face === 'N';
}

export function isDragon(faceOrId: MahjongFace | MahjongTileId): boolean {
  const face = normalizeMahjongFace(faceOrId);
  return face === 'DR' || face === 'DG' || face === 'DW';
}

/** 老頭牌：數牌 1 或 9 */
export function isTerminal(faceOrId: MahjongFace | MahjongTileId): boolean {
  const n = numberOf(faceOrId);
  return n === 1 || n === 9;
}

/** 么九牌：老頭牌（1/9）或字牌 */
export function isTerminalOrHonor(faceOrId: MahjongFace | MahjongTileId): boolean {
  return isTerminal(faceOrId) || isHonor(faceOrId);
}

/** 中張牌：數牌 2..8 */
export function isSimple(faceOrId: MahjongFace | MahjongTileId): boolean {
  const n = numberOf(faceOrId);
  return n !== null && n >= 2 && n <= 8;
}

/**
 * 依寶牌指示牌推算對應寶牌面值：
 * - 數牌：`1→2→…→9→1`
 * - 風牌：`E→S→W→N→E`
 * - 三元牌：`DW→DG→DR→DW`（白→發→中→白）
 */
export function nextDoraFace(indicator: MahjongFace | MahjongTileId): MahjongFace {
  const face = normalizeMahjongFace(indicator);
  const suit = suitOf(face);
  if (suit !== 'z') {
    const n = Number(face[0]);
    const next = n === 9 ? 1 : n + 1;
    return `${next}${suit}` as MahjongFace;
  }
  switch (face) {
    case 'E': return 'S';
    case 'S': return 'W';
    case 'W': return 'N';
    case 'N': return 'E';
    case 'DW': return 'DG';
    case 'DG': return 'DR';
    case 'DR': return 'DW';
    default:
      throw new Error(`Unexpected mahjong honor face: ${face}`);
  }
}

export interface CreateMahjongDeckOptions {
  /** 是否包含風牌與三元牌；true 為 136 張（預設）、false 為 108 張純數牌 */
  includeHonors?: boolean;
  /** 每種面值的張數（1..4，預設 4） */
  copies?: 1 | 2 | 3 | 4;
}

/** 建立麻將牌組（每張均具全域唯一實體識別符 `<face>#0..3`） */
export function createMahjongDeck(options?: CreateMahjongDeckOptions): MahjongTileId[] {
  const includeHonors = options?.includeHonors ?? true;
  const copies = options?.copies ?? 4;
  if (!Number.isInteger(copies) || copies < 1 || copies > 4) {
    throw new Error(`createMahjongDeck: copies must be 1..4, got ${copies}`);
  }
  const faces = includeHonors ? MAHJONG_FACES : MAHJONG_NUMBER_FACES;
  const out: MahjongTileId[] = [];
  for (const face of faces) {
    for (let c = 0; c < copies; c++) {
      out.push(`${face}#${c as 0 | 1 | 2 | 3}`);
    }
  }
  return out;
}

export function compareMahjongFaces(a: MahjongFace, b: MahjongFace): number {
  return faceIndex(a) - faceIndex(b);
}

export function compareMahjongTiles(a: MahjongTileId, b: MahjongTileId): number {
  const fDiff = faceIndex(faceOf(a)) - faceIndex(faceOf(b));
  return fDiff !== 0 ? fDiff : copyOf(a) - copyOf(b);
}

/** 依標準萬→筒→條→風→三元順序回傳排序後的新陣列，不修改原輸入 */
export function sortMahjongTiles(tiles: readonly MahjongTileId[]): MahjongTileId[] {
  return [...tiles].sort(compareMahjongTiles);
}

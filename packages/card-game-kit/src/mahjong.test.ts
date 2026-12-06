import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAHJONG_FACES,
  compareMahjongTiles,
  copyOf,
  createMahjongDeck,
  faceFromIndex,
  faceIndex,
  faceOf,
  isDragon,
  isHonor,
  isNumberTile,
  isSimple,
  isTerminal,
  isTerminalOrHonor,
  isValidMahjongFace,
  isValidMahjongTileId,
  isWind,
  mahjongFaceSchema,
  mahjongTileIdSchema,
  nextDoraFace,
  numberOf,
  sortMahjongTiles,
  suitOf,
} from './mahjong';

describe('mahjong（麻將牌組實體唯一性、面值解析與寶牌推進）', () => {
  it('[CARDKIT-01a] 136 張完整牌組與 108 張數牌組皆具全域唯一實體識別符且無字牌碰撞', () => {
    const full = createMahjongDeck();
    const suitsOnly = createMahjongDeck({ includeHonors: false });

    expect(MAHJONG_FACES).toHaveLength(34);
    expect(new Set(MAHJONG_FACES).size).toBe(34);
    expect(full).toHaveLength(136);
    expect(new Set(full).size).toBe(136);
    expect(suitsOnly).toHaveLength(108);
    expect(new Set(suitsOnly).size).toBe(108);

    // 一萬恰有 4 張互異實體 ID，公開其中 1 張不與其餘 3 張重複
    const oneMan = full.filter((id) => faceOf(id) === '1m');
    expect(oneMan).toEqual(['1m#0', '1m#1', '1m#2', '1m#3']);
    expect(oneMan.map((id) => copyOf(id))).toEqual([0, 1, 2, 3]);
    expect(oneMan.slice(1)).not.toContain(oneMan[0]);

    // 西風 W 與白板 DW 互不碰撞
    const west = full.filter((id) => faceOf(id) === 'W');
    const white = full.filter((id) => faceOf(id) === 'DW');
    expect(west).toEqual(['W#0', 'W#1', 'W#2', 'W#3']);
    expect(white).toEqual(['DW#0', 'DW#1', 'DW#2', 'DW#3']);
    expect(new Set([...west, ...white]).size).toBe(8);

    // 驗證所有 136 張牌的 schema 與分類函式
    for (const id of full) {
      expect(isValidMahjongTileId(id)).toBe(true);
      expect(mahjongTileIdSchema.safeParse(id).success).toBe(true);
      const f = faceOf(id);
      expect(isValidMahjongFace(f)).toBe(true);
      expect(mahjongFaceSchema.safeParse(f).success).toBe(true);
      expect(faceFromIndex(faceIndex(f))).toBe(f);
    }

    expect(isValidMahjongTileId('1m#4')).toBe(false);
    expect(isValidMahjongTileId('0m#0')).toBe(false);
    expect(isValidMahjongTileId('10m#0')).toBe(false);
    expect(isValidMahjongFace('R')).toBe(false);
  });

  it('[CARDKIT-01a] 牌種分類（數牌／么九／中張／字牌／風牌／三元牌）與寶牌指示牌推進正確', () => {
    expect(suitOf('1m#0')).toBe('m');
    expect(suitOf('5p')).toBe('p');
    expect(suitOf('9s#3')).toBe('s');
    expect(suitOf('E#1')).toBe('z');
    expect(suitOf('DW')).toBe('z');

    expect(numberOf('7s#2')).toBe(7);
    expect(numberOf('DR#0')).toBeNull();

    expect(isNumberTile('1m#0')).toBe(true);
    expect(isNumberTile('E#0')).toBe(false);

    expect(isTerminal('1m#0')).toBe(true);
    expect(isTerminal('9p')).toBe(true);
    expect(isTerminal('5s#1')).toBe(false);
    expect(isTerminal('E#0')).toBe(false);

    expect(isHonor('E#0')).toBe(true);
    expect(isHonor('DW#2')).toBe(true);
    expect(isHonor('1m#0')).toBe(false);

    expect(isWind('N#1')).toBe(true);
    expect(isWind('DR#0')).toBe(false);
    expect(isDragon('DG#0')).toBe(true);
    expect(isDragon('W#0')).toBe(false);

    expect(isSimple('2m#0')).toBe(true);
    expect(isSimple('8s')).toBe(true);
    expect(isSimple('1m#0')).toBe(false);
    expect(isSimple('9p#0')).toBe(false);
    expect(isSimple('W#0')).toBe(false);

    expect(isTerminalOrHonor('1m')).toBe(true);
    expect(isTerminalOrHonor('9s#2')).toBe(true);
    expect(isTerminalOrHonor('DR#1')).toBe(true);
    expect(isTerminalOrHonor('5p#0')).toBe(false);

    // 寶牌指示牌推進：數牌 1..9 循環、風牌 E→S→W→N→E、三元牌 DW→DG→DR→DW
    expect(nextDoraFace('1m#0')).toBe('2m');
    expect(nextDoraFace('9m')).toBe('1m');
    expect(nextDoraFace('9p#3')).toBe('1p');
    expect(nextDoraFace('9s')).toBe('1s');
    expect(nextDoraFace('E#0')).toBe('S');
    expect(nextDoraFace('S')).toBe('W');
    expect(nextDoraFace('W')).toBe('N');
    expect(nextDoraFace('N')).toBe('E');
    expect(nextDoraFace('DW#1')).toBe('DG');
    expect(nextDoraFace('DG')).toBe('DR');
    expect(nextDoraFace('DR')).toBe('DW');

    const sorted = sortMahjongTiles(['DW#2', '1m#3', '1m#0', 'E#1', '9s#0']);
    expect(sorted).toEqual(['1m#0', '1m#3', '9s#0', 'E#1', 'DW#2']);
    expect(compareMahjongTiles('1m#0', '1m#1')).toBeLessThan(0);
  });

  it('[CARDKIT-01a] fast-check 屬性測試：每種牌面的分類互斥完備且 nextDoraFace 循環回原面值', () => {
    fc.assert(
      fc.property(fc.constantFrom(...MAHJONG_FACES), (face) => {
        // 每張牌恰好是 simple / terminal / honor 三者之一
        const flags = [isSimple(face), isTerminal(face), isHonor(face)].filter(Boolean);
        expect(flags).toHaveLength(1);
        expect(isTerminalOrHonor(face)).toBe(!isSimple(face));

        // 循環週期：數牌 9 次、風牌 4 次、三元牌 3 次回到自身
        const period = isNumberTile(face) ? 9 : isWind(face) ? 4 : 3;
        let cur = face;
        for (let i = 0; i < period; i++) cur = nextDoraFace(cur);
        expect(cur).toBe(face);
      }),
    );
  });
});

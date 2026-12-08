import { normalizeMahjongFace, numberOf, suitOf, type MahjongFace, type MahjongTileId, type MahjongWindFace } from '@platform/card-game-kit';
import type { Locale } from '@platform/ui-kit';

const ZH_NUM = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;

export function formatMahjongTile(tileOrFace: MahjongTileId | MahjongFace, locale: Locale): string {
  const face = normalizeMahjongFace(tileOrFace);
  const s = suitOf(face);
  if (s !== 'z') {
    const n = numberOf(face)!;
    if (locale === 'zh-TW') {
      const suitName = s === 'm' ? '萬' : s === 'p' ? '筒' : '條';
      return `${ZH_NUM[n]}${suitName}`;
    }
    const suitCode = s === 'm' ? 'm' : s === 'p' ? 'p' : 's';
    return `${n}${suitCode}`;
  }
  if (locale === 'zh-TW') {
    switch (face) {
      case 'E': return '東';
      case 'S': return '南';
      case 'W': return '西';
      case 'N': return '北';
      case 'DR': return '紅中';
      case 'DG': return '青發';
      case 'DW': return '白板';
      default: return face;
    }
  }
  switch (face) {
    case 'E': return 'East';
    case 'S': return 'South';
    case 'W': return 'West';
    case 'N': return 'North';
    case 'DR': return 'Red';
    case 'DG': return 'Green';
    case 'DW': return 'White';
    default: return face;
  }
}

export function formatWind(wind: MahjongWindFace, locale: Locale): string {
  return formatMahjongTile(wind, locale);
}

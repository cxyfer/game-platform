import type { Locale } from '@platform/ui-kit';
import type { ReactElement } from 'react';
import {
  normalizeMahjongFace,
  numberOf,
  suitOf,
  type MahjongFace,
  type MahjongTileId,
} from '../mahjong';
import type { CardSize } from './PlayingCard';

export interface MahjongTileViewProps {
  /** 麻將牌實體 ID（`'1m#0'`、`'DW#2'`）或面值（`'1m'`、`'DW'`）；背面模式可省略 */
  tile?: MahjongTileId | MahjongFace;
  /** 是否顯示牌背（true 時絕不輸出任何牌面字樣或編碼） */
  faceDown?: boolean;
  size?: CardSize;
  selected?: boolean;
  disabled?: boolean;
  /** 橫置顯示（例如立直宣言牌或副露吃碰槓來源牌） */
  rotated?: boolean;
  /** 強調外框（例如剛摸入新牌或寶牌指示牌） */
  highlighted?: boolean;
  locale?: Locale;
  interactive?: boolean;
  onClick?: () => void;
  ariaLabel?: string;
  backLabel?: string;
  className?: string;
}

const ZH_NUMBERS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;

interface TileVisual {
  primary: string;
  secondary: string;
  toneClass: string;
  zhLabel: string;
  enLabel: string;
}

function describeMahjongFace(face: MahjongFace): TileVisual {
  const suit = suitOf(face);
  if (suit !== 'z') {
    const n = numberOf(face)!;
    if (suit === 'm') {
      return {
        primary: ZH_NUMBERS[n]!,
        secondary: '萬',
        toneClass: 'cgk-tile--m',
        zhLabel: `${ZH_NUMBERS[n]}萬`,
        enLabel: `${n} Man`,
      };
    }
    if (suit === 'p') {
      return {
        primary: String(n),
        secondary: '筒',
        toneClass: 'cgk-tile--p',
        zhLabel: `${ZH_NUMBERS[n]}筒`,
        enLabel: `${n} Pin`,
      };
    }
    return {
      primary: String(n),
      secondary: '條',
      toneClass: 'cgk-tile--s',
      zhLabel: `${ZH_NUMBERS[n]}條`,
      enLabel: `${n} Sou`,
    };
  }

  switch (face) {
    case 'E':
      return { primary: '東', secondary: 'E', toneClass: 'cgk-tile--wind', zhLabel: '東風', enLabel: 'East Wind' };
    case 'S':
      return { primary: '南', secondary: 'S', toneClass: 'cgk-tile--wind', zhLabel: '南風', enLabel: 'South Wind' };
    case 'W':
      return { primary: '西', secondary: 'W', toneClass: 'cgk-tile--wind', zhLabel: '西風', enLabel: 'West Wind' };
    case 'N':
      return { primary: '北', secondary: 'N', toneClass: 'cgk-tile--wind', zhLabel: '北風', enLabel: 'North Wind' };
    case 'DR':
      return { primary: '中', secondary: '紅', toneClass: 'cgk-tile--dr', zhLabel: '紅中', enLabel: 'Red Dragon' };
    case 'DG':
      return { primary: '發', secondary: '發', toneClass: 'cgk-tile--dg', zhLabel: '青發', enLabel: 'Green Dragon' };
    case 'DW':
      return { primary: '白', secondary: '白', toneClass: 'cgk-tile--dw', zhLabel: '白板', enLabel: 'White Dragon' };
    default:
      throw new Error(`Unexpected mahjong honor face: ${face}`);
  }
}

/** 麻將牌面／牌背元件（色彩＋中文牌面＋花色／簡碼雙重編碼） */
export function MahjongTileView({
  tile,
  faceDown = false,
  size = 'md',
  selected = false,
  disabled = false,
  rotated = false,
  highlighted = false,
  locale = 'zh-TW',
  interactive,
  onClick,
  ariaLabel,
  backLabel,
  className,
}: MahjongTileViewProps): ReactElement {
  const isInteractive = interactive ?? Boolean(onClick);
  const isBack = faceDown || !tile;
  const fallbackBackLabel = backLabel ?? (locale === 'zh-TW' ? '麻將牌背' : 'Mahjong tile back');

  if (isBack) {
    const cls = [
      'cgk-tile',
      'cgk-tile--back',
      `cgk-tile--${size}`,
      rotated ? 'cgk-tile--rotated' : '',
      highlighted ? 'cgk-tile--highlighted' : '',
      isInteractive ? 'cgk-tile--interactive' : '',
      selected ? 'is-selected' : '',
      disabled ? 'is-disabled' : '',
      className ?? '',
    ]
      .filter(Boolean)
      .join(' ');

    const inner = <span className="cgk-tile__back-face" aria-hidden="true" />;
    if (isInteractive) {
      return (
        <button
          type="button"
          className={cls}
          disabled={disabled}
          aria-pressed={selected}
          aria-label={ariaLabel ?? fallbackBackLabel}
          data-selected={selected ? 'true' : 'false'}
          onClick={disabled ? undefined : onClick}
        >
          {inner}
        </button>
      );
    }
    return (
      <span className={cls} role="img" aria-label={ariaLabel ?? fallbackBackLabel}>
        {inner}
      </span>
    );
  }

  const face = normalizeMahjongFace(tile);
  const visual = describeMahjongFace(face);
  const computedLabel = ariaLabel ?? (locale === 'zh-TW' ? visual.zhLabel : visual.enLabel);

  const cls = [
    'cgk-tile',
    visual.toneClass,
    `cgk-tile--${size}`,
    rotated ? 'cgk-tile--rotated' : '',
    highlighted ? 'cgk-tile--highlighted' : '',
    isInteractive ? 'cgk-tile--interactive' : '',
    selected ? 'is-selected' : '',
    disabled ? 'is-disabled' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      <span className="cgk-tile__primary" aria-hidden="true">
        {visual.primary}
      </span>
      <span className="cgk-tile__secondary" aria-hidden="true">
        {visual.secondary}
      </span>
    </>
  );

  if (isInteractive) {
    return (
      <button
        type="button"
        className={cls}
        disabled={disabled}
        aria-pressed={selected}
        aria-label={computedLabel}
        data-tile-face={face}
        data-selected={selected ? 'true' : 'false'}
        onClick={disabled ? undefined : onClick}
      >
        {content}
      </button>
    );
  }

  return (
    <span className={cls} role="img" aria-label={computedLabel} data-tile-face={face}>
      {content}
    </span>
  );
}

import type { ReactElement } from 'react';
import { parseCardId, type CardId, type CardSuit } from '../deck';

export type CardSize = 'sm' | 'md' | 'lg';

export interface PlayingCardProps {
  /** 實體撲克牌識別符（例如 `'SA'`、`'H10'`、`'JK2'`、`'0:C3'`）；背面模式可省略 */
  card?: CardId;
  /** 是否顯示牌背（true 時絕不輸出任何牌面文字或花色，確保隱藏資訊不洩漏） */
  faceDown?: boolean;
  size?: CardSize;
  selected?: boolean;
  disabled?: boolean;
  /** 是否以可互動 `<button>` 呈現（傳入 `onClick` 時自動啟用） */
  interactive?: boolean;
  onClick?: () => void;
  ariaLabel?: string;
  backLabel?: string;
  className?: string;
}

const SUIT_META: Readonly<Record<CardSuit, { symbol: string; tone: 'red' | 'black'; name: string }>> = {
  S: { symbol: '♠', tone: 'black', name: 'Spades' },
  H: { symbol: '♥', tone: 'red', name: 'Hearts' },
  D: { symbol: '♦', tone: 'red', name: 'Diamonds' },
  C: { symbol: '♣', tone: 'black', name: 'Clubs' },
};

/** 撲克牌面／牌背元件（色彩＋花色符號＋點數雙重編碼，滿足無障礙與色覺友善） */
export function PlayingCard({
  card,
  faceDown = false,
  size = 'md',
  selected = false,
  disabled = false,
  interactive,
  onClick,
  ariaLabel,
  backLabel = 'Card back',
  className,
}: PlayingCardProps): ReactElement {
  const isInteractive = interactive ?? Boolean(onClick);
  const isBack = faceDown || !card;

  if (isBack) {
    const cls = [
      'cgk-card',
      'cgk-card--back',
      `cgk-card--${size}`,
      isInteractive ? 'cgk-card--interactive' : '',
      selected ? 'is-selected' : '',
      disabled ? 'is-disabled' : '',
      className ?? '',
    ]
      .filter(Boolean)
      .join(' ');

    const inner = <span className="cgk-card__pattern" aria-hidden="true" />;
    if (isInteractive) {
      return (
        <button
          type="button"
          className={cls}
          disabled={disabled}
          aria-pressed={selected}
          aria-label={ariaLabel ?? backLabel}
          data-selected={selected ? 'true' : 'false'}
          onClick={disabled ? undefined : onClick}
        >
          {inner}
        </button>
      );
    }
    return (
      <span className={cls} role="img" aria-label={ariaLabel ?? backLabel}>
        {inner}
      </span>
    );
  }

  const parsed = parseCardId(card);
  const toneClass = parsed.isJoker
    ? parsed.joker === 'JK2'
      ? 'cgk-card--joker-red cgk-card--red'
      : 'cgk-card--joker-black cgk-card--black'
    : `cgk-card--${SUIT_META[parsed.suit!].tone}`;

  const suitSymbol = parsed.isJoker ? '★' : SUIT_META[parsed.suit!].symbol;
  const rankText = parsed.isJoker ? 'JOKER' : parsed.rank!;
  const computedLabel =
    ariaLabel ??
    (parsed.isJoker
      ? parsed.joker === 'JK2'
        ? 'Red Joker'
        : 'Black Joker'
      : `${SUIT_META[parsed.suit!].name} ${parsed.rank} (${suitSymbol}${parsed.rank})`);

  const cls = [
    'cgk-card',
    toneClass,
    `cgk-card--${size}`,
    isInteractive ? 'cgk-card--interactive' : '',
    selected ? 'is-selected' : '',
    disabled ? 'is-disabled' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      <span className="cgk-card__corner cgk-card__corner--tl" aria-hidden="true">
        <span className="cgk-card__rank">{rankText}</span>
        <span className="cgk-card__suit">{suitSymbol}</span>
      </span>
      <span className="cgk-card__pip" aria-hidden="true">
        {suitSymbol}
      </span>
      <span className="cgk-card__corner cgk-card__corner--br" aria-hidden="true">
        <span className="cgk-card__rank">{rankText}</span>
        <span className="cgk-card__suit">{suitSymbol}</span>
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
        data-card-face={parsed.face}
        data-selected={selected ? 'true' : 'false'}
        onClick={disabled ? undefined : onClick}
      >
        {content}
      </button>
    );
  }

  return (
    <span
      className={cls}
      role="img"
      aria-label={computedLabel}
      data-card-face={parsed.face}
    >
      {content}
    </span>
  );
}

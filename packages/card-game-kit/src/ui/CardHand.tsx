import type { Locale } from '@platform/ui-kit';
import type { ReactElement } from 'react';
import type { MahjongFace, MahjongTileId } from '../mahjong';
import { MahjongTileView } from './MahjongTileView';
import { PlayingCard, type CardSize } from './PlayingCard';

export type HandSelectMode = 'single' | 'multi';

export interface CardHandProps {
  /** 己方（或明手）手牌之實體識別符清單 */
  cards: readonly string[];
  /** 牌張種類：`'card'`（撲克，預設）或 `'mahjong'`（麻將） */
  kind?: 'card' | 'mahjong';
  /** 選取模式：`'single'`（單選，預設）或 `'multi'`（多選） */
  mode?: HandSelectMode;
  /** 目前已選中之牌張實體 ID 清單 */
  selected?: readonly string[];
  /** 選取集合變更時觸發 */
  onChange?: (nextSelected: string[]) => void;
  /** 單張點擊時額外觸發之回呼（選用） */
  onCardClick?: (cardId: string) => void;
  /** 個別停用（不可出）的牌張實體 ID 清單或集合 */
  disabledCards?: readonly string[] | ReadonlySet<string>;
  /** 自訂單張停用判斷函式 */
  isCardDisabled?: (cardId: string) => boolean;
  /** 停用整個手牌區（例如非己方回合或重播模式） */
  disabled?: boolean;
  /** 對手暗牌模式：設定大於 0 時僅呈現對應張數之牌背與張數徽章，絕不渲染 `cards` */
  faceDownCount?: number;
  /** 對手暗牌模式最多渲染幾張牌背視覺（避免過寬，預設 13） */
  maxVisibleBacks?: number;
  /** 將最後一張牌向右稍微分開（麻將新摸張慣用版面） */
  separatedLast?: boolean;
  size?: CardSize;
  locale?: Locale;
  /** 無障礙手牌區標籤 */
  label?: string;
  className?: string;
}

/**
 * 純函式手牌選取切換邏輯：
 * - `'multi'`：已選中則移除，未選中則加入；
 * - `'single'`：已為唯一選中則取消（回傳 `[]`），否則替換為 `[cardId]`。
 */
export function toggleHandSelection(
  current: readonly string[],
  cardId: string,
  mode: HandSelectMode,
): string[] {
  if (mode === 'single') {
    return current.length === 1 && current[0] === cardId ? [] : [cardId];
  }
  return current.includes(cardId)
    ? current.filter((id) => id !== cardId)
    : [...current, cardId];
}

/** 互動手牌區（支援撲克與麻將、單選與多選、個別停用牌、鍵盤無障礙與對手牌背隱藏呈現） */
export function CardHand({
  cards,
  kind = 'card',
  mode = 'single',
  selected = [],
  onChange,
  onCardClick,
  disabledCards,
  isCardDisabled,
  disabled = false,
  faceDownCount,
  maxVisibleBacks = 13,
  separatedLast = false,
  size = 'md',
  locale = 'zh-TW',
  label,
  className,
}: CardHandProps): ReactElement {
  if (faceDownCount !== undefined) {
    const visibleCount = Math.min(Math.max(0, faceDownCount), maxVisibleBacks);
    const cls = [
      'cgk-hand',
      'cgk-hand--hidden',
      `cgk-hand--${kind}`,
      className ?? '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div className={cls} role="group" aria-label={label}>
        <div className="cgk-hand__backs" aria-hidden="true">
          {Array.from({ length: visibleCount }, (_, idx) =>
            kind === 'mahjong' ? (
              <MahjongTileView key={idx} faceDown size="sm" locale={locale} />
            ) : (
              <PlayingCard key={idx} faceDown size="sm" />
            ),
          )}
        </div>
        <span className="cgk-hand__count" aria-label={label ? `${label}: ${faceDownCount}` : String(faceDownCount)}>
          {faceDownCount}
        </span>
      </div>
    );
  }

  const selectedSet = new Set(selected);
  const disabledSet =
    disabledCards instanceof Set
      ? disabledCards
      : disabledCards
        ? new Set(disabledCards)
        : null;
  const interactive = Boolean(onChange || onCardClick);

  const handleToggle = (cardId: string) => {
    if (disabled) return;
    if (disabledSet?.has(cardId) || isCardDisabled?.(cardId)) return;
    if (onChange) {
      onChange(toggleHandSelection(selected, cardId, mode));
    }
    onCardClick?.(cardId);
  };

  const cls = [
    'cgk-hand',
    `cgk-hand--${kind}`,
    `cgk-hand--${mode}`,
    disabled ? 'is-disabled' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={cls} role="group" aria-label={label}>
      {cards.map((cardId, idx) => {
        const isSelected = selectedSet.has(cardId);
        const itemDisabled =
          disabled || Boolean(disabledSet?.has(cardId)) || Boolean(isCardDisabled?.(cardId));
        const isSeparated = separatedLast && idx === cards.length - 1 && cards.length > 1;
        const itemCls = `cgk-hand__item${isSeparated ? ' cgk-hand__item--separated' : ''}`;

        return (
          <div key={cardId} className={itemCls}>
            {kind === 'mahjong' ? (
              <MahjongTileView
                tile={cardId as MahjongTileId | MahjongFace}
                size={size}
                locale={locale}
                selected={isSelected}
                disabled={itemDisabled}
                interactive={interactive}
                highlighted={isSeparated}
                onClick={interactive ? () => handleToggle(cardId) : undefined}
              />
            ) : (
              <PlayingCard
                card={cardId}
                size={size}
                selected={isSelected}
                disabled={itemDisabled}
                interactive={interactive}
                onClick={interactive ? () => handleToggle(cardId) : undefined}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

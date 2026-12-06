import type { MahjongView } from '@mahjong/rules';
import { MahjongTileView } from '@platform/card-game-kit/ui';
import type { Outcome } from '@platform/game-sdk';
import { Badge, type Locale, type ResultsSummarySeat, type TableProps } from '@platform/ui-kit';
import { formatMahjongTile } from './format';

export interface MahjongResultsSummaryProps {
  outcome: Outcome;
  seats: ResultsSummarySeat[];
  view?: MahjongView;
  locale: Locale;
  t: TableProps['t'];
}

export function ResultsSummary({ outcome, seats, view, locale, t }: MahjongResultsSummaryProps) {
  const nameOf = (seat: number) => seats.find((s) => s.seat === seat)?.name ?? `#${seat + 1}`;
  const res = view?.result;

  if (!res) {
    return <p className="mj-results__summary">{t(outcome.summaryKey)}</p>;
  }

  if (res.kind === 'draw') {
    const tenpaiText =
      res.tenpaiSeats.length > 0
        ? t('mahjong.label.tenpaiList', { names: res.tenpaiSeats.map(nameOf).join('、') })
        : t('mahjong.label.tenpaiNone');
    return (
      <div className="mj-results">
        <p className="mj-results__summary">{t(outcome.summaryKey)}</p>
        {view?.ruleset === 'jp13' && <p className="mj-results__tenpai">{tenpaiText}</p>}
      </div>
    );
  }

  const winner = res.winner!;
  const revealed = view?.revealedHands[winner] ?? [];
  const winTile = res.winTile;
  const unitLabel = t(`mahjong.label.unit.${res.unitKind}`);

  return (
    <div className="mj-results">
      <p className="mj-results__summary">{t(outcome.summaryKey)}</p>
      {winTile && (
        <p className="mj-results__headline">
          {t('mahjong.label.winningHand', {
            name: nameOf(winner),
            tile: formatMahjongTile(winTile, locale),
          })}
        </p>
      )}
      {revealed.length > 0 && (
        <div className="mj-results__hand">
          {revealed.map((tile) => (
            <MahjongTileView
              key={tile}
              tile={tile}
              size="sm"
              locale={locale}
              highlighted={tile === winTile}
            />
          ))}
        </div>
      )}
      <div className="mj-results__items">
        {res.items.map((item, idx) => (
          <Badge key={`${item.key}-${idx}`} tone={item.key === 'dora' ? 'amber' : 'brass'}>
            {t(`mahjong.scoreItem.${item.key}`)} +{item.units}
          </Badge>
        ))}
        <Badge tone="ok">
          {t('mahjong.label.scoreTotal', { n: res.totalUnits, unit: unitLabel })}
        </Badge>
      </div>
    </div>
  );
}

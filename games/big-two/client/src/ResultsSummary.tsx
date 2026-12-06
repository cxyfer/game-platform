import type { Outcome } from '@platform/game-sdk';
import type { Locale, ResultsSummarySeat, TableProps } from '@platform/ui-kit';
import type { BigTwoView } from '@big-two/rules';
import type { ReactElement } from 'react';

export interface BigTwoResultsSummaryProps {
  outcome: Outcome;
  seats: ResultsSummarySeat[];
  view?: BigTwoView;
  locale: Locale;
  t: TableProps['t'];
}

function formatSigned(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

export function ResultsSummary({ outcome, seats, t }: BigTwoResultsSummaryProps): ReactElement {
  const nameOf = (seat: number) => seats.find((s) => s.seat === seat)?.name ?? `#${seat + 1}`;
  const winner = outcome.seats.find((s) => s.result === 'win');

  return (
    <div className="b2-results">
      {winner && (
        <p className="b2-results__winner">
          {t('big-two.label.winner', { name: nameOf(winner.seat) })}
        </p>
      )}
      <ul className="b2-results__list">
        {outcome.seats.map((entry) => {
          const stat = outcome.stats?.[entry.seat];
          const score = typeof stat?.score === 'number' ? stat.score : 0;
          const cardsLeft = typeof stat?.cardsLeft === 'number' ? stat.cardsLeft : 0;
          return (
            <li
              key={entry.seat}
              className={`b2-results__row${entry.result === 'win' ? ' is-winner' : ''}`}
            >
              <span className="b2-results__name">{nameOf(entry.seat)}</span>
              <span className="b2-results__cards">
                {t('big-two.label.cards', { n: cardsLeft })}
              </span>
              <span
                className={`b2-results__score${score > 0 ? ' is-pos' : score < 0 ? ' is-neg' : ''}`}
              >
                {formatSigned(score)}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="b2-results__note">{t('big-two.label.penaltyNote')}</p>
    </div>
  );
}

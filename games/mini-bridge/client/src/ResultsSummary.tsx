import { computeBridgeScore, type MiniBridgeView } from '@mini-bridge/rules';
import type { Outcome } from '@platform/game-sdk';
import { Badge, type Locale, type ResultsSummarySeat, type TableProps } from '@platform/ui-kit';
import { formatContractLabel } from './format';

export interface MiniBridgeResultsSummaryProps {
  outcome: Outcome;
  seats: ResultsSummarySeat[];
  view?: MiniBridgeView;
  locale: Locale;
  t: TableProps['t'];
}

export function ResultsSummary({ outcome, view, t }: MiniBridgeResultsSummaryProps) {
  const contract = view?.contract;
  if (!contract || !view) {
    return <p className="mb-results__headline">{t(outcome.summaryKey)}</p>;
  }

  const tricks = view.tricksWon[view.declaringTeam];
  const score = computeBridgeScore(contract.trump, contract.level, view.declaringTeam, tricks);
  const contractLabel = formatContractLabel(contract.trump, contract.targetTricks);
  const declaringTotal = score.teamScores[view.declaringTeam];

  return (
    <div className="mb-results">
      <div className="mb-results__head">
        <Badge tone={score.made ? 'ok' : 'danger'}>{t(outcome.summaryKey)}</Badge>
        <Badge tone="brass">{t(`mini-bridge.team.${view.declaringTeam}`)}</Badge>
      </div>
      <p className="mb-results__meta">
        <span>{t('mini-bridge.results.contract', { contract: contractLabel, target: contract.targetTricks })}</span>
        <span> · </span>
        <span>{t('mini-bridge.results.tricks', { won: tricks })}</span>
      </p>
      <p className="mb-results__breakdown">
        {score.made
          ? t('mini-bridge.results.breakdownMade', {
              trickPts: score.trickPts,
              bonus: score.bonus,
              total: declaringTotal,
            })
          : t('mini-bridge.results.breakdownDown', {
              down: contract.targetTricks - tricks,
              penalty: score.penalty,
            })}
      </p>
    </div>
  );
}

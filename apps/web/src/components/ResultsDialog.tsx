import type { Outcome } from '@platform/game-sdk';
import { Badge, Button, Dialog } from '@platform/ui-kit';
import { GAME_CLIENTS } from '../games';
import { useLocale, useT } from '../i18n';
import { navigate } from '../lib/router';
import { useStore, type MatchEnd, type MatchState } from '../state/store';

/**
 * 結算（PRD U7、PKG-06b）：依遊戲宣告的 statKeys 動態呈現各座位統計，並支援遊戲自訂 ResultsSummary 插槽與積分變化。
 */
export function ResultsDialog({ end, match, isHost, onClose, onRematch }: { end: MatchEnd; match: MatchState | null; isHost: boolean; onClose: () => void; onRematch: () => void }) {
  const t = useT();
  const me = useStore((s) => s.me);
  const config = useStore((s) => s.config);
  const outcome = end.outcome as Outcome | null;
  const seats = match?.seats ?? [];
  const nameOf = (seat: number) => seats.find((s) => s.seat === seat)?.name ?? `#${seat + 1}`;
  const userOf = (seat: number) => seats.find((s) => s.seat === seat)?.userId ?? null;
  const rating = (userId: string | null) => (userId ? end.ratings?.find((r) => r.userId === userId) : undefined);
  const locale = useLocale();
  const client = GAME_CLIENTS[match?.gameId ?? ''];
  const statKeys = config?.games.find((g) => g.id === match?.gameId)?.statKeys ?? [];
  const formatValue = (key: string, kind: 'category' | 'number', raw: unknown): string => {
    if (raw === undefined || raw === null) return '—';
    if (kind === 'number' && typeof raw === 'number') {
      const formatted = client?.formatStat?.(key, raw, locale);
      return formatted !== undefined && formatted !== String(raw) ? formatted : raw.toLocaleString(locale);
    }
    return client?.formatStat?.(key, raw as string | number, locale) ?? String(raw);
  };

  return (
    <Dialog
      open
      wide
      onClose={onClose}
      title={end.status === 'aborted' ? t('match.aborted') : t('match.results')}
      footer={
        <>
          <Button onClick={() => navigate(`/replay/${end.matchId}`)}>{t('match.viewReplay')}</Button>
          {isHost && (
            <Button variant="primary" onClick={onRematch}>
              {t('room.rematch')}
            </Button>
          )}
          <Button onClick={onClose}>{t('match.backToRoom')}</Button>
        </>
      }
    >
      {outcome && (
        <>
          {client?.ResultsSummary ? (
            <client.ResultsSummary outcome={outcome} seats={seats} view={match?.view} locale={locale} t={t} />
          ) : (
            <p className="results__summary">{t(outcome.summaryKey)}</p>
          )}
          <table className="table results__table">
            <thead>
              <tr>
                <th>#</th>
                <th>{t('leaderboard.player')}</th>
                {statKeys.map((k) => (
                  <th key={k.key} className={k.kind === 'number' ? 'num' : undefined}>
                    {t(k.labelKey)}
                  </th>
                ))}
                <th />
                {end.ratings && <th>{t('match.rating')}</th>}
              </tr>
            </thead>
            <tbody>
              {[...outcome.seats]
                .sort((a, b) => (a.result === b.result ? a.seat - b.seat : a.result === 'win' ? -1 : 1))
                .map((o) => {
                  const st = outcome.stats?.[o.seat] ?? {};
                  const r = rating(userOf(o.seat));
                  return (
                    <tr key={o.seat} className={o.result === 'win' ? 'is-win' : ''}>
                      <td>{o.seat + 1}</td>
                      <td>
                        {nameOf(o.seat)} {userOf(o.seat) === me?.id && <Badge tone="brass">{t('common.you')}</Badge>}
                      </td>
                      {statKeys.map((k) => (
                        <td key={k.key} className={k.kind === 'number' ? 'num' : undefined}>
                          {formatValue(k.key, k.kind, st[k.key])}
                        </td>
                      ))}
                      <td>
                        <Badge tone={o.result === 'win' ? 'ok' : o.result === 'draw' ? 'neutral' : 'danger'}>{t(`match.result.${o.result}`)}</Badge>
                      </td>
                      {end.ratings && (
                        <td className="num">
                          {r ? (
                            <>
                              {r.before} → <b>{r.after}</b> ({r.after - r.before >= 0 ? '+' : ''}
                              {r.after - r.before}){r.provisional && <> · {t('match.provisional')}</>}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </>
      )}
      {/* 本局解鎖的成就（ACH-10）：只含自己的 */}
      {end.achievements.length > 0 && (
        <div className="results__achievements">
          <h3>{t('match.achievements')}</h3>
          <ul className="ach__tiers">
            {end.achievements.map((a) => (
              <li key={`${a.achievementId}#${a.tier}`} className="ach__tier is-unlocked">
                {t(a.nameKey)} · {t('ach.tier', { n: a.tier })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}

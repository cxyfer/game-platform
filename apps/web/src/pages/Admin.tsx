import type { PublicConfig } from '@platform/protocol';
import { Badge, Button, Dialog, Field, Panel, Select } from '@platform/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import { GAME_CLIENTS, pickGame, rankedGames } from '../games';
import { useLocale, useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { Link, useLocation } from '../lib/router';
import { setState, toast, useStore } from '../state/store';

interface ReportRow {
  id: string;
  reporter_id: string;
  target_user_id: string;
  target_name: string | null;
  match_id: string | null;
  reason: string;
  status: string;
  created_at: number;
  message_text: string | null;
  banned: boolean;
}

interface Stats {
  matches: number;
  rooms: number;
  connections: number;
  bots: { workers: number; busy: number; queued: number } | null;
}

/** 最小管理頁（P-ADM-01～03）：檢舉列表、停權、賽季切換、伺服器狀態 */
export function Admin() {
  const t = useT();
  const locale = useLocale();
  const me = useStore((s) => s.me)!;
  const config = useStore((s) => s.config)!;
  const { search } = useLocation();
  const [reports, setReports] = useState<ReportRow[] | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [confirmSeason, setConfirmSeason] = useState(false);
  const [selectedGameId, setSelectedGameId] = useState<string>(() => search.get('gameId') ?? search.get('game') ?? '');
  const fail = (e: unknown) => toast(t(e instanceof ApiError ? e.messageKey : 'platform.err.internal'), 'error');

  const load = useCallback(() => {
    api<ReportRow[]>('GET', '/api/admin/reports').then(setReports, fail);
    api<Stats>('GET', '/api/admin/stats').then(setStats, () => undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (me.role === 'admin') load();
  }, [me.role, load]);

  if (me.role !== 'admin') return <p className="page">{t('admin.forbidden')}</p>;

  const ban = (userId: string, banned: boolean) =>
    api('POST', `/api/admin/users/${encodeURIComponent(userId)}/ban`, { banned }).then(() => {
      toast(t(banned ? 'admin.banned' : 'admin.unban'), 'ok');
      load();
    }, fail);

  const ranked = rankedGames(config.games);
  const game = pickGame(ranked, selectedGameId);
  const gameName = (id: string) => {
    const client = GAME_CLIENTS[id];
    return client ? t(client.nameKey) : id;
  };

  return (
    <div className="page admin">
      <h1>{t('admin.title')}</h1>
      <div className="profile__grid">
        <Panel title={t('admin.stats')} actions={<Button size="sm" variant="ghost" onClick={load}>↻</Button>}>
          {stats ? (
            <dl className="stats">
              <div>
                <dt>{t('admin.stats.matches')}</dt>
                <dd>{stats.matches}</dd>
              </div>
              <div>
                <dt>{t('admin.stats.rooms')}</dt>
                <dd>{stats.rooms}</dd>
              </div>
              <div>
                <dt>{t('admin.stats.connections')}</dt>
                <dd>{stats.connections}</dd>
              </div>
              {stats.bots && (
                <div>
                  <dt>{t('admin.stats.bots')}</dt>
                  <dd>
                    {stats.bots.busy}/{stats.bots.workers}
                    {stats.bots.queued > 0 && ` +${stats.bots.queued}`}
                  </dd>
                </div>
              )}
            </dl>
          ) : (
            <p className="muted">{t('common.loading')}</p>
          )}
        </Panel>
        <Panel title={t('admin.seasons')}>
          {!game ? (
            <p className="muted">{config.games.length ? t('leaderboard.noRankedGames') : t('home.gamesEmpty')}</p>
          ) : (
            <>
              <p>
                {game.season ? (
                  <>
                    {t('leaderboard.season')}：<b>{game.season.name}</b>
                  </>
                ) : (
                  <span className="muted">{t('common.empty')}</span>
                )}
              </p>
              {ranked.length > 1 && (
                <Field label={t('leaderboard.game')}>
                  {(id) => (
                    <Select id={id} value={game.id} onChange={(e) => setSelectedGameId(e.target.value)}>
                      {ranked.map((g) => (
                        <option key={g.id} value={g.id}>
                          {gameName(g.id)}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
              <Button variant="danger" onClick={() => setConfirmSeason(true)}>
                {t('admin.nextSeason')}
              </Button>
            </>
          )}
        </Panel>
      </div>

      <Panel title={t('admin.reports')}>
        {!reports ? (
          <p className="muted">{t('common.loading')}</p>
        ) : reports.length === 0 ? (
          <p className="muted">{t('common.empty')}</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('admin.target')}</th>
                  <th>{t('admin.reason')}</th>
                  <th>{t('admin.message')}</th>
                  <th>{t('admin.status')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {reports.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link to={`/u/${r.target_user_id}`}>{r.target_name ?? r.target_user_id}</Link>
                      <div className="muted small">{new Date(r.created_at).toLocaleString(locale)}</div>
                    </td>
                    <td className="admin__msg">{r.reason}</td>
                    <td className="admin__msg">{r.message_text ?? '—'}</td>
                    <td>
                      <Badge tone={r.status === 'open' ? 'danger' : 'neutral'}>{r.status}</Badge>
                      {r.banned && <Badge tone="danger">{t('admin.banned')}</Badge>}
                    </td>
                    <td>
                      {r.banned ? (
                        <Button size="sm" onClick={() => void ban(r.target_user_id, false)}>
                          {t('admin.unban')}
                        </Button>
                      ) : (
                        <Button size="sm" variant="danger" onClick={() => void ban(r.target_user_id, true)}>
                          {t('admin.ban')}
                        </Button>
                      )}
                      {r.match_id && (
                        <Link to={`/replay/${r.match_id}`} className="link small">
                          {t('profile.replay')}
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {game && (
        <Dialog
          open={confirmSeason}
          onClose={() => setConfirmSeason(false)}
          title={t('admin.nextSeason')}
          footer={
            <>
              <Button onClick={() => setConfirmSeason(false)}>{t('common.cancel')}</Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmSeason(false);
                  api<{ season: string }>('POST', '/api/admin/seasons/next', { gameId: game.id }).then((r) => {
                    toast(t('admin.seasonStarted', { id: r.season }), 'ok');
                    void api<PublicConfig>('GET', '/api/config').then((c) => setState({ config: c }), () => undefined);
                    load();
                  }, fail);
                }}
              >
                {t('common.confirm')}
              </Button>
            </>
          }
        >
          <p>{t('admin.nextSeasonConfirm')}</p>
        </Dialog>
      )}
    </div>
  );
}

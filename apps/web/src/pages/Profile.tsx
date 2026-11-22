import type { MeResponse, ProfileResponse } from '@platform/protocol';
import { Badge, Button, Field, Panel, TextInput } from '@platform/ui-kit';
import { useEffect, useState } from 'react';
import { PlayerFieldsForm } from '../components/PlayerFieldsForm';
import { formatGameStat } from '../games';
import { useLocale, useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { Link, navigate, useLocation } from '../lib/router';
import { setState, toast, useStore } from '../state/store';

const pct = (w: number, g: number) => (g ? `${Math.round((100 * w) / g)}%` : '—');

/** 個人頁（P-RATE-08、P-ID-07）：戰績、積分、最近對局；本人另外可以改名、綁定、登出其他裝置 */
export function Profile({ userId }: { userId: string }) {
  const t = useT();
  const locale = useLocale();
  const me = useStore((s) => s.me);
  const config = useStore((s) => s.config)!;
  const { search } = useLocation();
  const [p, setP] = useState<ProfileResponse | null | 'missing'>(null);
  const own = me?.id === userId;
  const preferredGameId = search.get('gameId') ?? search.get('game');
  const gameOfRuleset = (id: string) => config.games.find((g) => g.rulesets.some((r) => r.id === id || r.family === id))?.id;
  const stat = (k: string, v: string, gameId?: string) => formatGameStat(config.games, k, v, locale, [gameId, preferredGameId]);
  const factionTone = (f: string) => (f === 'tide' ? 'tide' : f === 'amber' ? 'amber' : f === 'drifter' ? 'drifter' : 'neutral');

  useEffect(() => {
    setP(null);
    api<ProfileResponse>('GET', `/api/users/${encodeURIComponent(userId)}`)
      .then(setP)
      .catch(() => setP('missing'));
  }, [userId, me?.name]);

  // OAuth 綁定完成後伺服器導回 /profile?bound=…：提示一次後清掉參數
  useEffect(() => {
    const bound = search.get('bound');
    if (!bound) return;
    toast(t('profile.boundOk', { provider: bound }), 'ok');
    navigate(`/u/${userId}`, { replace: true });
  }, [search, t, userId]);

  if (p === null) return <p className="page muted">{t('common.loading')}</p>;
  if (p === 'missing') return <p className="page">{t('profile.notFound')}</p>;

  const rulesetName = (id: string) => {
    const rs = config.games.flatMap((g) => g.rulesets).find((r) => r.id === id || r.family === id);
    return rs ? t(rs.nameKey) : id;
  };

  return (
    <div className="page profile">
      <h1>
        {p.user.name} <Badge tone={p.user.kind === 'member' ? 'brass' : 'neutral'}>{t(p.user.kind === 'member' ? 'common.member' : 'common.guest')}</Badge>
      </h1>
      <div className="profile__grid">
        <Panel title={t('profile.totals')}>
          <dl className="stats">
            <div>
              <dt>{t('profile.games')}</dt>
              <dd>{p.totals.games}</dd>
            </div>
            <div>
              <dt>{t('profile.wins')}</dt>
              <dd>{p.totals.wins}</dd>
            </div>
            <div>
              <dt>{t('profile.winrate')}</dt>
              <dd>{pct(p.totals.wins, p.totals.games)}</dd>
            </div>
          </dl>
          <h3>{t('profile.byFaction')}</h3>
          <ul className="mini-stats">
            {Object.entries(p.byFaction).map(([f, s]) => (
              <li key={f}>
                <Badge tone={factionTone(f)}>{stat('faction', f)}</Badge> {s.wins}/{s.games}（{pct(s.wins, s.games)}）
              </li>
            ))}
            {!Object.keys(p.byFaction).length && <li className="muted">{t('common.empty')}</li>}
          </ul>
          <h3>{t('profile.byCharacter')}</h3>
          <ul className="mini-stats mini-stats--wrap">
            {Object.entries(p.byCharacter)
              .sort((a, b) => b[1].games - a[1].games)
              .map(([c, s]) => (
                <li key={c}>
                  {stat('character', c)} {s.wins}/{s.games}
                </li>
              ))}
            {!Object.keys(p.byCharacter).length && <li className="muted">{t('common.empty')}</li>}
          </ul>
        </Panel>

        <Panel title={t('profile.ratings')}>
          {p.ratings.length === 0 ? (
            <p className="muted">{t('common.empty')}</p>
          ) : (
            <ul className="mini-stats">
              {p.ratings.map((r) => (
                <li key={r.ladderId}>
                  <b>{rulesetName(r.family)}</b> {r.season}：<b className="num">{r.score}</b>（{r.games} {t('profile.games')}）{r.provisional && <Badge>{t('match.provisional')}</Badge>}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        {own && me && <AccountPanel me={me} />}
      </div>

      <Panel title={t('profile.recent')}>
        {p.recent.length === 0 ? (
          <p className="muted">{t('common.empty')}</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <tbody>
                {p.recent.map((r) => (
                  <tr key={r.matchId}>
                    <td>{r.endedAt ? new Date(r.endedAt).toLocaleString(locale) : '—'}</td>
                    <td>{rulesetName(r.rulesetId)}</td>
                    <td>{r.ranked ? <Badge tone="brass">{t('common.ranked')}</Badge> : <Badge>{t('common.casual')}</Badge>}</td>
                    <td>{r.faction && <Badge tone={factionTone(r.faction)}>{stat('faction', r.faction, gameOfRuleset(r.rulesetId))}</Badge>}</td>
                    <td>
                      {r.status === 'aborted' ? (
                        <Badge>{t('profile.status.aborted')}</Badge>
                      ) : r.result ? (
                        <Badge tone={r.result === 'win' ? 'ok' : r.result === 'draw' ? 'neutral' : 'danger'}>{t(`match.result.${r.result}`)}</Badge>
                      ) : null}
                    </td>
                    <td>
                      {(r.status === 'finished' || r.status === 'aborted') && (
                        <Link to={`/replay/${r.matchId}`} className="link">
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
    </div>
  );
}

function AccountPanel({ me }: { me: MeResponse['user'] }) {
  const t = useT();
  const config = useStore((s) => s.config)!;
  const [name, setName] = useState(me.name);
  const [err, setErr] = useState<string | null>(null);
  const fail = (e: unknown) => toast(t(e instanceof ApiError ? e.messageKey : 'platform.err.internal'), 'error');
  const has = (c: 'password' | 'google' | 'discord') => me.credentials.includes(c);

  const rename = async () => {
    setErr(null);
    try {
      const r = await api<MeResponse>('PATCH', '/api/me', { name });
      setState({ me: r.user });
      toast(t('common.save'), 'ok');
    } catch (e) {
      setErr(t(e instanceof ApiError ? e.messageKey : 'platform.err.internal'));
    }
  };

  return (
    <Panel title={t('profile.account')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void rename();
        }}
      >
        <Field label={t('profile.rename')} hint={t('profile.renameHint')} error={err}>
          {(id) => <TextInput id={id} value={name} maxLength={16} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Button type="submit" size="sm" disabled={name.trim() === me.name}>
          {t('common.save')}
        </Button>
      </form>
      <PlayerFieldsForm />
      <ul className="cred-list">
        {config.oauth.google && (
          <li>
            Google{' '}
            {has('google') ? (
              <Badge tone="ok">{t('profile.bound')}</Badge>
            ) : (
              <a className="uk-btn uk-btn--sm" href="/api/auth/oauth/google?mode=bind">
                {t('profile.bindGoogle')}
              </a>
            )}
          </li>
        )}
        {config.oauth.discord && (
          <li>
            Discord{' '}
            {has('discord') ? (
              <Badge tone="ok">{t('profile.bound')}</Badge>
            ) : (
              <a className="uk-btn uk-btn--sm" href="/api/auth/oauth/discord?mode=bind">
                {t('profile.bindDiscord')}
              </a>
            )}
          </li>
        )}
        <li>
          Email{' '}
          {has('password') ? (
            me.emailVerified ? (
              <Badge tone="ok">{t('profile.bound')}</Badge>
            ) : (
              <>
                <Badge tone="danger">{t('profile.emailUnverified')}</Badge>
                <Button
                  size="sm"
                  onClick={() =>
                    api('POST', '/api/auth/resend', {})
                      .then(() => toast(t('profile.resent'), 'ok'))
                      .catch(fail)
                  }
                >
                  {t('profile.resend')}
                </Button>
              </>
            )
          ) : config.email ? (
            <Link to="/register" className="uk-btn uk-btn--sm">
              {t('profile.bindEmail')}
            </Link>
          ) : (
            <span className="muted small">{t('auth.emailDisabled')}</span>
          )}
        </li>
      </ul>
      <Button
        variant="ghost"
        onClick={() =>
          api<{ count: number }>('POST', '/api/auth/logout-others', {})
            .then((r) => toast(t('profile.loggedOutOthers', { n: r.count }), 'ok'))
            .catch(fail)
        }
      >
        {t('profile.logoutOthers')}
      </Button>
    </Panel>
  );
}

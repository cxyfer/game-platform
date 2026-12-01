import type { MeResponse, ProfileResponse, SuspendedMatch } from '@platform/protocol';
import { Badge, Button, Field, Panel, TextInput } from '@platform/ui-kit';
import { useEffect, useState } from 'react';
import { PlayerFieldsForm } from '../components/PlayerFieldsForm';
import { formatGameStat } from '../games';
import { useLocale, useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { useOAuthStart, type OAuthProviderId } from '../lib/oauth';
import { Link, navigate, useLocation } from '../lib/router';
import { refreshMe, resyncSession } from '../state/session';
import { setState, toast, useStore } from '../state/store';

const pct = (w: number, g: number) => (g ? `${Math.round((100 * w) / g)}%` : '—');

/** 個人頁（RATE-08、P-ID-07）：戰績、積分、最近對局；本人另外可以改名、綁定、登出其他裝置 */
export function Profile({ userId }: { userId: string }) {
  const t = useT();
  const locale = useLocale();
  const me = useStore((s) => s.me);
  const config = useStore((s) => s.config)!;
  const { search } = useLocation();
  const [p, setP] = useState<ProfileResponse | null | 'missing'>(null);
  const own = me?.id === userId;
  const preferredGameId = search.get('gameId') ?? search.get('game');
  const stat = (k: string, v: string, gameId?: string) => formatGameStat(config.games, k, v, locale, [gameId, preferredGameId]);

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
          {/* 依遊戲宣告的類別統計鍵分項（RATE-08）；沒有分項時不顯示 */}
          {p.byStat.map((e) => (
            <div key={`${e.gameId}:${e.key}`}>
              <h3>{t(e.labelKey)}</h3>
              <ul className="mini-stats mini-stats--wrap">
                {Object.entries(e.values)
                  .sort((a, b) => b[1].games - a[1].games)
                  .map(([v, st]) => (
                    <li key={v}>
                      {stat(e.key, v, e.gameId)} {st.wins}/{st.games}（{pct(st.wins, st.games)}）
                    </li>
                  ))}
              </ul>
            </div>
          ))}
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

      {own && <SuspendedPanel rulesetName={rulesetName} />}

      {/* 成就（ACH-09）：每個成就的各級門檻與解鎖時間；還沒解鎖的顯示目前進度（連續型是目前的連續數） */}
      <Panel title={t('profile.achievements')}>
        <ul className="ach-list">
          {p.achievements.map((a) => {
            const next = a.tiers.find((x) => x.unlockedAt === null);
            return (
              <li key={a.id} className="ach" data-achievement={a.id}>
                <div>
                  <b>{t(a.nameKey)}</b> <span className="muted">{t(a.descriptionKey)}</span>
                </div>
                <ul className="ach__tiers">
                  {a.tiers.map((x, i) => (
                    <li
                      key={x.threshold}
                      className={x.unlockedAt !== null ? 'ach__tier is-unlocked' : 'ach__tier'}
                      title={x.unlockedAt !== null ? t('ach.unlockedAt', { date: new Date(x.unlockedAt).toLocaleDateString(locale) }) : t('ach.locked')}
                    >
                      {t('ach.tier', { n: i + 1 })} · {x.threshold}
                    </li>
                  ))}
                </ul>
                <div className="muted num">{next ? t('ach.progress', { value: a.progress, next: next.threshold }) : t('ach.complete')}</div>
              </li>
            );
          })}
        </ul>
      </Panel>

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
                    <td>
                      {r.status === 'aborted' ? (
                        <Badge>{t('profile.status.aborted')}</Badge>
                      ) : r.result ? (
                        <Badge tone={r.result === 'win' ? 'ok' : r.result === 'draw' ? 'neutral' : 'danger'}>{t(`match.result.${r.result}`)}</Badge>
                      ) : null}
                    </td>
                    <td>
                      {r.replayable && (r.status === 'finished' || r.status === 'aborted') && (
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
  // 綁定 Google／Discord：以 POST 發起 OAuth 後前往 provider（ID-08b）
  const { busy: binding, start } = useOAuthStart(fail);
  const bind = (p: OAuthProviderId) => start(p, { mode: 'bind' });
  const resend = () =>
    api('POST', '/api/auth/resend', {})
      .then(() => toast(t('profile.resent'), 'ok'))
      .catch(async (e) => {
        if (e instanceof ApiError && e.code === 'nothing-to-verify') {
          // 沒有可重寄的（申請已不在，例如別人搶先完成了同一個 Email，或已在其他分頁完成）：重新取得身分，畫面跟著更新
          const wasPending = me.pendingEmail !== null;
          await refreshMe().catch(() => undefined);
          toast(t(wasPending ? 'auth.pendingGone' : e.messageKey), 'error');
        } else if (e instanceof ApiError && e.code === 'unauthorized') {
          // 舊 session 已失效：以目前的 cookie 重新同步身分
          await resyncSession().catch(() => undefined);
          toast(t('auth.sessionRefreshed'), 'error');
        } else fail(e);
      });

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
              <Button size="sm" busy={binding === 'google'} disabled={binding !== null} onClick={() => void bind('google')}>
                {t('profile.bindGoogle')}
              </Button>
            )}
          </li>
        )}
        {config.oauth.discord && (
          <li>
            Discord{' '}
            {has('discord') ? (
              <Badge tone="ok">{t('profile.bound')}</Badge>
            ) : (
              <Button size="sm" busy={binding === 'discord'} disabled={binding !== null} onClick={() => void bind('discord')}>
                {t('profile.bindDiscord')}
              </Button>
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
                <Button size="sm" onClick={() => void resend()}>
                  {t('profile.resend')}
                </Button>
              </>
            )
          ) : me.pendingEmail ? (
            // 申請中的註冊（ID-04）：完成驗證前還沒有憑證；只能重寄，連結要在申請的瀏覽器開啟（ID-04f）
            <>
              <Badge>{t('profile.emailPending', { email: me.pendingEmail })}</Badge>
              <Button size="sm" onClick={() => void resend()}>
                {t('profile.resend')}
              </Button>
            </>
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

/** 自己暫存中的對局（REC-07）：到期時間，以及發起續玩進續玩房（MATCH-36） */
function SuspendedPanel({ rulesetName }: { rulesetName: (id: string) => string }) {
  const t = useT();
  const locale = useLocale();
  const [list, setList] = useState<SuspendedMatch[] | null>(null);
  useEffect(() => {
    api<SuspendedMatch[]>('GET', '/api/me/suspended')
      .then(setList)
      .catch(() => setList([]));
  }, []);
  if (!list?.length) return null;
  const resume = (matchId: string) =>
    api<{ roomId: string }>('POST', `/api/matches/${encodeURIComponent(matchId)}/resume`)
      .then((r) => navigate(`/room/${r.roomId}`))
      .catch((e) => toast(t(e instanceof ApiError ? e.messageKey : 'platform.err.internal'), 'error'));
  return (
    <Panel title={t('profile.suspended')}>
      <ul className="suspended-list" data-testid="suspended-list">
        {list.map((m) => (
          <li key={m.matchId} className="suspended-list__item">
            <div>
              <b>{rulesetName(m.rulesetId)}</b>
              <div className="muted small">{t('profile.suspended.with', { names: m.seats.map((x) => x.name).join('、') })}</div>
              <div className="muted small">{t('profile.suspended.expires', { date: new Date(m.expiresAt).toLocaleDateString(locale) })}</div>
              {m.roomId && <Badge>{t('profile.suspended.inRoom')}</Badge>}
            </div>
            <Button size="sm" variant="primary" onClick={() => void resume(m.matchId)}>
              {t('profile.suspended.resume')}
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

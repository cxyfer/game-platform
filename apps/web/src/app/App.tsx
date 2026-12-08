import { Button, Dialog, Field, KitLabels, Select, Spinner, Toasts, Toggle } from '@platform/ui-kit';
import { useEffect, useMemo, useState } from 'react';
import { translate, useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { Link, match, navigate, useLocation } from '../lib/router';
import { bootstrap, endSession } from '../state/session';
import { dismissToast, getState, setErrorHandler, setState, toast, useStore } from '../state/store';
import { Admin } from '../pages/Admin';
import { AssetsPage } from '../pages/Assets';
import { Forgot, Login, Register, Reset, Verify } from '../pages/Auth';
import { GAME_CLIENTS, rankedGames } from '../games';
import { GameHome } from '../pages/Home';
import { Leaderboard } from '../pages/Leaderboard';
import { PlatformHome } from '../pages/PlatformHome';
import { Profile } from '../pages/Profile';
import { Replay } from '../pages/Replay';
import { RoomPage } from '../pages/Room';
import { Rules } from '../pages/Rules';

setErrorHandler((key) => toast(translate(getState().locale, key), 'error'));

export function App() {
  const [boot, setBoot] = useState<'loading' | 'ok' | 'failed'>('loading');
  const locale = useStore((s) => s.locale);
  const reduceMotion = useStore((s) => s.reduceMotion);
  const toasts = useStore((s) => s.toasts);
  const fullbleed = useStore((s) => s.fullbleed);
  const platformName = useStore((s) => s.config?.platform.name);
  const kitLabels = useMemo(() => ({ close: translate(locale, 'common.close') }), [locale]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  // 平台名稱來自伺服器設定（PLATFORM_NAME，D-PLAT-36）；正式環境的 index.html 已由伺服器先填好 <title>
  useEffect(() => {
    if (platformName) document.title = platformName;
  }, [platformName]);
  useEffect(() => {
    document.documentElement.classList.toggle('reduce-motion', reduceMotion);
  }, [reduceMotion]);

  useEffect(() => {
    bootstrap()
      .then(() => setBoot('ok'))
      .catch(() => setBoot('failed'));
  }, []);

  if (boot !== 'ok') {
    return (
      <div className="app-boot">
        {document.title && <div className="app-boot__logo">{document.title}</div>}
        {boot === 'loading' ? (
          <Spinner label={translate(locale, 'common.loading')} />
        ) : (
          <>
            <p>{translate(locale, 'platform.err.network')}</p>
            <Button variant="primary" onClick={() => location.reload()}>
              {translate(locale, 'common.retry')}
            </Button>
          </>
        )}
      </div>
    );
  }

  return (
    <KitLabels.Provider value={kitLabels}>
      <div className={`app${fullbleed ? ' app--fullbleed' : ''}`}>
        {!fullbleed && <TopBar />}
        <main className="app-main" id="main" tabIndex={-1}>
          <Routes />
        </main>
        <Toasts items={toasts} onDismiss={dismissToast} />
      </div>
    </KitLabels.Provider>
  );
}

function Routes() {
  const { path } = useLocation();
  let m: Record<string, string> | null;
  if (path === '/') return <PlatformHome />;
  if ((m = match('/room/:id', path))) return <RoomPage roomId={m.id!} />;
  if ((m = match('/join/:code', path))) return <JoinByCode code={m.code!} />;
  if (path === '/leaderboard') return <Leaderboard />;
  if ((m = match('/u/:id', path))) return <Profile userId={m.id!} />;
  if (path === '/profile') return <OwnProfile />;
  if ((m = match('/replay/:id', path))) return <Replay matchId={m.id!} />;
  if (path === '/login') return <Login />;
  if (path === '/register') return <Register />;
  if (path === '/forgot') return <Forgot />;
  if (path === '/reset') return <Reset />;
  if (path === '/verify') return <Verify />;
  if (path === '/rules') return <Rules />;
  if (path === '/admin') return <Admin />;
  if (path === '/dev/assets') return <AssetsPage />;
  // 遊戲放在 /<gameId>（D-PLAT-37）；遊戲 id 不會跟上面的平台路徑撞名，伺服器載入時已檢查
  return <GameRoutes path={path} />;
}

function GameRoutes({ path }: { path: string }) {
  const config = useStore((s) => s.config)!;
  const [, id, sub, ...rest] = path.split('/');
  const game = config.games.find((g) => g.id === id);
  if (game && rest.length === 0) {
    if (sub === undefined || sub === '') return <GameHome key={game.id} gameId={game.id} />;
    if (sub === 'rules') return <Rules gameId={game.id} />;
  }
  return <NotFound />;
}

function JoinByCode({ code }: { code: string }) {
  const t = useT();
  useEffect(() => {
    api<{ roomId: string }>('GET', `/api/rooms/by-code/${encodeURIComponent(code)}`)
      .then((r) => navigate(`/room/${r.roomId}`, { replace: true }))
      .catch(() => {
        toast(t('home.joinNotFound'), 'error');
        navigate('/', { replace: true });
      });
  }, [code, t]);
  return <Spinner label={t('common.loading')} />;
}

/** /profile 是 OAuth 綁定的回跳位址：顯示自己的個人頁（?bound= 由 Profile 處理） */
function OwnProfile() {
  const me = useStore((s) => s.me)!;
  return <Profile userId={me.id} key={me.id} />;
}

function NotFound() {
  const t = useT();
  return (
    <div className="page page--narrow">
      <h1>{t('notfound.title')}</h1>
      <Link to="/" className="uk-btn uk-btn--primary">
        {t('notfound.home')}
      </Link>
    </div>
  );
}

export function TopBar() {
  const t = useT();
  const me = useStore((s) => s.me);
  const conn = useStore((s) => s.conn);
  const config = useStore((s) => s.config)!;
  const { path } = useLocation();
  const [prefs, setPrefs] = useState(false);
  const [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [path]);

  const logout = async () => {
    try {
      // 先停止即時連線：登出時伺服器會以 4001 關閉這個分頁的連線，已停止的連線事件一律忽略
      await endSession(() => api('POST', '/api/auth/logout', {}));
      toast(t('auth.loggedOut'), 'ok');
      navigate('/');
    } catch (e) {
      toast(t(e instanceof ApiError ? e.messageKey : 'platform.err.internal'), 'error');
    }
  };

  const ranked = rankedGames(config.games);
  const activeRankedGame = ranked.find((g) => path === `/${g.id}` || path.startsWith(`/${g.id}/`));
  const leaderboardTo = activeRankedGame ? `/leaderboard?gameId=${encodeURIComponent(activeRankedGame.id)}` : '/leaderboard';

  const links = (
    <>
      <Link to="/" className={path === '/' ? 'is-on' : ''}>
        {t('nav.home')}
      </Link>
      {config.games.map((g) => {
        const client = GAME_CLIENTS[g.id];
        const on = path === `/${g.id}` || path.startsWith(`/${g.id}/`);
        return (
          <Link key={g.id} to={`/${g.id}`} className={on ? 'is-on' : ''}>
            {client ? t(client.nameKey) : g.id}
          </Link>
        );
      })}
      {ranked.length > 0 && (
        <Link to={leaderboardTo} className={path === '/leaderboard' ? 'is-on' : ''}>
          {t('nav.leaderboard')}
        </Link>
      )}
      {me && (
        <Link to={`/u/${me.id}`} className={path.startsWith('/u/') ? 'is-on' : ''}>
          {t('nav.profile')}
        </Link>
      )}
      {me?.role === 'admin' && (
        <Link to="/admin" className={path === '/admin' ? 'is-on' : ''}>
          {t('nav.admin')}
        </Link>
      )}
    </>
  );

  return (
    <header className="topbar">
      <a href="#main" className="skip-link">
        {t('app.skip')}
      </a>
      <Link to="/" className="topbar__brand">
        <span className="topbar__logo">{config.platform.name}</span>
      </Link>
      <nav className="topbar__nav" aria-label={t('nav.menu')}>
        {links}
      </nav>
      <div className="topbar__right">
        <span className={`conn conn--${conn}`} title={t(`conn.${conn}`)} aria-label={t(`conn.${conn}`)} role="status" />
        {me && (
          <span className="topbar__me">
            {me.name}
            <span className={`uk-badge ${me.kind === 'member' ? 'uk-badge--brass' : ''}`}>{t(me.kind === 'member' ? 'common.member' : 'common.guest')}</span>
          </span>
        )}
        {me?.kind === 'guest' ? (
          <Link to="/login" className="uk-btn uk-btn--sm">
            {t('nav.login')}
          </Link>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => void logout()}>
            {t('nav.logout')}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setPrefs(true)} aria-label={t('nav.settings')}>
          ⚙
        </Button>
        <Button size="sm" variant="ghost" className="topbar__burger" onClick={() => setMenu(!menu)} aria-expanded={menu} aria-label={t('nav.menu')}>
          ☰
        </Button>
      </div>
      {menu && <nav className="topbar__mobile">{links}</nav>}
      {conn === 'closed' && <div className="topbar__banner">{t('conn.closed')}</div>}
      <PrefsDialog open={prefs} onClose={() => setPrefs(false)} />
    </header>
  );
}

function PrefsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const locale = useStore((s) => s.locale);
  const reduceMotion = useStore((s) => s.reduceMotion);
  return (
    <Dialog open={open} onClose={onClose} title={t('prefs.title')} footer={<Button onClick={onClose}>{t('common.close')}</Button>}>
      <Field label={t('prefs.language')}>
        {(id) => (
          <Select id={id} value={locale} onChange={(e) => setState({ locale: e.target.value as 'zh-TW' | 'en' })}>
            <option value="zh-TW">繁體中文</option>
            <option value="en">English</option>
          </Select>
        )}
      </Field>
      <Toggle checked={reduceMotion} onChange={(v) => setState({ reduceMotion: v })} label={t('prefs.reduceMotion')} />
      <p className="muted small">{t('prefs.reduceMotionHint')}</p>
    </Dialog>
  );
}

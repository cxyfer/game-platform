import type { MeResponse } from '@platform/protocol';
import { safeNextPath } from '@platform/protocol/next';
import { Button, DecoRule, Field, Panel, TextInput } from '@platform/ui-kit';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { useOAuthStart, type OAuthProviderId } from '../lib/oauth';
import { realtime } from '../lib/realtime';
import { Link, navigate, useLocation } from '../lib/router';
import { changeSession, endSession, refreshMe, resyncSession, sessionChanged } from '../state/session';
import { getState, toast, useStore } from '../state/store';

const errKey = (e: unknown) => (e instanceof ApiError ? e.messageKey : 'platform.err.internal');
/** 以錯誤碼判斷（不是狀態碼）：同樣是 401 的 bad-credentials 不是 session 的問題 */
const isCode = (e: unknown, code: string) => e instanceof ApiError && e.code === code;

function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page page--narrow auth">
      <Panel title={title} tone="paper">
        {children}
      </Panel>
    </div>
  );
}

/** Google／Discord 登入按鈕；`next` 隨發起的 POST 送出，OAuth 登入成功後導回（ID-04p） */
function OAuthButtons({ next }: { next?: string }) {
  const t = useT();
  const config = useStore((s) => s.config)!;
  const { busy, start } = useOAuthStart((e) => toast(t(errKey(e)), 'error'));
  if (!config.oauth.google && !config.oauth.discord) return null;
  const go = (p: OAuthProviderId) => start(p, { next });
  return (
    <>
      <div className="auth__oauth">
        {config.oauth.google && (
          <Button variant="secondary" busy={busy === 'google'} disabled={busy !== null} onClick={() => void go('google')}>
            {t('auth.google')}
          </Button>
        )}
        {config.oauth.discord && (
          <Button variant="secondary" busy={busy === 'discord'} disabled={busy !== null} onClick={() => void go('discord')}>
            {t('auth.discord')}
          </Button>
        )}
      </div>
      <div className="auth__or">
        <DecoRule />
        <span>{t('auth.or')}</span>
        <DecoRule />
      </div>
    </>
  );
}

/** `onError` 可以為特定錯誤換成別的訊息 key（必要時先做復原），回 undefined 時顯示伺服器的訊息 */
function useForm(run: () => Promise<void>, onError?: (err: unknown) => Promise<string | undefined> | string | undefined) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (err) {
      setError((await onError?.(err)) ?? errKey(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, onSubmit: (e: FormEvent) => void onSubmit(e) };
}

/**
 * 登入（P-ID-02、P-ID-03）；OAuth 失敗時伺服器導回 /login?error=…。
 * `?next=` 指定登入後要回到的站內路徑（例如驗證頁），不是站內路徑時回首頁（ID-04p）
 */
export function Login() {
  const t = useT();
  const { search } = useLocation();
  const config = useStore((s) => s.config)!;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const next = safeNextPath(search.get('next'));
  const f = useForm(async () => {
    await changeSession(() => api<MeResponse>('POST', '/api/auth/login', { email, password }));
    toast(t('auth.loggedIn'), 'ok');
    navigate(next);
  });
  const oauthErr = search.get('error');

  return (
    <AuthShell title={t('auth.login')}>
      {oauthErr && <p className="form-error">{t(`platform.err.${oauthErr}`)}</p>}
      <OAuthButtons next={next} />
      {/* 沒設定寄信時仍可用既有的 Email＋密碼登入 */}
      <form onSubmit={f.onSubmit} className="form">
        <Field label={t('auth.email')}>{(id) => <TextInput id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label={t('auth.password')}>
          {(id) => <TextInput id={id} type="password" autoComplete="current-password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        {f.error && <p className="form-error">{t(f.error)}</p>}
        <Button type="submit" variant="primary" busy={f.busy}>
          {t('auth.login')}
        </Button>
      </form>
      <p className="auth__links">
        <Link to="/register">{t('auth.noAccount')}</Link>
        {config.email && <Link to="/forgot">{t('auth.forgot')}</Link>}
      </p>
    </AuthShell>
  );
}

/**
 * 註冊：綁定到目前的訪客帳號，戰績保留（P-ID-02）。申請後要在這個瀏覽器開啟驗證連結才完成（ID-04、ID-04f），
 * 送出成功後切換成「等待驗證」：只提供重寄，不再顯示表單（design Decision 5 第 7 步）。
 * 申請可能在等待期間消失（別人搶先完成同一個 Email 的驗證時 pendingEmail 變成 null、重寄回 nothing-to-verify），
 * 這時說明原因並回到表單；在其他分頁完成驗證時顯示完成
 */
export function Register() {
  const t = useT();
  const config = useStore((s) => s.config)!;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  /** 送出成功後顯示的申請中 Email；null 表示還沒送出 */
  const [pending, setPending] = useState<string | null>(null);
  /** 離開等待狀態時顯示在表單上方的說明 */
  const [notice, setNotice] = useState<string | null>(null);
  /** 等待期間在這個瀏覽器的其他分頁完成了驗證 */
  const [done, setDone] = useState(false);
  const me = useStore((s) => s.me);
  /** 申請時的使用者，以及等待期間是否看過 pendingEmail（上限擋下時回應的 pendingEmail 可能一開始就是 null，那時不算申請已不在） */
  const waiting = useRef<{ userId: string | undefined; sawPending: boolean }>({ userId: undefined, sawPending: false });
  const f = useForm(
    async () => {
      const me = await changeSession(() => api<MeResponse>('POST', '/api/auth/register', { email, password }));
      waiting.current = { userId: me.user.id, sawPending: me.user.pendingEmail !== null };
      setNotice(null);
      // 申請被帳號信件上限擋下時，pendingEmail 是先前仍有效的申請（可能與剛輸入的不同）；沒有就顯示輸入的 Email
      setPending(me.user.pendingEmail ?? email.trim());
      setPassword('');
      toast(t('auth.registered'), 'ok');
    },
    async (e) => {
      // 舊 session 已被並發的申請輪換掉（ID-04f）：以目前的 cookie 重新同步，請使用者再送出一次
      if (isCode(e, 'unauthorized')) {
        await resyncSession().catch(() => undefined);
        return 'auth.sessionRefreshed';
      }
      if (isCode(e, 'credential-taken')) return 'auth.emailTaken';
      return undefined;
    },
  );

  /** 申請已不在（例如別人搶先完成了同一個 Email 的驗證，design Decision 5）：離開等待狀態，讓使用者重新申請 */
  const leaveWaiting = (why: string | null) => {
    setPending(null);
    setNotice(why);
  };

  // 等待期間身分有變化（重寄、回到分頁或 4001 處理後重新取得）：已完成就顯示完成，申請不在了就離開等待狀態
  useEffect(() => {
    if (pending === null || !me) return;
    // 身分換了（例如 session 失效後取得新訪客）：申請屬於原本的身分，回到表單
    if (me.id !== waiting.current.userId) return leaveWaiting('auth.sessionRefreshed');
    if (me.credentials.includes('password')) {
      setPending(null);
      setDone(true);
      return;
    }
    if (me.pendingEmail !== null) waiting.current.sawPending = true;
    else if (waiting.current.sawPending) leaveWaiting('auth.pendingGone');
  }, [me, pending]);

  // 使用者通常到信箱開連結後才回來：回到分頁時重新取得一次身分
  const isWaiting = pending !== null;
  useEffect(() => {
    if (!isWaiting) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshMe().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [isWaiting]);

  const [resending, setResending] = useState(false);
  const resend = () => {
    setResending(true);
    api('POST', '/api/auth/resend', {})
      .then(() => toast(t('profile.resent'), 'ok'))
      .catch(async (e) => {
        if (isCode(e, 'nothing-to-verify')) {
          // 沒有可重寄的申請：重新取得身分，已完成就顯示完成，否則離開等待狀態
          await refreshMe().catch(() => undefined);
          if (getState().me?.credentials.includes('password')) {
            setPending(null);
            setDone(true);
          } else leaveWaiting('auth.pendingGone');
        } else if (isCode(e, 'unauthorized')) {
          await resyncSession().catch(() => undefined);
          toast(t('auth.sessionRefreshed'), 'error');
        } else toast(t(errKey(e)), 'error');
      })
      .finally(() => setResending(false));
  };

  if (done) {
    return (
      <AuthShell title={t('auth.register')}>
        <p>{t('auth.verified')}</p>
        <Link to="/" className="uk-btn uk-btn--primary uk-btn--md">
          {t('notfound.home')}
        </Link>
      </AuthShell>
    );
  }

  if (pending !== null) {
    return (
      <AuthShell title={t('auth.register')}>
        <div className="form" data-testid="register-pending">
          <p>
            <b>{t('auth.pendingSent', { email: pending })}</b>
          </p>
          <p>{t('auth.pendingHint')}</p>
          <p className="muted small">{t('auth.pendingChange')}</p>
          <Button variant="secondary" busy={resending} onClick={resend}>
            {t('profile.resend')}
          </Button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={t('auth.register')}>
      <OAuthButtons />
      {config.email ? (
        <form onSubmit={f.onSubmit} className="form">
          {notice && (
            <p className="form-error" data-testid="register-notice">
              {t(notice)}
            </p>
          )}
          <p className="muted small">{t('auth.guestKeep')}</p>
          <Field label={t('auth.email')}>{(id) => <TextInput id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Field label={t('auth.password')} hint={t('auth.passwordHint')}>
            {(id) => <TextInput id={id} type="password" autoComplete="new-password" required minLength={8} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          {f.error && <p className="form-error">{t(f.error)}</p>}
          <Button type="submit" variant="primary" busy={f.busy}>
            {t('auth.register')}
          </Button>
        </form>
      ) : (
        <p className="muted">{t('auth.emailDisabled')}</p>
      )}
      <p className="auth__links">
        <Link to="/login">{t('auth.haveAccount')}</Link>
      </p>
    </AuthShell>
  );
}

/** 忘記密碼：不論 Email 是否存在都回同樣訊息，避免帳號列舉 */
export function Forgot() {
  const t = useT();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const f = useForm(async () => {
    await api('POST', '/api/auth/reset-request', { email });
    setSent(true);
  });
  return (
    <AuthShell title={t('auth.forgotTitle')}>
      {sent ? (
        <p>{t('auth.forgotSent')}</p>
      ) : (
        <form onSubmit={f.onSubmit} className="form">
          <Field label={t('auth.email')}>{(id) => <TextInput id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          {/* 未驗證的 Email 帳號若同時綁了 OAuth 不會寄重設信（ID-04o），提示改用 OAuth 登入後重寄驗證信 */}
          <p className="muted small">{t('auth.forgotOauthNote')}</p>
          {f.error && <p className="form-error">{t(f.error)}</p>}
          <Button type="submit" variant="primary" busy={f.busy}>
            {t('auth.forgotSend')}
          </Button>
        </form>
      )}
    </AuthShell>
  );
}

export function Reset() {
  const t = useT();
  const { search } = useLocation();
  const token = search.get('token') ?? '';
  const [password, setPassword] = useState('');
  const f = useForm(async () => {
    // 重設會撤銷所有 session：先停止即時連線，成功後改用新的訪客 session 重連
    await endSession(() => api('POST', '/api/auth/reset', { token, password }));
    toast(t('auth.resetDone'), 'ok');
    navigate('/login');
  });
  return (
    <AuthShell title={t('auth.reset')}>
      <form onSubmit={f.onSubmit} className="form">
        <Field label={t('auth.password')} hint={t('auth.passwordHint')}>
          {(id) => <TextInput id={id} type="password" autoComplete="new-password" required minLength={8} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        {f.error && <p className="form-error">{t(f.error)}</p>}
        <Button type="submit" variant="primary" busy={f.busy} disabled={!token}>
          {t('auth.reset')}
        </Button>
      </form>
    </AuthShell>
  );
}

/**
 * 驗證頁（ID-04f）：只有申請的使用者本人能完成。其他身分（包含另一個瀏覽器的訪客）收到 verify-wrong-user，
 * 提示改在申請的瀏覽器開啟，或先登入再回到這個連結（`/login?next=…`，ID-04p）。
 * 註冊驗證完成時伺服器會輪換 session：先停止即時連線，再由 sessionChanged() 以新的 session 重連（design Decision 7）。
 * 別人搶先完成同一個 Email 時回 credential-taken；舊 session 已不在時回 401、連結不消耗，重新同步 session 後讓使用者再試一次
 */
export function Verify() {
  const t = useT();
  const { search } = useLocation();
  const token = search.get('token') ?? '';
  const [state, setState] = useState<'working' | 'ok' | 'wrong-user' | 'email-taken' | 'retry' | 'session-lost' | string>('working');
  /** 第幾次嘗試；按「再試一次」加 1。ref 記住已送出的那次，StrictMode 重跑 effect 時不重送 */
  const [attempt, setAttempt] = useState(0);
  const sent = useRef(-1);
  useEffect(() => {
    if (sent.current === attempt) return;
    sent.current = attempt;
    setState('working');
    api('POST', '/api/auth/verify', { token })
      .then(async () => {
        setState('ok');
        realtime.stop();
        try {
          await sessionChanged();
        } catch {
          // 驗證已完成；重新取得 session 失敗時 sessionChanged() 已以目前的 cookie 重連，不把結果顯示成錯誤
          await refreshMe().catch(() => undefined);
        }
      })
      .catch(async (e) => {
        if (isCode(e, 'verify-wrong-user')) return setState('wrong-user');
        if (isCode(e, 'credential-taken')) {
          // 別人搶先完成了同一個 Email 的驗證（design Decision 5）：這是正常的結果，不是錯誤；身分的 pendingEmail 也跟著清掉
          setState('email-taken');
          await refreshMe().catch(() => undefined);
          return;
        }
        if (isCode(e, 'unauthorized')) {
          // 舊 session 已不在（ID-04f），連結沒有消耗：重新同步 session。身分沒變可以再試一次；變了，這個瀏覽器已無法完成
          const changed = await resyncSession().catch(() => false);
          return setState(changed ? 'session-lost' : 'retry');
        }
        setState(errKey(e));
      });
  }, [token, attempt]);
  const loginNext = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
  return (
    <AuthShell title={t('auth.verify')}>
      {state === 'working' ? (
        <p>{t('auth.verifying')}</p>
      ) : state === 'ok' ? (
        <p>{t('auth.verified')}</p>
      ) : state === 'wrong-user' ? (
        <>
          <p className="form-error">{t('platform.err.verify-wrong-user')}</p>
          <p>
            <Link to={loginNext} className="link">
              {t('auth.verifyLoginFirst')}
            </Link>
          </p>
        </>
      ) : state === 'email-taken' || state === 'session-lost' ? (
        <>
          <p className="form-error">{t(state === 'email-taken' ? 'auth.verifyEmailTaken' : 'auth.verifySessionLost')}</p>
          <p>
            <Link to="/register" className="link">
              {t('auth.registerAgain')}
            </Link>
          </p>
        </>
      ) : state === 'retry' ? (
        <>
          <p className="form-error">{t('auth.verifyRetry')}</p>
          <p>
            <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
              {t('auth.retry')}
            </Button>
          </p>
        </>
      ) : (
        <p className="form-error">{t(state)}</p>
      )}
      <Link to="/" className="uk-btn uk-btn--primary uk-btn--md">
        {t('notfound.home')}
      </Link>
    </AuthShell>
  );
}

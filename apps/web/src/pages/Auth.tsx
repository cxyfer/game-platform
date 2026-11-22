import type { MeResponse } from '@platform/protocol';
import { Button, DecoRule, Field, Panel, TextInput } from '@platform/ui-kit';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { Link, navigate, useLocation } from '../lib/router';
import { refreshMe, sessionChanged } from '../state/session';
import { toast, useStore } from '../state/store';

const errKey = (e: unknown) => (e instanceof ApiError ? e.messageKey : 'platform.err.internal');

function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="page page--narrow auth">
      <Panel title={title} tone="paper">
        {children}
      </Panel>
    </div>
  );
}

function OAuthButtons() {
  const t = useT();
  const config = useStore((s) => s.config)!;
  if (!config.oauth.google && !config.oauth.discord) return null;
  return (
    <>
      <div className="auth__oauth">
        {config.oauth.google && (
          <a className="uk-btn uk-btn--secondary uk-btn--md" href="/api/auth/oauth/google">
            {t('auth.google')}
          </a>
        )}
        {config.oauth.discord && (
          <a className="uk-btn uk-btn--secondary uk-btn--md" href="/api/auth/oauth/discord">
            {t('auth.discord')}
          </a>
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

function useForm(run: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (err) {
      setError(errKey(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, onSubmit: (e: FormEvent) => void onSubmit(e) };
}

/** 登入（P-ID-02、P-ID-03）；OAuth 失敗時伺服器導回 /login?error=… */
export function Login() {
  const t = useT();
  const { search } = useLocation();
  const config = useStore((s) => s.config)!;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const f = useForm(async () => {
    const me = await api<MeResponse>('POST', '/api/auth/login', { email, password });
    await sessionChanged(me);
    toast(t('auth.loggedIn'), 'ok');
    navigate('/');
  });
  const oauthErr = search.get('error');

  return (
    <AuthShell title={t('auth.login')}>
      {oauthErr && <p className="form-error">{t(`platform.err.${oauthErr}`)}</p>}
      <OAuthButtons />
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

/** 註冊：綁定到目前的訪客帳號，戰績保留（P-ID-02） */
export function Register() {
  const t = useT();
  const config = useStore((s) => s.config)!;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const f = useForm(async () => {
    const me = await api<MeResponse>('POST', '/api/auth/register', { email, password });
    await sessionChanged(me);
    toast(t('auth.registered'), 'ok');
    navigate(`/u/${me.user.id}`);
  });

  return (
    <AuthShell title={t('auth.register')}>
      <OAuthButtons />
      {config.email ? (
        <form onSubmit={f.onSubmit} className="form">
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
    await api('POST', '/api/auth/reset', { token, password });
    toast(t('auth.resetDone'), 'ok');
    // 重設會撤銷所有 session，改用新的訪客 session 重連
    await sessionChanged();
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

export function Verify() {
  const t = useT();
  const { search } = useLocation();
  const token = search.get('token') ?? '';
  const [state, setState] = useState<'working' | 'ok' | string>('working');
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    api('POST', '/api/auth/verify', { token })
      .then(async () => {
        setState('ok');
        await refreshMe().catch(() => undefined);
      })
      .catch((e) => setState(errKey(e)));
  }, [token]);
  return (
    <AuthShell title={t('auth.verify')}>
      {state === 'working' ? <p>{t('auth.verifying')}</p> : state === 'ok' ? <p>{t('auth.verified')}</p> : <p className="form-error">{t(state)}</p>}
      <Link to="/" className="uk-btn uk-btn--primary uk-btn--md">
        {t('notfound.home')}
      </Link>
    </AuthShell>
  );
}

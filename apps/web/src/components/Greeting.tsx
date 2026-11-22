import { Button } from '@platform/ui-kit';
import { useT } from '../i18n';
import { Link, navigate } from '../lib/router';
import { useStore } from '../state/store';

/** 首頁與遊戲大廳共用的歡迎區：訪客提示、進行中的對局 */
export function Greeting() {
  const t = useT();
  const me = useStore((s) => s.me)!;
  const active = useStore((s) => s.activeMatch);
  return (
    <>
      <p className="hero__welcome">{t('home.welcome', { name: me.name })}</p>
      {me.kind === 'guest' && (
        <p className="hero__guest">
          {t('home.guestHint')}{' '}
          <Link to="/login" className="link">
            {t('home.bind')}
          </Link>
        </p>
      )}
      {active && (
        <div className="hero__active">
          <span>{t('home.active')}</span>
          <Button variant="primary" onClick={() => navigate(`/room/${active.roomId}`)}>
            {t('home.activeGo')}
          </Button>
        </div>
      )}
    </>
  );
}

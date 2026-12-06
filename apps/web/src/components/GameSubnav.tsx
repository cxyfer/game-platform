import { useT } from '../i18n';
import { Link } from '../lib/router';
import { useStore } from '../state/store';

/** 單一遊戲的分頁導覽：遊戲大廳、遊戲規則與該遊戲排行榜 */
export function GameSubnav({ gameId, active }: { gameId: string; active: 'lobby' | 'rules' }) {
  const t = useT();
  const config = useStore((s) => s.config)!;
  const game = config.games.find((g) => g.id === gameId);
  if (!game) return null;
  const hasRanked = game.rulesets.some((r) => r.rankedEligible);

  return (
    <nav className="game-subnav" aria-label={t('game.subnav.aria')}>
      <Link
        to={`/${gameId}`}
        className={`game-subnav__item${active === 'lobby' ? ' is-on' : ''}`}
        aria-current={active === 'lobby' ? 'page' : undefined}
      >
        {t('game.subnav.lobby')}
      </Link>
      {!game.external && (
        <Link
          to={`/${gameId}/rules`}
          className={`game-subnav__item${active === 'rules' ? ' is-on' : ''}`}
          aria-current={active === 'rules' ? 'page' : undefined}
        >
          {t('game.subnav.rules')}
        </Link>
      )}
      {hasRanked && (
        <Link to={`/leaderboard?gameId=${encodeURIComponent(gameId)}`} className="game-subnav__item">
          {t('nav.leaderboard')}
        </Link>
      )}
    </nav>
  );
}

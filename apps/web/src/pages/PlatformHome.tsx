import type { PublicConfig } from '@platform/protocol';
import { Badge, Panel } from '@platform/ui-kit';
import { useState } from 'react';
import { Greeting } from '../components/Greeting';
import { GAME_CLIENTS, pickGame, rankedGames } from '../games';
import { useT } from '../i18n';
import { Link } from '../lib/router';
import { useStore } from '../state/store';
import { LeaderboardSection } from './Leaderboard';

/** 平台首頁（D-PLAT-37）：列出安裝的遊戲與可切換遊戲的排行榜，每款遊戲的大廳在 /<gameId> */
export function PlatformHome() {
  const t = useT();
  const config = useStore((s) => s.config)!;
  const ranked = rankedGames(config.games);
  const [lbGameId, setLbGameId] = useState<string | null>(null);
  const lbGame = pickGame(ranked, lbGameId);

  return (
    <div className="page home">
      <section className="hero">
        <div className="hero__deco" aria-hidden>
          <span>{t('platform.motto')}</span>
        </div>
        <h1 className="hero__title">{config.platform.name}</h1>
        <p className="hero__tagline">{t('platform.tagline')}</p>
        <Greeting />
      </section>
      <Panel title={t('home.games')}>
        {config.games.length === 0 ? (
          <p className="muted">{t('home.gamesEmpty')}</p>
        ) : (
          <ul className="game-list">
            {config.games.map((g) => (
              <GameCard key={g.id} game={g} />
            ))}
          </ul>
        )}
      </Panel>
      {lbGame && (
        <Panel
          title={t('leaderboard.title')}
          actions={
            <Link to={`/leaderboard?gameId=${encodeURIComponent(lbGame.id)}`} className="uk-btn uk-btn--ghost uk-btn--sm">
              {t('leaderboard.viewFull')}
            </Link>
          }
        >
          <LeaderboardSection embedded games={ranked} gameId={lbGame.id} onSelectGame={setLbGameId} />
        </Panel>
      )}
    </div>
  );
}

function GameCard({ game }: { game: PublicConfig['games'][number] }) {
  const t = useT();
  const client = GAME_CLIENTS[game.id];
  const min = Math.min(...game.rulesets.map((r) => r.seats.min));
  const max = Math.max(...game.rulesets.map((r) => r.seats.max));
  return (
    <li className="game-list__item">
      <div className="game-list__main">
        <h2 className="game-list__name">{client ? t(client.nameKey) : game.id}</h2>
        {client?.taglineKey && <p className="muted">{t(client.taglineKey)}</p>}
        <div className="row">
          {game.rulesets.map((r) => (
            <Badge key={r.id}>{t(r.nameKey)}</Badge>
          ))}
          <span className="muted small num">{t('home.seatsRange', { min, max })}</span>
        </div>
      </div>
      <div className="game-list__actions">
        {!game.external && (
          <Link to={`/${game.id}/rules`} className="uk-btn uk-btn--secondary">
            {t('home.rulesLink')}
          </Link>
        )}
        <Link to={`/${game.id}`} className="uk-btn uk-btn--primary">
          {t('home.enter')}
        </Link>
      </div>
    </li>
  );
}

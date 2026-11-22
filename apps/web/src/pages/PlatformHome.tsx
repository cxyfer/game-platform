import type { PublicConfig } from '@platform/protocol';
import { Badge, Panel } from '@platform/ui-kit';
import { Greeting } from '../components/Greeting';
import { GAME_CLIENTS } from '../games';
import { useT } from '../i18n';
import { Link } from '../lib/router';
import { useStore } from '../state/store';

/** 平台首頁（D-PLAT-37）：列出安裝的遊戲，每款遊戲的大廳在 /<gameId> */
export function PlatformHome() {
  const t = useT();
  const config = useStore((s) => s.config)!;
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
      <Link to={`/${game.id}`} className="uk-btn uk-btn--primary">
        {t('home.enter')}
      </Link>
    </li>
  );
}

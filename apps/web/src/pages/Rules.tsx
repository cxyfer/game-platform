import { useCallback } from 'react';
import { GameSubnav } from '../components/GameSubnav';
import { GAME_CLIENTS, pickGame } from '../games';
import { useLocale, useT } from '../i18n';
import { navigate, useLocation } from '../lib/router';
import { useStore } from '../state/store';

/** 規則說明頁（PRD U3）：/<gameId>/rules 顯示單款遊戲並附子導覽；/rules 以分頁切換單款遊戲規則 */
export function Rules({ gameId }: { gameId?: string }) {
  const t = useT();
  const locale = useLocale();
  const config = useStore((s) => s.config)!;
  const { search } = useLocation();
  const tt = useCallback((k: string, p?: Record<string, string | number>) => t(k, p), [t]);

  if (gameId) {
    const game = config.games.find((g) => g.id === gameId);
    const client = game ? GAME_CLIENTS[game.id] : undefined;
    return (
      <div className="page rules-page">
        <header className="rules-head">
          <h1>{client ? t(client.nameKey) : gameId}</h1>
          {client?.taglineKey && <p className="muted">{t(client.taglineKey)}</p>}
        </header>
        <GameSubnav gameId={gameId} active="rules" />
        {client ? <client.RulesHelp key={gameId} locale={locale} t={tt} /> : <p className="muted">{t('rules.unavailable')}</p>}
      </div>
    );
  }

  const hosted = config.games.filter((g) => !g.external && Boolean(GAME_CLIENTS[g.id]));
  const selected = pickGame(hosted, search.get('gameId') ?? search.get('game'));
  const selectedClient = selected ? GAME_CLIENTS[selected.id] : undefined;

  return (
    <div className="page rules-page">
      <h1>{t('nav.rules')}</h1>
      {hosted.length > 1 && selected && (
        <div className="game-tabs" role="tablist" aria-label={t('rules.game')}>
          {hosted.map((g) => {
            const c = GAME_CLIENTS[g.id];
            const active = g.id === selected.id;
            return (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`game-tabs__tab${active ? ' is-on' : ''}`}
                onClick={() => navigate(`/rules?gameId=${encodeURIComponent(g.id)}`, { replace: true })}
              >
                {c ? t(c.nameKey) : g.id}
              </button>
            );
          })}
        </div>
      )}
      {selected && selectedClient ? (
        <selectedClient.RulesHelp key={selected.id} locale={locale} t={tt} />
      ) : (
        <p className="muted">{t('home.gamesEmpty')}</p>
      )}
    </div>
  );
}

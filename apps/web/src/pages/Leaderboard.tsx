import type { LeaderboardRow, PublicConfig } from '@platform/protocol';
import { Panel, Segmented, Select } from '@platform/ui-kit';
import { useEffect, useState } from 'react';
import { GAME_CLIENTS, pickGame, rankedGames } from '../games';
import { useT } from '../i18n';
import { api } from '../lib/http';
import { Link, navigate, useLocation } from '../lib/router';
import { useStore } from '../state/store';

interface Board {
  gameId: string;
  families: string[];
  family: string;
  seasons: Array<{ id: string; name: string; active: boolean }>;
  season: string | null;
  rows: LeaderboardRow[];
}

type GameInfo = PublicConfig['games'][number];

/** 排行榜（P-RATE-03、P-RATE-04、RATE-03c）：以（遊戲、規則組系列、賽季）為單位，隔離無積分局遊戲 */
export function Leaderboard() {
  const t = useT();
  const config = useStore((s) => s.config)!;
  const { search } = useLocation();
  const ranked = rankedGames(config.games);
  const game = pickGame(ranked, search.get('gameId') ?? search.get('game'));
  if (!config.games.length) return <p className="page muted">{t('home.gamesEmpty')}</p>;
  if (!game) {
    return (
      <div className="page">
        <h1>{t('leaderboard.title')}</h1>
        <Panel>
          <p className="muted">{t('leaderboard.noRankedGames')}</p>
        </Panel>
      </div>
    );
  }
  return (
    <GameLeaderboard
      key={game.id}
      game={game}
      games={ranked}
      onSelectGame={(id) => navigate(`/leaderboard?gameId=${encodeURIComponent(id)}`, { replace: true })}
    />
  );
}

function GameLeaderboard({ game, games, onSelectGame }: { game: GameInfo; games: GameInfo[]; onSelectGame: (id: string) => void }) {
  const t = useT();
  const [family, setFamily] = useState<string | null>(null);
  const [season, setSeason] = useState<string | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    const q = new URLSearchParams({ gameId: game.id });
    if (family) q.set('family', family);
    if (season) q.set('season', season);
    api<Board>('GET', `/api/leaderboard?${q}`)
      .then(setBoard)
      .catch(() => {
        setBoard(null);
        setFailed(true);
      });
  }, [family, season, game.id]);

  const familyName = (f: string) => {
    const rs = game.rulesets.find((r) => r.family === f);
    return rs ? t(rs.nameKey) : f;
  };
  const gameName = (id: string) => {
    const client = GAME_CLIENTS[id];
    return client ? t(client.nameKey) : id;
  };

  return (
    <div className="page">
      <h1>{t('leaderboard.title')}</h1>
      <p className="muted">{t('leaderboard.hint')}</p>
      {(games.length > 1 || board) && (
        <div className="row filters">
          {games.length > 1 && (
            <Select aria-label={t('leaderboard.game')} value={game.id} onChange={(e) => onSelectGame(e.target.value)} className="select-sm">
              {games.map((g) => (
                <option key={g.id} value={g.id}>
                  {gameName(g.id)}
                </option>
              ))}
            </Select>
          )}
          {board && board.families.length > 0 && (
            <Segmented label={t('leaderboard.family')} value={board.family} onChange={setFamily} options={board.families.map((f) => ({ value: f, label: familyName(f) }))} />
          )}
          {board && board.seasons.length > 0 && (
            <Select aria-label={t('leaderboard.season')} value={board.season ?? ''} onChange={(e) => setSeason(e.target.value)} className="select-sm">
              {board.seasons.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.active ? t('leaderboard.active') : ''}
                </option>
              ))}
            </Select>
          )}
        </div>
      )}
      <Panel>
        {failed ? (
          <p className="muted">{t('leaderboard.empty')}</p>
        ) : !board ? (
          <p className="muted">{t('common.loading')}</p>
        ) : board.rows.length === 0 ? (
          <p className="muted">{t('leaderboard.empty')}</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('leaderboard.rank')}</th>
                  <th>{t('leaderboard.player')}</th>
                  <th className="num">{t('leaderboard.score')}</th>
                  <th className="num">{t('leaderboard.games')}</th>
                  <th className="num">{t('leaderboard.winrate')}</th>
                </tr>
              </thead>
              <tbody>
                {board.rows.map((r) => (
                  <tr key={r.userId}>
                    <td className="num rank">{r.rank}</td>
                    <td>
                      <Link to={`/u/${r.userId}`}>{r.name}</Link>
                    </td>
                    <td className="num">
                      <b>{r.score}</b>
                    </td>
                    <td className="num">{r.games}</td>
                    <td className="num">{r.games ? `${Math.round((100 * r.wins) / r.games)}%` : '—'}</td>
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

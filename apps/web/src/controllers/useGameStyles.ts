import { useEffect, useState } from 'react';
import { hasGameStyles, mountGameStyles, preloadGame, unmountGameStyles } from '../games';

/**
 * 掛載並管理遊戲的外部樣式表與資源預載（PKG-06）。
 * `enabled = false` 時不掛載並回傳 `true`；`enabled = true` 時於樣式載入完成後回傳 `true`。
 */
export function useGameStyles(gameId: string | null | undefined, enabled = true): boolean {
  const [styledGameId, setStyledGameId] = useState<string | null>(null);

  useEffect(() => {
    if (!gameId) return;
    void preloadGame(gameId);
  }, [gameId]);

  useEffect(() => {
    if (!enabled || !gameId || !hasGameStyles(gameId)) return;
    let active = true;
    void mountGameStyles(gameId).then(() => {
      if (active) setStyledGameId(gameId);
    });
    return () => {
      active = false;
      setStyledGameId(null);
      unmountGameStyles(gameId);
    };
  }, [gameId, enabled]);

  if (!enabled || !gameId) return true;
  return !hasGameStyles(gameId) || styledGameId === gameId;
}

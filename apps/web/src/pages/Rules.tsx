import { useCallback } from 'react';
import { GAME_CLIENTS } from '../games';
import { useLocale, useT } from '../i18n';
import { useStore } from '../state/store';

/** 規則說明頁（PRD U3）：內容由遊戲模組的 RulesHelp 提供；/rules 列出全部遊戲，/<gameId>/rules 只列一款 */
export function Rules({ gameId }: { gameId?: string }) {
  const t = useT();
  const locale = useLocale();
  const config = useStore((s) => s.config)!;
  const tt = useCallback((k: string, p?: Record<string, string | number>) => t(k, p), [t]);
  return (
    <div className="page rules-page">
      {config.games.filter((g) => !gameId || g.id === gameId).map((g) => {
        const client = GAME_CLIENTS[g.id];
        if (!client) return null;
        return <client.RulesHelp key={g.id} locale={locale} t={tt} />;
      })}
    </div>
  );
}

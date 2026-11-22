import type { MeResponse } from '@platform/protocol';
import { Segmented } from '@platform/ui-kit';
import { useState } from 'react';
import { GAME_CLIENTS } from '../games';
import { useT } from '../i18n';
import { ApiError, api } from '../lib/http';
import { setState, toast, useStore } from '../state/store';
import { gamesWithFields } from './playerFields';

const NONE = '';

/**
 * 玩家資料設定（ID-11 系列）：依遊戲宣告的單選欄位產生，訪客與會員都能設定，選了就立刻存。
 * 欄位標題、選項與用途說明由遊戲提供（字串在遊戲的前端 messages），平台附上固定的可見範圍提醒（ID-11c）。
 * 沒有宣告欄位的遊戲不顯示任何東西（ID-11）；`gameId` 省略時列出所有遊戲（個人頁）。
 */
export function PlayerFieldsForm({ gameId }: { gameId?: string }) {
  const t = useT();
  const me = useStore((s) => s.me);
  const config = useStore((s) => s.config);
  const [busy, setBusy] = useState(false);
  if (!me || !config) return null;

  const games = gamesWithFields(config.games, gameId);
  if (!games.length) return null;

  const pick = async (game: string, key: string, value: string) => {
    const current = me.attributes[game]?.[key] ?? NONE;
    if (busy || value === current) return;
    setBusy(true);
    try {
      const r = await api<MeResponse>('PATCH', '/api/me', { attributes: { [game]: { [key]: value === NONE ? null : value } } });
      setState({ me: r.user });
      toast(t('playerFields.saved'), 'ok');
    } catch (e) {
      toast(t(e instanceof ApiError ? e.messageKey : 'platform.err.internal'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="player-fields">
      {games.map((g) => (
        <section key={g.id} className="player-fields__game" aria-label={t(GAME_CLIENTS[g.id]?.nameKey ?? g.id)}>
          {!gameId && <h3 className="player-fields__title">{t(GAME_CLIENTS[g.id]?.nameKey ?? g.id)}</h3>}
          {g.playerFields.map((f) => (
            <div key={f.key} className="player-field">
              <span className="uk-field__label">{t(f.labelKey)}</span>
              <Segmented<string>
                label={t(f.labelKey)}
                value={me.attributes[g.id]?.[f.key] ?? NONE}
                onChange={(v) => void pick(g.id, f.key, v)}
                options={[
                  { value: NONE, label: t('playerFields.none'), disabled: busy },
                  ...f.options.map((o) => ({ value: o, label: t(`${f.labelKey}.${o}`), disabled: busy })),
                ]}
              />
              <p className="uk-field__hint">
                {t(f.hintKey)} {t('playerFields.visibility')}
              </p>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

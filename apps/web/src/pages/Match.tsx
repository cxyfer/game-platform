import type { RoomState } from '@platform/protocol';
import { Button, Dialog, Drawer, Toggle, type TableSeat } from '@platform/ui-kit';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChatPanel } from '../components/ChatPanel';
import { ResultsDialog } from '../components/ResultsDialog';
import { GAME_CLIENTS, preloadGame, rulesFor } from '../games';
import { useLocale, useT } from '../i18n';
import { realtime } from '../lib/realtime';
import { navigate } from '../lib/router';
import { useStore, type MatchEnd, type MatchState } from '../state/store';

/** 對局外殼（GAME_MODULE §6）：頂欄、計時、聊天抽屜、規則、結算由平台負責，牌桌交給遊戲 */
export function MatchView({ room, match, end, onDismissEnd }: { room: RoomState; match: MatchState; end: MatchEnd | null; onDismissEnd: () => void }) {
  const t = useT();
  const locale = useLocale();
  const me = useStore((s) => s.me)!;
  const conn = useStore((s) => s.conn);
  const unread = useStore((s) => s.chat[room.id]?.length ?? 0);
  const [chat, setChat] = useState(false);
  const [rules, setRules] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [seenChat, setSeenChat] = useState(0);
  const client = GAME_CLIENTS[match.gameId];
  useEffect(() => {
    void preloadGame(match.gameId);
  }, [match.gameId]);
  // 用開局時的規則版本（P-MATCH-06）；前端沒有那個版本就不提供操作，由代打處理逾時
  const rulesModule = rulesFor(match.gameId, match.rulesVersion);
  const seat = match.viewer.kind === 'seat' ? match.viewer.seat : null;

  // 合法指令在前端用同一個 GameModule 計算（D-PLAT-14）
  const legal = useMemo(() => {
    if (!rulesModule || seat === null || match.status !== 'playing' || match.queued) return [];
    if (!match.pending.some((p) => p.seat === seat)) return [];
    try {
      return rulesModule.legal(match.view, seat) as unknown[];
    } catch {
      return [];
    }
  }, [rulesModule, match.view, match.pending, match.queued, match.status, seat]);

  const seats: TableSeat[] = useMemo(
    () =>
      match.seats.map((s) => {
        const p = match.presence.find((x) => x.seat === s.seat);
        return { ...s, connected: p?.connected ?? true, autopilot: p?.autopilot ?? false, left: p?.left ?? false };
      }),
    [match.seats, match.presence],
  );

  const send = useCallback((cmd: unknown) => realtime.cmd(match.matchId, match.version, cmd), [match.matchId, match.version]);
  const tt = useCallback((k: string, p?: Record<string, string | number>) => t(k, p), [t]);

  if (!client) return <p>{match.gameId}</p>;
  const Table = client.Table;
  const summary = client.summary?.(match.view, tt);
  const seated = seat !== null && match.status === 'playing';

  return (
    <div className="match">
      <div className="match__bar">
        <div className="match__summary">
          {summary && (
            <>
              <b>{summary.title}</b>
              <span className="muted">{summary.detail}</span>
            </>
          )}
          {match.viewer.kind === 'spectator' && <span className="uk-badge">{t('match.spectating')}</span>}
          {room.settings.ranked && <span className="uk-badge uk-badge--brass">{t('common.ranked')}</span>}
          {conn !== 'open' && <span className="uk-badge uk-badge--danger">{t(`conn.${conn}`)}</span>}
        </div>
        <div className="match__tools">
          {seated && (
            <span title={t('match.autopassHint')}>
              <Toggle checked={match.autopass} onChange={(on) => realtime.send({ type: 'match.autopass', matchId: match.matchId, on })} label={t('match.autopass')} />
            </span>
          )}
          <Button
            size="sm"
            onClick={() => {
              setChat(true);
              setSeenChat(unread);
            }}
          >
            {t('match.chat')}
            {unread > seenChat && !chat && <span className="dot" aria-hidden />}
          </Button>
          <Button size="sm" onClick={() => setRules(true)}>
            {t('match.rules')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => (seated ? setLeaving(true) : (realtime.send({ type: 'room.leave', roomId: room.id }), navigate(`/${match.gameId}`)))}>
            {t('match.leave')}
          </Button>
        </div>
      </div>
      {match.status === 'paused' && <div className="notice notice--danger">{t('match.paused')}</div>}
      {match.status === 'aborted' && <div className="notice notice--danger">{t('match.aborted')}</div>}

      <div className="match__table">
        <Table
          view={match.view}
          viewer={match.viewer}
          legal={legal}
          pending={match.pending}
          deadlines={match.deadlines}
          banks={match.banks}
          events={match.events}
          eventSeq={match.eventSeq}
          queued={match.queued}
          seats={seats}
          locale={locale}
          t={tt}
          serverNow={realtime.now}
          send={send}
          mode="live"
        />
      </div>

      <Drawer open={chat} onClose={() => setChat(false)} title={t('chat.title')}>
        <ChatPanel roomId={room.id} matchId={match.matchId} />
      </Drawer>
      <Dialog open={rules} onClose={() => setRules(false)} title={t('match.rules')} wide>
        <client.RulesHelp locale={locale} t={tt} />
      </Dialog>
      <Dialog
        open={leaving}
        onClose={() => setLeaving(false)}
        title={t('match.leave')}
        footer={
          <>
            <Button onClick={() => setLeaving(false)}>{t('common.cancel')}</Button>
            <Button
              variant="danger"
              onClick={() => {
                realtime.send({ type: 'room.leave', roomId: room.id });
                navigate(`/${match.gameId}`);
              }}
            >
              {t('room.leave')}
            </Button>
          </>
        }
      >
        <p>{t('room.leaveConfirm')}</p>
      </Dialog>
      {end && (
        <ResultsDialog
          end={end}
          match={match}
          isHost={room.hostId === me.id}
          onClose={onDismissEnd}
          onRematch={() => {
            realtime.send({ type: 'room.rematch', roomId: room.id });
            onDismissEnd();
          }}
        />
      )}
    </div>
  );
}

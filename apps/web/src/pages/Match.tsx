import type { RoomState } from '@platform/protocol';
import { Button, Dialog, Drawer, Spinner, Toggle, type TableSeat } from '@platform/ui-kit';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChatPanel } from '../components/ChatPanel';
import { ResultsDialog } from '../components/ResultsDialog';
import { GAME_CLIENTS, hasGameStyles, legalCommands, mountGameStyles, preloadGame, rulesFor, unmountGameStyles } from '../games';
import { useLocale, useT } from '../i18n';
import { realtime } from '../lib/realtime';
import { navigate } from '../lib/router';
import { toast, useStore, type MatchEnd, type MatchState } from '../state/store';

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
  const suspend = useStore((s) => (s.suspend?.matchId === match.matchId ? s.suspend : null));
  const client = GAME_CLIENTS[match.gameId];
  const [styledGameId, setStyledGameId] = useState<string | null>(null);
  const stylesReady = !hasGameStyles(match.gameId) || styledGameId === match.gameId;
  useEffect(() => {
    void preloadGame(match.gameId);
  }, [match.gameId]);
  useEffect(() => {
    if (!hasGameStyles(match.gameId)) return;
    let active = true;
    void mountGameStyles(match.gameId).then(() => {
      if (active) setStyledGameId(match.gameId);
    });
    return () => {
      active = false;
      setStyledGameId(null);
      unmountGameStyles(match.gameId);
    };
  }, [match.gameId]);
  // 用開局時的規則版本（P-MATCH-06）；前端沒有那個版本就不提供操作，由代打處理逾時
  const rulesModule = rulesFor(match.gameId, match.rulesVersion);
  const seat = match.viewer.kind === 'seat' ? match.viewer.seat : null;

  // 暫存提議被取消時告訴大家原因（MATCH-31）
  useEffect(() => {
    if (suspend?.reason) toast(t(`match.suspend.reason.${suspend.reason}`));
  }, [suspend?.seq, suspend?.reason, t]);

  // 合法指令在前端用同一個 GameModule 計算（D-PLAT-14）；非枚舉遊戲省略 legal 時安全退回空陣列（SDK-10）
  const legal = useMemo(() => {
    if (!rulesModule || seat === null || match.status !== 'playing' || match.queued) return [];
    if (!match.pending.some((p) => p.seat === seat)) return [];
    return legalCommands(rulesModule, match.view, seat);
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
  if (!stylesReady) return <Spinner label={t('common.loading')} />;
  const Table = client.Table;
  const summary = client.summary?.(match.view, tt);
  const seated = seat !== null && match.status === 'playing';
  // 只有休閒局、而且遊戲宣告支援暫存才提供（MATCH-30）；前端沒有開局版本的規則時不提供，由伺服器拒絕
  const canSuspend = seated && !room.settings.ranked && rulesModule?.resume === 'suspend';
  const proposal = suspend?.proposal ?? null;
  const nameOf = (userId: string) => match.seats.find((x) => x.userId === userId)?.name ?? '?';
  const sendSuspend = (action: 'propose' | 'agree' | 'decline' | 'cancel') => realtime.send({ type: 'match.suspend', matchId: match.matchId, action });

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
          {seated && client.supportsAutopass && (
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
          {canSuspend && !proposal && (
            <span title={t('match.suspend.hint')}>
              <Button size="sm" onClick={() => sendSuspend('propose')}>
                {t('match.suspend')}
              </Button>
            </span>
          )}
          <Button size="sm" variant="ghost" onClick={() => (seated ? setLeaving(true) : (realtime.send({ type: 'room.leave', roomId: room.id }), navigate(`/${match.gameId}`)))}>
            {t('match.leave')}
          </Button>
        </div>
      </div>
      {canSuspend && proposal && (
        <div className="notice" role="status" data-testid="suspend-proposal">
          <span>{t('match.suspend.proposal', { name: nameOf(proposal.proposedBy), agreed: proposal.agreed.length, total: proposal.required.length })}</span>
          {proposal.proposedBy === me.id ? (
            <>
              <span className="muted">{t('match.suspend.waiting')}</span>
              <Button size="sm" onClick={() => sendSuspend('cancel')}>
                {t('match.suspend.cancel')}
              </Button>
            </>
          ) : proposal.required.includes(me.id) && !proposal.agreed.includes(me.id) ? (
            <>
              <Button size="sm" variant="primary" onClick={() => sendSuspend('agree')}>
                {t('match.suspend.agree')}
              </Button>
              <Button size="sm" onClick={() => sendSuspend('decline')}>
                {t('match.suspend.decline')}
              </Button>
            </>
          ) : (
            <span className="muted">{t('match.suspend.waiting')}</span>
          )}
        </div>
      )}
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
          timeBankMs={match.timeBankMs}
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
        <ChatPanel roomId={room.id} matchId={match.matchId} gameId={match.gameId} />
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

import type { RoomState, SuspendProposal } from '@platform/protocol';
import type { GameClientModule, TableProps, TableSeat } from '@platform/ui-kit';
import { useCallback, useEffect, useMemo } from 'react';
import { GAME_CLIENTS, legalCommands, rulesFor } from '../games';
import { useLocale, useT } from '../i18n';
import { realtime, type ConnState } from '../lib/realtime';
import { navigate } from '../lib/router';
import { toast, useStore, type MatchEnd, type MatchState } from '../state/store';
import { useChatController, type WebChatController } from './useChatController';
import { useGameStyles } from './useGameStyles';

export interface WebMatchSuspendController {
  canSuspend: boolean;
  proposal: SuspendProposal | null;
  nameOf(userId: string): string;
  propose(): void;
  agree(): void;
  decline(): void;
  cancel(): void;
}

export interface WebMatchController extends TableProps {
  matchId: string;
  roomId: string;
  gameId: string;
  rulesetId: string;
  rulesVersion: string;
  status: MatchState['status'];
  ranked: boolean;
  isHost: boolean;
  seated: boolean;
  meId: string;
  connectionState: ConnState;
  autopass: boolean;
  supportsAutopass: boolean;
  setAutopass(on: boolean): void;
  stylesReady: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: GameClientModule<any, any, any> | undefined;
  summary: { title: string; detail: string } | undefined;
  suspend: WebMatchSuspendController;
  chat: WebChatController;
  end: MatchEnd | null;
  actions: {
    leave(): void;
    rematch(): void;
    openReplay(): void;
    returnToLobby(): void;
    dismissResults(): void;
  };
}

export function useMatchController({
  room,
  match,
  end,
  onDismissEnd,
  mountStyles = true,
}: {
  room: RoomState;
  match: MatchState;
  end: MatchEnd | null;
  onDismissEnd: () => void;
  mountStyles?: boolean;
}): WebMatchController {
  const t = useT();
  const locale = useLocale();
  const me = useStore((s) => s.me)!;
  const connectionState = useStore((s) => s.conn);
  const suspendState = useStore((s) => (s.suspend?.matchId === match.matchId ? s.suspend : null));
  const client = GAME_CLIENTS[match.gameId];
  const stylesReady = useGameStyles(match.gameId, mountStyles);
  const chat = useChatController(room.id, match.gameId, match.matchId);

  // 用開局時的規則版本（P-MATCH-06）；前端沒有那個版本就不提供操作，由代打處理逾時
  const rulesModule = rulesFor(match.gameId, match.rulesVersion);
  const seat = match.viewer.kind === 'seat' ? match.viewer.seat : null;

  // 暫存提議被取消時告訴大家原因（MATCH-31）
  useEffect(() => {
    if (suspendState?.reason) toast(t(`match.suspend.reason.${suspendState.reason}`));
  }, [suspendState?.seq, suspendState?.reason, t]);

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
  const setAutopass = useCallback((on: boolean) => {
    realtime.send({ type: 'match.autopass', matchId: match.matchId, on });
  }, [match.matchId]);

  const seated = seat !== null && match.status === 'playing';
  const canSuspend = seated && !room.settings.ranked && rulesModule?.resume === 'suspend';
  const proposal = suspendState?.proposal ?? null;
  const nameOf = useCallback((userId: string) => match.seats.find((x) => x.userId === userId)?.name ?? '?', [match.seats]);
  const sendSuspend = useCallback(
    (action: 'propose' | 'agree' | 'decline' | 'cancel') => {
      realtime.send({ type: 'match.suspend', matchId: match.matchId, action });
    },
    [match.matchId],
  );

  const suspend: WebMatchSuspendController = useMemo(
    () => ({
      canSuspend,
      proposal,
      nameOf,
      propose: () => sendSuspend('propose'),
      agree: () => sendSuspend('agree'),
      decline: () => sendSuspend('decline'),
      cancel: () => sendSuspend('cancel'),
    }),
    [canSuspend, proposal, nameOf, sendSuspend],
  );

  const actions = useMemo(
    () => ({
      leave() {
        realtime.send({ type: 'room.leave', roomId: room.id });
        navigate(`/${match.gameId}`);
      },
      rematch() {
        realtime.send({ type: 'room.rematch', roomId: room.id });
        onDismissEnd();
      },
      openReplay() {
        navigate(`/replay/${end?.matchId ?? match.matchId}`);
      },
      returnToLobby() {
        onDismissEnd();
      },
      dismissResults() {
        onDismissEnd();
      },
    }),
    [room.id, match.gameId, match.matchId, end?.matchId, onDismissEnd],
  );

  const summary = client?.summary?.(match.view, tt);

  return {
    view: match.view,
    viewer: match.viewer,
    legal,
    pending: match.pending,
    deadlines: match.deadlines,
    banks: match.banks,
    timeBankMs: match.timeBankMs,
    events: match.events,
    eventSeq: match.eventSeq,
    queued: match.queued,
    seats,
    locale,
    t: tt,
    serverNow: realtime.now,
    send,
    mode: 'live',
    matchId: match.matchId,
    roomId: match.roomId,
    gameId: match.gameId,
    rulesetId: match.rulesetId,
    rulesVersion: match.rulesVersion,
    status: match.status,
    ranked: room.settings.ranked,
    isHost: room.hostId === me.id,
    seated,
    meId: me.id,
    connectionState,
    autopass: match.autopass,
    supportsAutopass: Boolean(client?.supportsAutopass),
    setAutopass,
    stylesReady,
    client,
    summary,
    suspend,
    chat,
    end,
    actions,
  };
}

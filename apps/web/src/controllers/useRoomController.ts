import type { BotLevel } from '@platform/game-sdk';
import type { ClientMsg, MeResponse, PublicConfig, RoomSeatState, RoomSettings, RoomState } from '@platform/protocol';
import type { Locale } from '@platform/ui-kit';
import { useCallback, useMemo } from 'react';
import { allowedBotLevels } from '../components/RoomSettingsForm';
import { useLocale, useT } from '../i18n';
import { realtime, type ConnState } from '../lib/realtime';
import { navigate } from '../lib/router';
import { toast, useStore } from '../state/store';
import { useChatController, type WebChatController } from './useChatController';

export interface WebRoomController {
  room: RoomState;
  me: MeResponse['user'];
  config: PublicConfig;
  selfSeat: RoomSeatState | null;
  isHost: boolean;
  canRanked: boolean;
  canStart: boolean;
  startBlockers: string[];
  game: PublicConfig['games'][number] | undefined;
  currentRuleset: PublicConfig['games'][number]['rulesets'][number] | undefined;
  availableRulesets: PublicConfig['games'][number]['rulesets'];
  botLevelsForCurrentRuleset: readonly BotLevel[];
  connectionState: ConnState;
  chat: WebChatController;
  inviteUrl: string;
  locale: Locale;
  t: (key: string, params?: Record<string, string | number>) => string;
  sendRaw(msg: ClientMsg): void;
  setRuleset(rulesetId: string): void;
  setSeats(n: number): void;
  setSettings(patch: Partial<RoomSettings>): void;
  setOptions(patch: Record<string, unknown>): void;
  setTiming(timing: RoomSettings['timing']): void;
  setSeatMeta(seat: number, meta: Record<string, unknown> | null): void;
  sit(seat: number): void;
  stand(): void;
  toggleReady(): void;
  setReady(ready: boolean): void;
  addBot(seat: number, level: BotLevel): void;
  removeBot(seat: number): void;
  kick(userId: string): void;
  transferHost(userId: string): void;
  startMatch(): void;
  rematch(): void;
  leaveRoom(): void;
  copyInviteCode(): Promise<void>;
  copyInviteLink(): Promise<void>;
}

export function useRoomController(room: RoomState): WebRoomController {
  const t = useT();
  const locale = useLocale();
  const me = useStore((s) => s.me)!;
  const config = useStore((s) => s.config)!;
  const connectionState = useStore((s) => s.conn);
  const chat = useChatController(room.id, room.settings.gameId);

  const isHost = room.hostId === me.id;
  const selfSeat = useMemo(() => room.seats.find((s) => s.user?.id === me.id) ?? null, [room.seats, me.id]);
  const canRanked = me.kind === 'member' && (me.emailVerified || me.credentials.some((c) => c !== 'password'));
  const game = useMemo(() => config.games.find((g) => g.id === room.settings.gameId), [config.games, room.settings.gameId]);
  const availableRulesets = useMemo(() => game?.rulesets ?? [], [game]);
  const currentRuleset = useMemo(() => availableRulesets.find((r) => r.id === room.settings.rulesetId), [availableRulesets, room.settings.rulesetId]);
  const botLevelsForCurrentRuleset = useMemo(() => allowedBotLevels(currentRuleset), [currentRuleset]);
  const startBlockers = useMemo(() => (room.blockedKey ? [room.blockedKey] : []), [room.blockedKey]);
  const canStart = isHost && room.state === 'waiting' && !room.blockedKey;
  const inviteUrl = `${location.origin}/join/${room.code}`;

  const sendRaw = useCallback(
    (msg: ClientMsg) => {
      if (!realtime.send(msg)) toast(t('platform.err.network'), 'error');
    },
    [t],
  );

  const copyText = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        toast(t('common.copied'), 'ok');
      } catch {
        toast(text);
      }
    },
    [t],
  );

  const setSettings = useCallback((patch: Partial<RoomSettings>) => sendRaw({ type: 'room.settings', roomId: room.id, settings: patch }), [room.id, sendRaw]);
  const setRuleset = useCallback((rulesetId: string) => setSettings({ rulesetId }), [setSettings]);
  const setSeats = useCallback((seats: number) => setSettings({ seats }), [setSettings]);
  const setOptions = useCallback(
    (patch: Record<string, unknown>) => setSettings({ gameOptions: { ...room.settings.gameOptions, ...patch } }),
    [room.settings.gameOptions, setSettings],
  );
  const setTiming = useCallback((timing: RoomSettings['timing']) => setSettings({ timing }), [setSettings]);
  const setSeatMeta = useCallback(
    (seat: number, meta: Record<string, unknown> | null) => sendRaw({ type: 'room.seatMeta', roomId: room.id, seat, meta }),
    [room.id, sendRaw],
  );
  const sit = useCallback((seat: number) => sendRaw({ type: 'room.sit', roomId: room.id, seat }), [room.id, sendRaw]);
  const stand = useCallback(() => sendRaw({ type: 'room.stand', roomId: room.id }), [room.id, sendRaw]);
  const setReady = useCallback((ready: boolean) => sendRaw({ type: 'room.ready', roomId: room.id, ready }), [room.id, sendRaw]);
  const toggleReady = useCallback(() => {
    if (selfSeat) setReady(!selfSeat.ready);
  }, [selfSeat, setReady]);
  const addBot = useCallback((seat: number, level: BotLevel) => sendRaw({ type: 'room.bot', roomId: room.id, seat, level }), [room.id, sendRaw]);
  const removeBot = useCallback((seat: number) => sendRaw({ type: 'room.bot', roomId: room.id, seat, level: null }), [room.id, sendRaw]);
  const kick = useCallback((userId: string) => sendRaw({ type: 'room.kick', roomId: room.id, userId }), [room.id, sendRaw]);
  const transferHost = useCallback((userId: string) => sendRaw({ type: 'room.transfer', roomId: room.id, userId }), [room.id, sendRaw]);
  const startMatch = useCallback(() => sendRaw({ type: 'room.start', roomId: room.id }), [room.id, sendRaw]);
  const rematch = useCallback(() => sendRaw({ type: 'room.rematch', roomId: room.id }), [room.id, sendRaw]);
  const leaveRoom = useCallback(() => {
    sendRaw({ type: 'room.leave', roomId: room.id });
    navigate(`/${room.settings.gameId}`);
  }, [room.id, room.settings.gameId, sendRaw]);
  const copyInviteCode = useCallback(() => copyText(room.code), [copyText, room.code]);
  const copyInviteLink = useCallback(() => copyText(inviteUrl), [copyText, inviteUrl]);

  const tt = useCallback((k: string, p?: Record<string, string | number>) => t(k, p), [t]);

  return {
    room,
    me,
    config,
    selfSeat,
    isHost,
    canRanked,
    canStart,
    startBlockers,
    game,
    currentRuleset,
    availableRulesets,
    botLevelsForCurrentRuleset,
    connectionState,
    chat,
    inviteUrl,
    locale,
    t: tt,
    sendRaw,
    setRuleset,
    setSeats,
    setSettings,
    setOptions,
    setTiming,
    setSeatMeta,
    sit,
    stand,
    toggleReady,
    setReady,
    addBot,
    removeBot,
    kick,
    transferHost,
    startMatch,
    rematch,
    leaveRoom,
    copyInviteCode,
    copyInviteLink,
  };
}

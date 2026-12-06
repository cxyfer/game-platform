import { OMNISCIENT, seatViewer, SPECTATOR, type Viewer } from '@platform/game-sdk';
import type { ReplayResponse } from '@platform/protocol';
import type { GameClientModule, Locale, TableProps, TableSeat } from '@platform/ui-kit';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { GAME_CLIENTS, GAME_RULES, rulesFor } from '../games';
import { useLocale, useT } from '../i18n';
import { api } from '../lib/http';
import { useGameStyles } from './useGameStyles';

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface Frame {
  state: unknown;
  events: unknown[];
}

export interface WebReplayControls {
  step: number;
  maxStep: number;
  playing: boolean;
  speed: number;
  viewerKey: string;
  viewerOptions: Array<{ value: string; label: string }>;
  suspensions: ReplayResponse['suspensions'];
  seek(step: number): void;
  first(): void;
  prev(): void;
  next(): void;
  last(): void;
  togglePlay(): void;
  setSpeed(speed: number): void;
  setViewerKey(key: string): void;
}

export interface WebReplayController {
  status: 'loading' | 'missing' | 'version-mismatch' | 'ready';
  data: ReplayResponse | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client: GameClientModule<any, any, any> | undefined;
  stylesReady: boolean;
  locale: Locale;
  t: (key: string, params?: Record<string, string | number>) => string;
  replay: WebReplayControls;
  tableProps: TableProps | null;
}

export function useReplayController(matchId: string): WebReplayController {
  const t = useT();
  const locale = useLocale();
  const [data, setData] = useState<ReplayResponse | null | 'missing'>(null);
  const [step, setStep] = useState(0);
  const [viewerKey, setViewerKey] = useState('omniscient');
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setStep(0);
    setPlaying(false);
    api<ReplayResponse>('GET', `/api/matches/${encodeURIComponent(matchId)}/replay`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch(() => {
        if (!cancelled) setData('missing');
      });
    return () => {
      cancelled = true;
    };
  }, [matchId]);

  const replayData = data && data !== 'missing' ? data : null;
  const stylesReady = useGameStyles(replayData?.gameId ?? null, Boolean(replayData));

  // 優先用開局時的規則版本；沒有就退回最新版，下面的 versionOk 會擋下來並提示
  const rules = replayData ? (rulesFor(replayData.gameId, replayData.rulesVersion) ?? GAME_RULES[replayData.gameId]) : undefined;
  const versionOk = Boolean(rules && replayData && rules.rulesVersion === replayData.rulesVersion);

  // 一次算好所有步驟（一局最多幾千步，記憶體可接受）
  const frames = useMemo<Frame[] | null>(() => {
    if (!replayData || !rules || !versionOk) return null;
    const out: Frame[] = [];
    // seatInit 是開局時的座位快照，和伺服器 setup 用同一份，才能重算出一樣的結果（P-REC-06）
    let s = rules.setup(replayData.rulesetId, replayData.options, replayData.seatCount, fromBase64(replayData.seed), replayData.seatInit);
    out.push({ state: s, events: [] });
    for (const c of replayData.commands) {
      const r = rules.apply(s, c.seat, c.payload);
      if (!r.ok) break;
      s = r.state;
      out.push({ state: s, events: r.events });
    }
    return out;
  }, [replayData, rules, versionOk]);

  useEffect(() => {
    if (frames) setStep(0);
  }, [frames]);

  const maxStep = frames ? frames.length - 1 : 0;

  useEffect(() => {
    if (!playing || !frames) return;
    if (step >= frames.length - 1) {
      setPlaying(false);
      return;
    }
    const h = setTimeout(() => setStep((x) => Math.min(frames.length - 1, x + 1)), 700 / speed);
    return () => clearTimeout(h);
  }, [playing, step, frames, speed]);

  const viewer: Viewer = viewerKey === 'omniscient' ? OMNISCIENT : viewerKey === 'spectator' ? SPECTATOR : seatViewer(Number(viewerKey));
  const frame = frames?.[step];
  const view = useMemo(() => (frame && rules ? rules.view(frame.state, viewer) : null), [frame, rules, viewerKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // 重播的 events 是到目前步驟為止的完整歷史（TableProps.events），依所選視角遮蔽
  const redacted = useMemo(() => {
    if (!frames || !rules) return [];
    return frames.map((f) => f.events.map((e) => rules.redact(e, viewer)).filter((e) => e !== null));
  }, [frames, rules, viewerKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const events = useMemo(() => redacted.slice(0, step + 1).flat(), [redacted, step]);

  const seats: TableSeat[] = useMemo(
    () => (replayData ? replayData.seats.map((s) => ({ ...s, connected: true, autopilot: false, left: false })) : []),
    [replayData],
  );
  const tt = useCallback((k: string, p?: Record<string, string | number>) => t(k, p), [t]);
  const noSend = useCallback(async () => ({ ok: false as const, messageKey: 'replay.readonly' }), []);

  const viewerOptions = useMemo(() => {
    const opts = [
      { value: 'omniscient', label: tt('replay.omniscient') },
      { value: 'spectator', label: tt('replay.spectator') },
    ];
    if (replayData) {
      for (const s of replayData.seats) {
        opts.push({ value: String(s.seat), label: tt('replay.seat', { n: s.seat + 1, name: s.name }) });
      }
    }
    return opts;
  }, [replayData, tt]);

  const seek = useCallback((i: number) => setStep(Math.max(0, Math.min(maxStep, i))), [maxStep]);
  const first = useCallback(() => setStep(0), []);
  const prev = useCallback(() => setStep((x) => Math.max(0, x - 1)), []);
  const next = useCallback(() => setStep((x) => Math.min(maxStep, x + 1)), [maxStep]);
  const last = useCallback(() => setStep(maxStep), [maxStep]);
  const togglePlay = useCallback(() => setPlaying((p) => !p), []);

  const client = replayData ? GAME_CLIENTS[replayData.gameId] : undefined;
  const timeBankMs = replayData ? (replayData.timeBankMs ?? rules?.rulesets.find((x) => x.id === replayData.rulesetId)?.timeBankMs) : undefined;

  const status: WebReplayController['status'] =
    data === null
      ? 'loading'
      : data === 'missing'
        ? 'missing'
        : !versionOk
          ? 'version-mismatch'
          : !client || !frames || view === null || !stylesReady
            ? 'loading'
            : 'ready';

  const tableProps: TableProps | null =
    status === 'ready'
      ? {
          view,
          viewer,
          legal: [],
          pending: [],
          deadlines: {},
          banks: {},
          timeBankMs,
          events,
          eventSeq: step,
          queued: null,
          seats,
          locale,
          t: tt,
          serverNow: Date.now,
          send: noSend,
          mode: 'replay',
        }
      : null;

  return {
    status,
    data: replayData,
    client,
    stylesReady,
    locale,
    t: tt,
    replay: {
      step,
      maxStep,
      playing,
      speed,
      viewerKey,
      viewerOptions,
      suspensions: replayData?.suspensions ?? [],
      seek,
      first,
      prev,
      next,
      last,
      togglePlay,
      setSpeed,
      setViewerKey,
    },
    tableProps,
  };
}

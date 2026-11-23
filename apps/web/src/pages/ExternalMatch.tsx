import type { RoomState } from '@platform/protocol';
import { Button, Spinner } from '@platform/ui-kit';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { api } from '../lib/http';
import { deliverEntry, frameOrigin, isEntryRequest } from '../lib/externalBridge';
import { realtime } from '../lib/realtime';
import { navigate } from '../lib/router';
import { useStore } from '../state/store';

/**
 * 外接遊戲的對局頁（EXT-13）：嵌入遊戲伺服器提供的玩家頁面。對局由遊戲伺服器執行，
 * 平台沒有牌桌、觀戰、代打與重播；入場憑證只經 postMessage 交給嵌入頁面，不放在網址裡。
 */
export function ExternalMatchView({ room, playUrl }: { room: RoomState; playUrl: string }) {
  const t = useT();
  const me = useStore((s) => s.me)!;
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const matchId = room.matchId!;
  const origin = frameOrigin(playUrl);
  const seated = room.seats.some((s) => s.user?.id === me.id);

  const leave = () => {
    realtime.send({ type: 'room.leave', roomId: room.id });
    navigate(`/${room.settings.gameId}`);
  };

  /** 向平台取得入場憑證並送給嵌入頁面；頁面載入完成與頁面請求新憑證時呼叫 */
  const sendEntry = useCallback(async () => {
    const target = frame.current?.contentWindow;
    if (!target) return;
    try {
      const grant = await api<{ token: string; expiresAt: number }>('POST', `/api/matches/${matchId}/entry`);
      setStatus(deliverEntry(target, playUrl, { token: grant.token, matchId, expiresAt: grant.expiresAt }) ? 'ready' : 'failed');
    } catch {
      setStatus('failed');
    }
  }, [matchId, playUrl]);

  useEffect(() => {
    if (!origin) return;
    const onMessage = (e: MessageEvent) => {
      if (isEntryRequest(e, origin, frame.current?.contentWindow)) void sendEntry();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [origin, sendEntry]);

  if (!seated || !origin) {
    return (
      <div className="page">
        <div className="notice notice--danger">
          <span>{t(origin ? 'external.noSpectate' : 'external.badUrl')}</span>
          <Button size="sm" onClick={leave}>
            {t('match.leave')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="match match--external">
      <div className="match__bar">
        <div className="match__summary">{status === 'loading' && <Spinner label={t('external.loading')} />}</div>
        <div className="match__tools">
          <Button size="sm" variant="ghost" onClick={leave}>
            {t('match.leave')}
          </Button>
        </div>
      </div>
      {status === 'failed' && (
        <div className="notice notice--danger">
          <span>{t('external.entryFailed')}</span>
          <Button size="sm" onClick={() => void sendEntry()}>
            {t('external.retry')}
          </Button>
        </div>
      )}
      <iframe
        ref={frame}
        className="external-frame"
        title={t('external.frameTitle')}
        src={playUrl}
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-pointer-lock"
        allow="fullscreen"
        referrerPolicy="no-referrer"
        onLoad={() => void sendEntry()}
      />
    </div>
  );
}

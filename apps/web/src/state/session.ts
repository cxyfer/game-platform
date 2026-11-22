import type { MeResponse, PublicConfig } from '@platform/protocol';
import { api } from '../lib/http';
import { realtime } from '../lib/realtime';
import { setState } from './store';

/** 首次造訪：建立（或沿用）訪客 session，再連上 WebSocket（P-ID-01、D-PLAT-21） */
export async function bootstrap(): Promise<void> {
  const [me, config] = await Promise.all([api<MeResponse>('POST', '/api/session', {}), api<PublicConfig>('GET', '/api/config')]);
  setState({ me: me.user, config });
  realtime.start();
}

export async function refreshMe(): Promise<void> {
  const me = await api<MeResponse>('GET', '/api/me');
  setState({ me: me.user });
}

/** 登入、登出、綁定後：session 換了，WebSocket 要用新身分重連 */
export async function sessionChanged(me?: MeResponse): Promise<void> {
  if (me) setState({ me: me.user });
  else {
    const fresh = await api<MeResponse>('POST', '/api/session', {});
    setState({ me: fresh.user });
  }
  setState({ room: null, match: null, end: null, activeMatch: null });
  realtime.resume = null;
  realtime.restart();
}

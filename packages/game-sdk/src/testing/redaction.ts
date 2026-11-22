import type { GameModule, SeatId, Viewer } from '../types';
import { SPECTATOR, seatViewer } from '../types';

export interface Leak {
  viewer: string;
  factId: string;
  token: string;
  where: 'view' | 'event';
}

function contains(json: string, token: string): boolean {
  return json.includes(JSON.stringify(token));
}

function viewerName(v: Viewer): string {
  return v.kind === 'seat' ? `seat:${v.seat}` : v.kind;
}

/**
 * SDK-INV-06：檢查每位 viewer 的 view 與（經 redact 的）事件，不含不允許它看到的隱藏資訊。
 *
 * 事件的判定規則（D-SDK-03）：同一批事件中，若某個 token 出現在觀戰者收到的事件裡，
 * 代表它在這批事件發生時是公開的（例如先被棄掉、又被洗回牌堆），因此不算洩漏。
 * view 一律嚴格比對目前 state 的隱藏資訊。
 */
export function checkRedaction<S, C, V, E>(
  m: GameModule<S, C, V, E>,
  s: S,
  opts: { seatCount: number; events?: E[] },
): Leak[] {
  const facts = m.hiddenFacts(s);
  const leaks: Leak[] = [];
  const events = opts.events ?? [];
  const viewers: Viewer[] = [SPECTATOR];
  for (let i = 0; i < opts.seatCount; i++) viewers.push(seatViewer(i));

  const spectatorEvents = JSON.stringify(events.map((e) => m.redact(e, SPECTATOR)).filter((e) => e !== null));
  const publicInBatch = new Set(facts.filter((f) => contains(spectatorEvents, f.token)).map((f) => f.token));

  for (const viewer of viewers) {
    const seat: SeatId | null = viewer.kind === 'seat' ? viewer.seat : null;
    const viewJson = JSON.stringify(m.view(s, viewer));
    const evJson =
      viewer.kind === 'spectator'
        ? spectatorEvents
        : JSON.stringify(events.map((e) => m.redact(e, viewer)).filter((e) => e !== null));
    for (const f of facts) {
      if (seat !== null && f.visibleTo.includes(seat)) continue;
      if (contains(viewJson, f.token)) {
        leaks.push({ viewer: viewerName(viewer), factId: f.id, token: f.token, where: 'view' });
      }
      if (viewer.kind === 'seat' && !publicInBatch.has(f.token) && contains(evJson, f.token)) {
        leaks.push({ viewer: viewerName(viewer), factId: f.id, token: f.token, where: 'event' });
      }
    }
  }
  return leaks;
}

import type { MeResponse, PublicConfig } from '@platform/protocol';
import { ApiError, api } from '../lib/http';
import { registerMessages } from '../i18n/tables';
import { realtime } from '../lib/realtime';
import { getState, setState } from './store';

/** 首次造訪：建立（或沿用）訪客 session，再連上 WebSocket（P-ID-01、D-PLAT-21） */
export async function bootstrap(): Promise<void> {
  const [me, config] = await Promise.all([api<MeResponse>('POST', '/api/session', {}), api<PublicConfig>('GET', '/api/config')]);
  // 外接遊戲沒有前端 bundle，字串由伺服器的描述資料帶來（EXT-01）
  for (const g of config.games) if (g.external) registerMessages(g.external.messages);
  setState({ me: me.user, config });
  realtime.start();
}

export async function refreshMe(): Promise<void> {
  const me = await api<MeResponse>('GET', '/api/me');
  setState({ me: me.user });
}

/** 重新取得 session 的 single-flight：4001 處理、重連檢查與 sessionChanged() 共用，同一時間只有一個 POST /api/session */
let inflight: Promise<MeResponse> | null = null;
function reacquireSession(): Promise<MeResponse> {
  inflight ??= api<MeResponse>('POST', '/api/session', {}).finally(() => {
    inflight = null;
  });
  return inflight;
}

/** 換了身分後清掉屬於舊身分的房間與對局狀態 */
function resetIdentityState(me: MeResponse) {
  setState({ me: me.user, room: null, match: null, end: null, activeMatch: null });
  realtime.resume = null;
}

/**
 * 登入、登出、綁定後：session 換了，WebSocket 要用新身分重連。
 * 呼叫端應在操作之前先 `realtime.stop()`（design Decision 7），這裡負責取得身分並重連。
 * 沒有給 `me` 時（登出、重設密碼）重新取得 session，與 4001 處理共用同一個進行中的請求。
 */
export async function sessionChanged(me?: MeResponse): Promise<void> {
  let fresh = me;
  if (!fresh) {
    try {
      fresh = await reacquireSession();
    } catch (e) {
      // 取不到新的 session 時仍以目前的 cookie 重連，錯誤交給呼叫端顯示
      realtime.restart();
      throw e;
    }
  }
  resetIdentityState(fresh);
  realtime.restart();
}

/**
 * 先停止即時連線再執行操作；操作失敗就恢復連線。
 * 進行中的重新取得 session（例如 4001 處理）會寫入新的訪客 cookie：先等它結束並採用它的身分，
 * 讓 cookie 的寫入有先後，操作的回應（例如登入）一定寫在它之後；操作失敗時畫面也和 cookie 一致。
 */
async function stopAround<T>(op: () => Promise<T>): Promise<T> {
  realtime.stop();
  if (inflight) {
    const prior = await inflight.catch(() => null);
    if (prior) resetIdentityState(prior);
    // 等待期間別的流程（例如先前登出的 sessionChanged()）可能已重連：再停一次，操作期間保持停止
    realtime.stop();
  }
  try {
    return await op();
  } catch (e) {
    realtime.restart();
    throw e;
  }
}

/**
 * 會改變 session 且回應就是新身分的操作（登入、申請註冊）：先停止即時連線，成功後採用回應的身分並重連，
 * 失敗就恢復連線（design Decision 7）。
 */
export async function changeSession(op: () => Promise<MeResponse>): Promise<MeResponse> {
  const me = await stopAround(op);
  await sessionChanged(me);
  return me;
}

/**
 * 會讓目前 session 失效的操作（登出、重設密碼）：先停止即時連線，成功後重新取得訪客 session（single-flight）並重連，
 * 失敗就恢復連線。
 */
export async function endSession(op: () => Promise<unknown>): Promise<void> {
  await stopAround(op);
  await sessionChanged();
}

/**
 * 操作回 `unauthorized`（舊 session 已失效，或已被並發的請求輪換掉，例如另一個分頁同時申請註冊）：
 * 停止即時連線，以 single-flight 的 POST /api/session 取得目前 cookie 的身分（仍有效就沿用、失效才建立新訪客），
 * 身分變了才清掉舊身分的狀態，最後一定重連。回傳身分是否變更；取不到時拋出錯誤（已以目前的 cookie 重連）
 */
export async function resyncSession(): Promise<boolean> {
  realtime.stop();
  try {
    const me = await reacquireSession();
    const changed = me.user.id !== getState().me?.id;
    if (changed) resetIdentityState(me);
    else setState({ me: me.user });
    return changed;
  } finally {
    realtime.restart();
  }
}

/** 非自己造成的 4001 等待的隨機時間上限（ms）：讓另一個分頁有機會先取得新的訪客 cookie */
const SESSION_ENDED_JITTER_MS = 500;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * 檢查目前的 cookie 是否仍有效：有效就回傳身分，401 才重新取得 session（single-flight），其他錯誤回 null（不改動連線）。
 * `reacquired` 表示這次真的換了 session。檢查期間若別的流程停止或重啟了連線（generation 改變），放棄，不去動它們的結果。
 */
async function recover(generation: number): Promise<{ me: MeResponse; reacquired: boolean } | null> {
  let reacquired = false;
  let me: MeResponse | null;
  if (inflight) {
    // 這個分頁已在重新取得 session（例如自己的登出）：共用它
    reacquired = true;
    me = await inflight.catch(() => null);
  } else {
    try {
      me = await api<MeResponse>('GET', '/api/me');
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) return null;
      if (realtime.generation !== generation) return null;
      reacquired = true;
      me = await reacquireSession().catch(() => null);
    }
  }
  return me && realtime.generation === generation ? { me, reacquired } : null;
}

/** 非自己造成的 4001：連線已關閉且不會自動重連，一定要重連；身分變了才清掉舊身分的狀態 */
async function onSessionEnded() {
  const generation = realtime.generation;
  await sleep(Math.random() * SESSION_ENDED_JITTER_MS);
  if (realtime.generation !== generation) return;
  const r = await recover(generation);
  if (realtime.generation !== generation) return;
  if (r) {
    if (r.me.user.id !== getState().me?.id) resetIdentityState(r.me);
    else setState({ me: r.me.user });
  }
  // 取不到新身分時也重連，之後由退避與連續失敗檢查接手
  realtime.restart();
}

/** 連線連續 3 次還沒開啟就關閉：只在 cookie 已失效（401）時重新取得 session 並重連，其他情況交給退避重連 */
let checkingUnstable = false;
async function onUnstable() {
  if (checkingUnstable) return;
  checkingUnstable = true;
  try {
    const generation = realtime.generation;
    const r = await recover(generation);
    if (r?.reacquired && realtime.generation === generation) {
      resetIdentityState(r.me);
      realtime.restart();
    }
  } finally {
    checkingUnstable = false;
  }
}

realtime.onSessionEnded = () => void onSessionEnded();
realtime.onUnstable = () => void onUnstable();

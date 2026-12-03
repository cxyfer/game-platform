import { useEffect, useState } from 'react';

/** 依伺服器時間每 250ms 重新計算剩餘時間 */
export function useCountdown(deadline: number | null | undefined, serverNow: () => number): number | null {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    if (!deadline) return;
    setNow(serverNow());
    const h = setInterval(() => setNow(serverNow()), 250);
    return () => clearInterval(h);
  }, [deadline, serverNow]);
  if (!deadline) return null;
  return Math.max(0, deadline - now);
}

/** 計算計時環比例（0..1）；進入時間庫模式時依 bankTotal（預設 60_000ms）計算剩餘比例（MATCH-43） */
export function timerFraction(remaining: number, total: number, bank?: number, bankTotal = 60_000): { inBank: boolean; shown: number; frac: number } {
  const inBank = remaining <= 0 && (bank ?? 0) > 0;
  const shown = inBank ? (bank ?? 0) : remaining;
  const frac = inBank ? Math.min(1, (bank ?? 0) / Math.max(1, bankTotal)) : Math.min(1, remaining / Math.max(1, total));
  return { inBank, shown, frac };
}

/**
 * 計時環（ART §5.1 提示列）：外圈是本次決策時間，用完後改顯示時間庫（虛線）。
 * total＝本次決策的總時間，bankTotal＝時間銀行上限（預設 60_000），用來算比例。
 */
export function TimerRing({ remaining, total, bank, bankTotal = 60_000, size = 44, label }: { remaining: number | null; total: number; bank?: number; bankTotal?: number; size?: number; label?: string }) {
  if (remaining === null) return null;
  const { inBank, shown, frac } = timerFraction(remaining, total, bank, bankTotal);
  const r = 18;
  const c = 2 * Math.PI * r;
  const urgent = !inBank && remaining < 5_000;
  const secs = Math.ceil(shown / 1000);
  return (
    <span className={`uk-timer${urgent ? ' is-urgent' : ''}${inBank ? ' is-bank' : ''}`} role="timer" aria-label={label ? `${label} ${secs}s` : `${secs}s`} style={{ width: size, height: size }}>
      <svg viewBox="0 0 44 44" width={size} height={size} aria-hidden>
        <circle cx="22" cy="22" r={r} className="uk-timer__bg" />
        <circle
          cx="22"
          cy="22"
          r={r}
          className="uk-timer__fg"
          strokeDasharray={inBank ? '3 3' : `${c * frac} ${c}`}
          transform="rotate(-90 22 22)"
        />
      </svg>
      <span className="uk-timer__num">{secs}</span>
    </span>
  );
}

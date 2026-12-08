import type { BotLevel, SeatId } from '@platform/game-sdk';
import { Badge, Button, TimerRing, useCountdown } from '@platform/ui-kit';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { MahjongTileView } from './MahjongTileView';
import { PlayingCard } from './PlayingCard';

export interface SeatBadgeProps {
  seat: SeatId;
  name: string;
  cardCount?: number;
  score?: number | string;
  isTurn?: boolean;
  isDealer?: boolean;
  isViewer?: boolean;
  bot?: BotLevel | null;
  connected?: boolean;
  autopilot?: boolean;
  /** 選用：於座位徽章中顯示的額外狀態標籤（如立直、莊家方、門風） */
  badges?: ReactNode;
  /** 選用：顯示對手背面手牌小縮圖張數 */
  faceDownPreviewCount?: number;
  faceDownKind?: 'card' | 'mahjong';
  /** 選用計時環參數 */
  deadline?: number;
  bank?: number;
  bankTotal?: number;
  serverNow?: () => number;
  className?: string;
}

function SeatCountdown({
  deadline,
  bank,
  bankTotal,
  serverNow,
}: {
  deadline: number | undefined;
  bank: number | undefined;
  bankTotal?: number;
  serverNow: () => number;
}): ReactElement | null {
  const remaining = useCountdown(deadline, serverNow);
  if (remaining === null) return null;
  return (
    <TimerRing
      remaining={remaining}
      total={Math.max(remaining, 1)}
      bank={bank}
      bankTotal={bankTotal}
      size={32}
    />
  );
}

/** 單一座位資訊徽章 */
export function SeatBadge({
  seat,
  name,
  cardCount,
  score,
  isTurn = false,
  isDealer = false,
  isViewer = false,
  bot = null,
  connected = true,
  autopilot = false,
  badges,
  faceDownPreviewCount,
  faceDownKind = 'card',
  deadline,
  bank,
  bankTotal,
  serverNow,
  className,
}: SeatBadgeProps): ReactElement {
  const cls = [
    'cgk-seat',
    isTurn ? 'is-turn' : '',
    isViewer ? 'cgk-seat--viewer' : '',
    !connected ? 'cgk-seat--offline' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const previewCount = faceDownPreviewCount ? Math.min(Math.max(0, faceDownPreviewCount), 6) : 0;

  return (
    <div className={cls} data-seat={seat}>
      <div className="cgk-seat__head">
        <span className="cgk-seat__name">{name}</span>
        <span className="cgk-seat__tags">
          {isDealer && <Badge tone="brass">D</Badge>}
          {bot && <Badge tone="tide">{bot}</Badge>}
          {autopilot && <Badge tone="amber">AUTO</Badge>}
          {!connected && <Badge tone="danger">OFF</Badge>}
          {badges}
        </span>
      </div>
      <div className="cgk-seat__meta">
        {cardCount !== undefined && (
          <span className="cgk-seat__cards">{cardCount}</span>
        )}
        {score !== undefined && <span className="cgk-seat__score">{score}</span>}
        {previewCount > 0 && (
          <span className="cgk-seat__preview" aria-hidden="true">
            {Array.from({ length: previewCount }, (_, i) =>
              faceDownKind === 'mahjong' ? (
                <MahjongTileView key={i} faceDown size="sm" />
              ) : (
                <PlayingCard key={i} faceDown size="sm" />
              ),
            )}
          </span>
        )}
        {serverNow && (
          <SeatCountdown
            deadline={deadline}
            bank={bank}
            bankTotal={bankTotal}
            serverNow={serverNow}
          />
        )}
      </div>
    </div>
  );
}

export interface SeatStripProps {
  seats: readonly SeatBadgeProps[];
  className?: string;
}

/** 牌桌座位資訊列 */
export function SeatStrip({ seats, className }: SeatStripProps): ReactElement {
  return (
    <ul className={`cgk-seats${className ? ` ${className}` : ''}`}>
      {seats.map((seatProps) => (
        <li key={seatProps.seat} className="cgk-seats__item">
          <SeatBadge {...seatProps} />
        </li>
      ))}
    </ul>
  );
}

export interface TableCenterProps {
  label?: string;
  deckCount?: number;
  deckLabel?: string;
  status?: ReactNode;
  error?: ReactNode;
  children?: ReactNode;
  className?: string;
}

/** 牌桌中央區（牌堆張數、中央出牌／墩／河底插槽與狀態提示） */
export function TableCenter({
  label,
  deckCount,
  deckLabel,
  status,
  error,
  children,
  className,
}: TableCenterProps): ReactElement {
  return (
    <section
      className={`cgk-center${className ? ` ${className}` : ''}`}
      aria-label={label}
      aria-live="polite"
    >
      {deckCount !== undefined && (
        <div className="cgk-center__deck">
          <PlayingCard faceDown size="sm" backLabel={deckLabel ?? 'Deck'} />
          <span className="cgk-center__deck-count">
            {deckLabel ? `${deckLabel} ` : ''}
            {deckCount}
          </span>
        </div>
      )}
      {children && <div className="cgk-center__body">{children}</div>}
      {status && (
        <p className="cgk-center__status" role="status">
          {status}
        </p>
      )}
      {error && (
        <p className="cgk-center__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export interface ActionBarItem {
  id: string;
  label: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
}

export interface ActionBarProps {
  actions?: readonly ActionBarItem[];
  children?: ReactNode;
  label?: string;
  className?: string;
}

/** 牌桌操作列（內建使用 `@platform/ui-kit` `Button` 確保 `--tap >= 44px`） */
export function ActionBar({ actions = [], children, label, className }: ActionBarProps): ReactElement {
  return (
    <div className={`cgk-actions${className ? ` ${className}` : ''}`} role="toolbar" aria-label={label}>
      {actions.map((action) => (
        <Button
          key={action.id}
          variant={action.variant ?? 'secondary'}
          disabled={action.disabled}
          busy={action.busy}
          onClick={action.onClick}
        >
          {action.label}
        </Button>
      ))}
      {children}
    </div>
  );
}

/**
 * 純函式事件日誌歸約（供 `useEventLog` 與單元測試共用）：
 * - `replay` 模式直接以完整事件陣列重建；
 * - `live` 模式將新批次附加於尾端並限制最大筆數。
 */
export function reduceEventLog<E>(
  prev: readonly E[],
  incoming: readonly E[],
  mode: 'live' | 'replay',
  maxItems = 80,
): E[] {
  if (mode === 'replay') {
    return [...incoming];
  }
  const merged = [...prev, ...incoming];
  return merged.length > maxItems ? merged.slice(-maxItems) : merged;
}

/** 對局事件日誌 hook：線上對局依 `eventSeq` 累積，重播時依完整歷史重建 */
export function useEventLog<E>(
  events: readonly E[],
  eventSeq: number,
  mode: 'live' | 'replay',
  maxItems = 80,
): E[] {
  const [log, setLog] = useState<E[]>(() => (mode === 'replay' ? [...events] : []));
  const seenSeq = useRef<number | null>(null);

  useEffect(() => {
    if (mode === 'replay') {
      seenSeq.current = null;
      setLog([...events]);
      return;
    }
    if (seenSeq.current === eventSeq) return;
    seenSeq.current = eventSeq;
    setLog((prev) => reduceEventLog(prev, events, 'live', maxItems));
  }, [events, eventSeq, mode, maxItems]);

  return log;
}

export interface EventLogProps<E> {
  title: ReactNode;
  events: readonly E[];
  renderEvent: (event: E, index: number) => ReactNode;
  emptyLabel?: ReactNode;
  className?: string;
}

/** 對局事件紀錄面板 */
export function EventLog<E>({
  title,
  events,
  renderEvent,
  emptyLabel,
  className,
}: EventLogProps<E>): ReactElement {
  return (
    <section className={`cgk-log${className ? ` ${className}` : ''}`}>
      <h3 className="cgk-log__title">{title}</h3>
      {events.length === 0 && emptyLabel ? (
        <p className="cgk-log__empty">{emptyLabel}</p>
      ) : (
        <ol className="cgk-log__list">
          {events.map((ev, idx) => (
            <li key={idx} className="cgk-log__item">
              {renderEvent(ev, idx)}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

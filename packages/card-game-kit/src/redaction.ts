import type { SeatId, Viewer } from '@platform/game-sdk';

const DEFAULT_PRIVATE_FIELDS = ['card', 'cards', 'tile', 'tiles'] as const;

export interface RedactPrivateEventOptions<E extends Record<string, unknown>> {
  /** 允許看見完整牌張內容的座位（單一座位或多位座位） */
  visibleTo: SeatId | readonly SeatId[];
  /**
   * 須對無權限觀看者遮蔽的欄位名稱清單（預設 `['card', 'cards', 'tile', 'tiles']`）。
   * 遮蔽時將該欄位值替換為 `null`；若同時設定 `countField`，則保留抽／發牌張數。
   */
  fields?: readonly (keyof E & string)[];
  /**
   * 寫入被遮蔽牌張數量的欄位名稱（預設 `'count'`）；設為 `false` 則不自動寫入。
   * 若事件本身已帶該欄位則保留原值。
   */
  countField?: string | false;
  /** 若為 true，無權限觀看者直接回傳 `null`（完全省略該事件） */
  dropForOthers?: boolean;
}

/** 檢查觀看者是否具權限檢視指定座位的私有資訊（全知視角一律允許，觀戰者一律拒絕） */
export function canViewerSee(viewer: Viewer, visibleTo: SeatId | readonly SeatId[]): boolean {
  if (viewer.kind === 'omniscient') return true;
  if (viewer.kind === 'spectator') return false;
  if (typeof visibleTo === 'number') return viewer.seat === visibleTo;
  return visibleTo.includes(viewer.seat);
}

/**
 * 依觀看者身分遮蔽私有摸牌／補牌／發牌事件，不修改原事件物件。
 * - 當事座位與全知視角取得完整牌張內容；
 * - 其餘座位與觀戰者取得不含牌張實體識別的公開摘要（或於 `dropForOthers: true` 時回傳 `null`）。
 */
export function redactPrivateEvent<E extends Record<string, unknown>>(
  event: E,
  viewer: Viewer,
  options: RedactPrivateEventOptions<E>,
): E | null {
  if (canViewerSee(viewer, options.visibleTo)) {
    return { ...event };
  }
  if (options.dropForOthers) {
    return null;
  }

  const fields = (options.fields ?? DEFAULT_PRIVATE_FIELDS) as readonly string[];
  const countField = options.countField === undefined ? 'count' : options.countField;
  const copy: Record<string, unknown> = { ...event };
  let redactedCount = 0;
  let matchedField = false;

  for (const field of fields) {
    if (!(field in copy)) continue;
    matchedField = true;
    const val = copy[field];
    if (Array.isArray(val)) {
      redactedCount += val.length;
    } else if (val !== null && val !== undefined) {
      redactedCount += 1;
    }
    copy[field] = null;
  }

  if (countField !== false && matchedField && copy[countField] === undefined) {
    copy[countField] = redactedCount;
  }

  return copy as E;
}

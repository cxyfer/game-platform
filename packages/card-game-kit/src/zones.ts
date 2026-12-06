import type { HiddenFact, SeatId, Viewer } from '@platform/game-sdk';

/** 牌桌通用區域狀態介面：支援私有手牌、主牌堆、命名隱藏牌堆與公開區 */
export interface TableZonesState<TCard extends string = string> {
  /** 各座手牌（索引對應 SeatId 0..seatCount-1） */
  hands: readonly (readonly TCard[])[];
  /** 主牌堆／活牌堆（暗牌） */
  deck?: readonly TCard[];
  /** 其他命名暗牌堆（例如日本麻將 13 張隱藏王牌 `deadWallHidden`） */
  hiddenPiles?: Readonly<Record<string, readonly TCard[]>>;
  /** 共享公開棄牌堆 */
  discard?: readonly TCard[];
  /** 各座公開棄牌堆（例如麻將河底） */
  discardsBySeat?: readonly (readonly TCard[])[];
  /** 其他公開區域（例如公開寶牌指示牌、桌面出牌、副露區） */
  publicZones?: Readonly<Record<string, unknown>>;
}

export interface ProjectTableViewOptions {
  /** 動態對全場公開手牌的座位清單（例如迷你橋牌首攻後的明手） */
  publicHandSeats?: readonly SeatId[];
  /** 額外允許特定觀看者檢視的座位手牌（key 為手牌所屬座位，value 為額外可見的座位清單） */
  extraHandVisibility?: Readonly<Record<SeatId, readonly SeatId[]>>;
}

export interface TableZonesView<TCard extends string = string> {
  /** 座位視角下自己的手牌；觀戰與全知視角為 null */
  hand: TCard[] | null;
  /** 全知視角（重播／測試）下的全部座位手牌；非全知視角為 null */
  hands: TCard[][] | null;
  /** 各座位手牌張數 */
  handCounts: number[];
  /** 依規則公開（或對當前觀看者額外授權可見）的特定座位手牌 */
  revealedHands: Record<SeatId, TCard[]>;
  /** 主牌堆剩餘張數 */
  deckCount: number;
  /** 各命名暗牌堆剩餘張數 */
  hiddenPileCounts: Record<string, number>;
  /** 共享公開棄牌堆 */
  discard: TCard[];
  /** 各座公開棄牌堆（當狀態提供時才包含） */
  discardsBySeat?: TCard[][];
  /** 公開區域資料（當狀態提供時才包含） */
  publicZones?: Record<string, unknown>;
}

export interface CollectHiddenFactsOptions {
  /** 動態已公開手牌之座位，將自 hiddenFacts 排除（例如首攻後的明手） */
  publicHandSeats?: readonly SeatId[];
  /** 額外允許特定座位看見的手牌授權（與 projectTableView 的 extraHandVisibility 對應） */
  extraHandVisibility?: Readonly<Record<SeatId, readonly SeatId[]>>;
  /** 已公開的單張牌實體識別符集合（例如已翻開的寶牌指示牌），將自 hiddenFacts 排除 */
  excludeTokens?: Iterable<string>;
  /** 已整體公開之 hiddenPiles 名稱清單，將自 hiddenFacts 排除 */
  publicPiles?: readonly string[];
  /** 額外自訂隱藏資訊項（例如未結算回應窗口的他家宣告） */
  extraFacts?: readonly HiddenFact[];
}

function clonePublicValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  return structuredClone(value);
}

/**
 * 依觀看者身分（特定座位、觀戰者、全知重播）投影牌桌區域畫面，不修改原狀態。
 */
export function projectTableView<TCard extends string = string>(
  state: TableZonesState<TCard>,
  viewer: Viewer,
  options?: ProjectTableViewOptions,
): TableZonesView<TCard> {
  const seatCount = state.hands.length;
  const handCounts = state.hands.map((h) => h.length);
  const publicHandSet = new Set(options?.publicHandSeats ?? []);
  const extraVis = options?.extraHandVisibility ?? {};

  const revealedHands: Record<SeatId, TCard[]> = {};
  for (let seat = 0; seat < seatCount; seat++) {
    const isPublic = publicHandSet.has(seat);
    const isExtraVisible =
      viewer.kind === 'seat' &&
      viewer.seat !== seat &&
      (extraVis[seat]?.includes(viewer.seat) ?? false);
    if (isPublic || isExtraVisible) {
      revealedHands[seat] = [...state.hands[seat]!];
    }
  }

  const hiddenPileCounts: Record<string, number> = {};
  if (state.hiddenPiles) {
    for (const [name, pile] of Object.entries(state.hiddenPiles)) {
      hiddenPileCounts[name] = pile.length;
    }
  }

  const hand =
    viewer.kind === 'seat'
      ? [...(state.hands[viewer.seat] ?? [])]
      : null;

  const hands =
    viewer.kind === 'omniscient'
      ? state.hands.map((h) => [...h])
      : null;

  const view: TableZonesView<TCard> = {
    hand,
    hands,
    handCounts,
    revealedHands,
    deckCount: state.deck?.length ?? 0,
    hiddenPileCounts,
    discard: [...(state.discard ?? [])],
  };

  if (state.discardsBySeat !== undefined) {
    view.discardsBySeat = state.discardsBySeat.map((d) => [...d]);
  }
  if (state.publicZones !== undefined) {
    view.publicZones = clonePublicValue(state.publicZones) as Record<string, unknown>;
  }

  return view;
}

/**
 * 從牌桌區域狀態產出供 `@platform/game-sdk/testing` `checkRedaction` 使用的 `HiddenFact[]` 清單。
 * 支援動態排除已公開手牌座位、已公開牌堆與單張已公開實體 ID（如公開寶牌指示牌）。
 */
export function collectZoneHiddenFacts<TCard extends string = string>(
  state: TableZonesState<TCard>,
  options?: CollectHiddenFactsOptions,
): HiddenFact[] {
  const facts: HiddenFact[] = [];
  const publicHandSet = new Set(options?.publicHandSeats ?? []);
  const extraVis = options?.extraHandVisibility ?? {};
  const excludeSet = new Set(options?.excludeTokens ?? []);
  const publicPileSet = new Set(options?.publicPiles ?? []);

  for (let seat = 0; seat < state.hands.length; seat++) {
    if (publicHandSet.has(seat)) continue;
    const extras = extraVis[seat] ?? [];
    const visibleTo = extras.length ? Array.from(new Set([seat, ...extras])) : [seat];
    const hand = state.hands[seat]!;
    for (let i = 0; i < hand.length; i++) {
      const token = hand[i]!;
      if (excludeSet.has(token)) continue;
      facts.push({ id: `hand:${seat}:${i}:${token}`, token, visibleTo });
    }
  }

  if (state.deck) {
    for (let i = 0; i < state.deck.length; i++) {
      const token = state.deck[i]!;
      if (excludeSet.has(token)) continue;
      facts.push({ id: `deck:${i}:${token}`, token, visibleTo: [] });
    }
  }

  if (state.hiddenPiles) {
    for (const [pileName, pile] of Object.entries(state.hiddenPiles)) {
      if (publicPileSet.has(pileName)) continue;
      for (let i = 0; i < pile.length; i++) {
        const token = pile[i]!;
        if (excludeSet.has(token)) continue;
        facts.push({ id: `pile:${pileName}:${i}:${token}`, token, visibleTo: [] });
      }
    }
  }

  if (options?.extraFacts) {
    for (const f of options.extraFacts) {
      facts.push({ id: f.id, token: f.token, visibleTo: [...f.visibleTo] });
    }
  }

  return facts;
}

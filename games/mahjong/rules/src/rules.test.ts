import {
  createMahjongDeck,
  faceOf,
  nextDoraFace,
  type MahjongFace,
  type MahjongTileId,
} from '@platform/card-game-kit';
import { verifyCardGameModule } from '@platform/card-game-kit/testing';
import { OMNISCIENT, SPECTATOR, seatViewer } from '@platform/game-sdk';
import { checkRedaction, fuzz, runScenario, seedBytes } from '@platform/game-sdk/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  computeSeatWaits,
  evaluateJp13Win,
  evaluateTw16Win,
  JP13_DEAD_WALL_HIDDEN_SIZE,
  JP13_DORA_INDICATOR_COUNT,
  JP13_HAND_SIZE,
  mahjong,
  settleJp13Win,
  settleTw16Win,
  TW16_DEAD_WALL_SIZE,
  TW16_HAND_SIZE,
  type MahjongState,
  type MeldEntry,
} from './index';

const TW16 = 'mahjong/tw16@1';
const JP13 = 'mahjong/jp13@1';

/** 從 136 張牌中精準配置指定區域，剩餘未用牌依規則補入活牌堆／王牌／鐵八墩 */
function rigState(
  rulesetId: typeof TW16 | typeof JP13,
  opts: {
    hands?: MahjongTileId[][];
    melds?: MeldEntry[][];
    discardsBySeat?: MahjongTileId[][];
    discardHistory?: MahjongFace[][];
    doraIndicators?: MahjongTileId[];
    liveWallFront?: MahjongTileId[];
    liveWallBack?: MahjongTileId[];
    liveWallExact?: MahjongTileId[];
    deadWallHiddenExact?: MahjongTileId[];
    riichi?: boolean[];
    turn?: number;
    lastDrawnTile?: MahjongTileId | null;
    lastDrawWasKong?: boolean;
    canSelfAction?: boolean;
    totalKongs?: number;
  } = {},
): MahjongState {
  const base = mahjong.setup(rulesetId, {}, 4, seedBytes(1));
  const used = new Set<MahjongTileId>();
  const claimUsed = (arr: readonly MahjongTileId[]) => {
    for (const t of arr) {
      if (used.has(t)) throw new Error(`duplicate rigged tile: ${t}`);
      used.add(t);
    }
  };

  const melds = opts.melds ?? [[], [], [], []];
  for (const mList of melds) {
    for (const m of mList) claimUsed(m.tiles);
  }
  const discardsBySeat = opts.discardsBySeat ?? [[], [], [], []];
  for (const d of discardsBySeat) claimUsed(d);
  const doraIndicators: MahjongTileId[] =
    opts.doraIndicators ? [...opts.doraIndicators] : [];
  claimUsed(doraIndicators);

  const handSize = rulesetId === TW16 ? TW16_HAND_SIZE : JP13_HAND_SIZE;
  const hands: MahjongTileId[][] = [[], [], [], []];
  if (opts.hands) {
    for (let s = 0; s < 4; s++) {
      hands[s] = [...(opts.hands[s] ?? [])];
      claimUsed(hands[s]!);
    }
  }
  if (opts.liveWallFront) claimUsed(opts.liveWallFront);
  if (opts.liveWallBack) claimUsed(opts.liveWallBack);
  if (opts.liveWallExact) claimUsed(opts.liveWallExact);
  if (opts.deadWallHiddenExact) claimUsed(opts.deadWallHiddenExact);

  const pool = createMahjongDeck().filter((t) => !used.has(t));
  const take = (): MahjongTileId => {
    const t = pool.shift();
    if (!t) throw new Error('rigState ran out of tiles');
    return t;
  };
  if (rulesetId === JP13 && doraIndicators.length === 0) {
    doraIndicators.push(take());
  }

  const turn = opts.turn ?? 0;
  if (!opts.hands) {
    for (let s = 0; s < 4; s++) {
      const target = s === turn ? handSize + 1 : handSize;
      while (hands[s]!.length < target) hands[s]!.push(take());
    }
  }

  let deadWallHidden: MahjongTileId[];
  if (opts.deadWallHiddenExact) {
    deadWallHidden = [...opts.deadWallHiddenExact];
  } else {
    const deadTarget =
      rulesetId === TW16 ? TW16_DEAD_WALL_SIZE : JP13_DEAD_WALL_HIDDEN_SIZE;
    deadWallHidden = [];
    while (deadWallHidden.length < deadTarget && pool.length > 0) {
      deadWallHidden.push(take());
    }
  }

  let liveWall: MahjongTileId[];
  if (opts.liveWallExact) {
    liveWall = [...opts.liveWallExact];
  } else {
    liveWall = [
      ...(opts.liveWallFront ?? []),
      ...pool,
      ...(opts.liveWallBack ?? []),
    ];
  }

  const discardHistory =
    opts.discardHistory ??
    discardsBySeat.map((d) => d.map((t) => faceOf(t)));

  return {
    ...base,
    hands,
    melds,
    liveWall,
    deadWallHidden,
    doraIndicators,
    discardsBySeat,
    discardHistory,
    riichi: opts.riichi ?? [false, false, false, false],
    turn,
    lastDrawnTile:
      opts.lastDrawnTile !== undefined
        ? opts.lastDrawnTile
        : hands[turn]!.at(-1) ?? null,
    lastDrawWasKong: opts.lastDrawWasKong ?? false,
    canSelfAction: opts.canSelfAction ?? true,
    totalKongs: opts.totalKongs ?? 0,
  };
}

describe('麻將模組：台灣 16 張（tw16@1）', () => {
  it('[CARDKIT-11] 開局發牌：四家 16 張、莊家先摸第 17 張、保留 16 張鐵八墩、全牌堆 136 張實體唯一', () => {
    const s = mahjong.setup(TW16, {}, 4, seedBytes(42));
    expect(s.hands.map((h) => h.length)).toEqual([17, 16, 16, 16]);
    expect(s.deadWallHidden).toHaveLength(16);
    expect(s.doraIndicators).toEqual([]);
    expect(s.liveWall).toHaveLength(55);
    const allTiles = [
      ...s.hands.flat(),
      ...s.liveWall,
      ...s.deadWallHidden,
    ];
    expect(allTiles).toHaveLength(136);
    expect(new Set(allTiles).size).toBe(136);
  });

  it('[CARDKIT-11] 暗槓不破門清、自摸含不求人、槓牌自牌尾補牌與槓上開花', () => {
    // 座位 0 持有 4 張 9s 可暗槓，牌尾最後一張為 6s 補進後正好 5 面子＋1 對子槓上開花自摸
    const state = rigState(TW16, {
      hands: [
        [
          '1m#0', '2m#0', '3m#0',
          '4m#0', '5m#0', '6m#0',
          '7p#0', '8p#0', '9p#0',
          '4s#0', '5s#0',
          '9s#0', '9s#1', '9s#2', '9s#3',
          'DR#0', 'DR#1',
        ],
        ['1p#0', '1p#1', '2p#0', '2p#1', '3p#0', '3p#1', '4p#0', '4p#1', '5p#0', '5p#1', '6p#0', '6p#1', '1s#0', '1s#1', '2s#0', '2s#1'],
        ['7m#0', '7m#1', '8m#0', '8m#1', '9m#0', '9m#1', 'E#0', 'E#1', 'S#0', 'S#1', 'W#0', 'W#1', 'N#0', 'N#1', 'DG#0', 'DG#1'],
        ['1m#1', '2m#1', '3m#1', '4m#1', '5m#1', '6m#1', '7p#1', '8p#1', '9p#1', '3s#0', '3s#1', '7s#0', '7s#1', '8s#0', '8s#1', 'DW#0'],
      ],
      liveWallBack: ['6s#0'],
    });

    const resKong = mahjong.apply(state, 0, { t: 'closedKong', face: '9s' });
    expect(resKong.ok).toBe(true);
    if (!resKong.ok) return;

    expect(resKong.state.melds[0]).toHaveLength(1);
    expect(resKong.state.melds[0]![0]!.kind).toBe('closedKong');
    expect(resKong.state.hands[0]).toContain('6s#0');
    expect(resKong.state.lastDrawWasKong).toBe(true);
    expect(resKong.state.deadWallHidden).toHaveLength(16);

    // 暗槓牌張不再屬於隱藏手牌，已移出 hiddenFacts
    const facts = mahjong.hiddenFacts(resKong.state);
    for (const id of ['9s#0', '9s#1', '9s#2', '9s#3']) {
      expect(facts.some((f) => f.token === id)).toBe(false);
    }

    // 自摸：莊家(+1) + 門清自摸不求人(+3，暗槓不破門清) + 槓上開花(+1) = 5 台，底 3 + 5 = 8 -> 每家 800
    const resWin = mahjong.apply(resKong.state, 0, { t: 'tsumo' });
    expect(resWin.ok).toBe(true);
    if (!resWin.ok) return;
    expect(resWin.state.done).toBe(true);
    expect(resWin.state.scores).toEqual([2400, -800, -800, -800]);
    expect(resWin.state.result?.totalUnits).toBe(5);
    expect(mahjong.outcome(resWin.state)?.stats?.[0]).toEqual({ score: 2400, tai: 5 });
  });

  it('[CARDKIT-11] 加槓直接補牌不開搶槓窗口，單局滿 4 槓或活牌堆見底時禁槓', () => {
    const state = rigState(TW16, {
      hands: [
        [
          '1m#0', '2m#0', '3m#0',
          '4p#0', '5p#0', '6p#0',
          '7s#0', '8s#0', '9s#0',
          '2s#0', '2s#1',
          'E#3', 'DW#0', 'DW#1',
        ],
      ],
      melds: [[{ kind: 'pong', tiles: ['E#0', 'E#1', 'E#2'], fromSeat: 1, claimedTile: 'E#0' }], [], [], []],
      liveWallBack: ['3s#0'],
      totalKongs: 3,
    });
    const r = mahjong.apply(state, 0, { t: 'addedKong', face: 'E' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.window).toBeNull();
    expect(r.state.totalKongs).toBe(4);
    expect(r.state.melds[0]![0]!.kind).toBe('addedKong');
    expect(r.state.hands[0]).toContain('3s#0');

    // 滿 4 槓後不再允許第 5 槓
    const stateMax = rigState(TW16, {
      hands: [
        ['1m#0', '1m#1', '1m#2', '1m#3', '2m#0', '3m#0', '4p#0', '5p#0', '6p#0', '7s#0', '8s#0', '9s#0', 'DW#0', 'DW#1', 'DW#2', '2s#0', '2s#1'],
      ],
      totalKongs: 4,
    });
    expect(mahjong.legal(mahjong.view(stateMax, seatViewer(0)), 0).some((c) => c.t === 'closedKong')).toBe(false);
    expect(mahjong.apply(stateMax, 0, { t: 'closedKong', face: '1m' }).ok).toBe(false);

    // 活牌堆為空時禁止開槓
    const emptyWall = rigState(TW16, {
      hands: [
        ['1m#0', '1m#1', '1m#2', '1m#3', '2m#0', '3m#0', '4p#0', '5p#0', '6p#0', '7s#0', '8s#0', '9s#0', 'DW#0', 'DW#1', 'DW#2', '2s#0', '2s#1'],
      ],
      liveWallExact: [],
    });
    expect(mahjong.legal(mahjong.view(emptyWall, seatViewer(0)), 0).some((c) => c.t === 'closedKong')).toBe(false);
  });

  it('[CARDKIT-11] 棄牌同時回應窗口依「胡 > 槓／碰 > 吃」與順位決議，且吃牌僅限下家', () => {
    const prepared = rigState(TW16, {
      hands: [
        ['5m#0', '1p#0', '1p#1', '2p#0', '2p#1', '3p#0', '3p#1', '4p#0', '4p#1', '5p#0', '5p#1', '6p#0', '6p#1', '1s#0', '1s#1', '2s#0', '2s#1'],
        ['3m#0', '4m#0', '7p#0', '8p#0', '9p#0', '7s#0', '8s#0', '9s#0', 'E#0', 'E#1', 'E#2', 'S#0', 'S#1', 'S#2', 'DW#0', 'DW#1'], // 1 可吃 5m
        ['5m#1', '5m#2', '7m#0', '8m#0', '9m#0', '4s#0', '5s#0', '6s#0', 'N#0', 'N#1', 'N#2', 'DR#0', 'DR#1', 'DR#2', 'DG#0', 'DG#1'], // 2 可碰 5m
        ['1m#0', '2m#0', '3m#1', '4m#1', '6m#0', '7m#1', '8m#1', '9m#1', '2s#2', '3s#0', '4s#1', '6s#1', '7s#1', '8s#1', 'DW#2', 'DW#3'], // 3 聽 5m (123m + 456m + 789m + 234s + 678s + DW對)
      ],
    });

    // 座位 0 棄 5m#0 -> 1 吃、2 碰、3 胡 -> 座位 3 胡牌勝出
    const run1 = runScenario(mahjong, {
      rulesetId: TW16,
      seatCount: 4,
      seed: seedBytes(1),
      prepare: () => prepared,
      steps: [
        { seat: 0, cmd: { t: 'discard', tile: '5m#0' } },
        { seat: 1, cmd: { t: 'chow', tiles: ['3m#0', '4m#0'] } },
        { seat: 2, cmd: { t: 'pong' } },
        { seat: 3, cmd: { t: 'hu' } },
      ],
    });
    expect(run1.state.done).toBe(true);
    expect(run1.state.result?.winner).toBe(3);
    expect(run1.state.result?.fromSeat).toBe(0);

    // 座位 2 不可吃座位 0 棄牌（僅下家座位 1 可吃）
    const afterDiscard = mahjong.apply(prepared, 0, { t: 'discard', tile: '5m#0' });
    expect(afterDiscard.ok).toBe(true);
    if (!afterDiscard.ok) return;
    const legal2 = mahjong.legal(mahjong.view(afterDiscard.state, seatViewer(2)), 2);
    expect(legal2.some((c) => c.t === 'chow')).toBe(false);
    // 若無胡且 1 吃 vs 2 碰 -> 2 碰勝出
    const w2 = runScenario(mahjong, {
      rulesetId: TW16,
      seatCount: 4,
      seed: seedBytes(1),
      prepare: () => afterDiscard.state,
      steps: [
        { seat: 1, cmd: { t: 'chow', tiles: ['3m#0', '4m#0'] } },
        { seat: 2, cmd: { t: 'pong' } },
        { seat: 3, cmd: { t: 'pass' } },
      ],
    });
    expect(w2.state.turn).toBe(2);
    expect(w2.state.melds[2]![0]!.kind).toBe('pong');

    // 多家同時榮胡：依棄牌者（座位 0）起算順位較近者勝出（座位 2 勝於座位 3）
    const dualHu = rigState(TW16, {
      hands: [
        ['5m#0', '1p#0', '1p#1', '2p#0', '2p#1', '3p#0', '3p#1', '4p#0', '4p#1', '5p#0', '5p#1', '6p#0', '6p#1', '1s#0', '1s#1', '2s#0', '2s#1'],
        ['E#0', 'E#1', 'S#0', 'S#1', 'W#0', 'W#1', 'N#0', 'N#1', 'DR#0', 'DR#1', 'DG#0', 'DG#1', 'DW#0', 'DW#1', '9p#0', '9p#1'],
        ['1m#0', '2m#0', '3m#0', '4m#0', '6m#0', '7m#0', '8m#0', '9m#0', '4s#0', '5s#0', '6s#0', '7s#0', '8s#0', '9s#0', '7p#0', '7p#1'],
        ['1m#1', '2m#1', '3m#1', '4m#1', '6m#1', '7m#1', '8m#1', '9m#1', '2s#2', '3s#0', '4s#1', '6s#1', '7s#1', '8s#1', 'DW#2', 'DW#3'],
      ],
    });
    const w3 = runScenario(mahjong, {
      rulesetId: TW16,
      seatCount: 4,
      seed: seedBytes(1),
      prepare: () => dualHu,
      steps: [
        { seat: 0, cmd: { t: 'discard', tile: '5m#0' } },
        { seat: 1, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'hu' } },
        { seat: 2, cmd: { t: 'hu' } },
      ],
    });
    expect(w3.state.done).toBe(true);
    expect(w3.state.result?.winner).toBe(2);
  });

  it('[CARDKIT-11] 台灣 16 張台型計算（三元／風刻／平胡／碰碰胡／混一色／清一色）與鐵八墩流局', () => {
    // 1. 門清平胡榮胡 2m（4m-5m-6m? 2m-3m-4m 兩面聽）
    const pinghu = evaluateTw16Win({
      handFaces: [
        '2m', '3m', '4m',
        '5m', '6m', '7m',
        '1p', '2p', '3p',
        '4p', '5p', '6p',
        '7s', '8s', '9s',
        '8p', '8p',
      ],
      melds: [],
      winFace: '2m',
      isTsumo: false,
      isDealer: false,
      roundWind: 'E',
      seatWind: 'S',
      lastDrawWasKong: false,
    });
    expect(pinghu?.items.map((i) => i.key)).toContain('pinghu');
    expect(pinghu?.totalUnits).toBe(3); // 門清 +1, 平胡 +2

    // 2. 邊張 3m（1m-2m 聽 3m）或單釣雀頭不成立平胡
    const penchan = evaluateTw16Win({
      handFaces: [
        '1m', '2m', '3m',
        '5m', '6m', '7m',
        '1p', '2p', '3p',
        '4p', '5p', '6p',
        '7s', '8s', '9s',
        '8p', '8p',
      ],
      melds: [],
      winFace: '3m',
      isTsumo: false,
      isDealer: false,
      roundWind: 'E',
      seatWind: 'S',
      lastDrawWasKong: false,
    });
    expect(penchan?.items.map((i) => i.key)).not.toContain('pinghu');

    // 3. 碰碰胡 + 混一色 + 三元刻 + 莊家場風門風
    const bigHand = evaluateTw16Win({
      handFaces: [
        '1m', '1m', '1m',
        '5m', '5m', '5m',
        'E', 'E', 'E',
        'DR', 'DR', 'DR',
        '9m', '9m',
      ],
      melds: [{ kind: 'pong', tiles: ['2m#0', '2m#1', '2m#2'], fromSeat: 1, claimedTile: '2m#0' }],
      winFace: '9m',
      isTsumo: false,
      isDealer: true,
      roundWind: 'E',
      seatWind: 'E',
      lastDrawWasKong: false,
    });
    // 莊家(1) + 場風東(1) + 門風東(1) + 紅中(1) + 碰碰胡(4) + 混一色(4) = 12 台
    expect(bigHand?.totalUnits).toBe(12);
    const settled = settleTw16Win({ winner: 0, fromSeat: 2, winTile: '9m#0', evalResult: bigHand!, seatCount: 4 });
    expect(settled.scoreDelta).toEqual([1500, 0, -1500, 0]);

    // 4. 清一色 + 自摸（門清不求人 +3）= 11 台
    const flush = evaluateTw16Win({
      handFaces: ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', '2s', '3s', '4s', '5s', '5s', '5s', '9s', '9s'],
      melds: [],
      winFace: '1s',
      isTsumo: true,
      isDealer: false,
      roundWind: 'E',
      seatWind: 'N',
      lastDrawWasKong: false,
    });
    expect(flush?.items.some((i) => i.key === 'fullFlush')).toBe(true);
    expect(flush?.totalUnits).toBe(11);

    // 5. 活牌堆空、全過牌進入鐵八墩流局
    const drawState = rigState(TW16, { liveWallExact: [] });
    const passTurn = runScenario(mahjong, {
      rulesetId: TW16,
      seatCount: 4,
      seed: seedBytes(2),
      prepare: () => drawState,
      steps: [
        { seat: 0, cmd: { t: 'discard', tile: drawState.hands[0]!.at(-1)! } },
        { seat: 1, cmd: { t: 'pass' } },
        { seat: 2, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'pass' } },
      ],
    });
    expect(passTurn.state.done).toBe(true);
    expect(passTurn.state.deadWallHidden).toHaveLength(16);
    expect(passTurn.state.scores).toEqual([0, 0, 0, 0]);
    expect(mahjong.outcome(passTurn.state)?.seats.every((s) => s.result === 'draw')).toBe(true);
  });
});

describe('麻將模組：日本 13 張立直（jp13@1）', () => {
  it('[CARDKIT-11a] 開局發牌：四家 13 張、莊家 14 張、1 張公開寶牌指示牌＋13 張隱藏王牌＝14 張王牌', () => {
    const s = mahjong.setup(JP13, {}, 4, seedBytes(9));
    expect(s.hands.map((h) => h.length)).toEqual([14, 13, 13, 13]);
    expect(s.doraIndicators).toHaveLength(JP13_DORA_INDICATOR_COUNT);
    expect(s.deadWallHidden).toHaveLength(JP13_DEAD_WALL_HIDDEN_SIZE);
    expect(s.liveWall).toHaveLength(69);
    const allTiles = [
      ...s.hands.flat(),
      ...s.liveWall,
      ...s.deadWallHidden,
      ...s.doraIndicators,
    ];
    expect(allTiles).toHaveLength(136);
    expect(new Set(allTiles).size).toBe(136);
  });

  it('[CARDKIT-11a] 槓後自王牌暗牌區 drawFromBack 補牌並自活牌堆補入 1 張，活牌堆見底時維持 13 暗＋1 明＝14 張王牌', () => {
    const state = rigState(JP13, {
      hands: [
        ['1m#0', '1m#1', '1m#2', '1m#3', '2p#0', '3p#0', '4p#0', '5s#0', '6s#0', '7s#0', '8s#0', '8s#1', 'DR#0', 'DR#1'],
      ],
      liveWallExact: ['9p#0'],
    });
    const beforeDora = [...state.doraIndicators];
    const r = mahjong.apply(state, 0, { t: 'closedKong', face: '1m' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    // 活牌堆轉入 1 張進王牌暗牌，維持 13 張隱藏王牌 + 1 張公開指示牌 = 14 張
    expect(r.state.liveWall).toHaveLength(0);
    expect(r.state.deadWallHidden).toHaveLength(13);
    expect(r.state.doraIndicators).toEqual(beforeDora);
    expect(r.state.deadWallHidden).toContain('9p#0');
    // 活牌堆已空，不可再槓
    expect(mahjong.legal(mahjong.view(r.state, seatViewer(0)), 0).some((c) => c.t === 'closedKong')).toBe(false);

    // 明槓與加槓同樣維持 13 暗＋1 明＝14 張王牌
    const openKongState = rigState(JP13, {
      hands: [
        ['5m#0', '1p#0', '1p#1', '2p#0', '2p#1', '3p#0', '3p#1', '4p#0', '4p#1', '5p#0', '5p#1', '6p#0', '6p#1', '9s#0'],
        ['9s#1', '9s#2', '9s#3', '2m#0', '3m#0', '4m#0', '5s#0', '6s#0', '7s#0', '8s#0', '8s#1', 'DR#0', 'DR#1'],
      ],
      liveWallExact: ['7p#0'],
    });
    const afterOpen = runScenario(mahjong, {
      rulesetId: JP13,
      seatCount: 4,
      seed: seedBytes(1),
      prepare: () => openKongState,
      steps: [
        { seat: 0, cmd: { t: 'discard', tile: '9s#0' } },
        { seat: 1, cmd: { t: 'kong' } },
        { seat: 2, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'pass' } },
      ],
    });
    expect(afterOpen.state.liveWall).toHaveLength(0);
    expect(afterOpen.state.deadWallHidden).toHaveLength(13);
    expect(afterOpen.state.doraIndicators).toHaveLength(1);
    expect(afterOpen.state.melds[1]![0]!.kind).toBe('openKong');
  });

  it('[CARDKIT-11a] 門清立直宣告與手牌鎖定（僅可自摸、摸切或不改聽牌面值之暗槓）', () => {
    // 座位 0 聽 1s / 4s，且手中已有 3 張 9p；打出 DR#0 宣告立直
    const s0 = rigState(JP13, {
      hands: [
        ['2s#0', '3s#0', '4m#0', '5m#0', '6m#0', '9p#0', '9p#1', '9p#2', '2p#0', '3p#0', '4p#0', '5s#0', '5s#1', 'DR#0'],
        ['1m#0', '2m#0', '3m#0', '4m#1', '5m#1', '6m#1', '7m#0', '8m#0', '9m#0', '1p#0', '2p#1', '3p#1', 'DW#0'],
        ['1m#1', '2m#1', '3m#1', '4m#2', '5m#2', '6m#2', '7m#1', '8m#1', '9m#1', '1p#1', '2p#2', '3p#2', 'DW#1'],
        ['1m#2', '2m#2', '3m#2', '4m#3', '5m#3', '6m#3', '7m#2', '8m#2', '9m#2', '1p#2', '2p#3', '3p#3', 'DW#2'],
      ],
      liveWallFront: ['E#0', 'S#0', 'W#0', '9p#3', 'N#0', 'N#1'],
      liveWallBack: ['6s#0'],
    });

    // 座位 0 可宣告立直打出 DR#0
    const legal0 = mahjong.legal(mahjong.view(s0, seatViewer(0)), 0);
    expect(legal0).toContainEqual({ t: 'riichi', tile: 'DR#0' });

    const rRiichi = mahjong.apply(s0, 0, { t: 'riichi', tile: 'DR#0' });
    expect(rRiichi.ok).toBe(true);
    if (!rRiichi.ok) return;
    expect(rRiichi.state.riichi[0]).toBe(true);

    // 三家過牌 -> 輪到 1、2、3（各摸打無關牌），最後輪回座位 0 摸進第 4 張 9p#3
    const afterRound = runScenario(mahjong, {
      rulesetId: JP13,
      seatCount: 4,
      seed: seedBytes(1),
      prepare: () => rRiichi.state,
      steps: [
        { seat: 1, cmd: { t: 'pass' } },
        { seat: 2, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'pass' } },
        // seat 1
        { seat: 1, cmd: { t: 'discard', tile: 'DW#0' } },
        { seat: 0, cmd: { t: 'pass' } },
        { seat: 2, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'pass' } },
        // seat 2
        { seat: 2, cmd: { t: 'discard', tile: 'DW#1' } },
        { seat: 0, cmd: { t: 'pass' } },
        { seat: 1, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'pass' } },
        // seat 3
        { seat: 3, cmd: { t: 'discard', tile: 'DW#2' } },
        { seat: 0, cmd: { t: 'pass' } },
        { seat: 1, cmd: { t: 'pass' } },
        { seat: 2, cmd: { t: 'pass' } },
      ],
    });
    expect(afterRound.state.turn).toBe(0);
    expect(afterRound.state.lastDrawnTile).toBe('9p#3');

    const riichiLegal = mahjong.legal(mahjong.view(afterRound.state, seatViewer(0)), 0);
    // 只允許摸切 9p#3 或不改聽牌的 9p 暗槓，禁止改打 2s#0 等既有手牌
    expect(riichiLegal).toContainEqual({ t: 'discard', tile: '9p#3' });
    expect(riichiLegal).toContainEqual({ t: 'closedKong', face: '9p' });
    expect(riichiLegal.some((c) => c.t === 'discard' && c.tile === '2s#0')).toBe(false);
    expect(mahjong.apply(afterRound.state, 0, { t: 'discard', tile: '2s#0' }).ok).toBe(false);

    // 若 4 張同牌會改變聽牌面值（如 2m,2m,2m + 3m,4m 聽 1m/2m/5m），立直後禁暗槓
    const changeWaitState = rigState(JP13, {
      hands: [
        ['2m#0', '2m#1', '2m#2', '2m#3', '3m#0', '4m#0', '4p#0', '5p#0', '6p#0', '7s#0', '8s#0', '9s#0', 'DW#0', 'DW#1'],
      ],
      riichi: [true, false, false, false],
      lastDrawnTile: '2m#3',
    });
    expect(mahjong.legal(mahjong.view(changeWaitState, seatViewer(0)), 0).some((c) => c.t === 'closedKong')).toBe(false);
    expect(mahjong.apply(changeWaitState, 0, { t: 'closedKong', face: '2m' }).ok).toBe(false);
  });

  it('[CARDKIT-11a] 無役（僅有寶牌）禁止胡牌；七對子／核心役種與分數表正確結算', () => {
    // 玩家 A 已副露 9s 碰，手中 234m + 567p + 345s + 88p，寶牌指示牌 1m（寶牌 2m 1 張），無任何役
    const noYaku = evaluateJp13Win({
      handFaces: ['2m', '3m', '4m', '5p', '6p', '7p', '3s', '4s', '5s', '8p', '8p'],
      melds: [{ kind: 'pong', tiles: ['9s#0', '9s#1', '9s#2'], fromSeat: 1, claimedTile: '9s#0' }],
      winFace: '4m',
      isTsumo: false,
      isRiichi: false,
      isDealer: false,
      roundWind: 'E',
      seatWind: 'S',
      lastDrawWasKong: false,
      doraIndicators: ['1m#0'],
    });
    expect(noYaku).toBeNull();

    // 在真實局中無役不提供 hu 或 tsumo
    const noYakuState = rigState(JP13, {
      hands: [
        ['5m#0', '1p#0', '1p#1', '2p#0', '2p#1', '3p#0', '3p#1', '4p#0', '4p#1', '5p#0', '5p#1', '6p#0', '6p#1', '4m#0'],
        ['2m#0', '3m#0', '5p#2', '6p#2', '7p#0', '3s#0', '4s#0', '5s#0', '8p#0', '8p#1'],
      ],
      melds: [[], [{ kind: 'pong', tiles: ['9s#0', '9s#1', '9s#2'], fromSeat: 0, claimedTile: '9s#0' }], [], []],
      doraIndicators: ['1m#0'],
    });
    const afterDisc = mahjong.apply(noYakuState, 0, { t: 'discard', tile: '4m#0' });
    expect(afterDisc.ok).toBe(true);
    if (!afterDisc.ok) return;
    expect(mahjong.legal(mahjong.view(afterDisc.state, seatViewer(1)), 1).some((c) => c.t === 'hu')).toBe(false);
    expect(mahjong.apply(afterDisc.state, 1, { t: 'hu' }).ok).toBe(false);

    // 七對子 + 斷么 + 寶牌（指示牌 7s -> 寶牌 8s 兩張）= 5 飜滿貫
    const chii = evaluateJp13Win({
      handFaces: ['2m', '2m', '4m', '4m', '5p', '5p', '7p', '7p', '3s', '3s', '6s', '6s', '8s', '8s'],
      melds: [],
      winFace: '8s',
      isTsumo: false,
      isRiichi: false,
      isDealer: false,
      roundWind: 'E',
      seatWind: 'S',
      lastDrawWasKong: false,
      doraIndicators: ['7s#0'],
    });
    expect(chii?.totalUnits).toBe(5);
    expect(chii?.doraCount).toBe(2);
    const settledMangan = settleJp13Win({
      winner: 1,
      fromSeat: 0,
      winTile: '8s#0',
      isDealer: false,
      evalResult: chii!,
      seatCount: 4,
    });
    expect(settledMangan.scoreDelta).toEqual([-8000, 8000, 0, 0]);

    // 一盃口 + 平和 + 門清自摸 + 立直 = 4 飜滿貫；閒家自摸莊付 4000、兩閒各付 2000
    const pinfuIipeikou = evaluateJp13Win({
      handFaces: ['2m', '2m', '3m', '3m', '4m', '4m', '5p', '6p', '7p', '2s', '3s', '4s', '9s', '9s'],
      melds: [],
      winFace: '5p',
      isTsumo: true,
      isRiichi: true,
      isDealer: false,
      roundWind: 'E',
      seatWind: 'S',
      lastDrawWasKong: false,
      doraIndicators: ['N#0'],
    });
    expect(pinfuIipeikou?.items.map((i) => i.key)).toEqual(
      expect.arrayContaining(['riichi', 'menzenTsumo', 'pinfu', 'iipeikou']),
    );
    expect(pinfuIipeikou?.totalUnits).toBe(4);
    const tsumoRes = settleJp13Win({
      winner: 1,
      fromSeat: null,
      winTile: '5p#0',
      isDealer: false,
      evalResult: pinfuIipeikou!,
      seatCount: 4,
    });
    expect(tsumoRes.scoreDelta).toEqual([-4000, 8000, -2000, -2000]);
  });

  it('[CARDKIT-11a] 暗槓不破門清：暗槓後仍可成立一盃口榮胡（評估、legal 與 apply 一致），明槓則不成立', () => {
    // 場風東、門風南（座位 1），西風暗槓 + 123m 123m 789p 55s 榮胡 3m，唯一役種為一盃口（1 飜）
    const closedKongEval = evaluateJp13Win({
      handFaces: ['1m', '2m', '3m', '1m', '2m', '3m', '7p', '8p', '9p', '5s', '5s'],
      melds: [{ kind: 'closedKong', tiles: ['W#0', 'W#1', 'W#2', 'W#3'] }],
      winFace: '3m',
      isTsumo: false,
      isRiichi: false,
      isDealer: false,
      roundWind: 'E',
      seatWind: 'S',
      lastDrawWasKong: false,
      doraIndicators: ['N#0'],
    });
    expect(closedKongEval).not.toBeNull();
    expect(closedKongEval?.items).toEqual([{ key: 'iipeikou', units: 1 }]);
    expect(closedKongEval?.totalUnits).toBe(1);
    expect(closedKongEval?.doraCount).toBe(0);

    // 明槓會破門清，同樣牌型不得成立一盃口（無役回傳 null）
    const openKongEval = evaluateJp13Win({
      handFaces: ['1m', '2m', '3m', '1m', '2m', '3m', '7p', '8p', '9p', '5s', '5s'],
      melds: [{ kind: 'openKong', tiles: ['W#0', 'W#1', 'W#2', 'W#3'], fromSeat: 0, claimedTile: 'W#0' }],
      winFace: '3m',
      isTsumo: false,
      isRiichi: false,
      isDealer: false,
      roundWind: 'E',
      seatWind: 'S',
      lastDrawWasKong: false,
      doraIndicators: ['N#0'],
    });
    expect(openKongEval).toBeNull();

    // 真實對局中：座位 0 棄 3m#1 -> 座位 1（門風南）legal() 包含 hu，且 apply() 榮胡結算 1 飜（1000 點）
    const ronState = rigState(JP13, {
      hands: [
        ['3m#1', '1p#0', '1p#1', '2p#0', '2p#1', '3p#0', '3p#1', '4p#0', '4p#1', '5p#0', '5p#1', '6p#0', '6p#1', '9s#0'],
        ['1m#0', '2m#0', '3m#0', '1m#1', '2m#1', '7p#0', '8p#0', '9p#0', '5s#0', '5s#1'],
        ['4m#0', '4m#1', '5m#0', '5m#1', '6m#0', '6m#1', '7m#0', '7m#1', '8m#0', '8m#1', '9m#0', '9m#1', 'DR#0'],
        ['1s#0', '1s#1', '2s#0', '2s#1', '3s#0', '3s#1', '4s#0', '4s#1', '6s#0', '6s#1', '7s#0', '7s#1', 'DG#0'],
      ],
      melds: [[], [{ kind: 'closedKong', tiles: ['W#0', 'W#1', 'W#2', 'W#3'] }], [], []],
      doraIndicators: ['N#0'],
      totalKongs: 1,
    });
    const afterDisc = mahjong.apply(ronState, 0, { t: 'discard', tile: '3m#1' });
    expect(afterDisc.ok).toBe(true);
    if (!afterDisc.ok) return;

    const legal1 = mahjong.legal(mahjong.view(afterDisc.state, seatViewer(1)), 1);
    expect(legal1).toContainEqual({ t: 'hu' });

    const resolved = runScenario(mahjong, {
      rulesetId: JP13,
      seatCount: 4,
      seed: seedBytes(1),
      prepare: () => afterDisc.state,
      steps: [
        { seat: 1, cmd: { t: 'hu' } },
        { seat: 2, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'pass' } },
      ],
    });
    expect(resolved.state.done).toBe(true);
    expect(resolved.state.result?.winner).toBe(1);
    expect(resolved.state.result?.fromSeat).toBe(0);
    expect(resolved.state.result?.totalUnits).toBe(1);
    expect(resolved.state.result?.items).toEqual([{ key: 'iipeikou', units: 1 }]);
    expect(resolved.state.scores).toEqual([-1000, 1000, 0, 0]);
  });

  it('[CARDKIT-11a] 捨牌振聽（含曾被他家吃碰走之棄牌）禁止榮胡但允許自摸', () => {
    // 座位 1 聽 1m / 4m（斷么？用 23m 456p 789s 555p 88s? 若含 1m 改用 234p 456s 678s 55m 23m 聽 1m/4m，加立直讓 1m/4m 皆有役！）
    // 且座位 1 的棄牌紀錄中曾打出過 1m（即使已被人碰走，discardHistory 仍保有 '1m'）
    const state = rigState(JP13, {
      hands: [
        ['4m#0', '1p#0', '1p#1', '1p#2', '9p#0', '9p#1', '9p#2', '1s#0', '1s#1', '1s#2', '9s#0', '9s#1', '9s#2', 'DR#0'],
        ['2m#0', '3m#0', '2p#0', '3p#0', '4p#0', '4s#0', '5s#0', '6s#0', '6s#1', '7s#0', '8s#0', '5m#0', '5m#1'],
      ],
      discardHistory: [[], ['1m'], [], []],
      riichi: [false, true, false, false],
      liveWallFront: ['4m#1', '4m#2', '4m#3'],
    });

    // 座位 0 打出 4m#0（座位 1 聽 1m/4m，因曾打過 1m 而全振聽，不可榮胡 4m#0）
    const afterDisc = mahjong.apply(state, 0, { t: 'discard', tile: '4m#0' });
    expect(afterDisc.ok).toBe(true);
    if (!afterDisc.ok) return;
    const legal1 = mahjong.legal(mahjong.view(afterDisc.state, seatViewer(1)), 1);
    expect(legal1.some((c) => c.t === 'hu')).toBe(false);
    expect(mahjong.apply(afterDisc.state, 1, { t: 'hu' }).ok).toBe(false);

    // 三家過牌後座位 1 自己摸到 4m#1 -> 振聽不擋自摸，可合法自摸獲勝
    const afterDraw = runScenario(mahjong, {
      rulesetId: JP13,
      seatCount: 4,
      seed: seedBytes(1),
      prepare: () => afterDisc.state,
      steps: [
        { seat: 1, cmd: { t: 'pass' } },
        { seat: 2, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'pass' } },
      ],
    });
    expect(afterDraw.state.turn).toBe(1);
    expect(afterDraw.state.lastDrawnTile).toBe('4m#1');
    expect(mahjong.legal(mahjong.view(afterDraw.state, seatViewer(1)), 1)).toContainEqual({ t: 'tsumo' });
    const tsumoWin = mahjong.apply(afterDraw.state, 1, { t: 'tsumo' });
    expect(tsumoWin.ok).toBe(true);
    if (tsumoWin.ok) expect(tsumoWin.state.done).toBe(true);
  });

  it('[CARDKIT-11a] 王牌前摸盡荒牌流局之聽牌／未聽牌 3000 點罰符結算', () => {
    // 1 家聽牌、3 家未聽牌 -> +3000 / -1000
    const s1 = rigState(JP13, {
      hands: [
        ['1m#0', '2m#0', '3m#0', '4p#0', '5p#0', '6p#0', '7s#0', '8s#0', '9s#0', '2s#0', '3s#0', 'DW#0', 'DW#1', 'N#0'],
        ['1m#1', '4m#0', '8m#0', '1p#0', '5p#1', '9p#0', '1s#0', '4s#0', '8s#1', 'E#0', 'S#0', 'W#0', 'DR#0'],
        ['1m#2', '4m#1', '8m#1', '1p#1', '5p#2', '9p#1', '1s#1', '4s#1', '8s#2', 'E#1', 'S#1', 'W#1', 'DR#1'],
        ['1m#3', '4m#2', '8m#2', '1p#2', '5p#3', '9p#2', '1s#2', '4s#2', '8s#3', 'E#2', 'S#2', 'W#2', 'DG#0'],
      ],
      liveWallExact: [],
    });
    const run = runScenario(mahjong, {
      rulesetId: JP13,
      seatCount: 4,
      seed: seedBytes(1),
      prepare: () => s1,
      steps: [
        { seat: 0, cmd: { t: 'discard', tile: 'N#0' } },
        { seat: 1, cmd: { t: 'pass' } },
        { seat: 2, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'pass' } },
      ],
    });
    expect(run.state.done).toBe(true);
    expect(run.state.scores).toEqual([3000, -1000, -1000, -1000]);
    const out = mahjong.outcome(run.state)!;
    expect(out.seats.map((s) => s.result)).toEqual(['win', 'loss', 'loss', 'loss']);
    expect(run.state.deadWallHidden).toHaveLength(13);
    expect(run.state.doraIndicators).toHaveLength(1);

    // 2 家聽牌、2 家未聽牌 -> +1500 / -1500；0 家或全聽 -> 0
    const s2 = rigState(JP13, {
      hands: [
        ['1m#0', '2m#0', '3m#0', '4p#0', '5p#0', '6p#0', '7s#0', '8s#0', '9s#0', '2s#0', '3s#0', 'DW#0', 'DW#1', 'N#0'],
        ['1m#1', '2m#1', '3m#1', '4p#1', '5p#1', '6p#1', '7s#1', '8s#1', '9s#1', '2s#1', '3s#1', 'DR#0', 'DR#1'],
        ['1m#2', '4m#1', '8m#1', '1p#1', '5p#2', '9p#1', '1s#1', '4s#1', '8s#2', 'E#1', 'S#1', 'W#1', 'DR#2'],
        ['1m#3', '4m#2', '8m#2', '1p#2', '5p#3', '9p#2', '1s#2', '4s#2', '8s#3', 'E#2', 'S#2', 'W#2', 'DG#0'],
      ],
      liveWallExact: [],
    });
    const run2 = runScenario(mahjong, {
      rulesetId: JP13,
      seatCount: 4,
      seed: seedBytes(1),
      prepare: () => s2,
      steps: [
        { seat: 0, cmd: { t: 'discard', tile: 'N#0' } },
        { seat: 1, cmd: { t: 'pass' } },
        { seat: 2, cmd: { t: 'pass' } },
        { seat: 3, cmd: { t: 'pass' } },
      ],
    });
    expect(run2.state.scores).toEqual([1500, 1500, -1500, -1500]);
  });
});

describe('麻將模組：雙規則組不變式、隱藏資訊邊界與屬性測試', () => {
  it('[CARDKIT-11b] 模組宣告 suspend 續玩、同面暗牌隔離、寶牌指示牌公開與王牌隱藏、未結算回應窗口遮蔽與摸牌事件遮蔽', () => {
    expect(mahjong.id).toBe('mahjong');
    expect(mahjong.resume).toBe('suspend');
    expect(mahjong.rulesets.map((r) => [r.id, r.rankedEligible])).toEqual([
      [TW16, true],
      [JP13, true],
    ]);

    // 1. 棄出 1m#0 時，座位 1 手中仍持有同面暗牌 1m#1，不應誤報亦不應洩漏
    const dupState = rigState(JP13, {
      hands: [
        ['1m#0', '2p#0', '3p#0', '4p#0', '5p#0', '6p#0', '7p#0', '2s#0', '3s#0', '4s#0', '5s#0', '6s#0', 'E#0', 'E#1'],
        ['1m#1', '2m#0', '3m#0', '4m#0', '5m#0', '6m#0', '7m#0', '8m#0', '9m#0', 'S#0', 'S#1', 'W#0', 'W#1'],
        ['8p#0', '8p#1', '9p#0', '9p#1', '7s#0', '7s#1', '8s#0', '8s#1', '9s#0', '9s#1', 'N#0', 'N#1', 'DR#0'],
        ['1p#0', '1p#1', '1s#0', '1s#1', 'DR#1', 'DR#2', 'DG#0', 'DG#1', 'DW#0', 'DW#1', 'E#2', 'S#2', 'W#2'],
      ],
    });
    const d1 = mahjong.apply(dupState, 0, { t: 'discard', tile: '1m#0' });
    expect(d1.ok).toBe(true);
    if (!d1.ok) return;
    expect(checkRedaction(mahjong, d1.state, { seatCount: 4, events: d1.events })).toEqual([]);
    expect(JSON.stringify(mahjong.view(d1.state, seatViewer(0)))).toContain('"1m#0"');
    expect(JSON.stringify(mahjong.view(d1.state, seatViewer(0)))).not.toContain('"1m#1"');
    expect(JSON.stringify(mahjong.view(d1.state, SPECTATOR))).not.toContain('"1m#1"');

    // 2. 未結算回應窗口不得公開他家已緩衝之吃牌手牌 ID
    const claimBuffered = mahjong.apply(d1.state, 1, { t: 'chow', tiles: ['2m#0', '3m#0'] });
    expect(claimBuffered.ok).toBe(true);
    if (!claimBuffered.ok) return;
    expect(checkRedaction(mahjong, claimBuffered.state, { seatCount: 4 })).toEqual([]);
    const v2Json = JSON.stringify(mahjong.view(claimBuffered.state, seatViewer(2)));
    expect(v2Json).not.toContain('"2m#0"');
    expect(v2Json).not.toContain('"3m#0"');

    // 3. jp13 公開寶牌指示牌可見於所有視角，13 張隱藏王牌皆在 hiddenFacts 且不洩漏
    const jpInit = mahjong.setup(JP13, {}, 4, seedBytes(12));
    const openDora = jpInit.doraIndicators[0]!;
    expect(mahjong.view(jpInit, SPECTATOR).doraIndicators).toEqual([openDora]);
    expect(mahjong.hiddenFacts(jpInit).some((f) => f.token === openDora)).toBe(false);
    expect(mahjong.hiddenFacts(jpInit).filter((f) => f.id.startsWith('pile:deadWallHidden:'))).toHaveLength(13);
    expect(checkRedaction(mahjong, jpInit, { seatCount: 4 })).toEqual([]);

    // 4. 私有摸牌事件遮蔽
    const drewEvent = { t: 'drew' as const, seat: 2, tile: '5s#2' as MahjongTileId, isKongReplacement: false };
    expect(mahjong.redact(drewEvent, seatViewer(2))).toEqual(drewEvent);
    expect(mahjong.redact(drewEvent, OMNISCIENT)).toEqual(drewEvent);
    expect(mahjong.redact(drewEvent, seatViewer(0))).toMatchObject({ t: 'drew', seat: 2, tile: null, count: 1 });
    expect(mahjong.redact(drewEvent, SPECTATOR)).toMatchObject({ t: 'drew', seat: 2, tile: null, count: 1 });
  });

  it('[CARDKIT-11b] 隨機對局 fuzz（SDK-INV-01..08）覆蓋 tw16 與 jp13，步數遠低於 5000', () => {
    const rep = fuzz(mahjong, {
      games: 16,
      seed: 77,
      rulesetIds: [TW16, JP13],
      seatCounts: [4],
      maxSteps: 1000,
      redactionEvery: 1,
      legalSamples: 2,
      illegalSamples: 3,
      capture: true,
    });
    expect(rep.failures).toEqual([]);
    expect(rep.games).toBe(16);
    expect(Math.max(...rep.stepCounts)).toBeLessThan(600);
  });

  it('[CARDKIT-11][CARDKIT-11a] fast-check 屬性測試：tw16／jp13 有效胡牌結算必定嚴格零和且 nextDoraFace 寶牌張數計算準確', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<MahjongFace>('1m', '5m', '9m', '2p', '7p', '9s', 'E', 'S', 'W', 'N', 'DR', 'DG', 'DW'),
        fc.integer({ min: 0, max: 3 }),
        fc.boolean(),
        fc.boolean(),
        (indFace, fromOffset, isTsumo, isDealer) => {
          const doraFace = nextDoraFace(indFace);
          const hand: MahjongFace[] = [
            doraFace, doraFace, doraFace,
            '2m', '3m', '4m',
            '5p', '6p', '7p',
            '3s', '4s', '5s',
            '6s', '6s',
          ];
          const jpEval = evaluateJp13Win({
            handFaces: hand,
            melds: [],
            winFace: '3m',
            isTsumo,
            isRiichi: true,
            isDealer,
            roundWind: 'E',
            seatWind: isDealer ? 'E' : 'S',
            lastDrawWasKong: false,
            doraIndicators: [`${indFace}#0`],
          });
          expect(jpEval).not.toBeNull();
          expect(jpEval!.doraCount).toBeGreaterThanOrEqual(3);
          const winner = isDealer ? 0 : 1;
          const fromSeat = isTsumo ? null : (winner + 1 + fromOffset % 3) % 4;
          const settled = settleJp13Win({
            winner,
            fromSeat,
            winTile: '3m#0',
            isDealer,
            evalResult: jpEval!,
            seatCount: 4,
          });
          expect(settled.scoreDelta.reduce((a, b) => a + b, 0)).toBe(0);
          expect(settled.scoreDelta[winner]).toBeGreaterThan(0);

          const twHand: MahjongFace[] = [...hand, '7m', '8m', '9m'];
          const twEval = evaluateTw16Win({
            handFaces: twHand,
            melds: [],
            winFace: '3m',
            isTsumo,
            isDealer,
            roundWind: 'E',
            seatWind: isDealer ? 'E' : 'S',
            lastDrawWasKong: false,
          });
          expect(twEval).not.toBeNull();
          const twSettled = settleTw16Win({
            winner,
            fromSeat,
            winTile: '3m#0',
            evalResult: twEval!,
            seatCount: 4,
          });
          expect(twSettled.scoreDelta.reduce((a, b) => a + b, 0)).toBe(0);
          expect(twSettled.scoreDelta[winner]).toBeGreaterThan(0);
        },
      ),
      { numRuns: 40 },
    );
  });

  it('[CARDKIT-11][CARDKIT-11a] 計算聽牌會排除手牌與副露已滿 4 張之面值且 commandSchema 拒絕非法指令', () => {
    expect(
      computeSeatWaits(
        ['1m#0', '1m#1', '1m#2', '1m#3', '2m#0', '3m#0', '4p#0', '5p#0', '6p#0', '7s#0', '8s#0', '9s#0', '9s#1'],
        [],
        'jp13',
      ),
    ).not.toContain('1m');
    expect(mahjong.commandSchema.safeParse({ t: 'discard', tile: '1m#0' }).success).toBe(true);
    expect(mahjong.commandSchema.safeParse({ t: 'discard', tile: '1m#4' }).success).toBe(false);
    expect(mahjong.commandSchema.safeParse({ t: 'pass', extra: 1 }).success).toBe(false);
  });
});

import {
  OMNISCIENT,
  SPECTATOR,
  seatViewer,
  type GameModule,
  type Viewer,
} from '@platform/game-sdk';
import { checkRedaction } from '@platform/game-sdk/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { canViewerSee, redactPrivateEvent } from './redaction';
import { collectZoneHiddenFacts, projectTableView, type TableZonesState, type TableZonesView } from './zones';

interface MockZonesState extends TableZonesState<string> {
  dummyRevealed: boolean;
  doraIndicators: string[];
}

type MockEvent =
  | { t: 'drew'; seat: number; card: string | null; count?: number }
  | { t: 'dealt'; seat: number; cards: string[] | null; count?: number }
  | { t: 'discarded'; seat: number; card: string };

function makeMockModule(): GameModule<MockZonesState, { t: 'noop' }, TableZonesView<string> & { doraIndicators: string[] }, MockEvent> {
  return {
    id: 'mock-zones',
    rulesVersion: '1',
    rulesets: [],
    commandSchema: z.object({ t: z.literal('noop') }),
    setup: () => ({
      hands: [
        ['1m#0', '2m#0'],
        ['1m#1', '3p#0'],
        ['1m#2', '5s#0'],
        ['1m#3', 'DW#0'],
      ],
      deck: ['E#0', 'S#0', 'W#0'],
      hiddenPiles: {
        deadWallHidden: ['N#0', 'DR#0', 'DG#0'],
      },
      discard: ['9m#0'],
      discardsBySeat: [['9m#0'], [], [], []],
      publicZones: { doraIndicators: ['DW#1'] },
      dummyRevealed: false,
      doraIndicators: ['DW#1'],
    }),
    pending: () => [],
    apply: (s) => ({ ok: true, state: s, events: [] }),
    view: (s, viewer: Viewer) => ({
      ...projectTableView(s, viewer, {
        publicHandSeats: s.dummyRevealed ? [2] : [],
      }),
      doraIndicators: [...s.doraIndicators],
    }),
    redact: (e, viewer) => {
      if (e.t === 'drew' || e.t === 'dealt') {
        return redactPrivateEvent(e, viewer, { visibleTo: e.seat });
      }
      return e;
    },
    onTimeout: () => ({ t: 'noop' }),
    outcome: () => null,
    hiddenFacts: (s) =>
      collectZoneHiddenFacts(s, {
        publicHandSeats: s.dummyRevealed ? [2] : [],
        excludeTokens: s.doraIndicators,
      }),
  };
}

describe('zones & redaction（牌桌區域視角投影、隱藏資訊清單與私有事件遮蔽）', () => {
  it('[CARDKIT-02] 三種觀看者視角（座位、觀戰、全知）嚴格隔離並通過 SDK checkRedaction 驗證', () => {
    const mod = makeMockModule();
    const state = mod.setup('r', {}, 4, new Uint8Array(32));

    const v0 = mod.view(state, seatViewer(0));
    expect(v0.hand).toEqual(['1m#0', '2m#0']);
    expect(v0.hands).toBeNull();
    expect(v0.handCounts).toEqual([2, 2, 2, 2]);
    expect(v0.deckCount).toBe(3);
    expect(v0.hiddenPileCounts).toEqual({ deadWallHidden: 3 });
    expect(v0.discard).toEqual(['9m#0']);
    expect(v0.revealedHands).toEqual({});
    expect(v0.doraIndicators).toEqual(['DW#1']);

    const vSpec = mod.view(state, SPECTATOR);
    expect(vSpec.hand).toBeNull();
    expect(vSpec.hands).toBeNull();
    expect(vSpec.handCounts).toEqual([2, 2, 2, 2]);
    expect(vSpec.deckCount).toBe(3);
    expect(vSpec.discard).toEqual(['9m#0']);

    const vOmni = mod.view(state, OMNISCIENT);
    expect(vOmni.hand).toBeNull();
    expect(vOmni.hands).toEqual(state.hands);
    expect(vOmni.handCounts).toEqual([2, 2, 2, 2]);

    // 通過 SDK checkRedaction，無任何洩漏（包含同面一萬 1m#0..#3 與公開寶牌 DW#1 vs 暗牌 DW#0）
    expect(checkRedaction(mod, state, { seatCount: 4 })).toEqual([]);

    // 動態公開明手（座位 2）後：所有視角皆於 revealedHands 看到座位 2 手牌，且 hiddenFacts 同步排除仍通過 checkRedaction
    const revealedState: MockZonesState = { ...state, dummyRevealed: true };
    expect(mod.view(revealedState, SPECTATOR).revealedHands).toEqual({ 2: ['1m#2', '5s#0'] });
    expect(mod.view(revealedState, seatViewer(0)).revealedHands).toEqual({ 2: ['1m#2', '5s#0'] });
    const revealedFacts = mod.hiddenFacts(revealedState);
    expect(revealedFacts.some((f) => f.token === '1m#2' || f.token === '5s#0')).toBe(false);
    expect(revealedFacts.some((f) => f.token === 'DW#1')).toBe(false);
    expect(revealedFacts.some((f) => f.token === 'DW#0')).toBe(true);
    expect(checkRedaction(mod, revealedState, { seatCount: 4 })).toEqual([]);

    // 反向確認：若 view 意外洩漏他家手牌或隱藏王牌，checkRedaction 立即抓出
    const leakyMod = {
      ...mod,
      view: (s: MockZonesState, viewer: Viewer) => ({
        ...mod.view(s, viewer),
        leaked: s.hiddenPiles!.deadWallHidden![0],
      }),
    };
    const leaks = checkRedaction(leakyMod, state, { seatCount: 4 });
    expect(leaks.length).toBeGreaterThan(0);
    expect(leaks.some((l) => l.token === 'N#0')).toBe(true);
  });

  it('[CARDKIT-02a] 私有摸牌與發牌事件依觀看者遮蔽並通過 SDK checkRedaction 事件檢查', () => {
    const mod = makeMockModule();
    const state = mod.setup('r', {}, 4, new Uint8Array(32));

    expect(canViewerSee(seatViewer(2), 2)).toBe(true);
    expect(canViewerSee(seatViewer(1), 2)).toBe(false);
    expect(canViewerSee(SPECTATOR, 2)).toBe(false);
    expect(canViewerSee(OMNISCIENT, 2)).toBe(true);

    // 單張私有摸牌（座位 2 摸進手牌 5s#0）
    const drewEvent: MockEvent = { t: 'drew', seat: 2, card: '5s#0' };
    expect(mod.redact(drewEvent, seatViewer(2))).toEqual({ t: 'drew', seat: 2, card: '5s#0' });
    expect(mod.redact(drewEvent, OMNISCIENT)).toEqual({ t: 'drew', seat: 2, card: '5s#0' });
    expect(mod.redact(drewEvent, seatViewer(1))).toEqual({ t: 'drew', seat: 2, card: null, count: 1 });
    expect(mod.redact(drewEvent, SPECTATOR)).toEqual({ t: 'drew', seat: 2, card: null, count: 1 });

    // 多張私有發牌（座位 0 發進 ['1m#0', '2m#0']）
    const dealtEvent: MockEvent = { t: 'dealt', seat: 0, cards: ['1m#0', '2m#0'] };
    expect(mod.redact(dealtEvent, seatViewer(0))).toEqual({ t: 'dealt', seat: 0, cards: ['1m#0', '2m#0'] });
    expect(mod.redact(dealtEvent, OMNISCIENT)).toEqual({ t: 'dealt', seat: 0, cards: ['1m#0', '2m#0'] });
    expect(mod.redact(dealtEvent, seatViewer(3))).toEqual({ t: 'dealt', seat: 0, cards: null, count: 2 });
    expect(mod.redact(dealtEvent, SPECTATOR)).toEqual({ t: 'dealt', seat: 0, cards: null, count: 2 });

    // dropForOthers 選項可直接隱藏整筆事件
    expect(redactPrivateEvent(drewEvent, seatViewer(1), { visibleTo: 2, dropForOthers: true })).toBeNull();
    expect(redactPrivateEvent(drewEvent, seatViewer(2), { visibleTo: 2, dropForOthers: true })).toEqual(drewEvent);

    // 整批事件通過 checkRedaction
    expect(
      checkRedaction(mod, state, {
        seatCount: 4,
        events: [drewEvent, dealtEvent, { t: 'discarded', seat: 0, card: '9m#0' }],
      }),
    ).toEqual([]);
  });
});

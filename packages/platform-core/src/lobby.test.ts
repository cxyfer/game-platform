import { QUICK_PHRASES, type RoomSettings } from '@platform/protocol';
import { sampleBots } from '@sample/bots';
import { sample } from '@sample/rules';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { LobbyError } from './lobby';
import { guest, member, Recorder, world, type World } from './testkit';
import { INVITE_ALPHABET } from './util';

const casual = (over: Partial<RoomSettings> = {}): RoomSettings => ({
  gameId: 'sample',
  rulesetId: 'sample/solo@1',
  seats: 4,
  visibility: 'public',
  ranked: false,
  timing: 'standard',
  windowMode: 'standard',
  botFill: null,
  spectators: true,
  gameOptions: {},
  ...over,
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as LobbyError).code;
  }
  return 'ok';
};

describe('房間（ROOM）', () => {
  it('[ROOM-01] 邀請碼 6 碼且不含易混淆字元', async () => {
    const w = await world();
    const host = await guest(w);
    for (let i = 0; i < 30; i++) {
      const r = await w.lobby.create(host, casual());
      expect(r.code).toMatch(new RegExp(`^[${INVITE_ALPHABET}]{6}$`));
      expect(r.code).not.toMatch(/[01OIL]/);
      expect(w.lobby.idByCode(r.code)).toBe(r.id);
    }
  });

  it('[ROOM-02][ROOM-03] 入座、準備、開始條件；設定變更會取消所有人的準備', async () => {
    const w = await world();
    const a = await guest(w);
    const b = await guest(w);
    const r = await w.lobby.create(a, casual({ seats: 3 }));
    const ra = new Recorder(a.id);
    const rb = new Recorder(b.id);
    w.lobby.join(r.id, a, ra);
    w.lobby.join(r.id, b, rb);
    expect(ra.last('room.state')!.room.seats.map((s) => s.user?.id ?? null)).toEqual([a.id, b.id, null]);
    expect(ra.last('room.state')!.room.blockedKey).toBe('room.blocked.not-enough');
    await w.lobby.setBot(r.id, a.id, 2, 'easy');
    expect(ra.last('room.state')!.room.blockedKey).toBe('room.blocked.not-ready');
    await w.lobby.ready(r.id, b.id, true);
    expect(ra.last('room.state')!.room.blockedKey).toBeNull();
    await w.lobby.updateSettings(r.id, a.id, { timing: 'fast' });
    expect(ra.last('room.state')!.room.seats.every((s) => !s.ready)).toBe(true);
    expect(await code(w.lobby.start(r.id, b.id))).toBe('not-host');
    await w.lobby.ready(r.id, b.id, true);
    const matchId = await w.lobby.start(r.id, a.id);
    expect(ra.last('room.state')!.room).toMatchObject({ state: 'playing', matchId });
    expect(ra.last('view')).toBeDefined();
  });

  it('[ROOM-04][ROOM-05] 房主離開移交給最早入座的真人；踢人後 10 分鐘內不能再加入', async () => {
    const w = await world();
    const [a, b, c] = [await guest(w), await guest(w), await guest(w)];
    const r = await w.lobby.create(a, casual());
    for (const u of [a, b, c]) w.lobby.join(r.id, u, new Recorder(u.id));
    await w.lobby.kick(r.id, a.id, c.id);
    expect(await code(Promise.resolve().then(() => w.lobby.join(r.id, c, new Recorder(c.id))))).toBe('kicked');
    await w.clock.advance(10 * 60_000 + 1);
    expect(await code(Promise.resolve().then(() => w.lobby.join(r.id, c, new Recorder(c.id))))).toBe('ok');
    await w.lobby.leave(r.id, a.id);
    expect(w.lobby.get(r.id)!.hostId).toBe(b.id);
    await w.lobby.leave(r.id, b.id);
    // 剩下的 c 沒有比 b 早入座的人可以移交：c 成為房主
    expect(w.lobby.get(r.id)?.hostId).toBe(c.id);
  });

  it('電腦補位：開始時空位由電腦補上；不補位時略過空位', async () => {
    const w = await world();
    const a = await guest(w);
    const r = await w.lobby.create(a, casual({ seats: 5, botFill: 'normal' }));
    w.lobby.join(r.id, a, new Recorder(a.id));
    const id = await w.lobby.start(r.id, a.id);
    const m = w.matches.get(id)!;
    expect(m.seats.map((s) => s.bot)).toEqual([null, 'normal', 'normal', 'normal', 'normal']);
  });

  it('全電腦對局：休閒房的房主在房內觀戰時可以開（G4）', async () => {
    const w = await world();
    const a = await guest(w);
    const r = await w.lobby.create(a, casual({ seats: 4, botFill: 'easy' }));
    const rec = new Recorder(a.id);
    w.lobby.join(r.id, a, rec, 'spectator');
    expect(w.lobby.get(r.id)!.seats.every((s) => !s.userId)).toBe(true);
    const id = await w.lobby.start(r.id, a.id);
    expect(w.matches.get(id)!.seats.every((s) => s.bot === 'easy')).toBe(true);
    // 房主沒有佔座位，不算在對局裡
    expect(w.matches.activeMatchOf(a.id)).toBeNull();
  });

  it('[ROOM-06][ROOM-10] 積分局：訪客不能開、不能有電腦；同一個人同時只能在一場對局', async () => {
    const w = await world();
    const g = await guest(w);
    expect(await code(w.lobby.create(g, casual({ ranked: true })))).toBe('ranked-requires-member');
    const [a, b, c] = [await member(w, 'Alice'), await member(w, 'Bob'), await member(w, 'Cara')];
    const r = await w.lobby.create(a, casual({ ranked: true, seats: 3, botFill: 'easy', windowMode: 'turbo' }));
    // 積分局設定鎖定
    expect(w.lobby.get(r.id)!.settings).toMatchObject({ botFill: null, windowMode: 'standard' });
    expect(await code(w.lobby.setBot(r.id, a.id, 1, 'easy'))).toBe('ranked-no-bots');
    for (const u of [a, b, c]) w.lobby.join(r.id, u, new Recorder(u.id));
    await w.lobby.ready(r.id, b.id, true);
    await w.lobby.ready(r.id, c.id, true);
    await w.lobby.start(r.id, a.id);
    const r2 = await w.lobby.create(b, casual());
    w.lobby.join(r2.id, b, new Recorder(b.id));
    expect(w.lobby.get(r2.id)!.seats.some((s) => s.userId === b.id)).toBe(false);
    expect(await code(w.lobby.sit(r2.id, b.id, 0))).toBe('already-in-match');
  });

  it('[MATCH-16a] 積分房要求極速模式：回應窗口模式改為標準，不拒絕整筆設定，其餘設定照常生效', async () => {
    const w = await world();
    const a = await member(w, 'Alice');
    const r = await w.lobby.create(a, casual({ ranked: true, seats: 3, timing: 'standard' }));
    await w.lobby.updateSettings(r.id, a.id, { windowMode: 'turbo', timing: 'relaxed' });
    expect(w.lobby.get(r.id)!.settings).toMatchObject({ ranked: true, windowMode: 'standard', timing: 'relaxed' });
  });

  it('[MATCH-17] 休閒房可以選擇不計時，設定變更會取消所有人的準備', async () => {
    const w = await world();
    const [a, b] = [await guest(w), await guest(w)];
    const r = await w.lobby.create(a, casual({ seats: 3 }));
    const ra = new Recorder(a.id);
    w.lobby.join(r.id, a, ra);
    w.lobby.join(r.id, b, new Recorder(b.id));
    await w.lobby.ready(r.id, a.id, true);
    await w.lobby.ready(r.id, b.id, true);
    await w.lobby.updateSettings(r.id, a.id, { timing: 'untimed' });
    expect(w.lobby.get(r.id)!.settings.timing).toBe('untimed');
    expect(ra.last('room.state')!.room.settings.timing).toBe('untimed');
    expect(ra.last('room.state')!.room.seats.every((s) => !s.ready)).toBe(true);
    // 四個檔位都能選
    for (const timing of ['fast', 'standard', 'relaxed', 'untimed'] as const) {
      await w.lobby.updateSettings(r.id, a.id, { timing });
      expect(w.lobby.get(r.id)!.settings.timing).toBe(timing);
    }
  });

  it('[MATCH-18] 建立不計時的積分房被拒絕（ranked-untimed），不會建立房間', async () => {
    const w = await world();
    const a = await member(w, 'Alice');
    expect(await code(w.lobby.create(a, casual({ ranked: true, seats: 3, timing: 'untimed' })))).toBe('ranked-untimed');
    expect(w.lobby.list({})).toHaveLength(0);
  });

  it('[MATCH-18] 把不計時的休閒房改成積分房被拒絕，房間維持休閒且不計時', async () => {
    const w = await world();
    const a = await member(w, 'Alice');
    const r = await w.lobby.create(a, casual({ seats: 3, timing: 'untimed' }));
    expect(await code(w.lobby.updateSettings(r.id, a.id, { ranked: true }))).toBe('ranked-untimed');
    expect(w.lobby.get(r.id)!.settings).toMatchObject({ ranked: false, timing: 'untimed' });
  });

  it('[MATCH-18] 把積分房的計時檔位改成不計時被拒絕，房間維持積分且計時檔位不變', async () => {
    const w = await world();
    const a = await member(w, 'Alice');
    const r = await w.lobby.create(a, casual({ ranked: true, seats: 3, timing: 'standard' }));
    expect(await code(w.lobby.updateSettings(r.id, a.id, { timing: 'untimed' }))).toBe('ranked-untimed');
    expect(w.lobby.get(r.id)!.settings).toMatchObject({ ranked: true, timing: 'standard' });
  });

  it('[ROOM-07] 公開房列表可篩選；私人房不出現', async () => {
    const w = await world();
    const a = await guest(w);
    await w.lobby.create(a, casual());
    await w.lobby.create(a, casual({ visibility: 'private' }));
    await w.lobby.create(a, casual({ rulesetId: 'sample/teams@1', seats: 4 }));
    expect(w.lobby.list({})).toHaveLength(2);
    expect(w.lobby.list({ rulesetId: 'sample/teams@1' })).toHaveLength(1);
  });

  it('[ROOM-09] 對局中離開房間即放棄並由電腦代打至結束', async () => {
    const w = await world();
    const [a, b] = [await guest(w), await guest(w)];
    const r = await w.lobby.create(a, casual({ seats: 3, botFill: 'easy' }));
    const ra = new Recorder(a.id);
    const rb = new Recorder(b.id);
    w.lobby.join(r.id, a, ra);
    w.lobby.join(r.id, b, rb);
    await w.lobby.ready(r.id, b.id, true);
    const matchId = await w.lobby.start(r.id, a.id);
    await w.lobby.leave(r.id, b.id);
    expect(ra.last('presence')!.seats[1]).toMatchObject({ left: true, autopilot: true });
    expect(w.lobby.get(r.id)!.members.has(b.id)).toBe(false);
    expect(rb.last('room.closed')).toEqual({ type: 'room.closed', roomId: r.id, reason: 'left' });
    expect(w.matches.activeMatchOf(b.id)?.id).toBe(matchId);
    expect(w.matches.get(matchId)).toBeDefined();
  });

  it('[CHAT-01][CHAT-02] 聊天：最多 200 字、每 10 秒 5 則；快捷短語', async () => {
    const w = await world();
    const a = await guest(w);
    const r = await w.lobby.create(a, casual());
    const rec = new Recorder(a.id);
    w.lobby.join(r.id, a, rec);
    for (let i = 0; i < 5; i++) await w.lobby.chat(r.id, a, `hi ${i}`, undefined);
    expect(await code(w.lobby.chat(r.id, a, 'too many', undefined))).toBe('chat-rate');
    await w.clock.advance(10_001);
    await w.lobby.chat(r.id, a, undefined, 'gg');
    expect(rec.last('chat')!.message).toMatchObject({ phrase: 'gg', text: null });
    expect(await code(w.lobby.chat(r.id, a, undefined, 'nope'))).toBe('bad-phrase');
  });
});

describe('快速配對（ROOM-08、ROOM-08a）', () => {
  it('[ROOM-08][ROOM-08a] 休閒：不同規則組分佇列、湊滿上限立刻成桌；有人等超過 45 秒就用電腦補到下限', async () => {
    const w = await world();
    const other = await guest(w);
    await w.lobby.queue.join(other, new Recorder(other.id), 'sample', 'sample/teams@1', false, 1000);
    const users = await Promise.all(Array.from({ length: 5 }, () => guest(w)));
    for (const u of users) await w.lobby.queue.join(u, new Recorder(u.id), 'sample', 'sample/solo@1', false, 1000);
    expect(w.lobby.queue.size()).toBe(1);
    expect(w.matches.activeMatchOf(other.id)).toBeNull();
    expect(w.matches.activeMatchOf(users[0]!.id)?.seats).toHaveLength(5);

    const solo = await guest(w);
    const rec = new Recorder(solo.id);
    await w.lobby.queue.join(solo, rec, 'sample', 'sample/solo@1', false, 1000);
    await w.clock.advance(44_000);
    expect(w.matches.activeMatchOf(solo.id)).toBeNull();
    await w.clock.advance(2_000);
    const m = w.matches.activeMatchOf(solo.id)!;
    expect(m.seats.map((s) => (s.userId ? 'human' : s.bot))).toEqual(['human', 'normal', 'normal']);
    expect(rec.last('room.state')!.room.state).toBe('playing');
  });

  it('[ROOM-08a] 積分：區間外的人不會被配在一起，等越久區間越寬', async () => {
    const w = await world();
    const [a, b, c] = [await member(w, 'Alice'), await member(w, 'Bobby'), await member(w, 'Carol')];
    await w.lobby.queue.join(a, new Recorder(a.id), 'sample', 'sample/solo@1', true, 1000);
    await w.lobby.queue.join(b, new Recorder(b.id), 'sample', 'sample/solo@1', true, 1100);
    await w.lobby.queue.join(c, new Recorder(c.id), 'sample', 'sample/solo@1', true, 1300);
    // 區間 150 → 250 → 350：c 與最早排隊的 a 差 300，要等第二次放寬
    expect(w.lobby.queue.size()).toBe(3);
    await w.clock.advance(31_000);
    expect(w.lobby.queue.size()).toBe(3);
    await w.clock.advance(30_000);
    expect(w.lobby.queue.size()).toBe(0);
    expect(w.matches.activeMatchOf(a.id)?.settings.ranked).toBe(true);
  });
});

describe('規則組擴充限制與遊戲專屬快捷短語（ROOM-11c～11f、CHAT-02a）', () => {
  const layoutOpts = z.object({ layout: z.enum(['fixed', 'random']).default('random') });
  function registerCustom(w: Awaited<ReturnType<typeof world>>) {
    w.registry.register(
      {
        ...sample,
        id: 'custom',
        quickPhrases: ['trade', 'robber'],
        setup: (_rulesetId, options, seatCount, seed, seats) => sample.setup('sample/solo@1', options, seatCount, seed, seats),
        rulesets: [
          { id: 'custom/full@1', family: 'custom/full', nameKey: 'custom.full', seats: { min: 3, max: 5 }, options: layoutOpts, rankedEligible: true, botLevels: ['easy', 'normal', 'hard'] },
          { id: 'custom/casual@1', family: 'custom/casual', nameKey: 'custom.casual', seats: { min: 3, max: 5 }, options: layoutOpts, rankedEligible: false, quickMatchEligible: true, botLevels: ['easy', 'normal'], defaultTiming: 'untimed' },
          { id: 'custom/noqm@1', family: 'custom/noqm', nameKey: 'custom.noqm', seats: { min: 3, max: 5 }, options: layoutOpts, rankedEligible: false, quickMatchEligible: false, botLevels: ['easy'] },
        ],
      },
      { ...sampleBots, gameId: 'custom' },
    );
  }

  it('[ROOM-11c] 依規則組 botLevels 驗證開房、加電腦與切換規則組時降級既有電腦等級', async () => {
    const w = await world();
    registerCustom(w);
    const a = await guest(w);
    expect(await code(w.lobby.create(a, casual({ gameId: 'custom', rulesetId: 'custom/casual@1', seats: 3, botFill: 'hard' })))).toBe('bad-bot-level');

    const r = await w.lobby.create(a, casual({ gameId: 'custom', rulesetId: 'custom/full@1', seats: 3, botFill: 'hard' }));
    w.lobby.join(r.id, a, new Recorder(a.id));
    await w.lobby.setBot(r.id, a.id, 1, 'hard');
    // 切換至不支援 hard 的規則組時：顯式指定 hard 被拒，未顯式指定時自動降級既有座位與 botFill
    expect(await code(w.lobby.updateSettings(r.id, a.id, { rulesetId: 'custom/casual@1', botFill: 'hard' }))).toBe('bad-bot-level');
    await w.lobby.updateSettings(r.id, a.id, { rulesetId: 'custom/casual@1' });
    expect(w.lobby.get(r.id)!.settings.botFill).toBe('normal');
    expect(w.lobby.get(r.id)!.seats[1]!.bot).toBe('normal');
    expect(await code(w.lobby.setBot(r.id, a.id, 2, 'hard'))).toBe('bad-bot-level');
  });

  it('[ROOM-11d][ROOM-11e] 快速配對立即拒絕非積分規則組排積分佇列與未開放快速配對的規則組', async () => {
    const w = await world();
    registerCustom(w);
    const m = await member(w, 'Alice');
    expect(await code(w.lobby.queue.join(m, new Recorder(m.id), 'custom', 'custom/casual@1', true, 1000))).toBe('ranked-ruleset');
    expect(await code(w.lobby.queue.join(m, new Recorder(m.id), 'custom', 'custom/noqm@1', false, 1000))).toBe('quick-match-disabled');
    expect(w.lobby.queue.size()).toBe(0);
  });

  it('[ROOM-11f] 快速配對成桌套用規則組的 defaultTiming、botLevels 與預設 gameOptions', async () => {
    const w = await world();
    registerCustom(w);
    const g = await guest(w);
    await w.lobby.queue.join(g, new Recorder(g.id), 'custom', 'custom/casual@1', false, 1000);
    await w.clock.advance(46_000);
    const m = w.matches.activeMatchOf(g.id)!;
    expect(m.settings.timing).toBe('untimed');
    expect(m.gameOptions).toEqual({ layout: 'random' });
    expect(m.seats.map((s) => (s.userId ? 'human' : s.bot))).toEqual(['human', 'normal', 'normal']);
  });

  it('[CHAT-02a] 平台預設短語不含遊戲專用語，且聊天依所屬遊戲 quickPhrases 驗證', async () => {
    expect(QUICK_PHRASES).not.toContain('trust');
    expect(QUICK_PHRASES).not.toContain('suspect');
    const w = await world();
    registerCustom(w);
    const [a, b] = [await guest(w), await guest(w)];
    const rSample = await w.lobby.create(a, casual());
    const rCustom = await w.lobby.create(b, casual({ gameId: 'custom', rulesetId: 'custom/full@1', seats: 3 }));
    const recSample = new Recorder(a.id);
    const recCustom = new Recorder(b.id);
    w.lobby.join(rSample.id, a, recSample);
    w.lobby.join(rCustom.id, b, recCustom);

    await w.lobby.chat(rSample.id, a, undefined, 'hello');
    expect(recSample.last('chat')!.message.phrase).toBe('hello');
    expect(await code(w.lobby.chat(rSample.id, a, undefined, 'trade'))).toBe('bad-phrase');

    await w.lobby.chat(rCustom.id, b, undefined, 'trade');
    expect(recCustom.last('chat')!.message.phrase).toBe('trade');
    expect(await code(w.lobby.chat(rCustom.id, b, undefined, 'hello'))).toBe('bad-phrase');
  });

  it('[ROOM-11f] 積分局保留規則組預設 gameOptions，且 z.transform() 選項透過快速配對僅單次解析', async () => {
    const w = await world();
    const doubleOpts = z.object({ count: z.number().default(1).transform((n) => n * 2) });
    w.registry.register(
      {
        ...sample,
        id: 'tgame',
        setup: (_rulesetId, options, seatCount, seed, seats) => sample.setup('sample/solo@1', options, seatCount, seed, seats),
        rulesets: [
          { id: 'tgame/solo@1', family: 'tgame/solo', nameKey: 'tgame.solo', seats: { min: 3, max: 5 }, options: doubleOpts, rankedEligible: true },
        ],
      },
      { ...sampleBots, gameId: 'tgame' },
    );
    await w.db.insertInto('seasons').values({ id: 'tgame:s1', game_id: 'tgame', name: 'S1', started_at: 0, ended_at: null, active: 1, approved: JSON.stringify(['tgame/solo']) }).execute();
    const m = await member(w, 'Alice');
    const r = await w.lobby.create(m, casual({ gameId: 'tgame', rulesetId: 'tgame/solo@1', ranked: true, seats: 3, botFill: 'hard', gameOptions: { count: 99 } }));
    expect(r.settings).toMatchObject({ ranked: true, botFill: null, windowMode: 'standard', gameOptions: { count: 2 } });

    const g = await guest(w);
    await w.lobby.queue.join(g, new Recorder(g.id), 'tgame', 'tgame/solo@1', false, 1000);
    await w.clock.advance(46_000);
    const qm = w.matches.activeMatchOf(g.id)!;
    expect(qm.gameOptions).toEqual({ count: 2 });
  });

  it('[ROOM-06][ROOM-03] 訪客無法在積分房入座或讓含訪客的房間轉積分；開局中拒絕 updateSettings', async () => {
    const w = await world();
    const host = await member(w, 'Host');
    const gst = await guest(w);
    const rRanked = await w.lobby.create(host, casual({ ranked: true, seats: 3 }));
    w.lobby.join(rRanked.id, gst, new Recorder(gst.id));
    expect(rRanked.seats.some((s) => s.userId === gst.id)).toBe(false);
    expect(await code(w.lobby.sit(rRanked.id, gst.id, 1))).toBe('ranked-requires-member');

    const rCasual = await w.lobby.create(host, casual({ seats: 3, botFill: 'easy' }));
    w.lobby.join(rCasual.id, host, new Recorder(host.id));
    w.lobby.join(rCasual.id, gst, new Recorder(gst.id));
    expect(await code(w.lobby.updateSettings(rCasual.id, host.id, { ranked: true }))).toBe('ranked-requires-member');

    await w.lobby.kick(rCasual.id, host.id, gst.id);
    let releaseStart!: () => void;
    const origSnap = w.attributes.snapshot.bind(w.attributes);
    w.attributes.snapshot = async (...args) => {
      await new Promise<void>((res) => {
        releaseStart = res;
      });
      return origSnap(...args);
    };
    const starting = w.lobby.start(rCasual.id, host.id);
    expect(await code(w.lobby.updateSettings(rCasual.id, host.id, { timing: 'fast' }))).toBe('start-in-progress');
    releaseStart();
    await starting;
  });

  it('[ROOM-06] 未列入進行中賽季核可清單的規則組不能建積分房，也不能進積分佇列', async () => {
    const w = await world();
    w.registry.register(
      {
        ...sample,
        id: 'late',
        setup: (_rulesetId, options, seatCount, seed, seats) => sample.setup('sample/solo@1', options, seatCount, seed, seats),
        rulesets: [{ id: 'late/solo@1', family: 'late/solo', nameKey: 'late.solo', seats: { min: 3, max: 5 }, options: z.object({}), rankedEligible: true }],
      },
      { ...sampleBots, gameId: 'late' },
    );
    // 賽季存在，但核可清單沒有這個規則組家族
    await w.db.insertInto('seasons').values({ id: 'late:s1', game_id: 'late', name: 'S1', started_at: 0, ended_at: null, active: 1, approved: JSON.stringify(['late/other']) }).execute();
    const m = await member(w, 'Alice');
    expect(await code(w.lobby.create(m, casual({ gameId: 'late', rulesetId: 'late/solo@1', ranked: true, seats: 3 })))).toBe('ranked-ruleset');
    expect(await code(w.lobby.queue.join(m, new Recorder(m.id), 'late', 'late/solo@1', true, 1000))).toBe('ranked-ruleset');
    expect(w.lobby.queue.size()).toBe(0);

    // 休閒房改成積分房同樣被拒絕，房間維持休閒
    const r = await w.lobby.create(m, casual({ gameId: 'late', rulesetId: 'late/solo@1', seats: 3 }));
    expect(await code(w.lobby.updateSettings(r.id, m.id, { ranked: true }))).toBe('ranked-ruleset');
    expect(w.lobby.get(r.id)!.settings.ranked).toBe(false);
  });

  it('[ROOM-09] 開局 I/O 期間離房的真人：對局同步改由電腦代打，且開局中新加入者不自動入座', async () => {
    const w = await world();
    const [a, b, c] = [await guest(w), await guest(w), await guest(w)];
    const r = await w.lobby.create(a, casual({ seats: 3, botFill: 'easy' }));
    const ra = new Recorder(a.id);
    w.lobby.join(r.id, a, ra);
    w.lobby.join(r.id, b, new Recorder(b.id));
    await w.lobby.ready(r.id, b.id, true);

    let releaseStart!: () => void;
    const origSnap = w.attributes.snapshot.bind(w.attributes);
    w.attributes.snapshot = async (...args) => {
      await new Promise<void>((res) => {
        releaseStart = res;
      });
      return origSnap(...args);
    };
    const starting = w.lobby.start(r.id, a.id);
    // 開局途中：b 離房（房間座位清掉），c 加入不會被自動安排座位
    await w.lobby.leave(r.id, b.id);
    w.lobby.join(r.id, c, new Recorder(c.id));
    expect(w.lobby.get(r.id)!.seats.some((s) => s.userId === c.id)).toBe(false);
    releaseStart();
    const matchId = await starting;

    expect(w.matches.get(matchId)).toBeDefined();
    expect(ra.last('view')!.presence.find((p) => p.seat === 1)).toMatchObject({ left: true, autopilot: true });
    // 離房的玩家名稱在開局前就快照，不會因為 members 已移除而變成 '?'
    expect(w.matches.get(matchId)!.seats[1]!.name).toBe(b.name);
  });

  it('[ROOM-09] 開局 I/O 期間離房後立刻以觀戰身分重進：座位仍不會自動回來，對局同步改由電腦代打', async () => {
    const w = await world();
    const [a, b] = [await guest(w), await guest(w)];
    const r = await w.lobby.create(a, casual({ seats: 3, botFill: 'easy' }));
    const ra = new Recorder(a.id);
    w.lobby.join(r.id, a, ra);
    w.lobby.join(r.id, b, new Recorder(b.id));
    await w.lobby.ready(r.id, b.id, true);
    const release = holdAttributeSnapshot(w);
    const starting = w.lobby.start(r.id, a.id);
    await w.lobby.leave(r.id, b.id);
    w.lobby.join(r.id, b, new Recorder(b.id), 'spectator');
    expect(w.lobby.get(r.id)!.members.has(b.id)).toBe(true);
    release();
    const matchId = await starting;
    expect(ra.last('view')!.presence.find((p) => p.seat === 1)).toMatchObject({ left: true, autopilot: true });
    expect(w.matches.get(matchId)!.seats[1]!.name).toBe(b.name);
  });

  it('[ROOM-09] 開局 I/O 期間所有真人離房導致房間關閉：中止開局，不建立孤兒對局也不復活房間', async () => {
    const w = await world();
    const a = await guest(w);
    const r = await w.lobby.create(a, casual({ seats: 3, botFill: 'easy' }));
    w.lobby.join(r.id, a, new Recorder(a.id));
    const release = holdAttributeSnapshot(w);
    const starting = w.lobby.start(r.id, a.id);
    await w.lobby.leave(r.id, a.id);
    expect(w.lobby.get(r.id)).toBeNull();
    release();
    expect(await code(starting)).toBe('no-room');
    expect(w.matches.activeMatchOf(a.id)).toBeNull();
    expect(w.lobby.get(r.id)).toBeNull();
    const row = await w.db.selectFrom('rooms').select('state').where('id', '=', r.id).executeTakeFirst();
    expect(row?.state).toBe('closed');
  });

  it('[ROOM-06] 自動入座積分等待房後背景補查：帳號 kind 是 member 但沒有任何已驗證憑證時讓出座位', async () => {
    const w = await world();
    const host = await member(w, 'Host');
    const legacy = await guest(w);
    await w.db.updateTable('users').set({ kind: 'member' }).where('id', '=', legacy.id).execute();
    const r = await w.lobby.create(host, casual({ ranked: true, seats: 3 }));
    w.lobby.join(r.id, host, new Recorder(host.id));
    w.lobby.join(r.id, { ...legacy, kind: 'member' }, new Recorder(legacy.id));
    expect(w.lobby.get(r.id)!.seats.some((s) => s.userId === legacy.id)).toBe(true);
    for (let i = 0; i < 100 && w.lobby.get(r.id)!.seats.some((s) => s.userId === legacy.id); i++) await new Promise((res) => setTimeout(res, 5));
    expect(w.lobby.get(r.id)!.seats.some((s) => s.userId === legacy.id)).toBe(false);
    expect(w.lobby.get(r.id)!.seats.some((s) => s.userId === host.id)).toBe(true);
  });

  it('[ROOM-03][ROOM-06] 等待賽季／會員查詢期間移交房主或離房時拒絕舊請求，且開局中的背景退座不會卡住重試', async () => {
    const w = await world();
    const [host, nextHost] = [await member(w, 'Host'), await member(w, 'Next')];
    const r = await w.lobby.create(host, casual({ seats: 3 }));
    w.lobby.join(r.id, host, new Recorder(host.id));
    w.lobby.join(r.id, nextHost, new Recorder(nextHost.id));

    // 1. updateSettings await isVerifiedMember 期間原房主移交房主：原請求拒絕（not-host），不覆寫設定
    let releaseVerify!: () => void;
    const origVerify = w.identity.isVerifiedMember.bind(w.identity);
    w.identity.isVerifiedMember = async (id) => {
      await new Promise<void>((res) => {
        releaseVerify = res;
      });
      return origVerify(id);
    };
    const updating = w.lobby.updateSettings(r.id, host.id, { ranked: true, timing: 'standard' });
    await new Promise((res) => setTimeout(res, 5));
    await w.lobby.transfer(r.id, host.id, nextHost.id);
    releaseVerify();
    expect(await code(updating)).toBe('not-host');
    expect(w.lobby.get(r.id)!.settings.ranked).toBe(false);
    w.identity.isVerifiedMember = origVerify;

    // 2. sit() 在積分房 await isVerifiedMember 期間離房（甚至以觀戰身分重進）：拒絕 not-in-room，不把人坐回座位
    const rRanked = await w.lobby.create(host, casual({ ranked: true, seats: 3 }));
    w.lobby.join(rRanked.id, host, new Recorder(host.id));
    w.lobby.join(rRanked.id, nextHost, new Recorder(nextHost.id), 'spectator');
    w.identity.isVerifiedMember = async (id) => {
      await new Promise<void>((res) => {
        releaseVerify = res;
      });
      return origVerify(id);
    };
    const sitting = w.lobby.sit(rRanked.id, nextHost.id, 1);
    await new Promise((res) => setTimeout(res, 5));
    await w.lobby.leave(rRanked.id, nextHost.id);
    w.lobby.join(rRanked.id, nextHost, new Recorder(nextHost.id), 'spectator');
    releaseVerify();
    expect(await code(sitting)).toBe('not-in-room');
    expect(w.lobby.get(rRanked.id)!.seats[1]!.userId).toBeNull();
    w.identity.isVerifiedMember = origVerify;

    // 3. 積分房兩個並行 updateSettings 不會彼此覆寫已變更欄位
    let calls = 0;
    const rels: Array<() => void> = [];
    w.identity.isVerifiedMember = async (id) => {
      if (calls++ < 2) {
        await new Promise<void>((res) => {
          rels.push(res);
        });
      }
      return origVerify(id);
    };
    const p1 = w.lobby.updateSettings(rRanked.id, host.id, { visibility: 'private' });
    const p2 = w.lobby.updateSettings(rRanked.id, host.id, { spectators: false });
    await new Promise((res) => setTimeout(res, 5));
    rels[0]!();
    await p1;
    rels[1]!();
    await p2;
    expect(w.lobby.get(rRanked.id)!.settings).toMatchObject({ visibility: 'private', spectators: false });
  });
});

/** 讓 `attributes.snapshot` 停住直到呼叫回傳的 release，模擬開局 I/O 的空窗 */
function holdAttributeSnapshot(w: World): () => void {
  let release: () => void = () => undefined;
  const orig = w.attributes.snapshot.bind(w.attributes);
  w.attributes.snapshot = async (...args) => {
    await new Promise<void>((res) => {
      release = res;
    });
    return orig(...args);
  };
  return () => release();
}

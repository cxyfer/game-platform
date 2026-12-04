import { externalStartRequest, type RoomSettings } from '@platform/protocol';
import { describe, expect, it, vi } from 'vitest';
import { authenticate, verifyEntry } from './external-auth';
import { ExternalError } from './external-matches';
import { LobbyError } from './lobby';
import { ARENA_SECRET, guest, Recorder, registerArena, world, type World } from './testkit';

const arena = (over: Partial<RoomSettings> = {}): RoomSettings => ({
  gameId: 'arena',
  rulesetId: 'arena/ffa@1',
  seats: 2,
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
    return (e as { code?: string }).code ?? String(e);
  }
  return 'ok';
};

async function arenaWorld() {
  const w = await world();
  registerArena(w);
  return w;
}

/** 房主與另一位玩家都入座並準備好的外接遊戲房間 */
async function readyRoom(w: World, n = 2) {
  const users = [];
  for (let i = 0; i < n; i++) users.push(await guest(w));
  const room = await w.lobby.create(users[0]!, arena({ seats: n }));
  for (const u of users) w.lobby.join(room.id, u, new Recorder(u.id));
  for (const u of users) await w.lobby.ready(room.id, u.id, true);
  return { room, users };
}

const matchRow = (w: World, id: string) => w.db.selectFrom('external_matches').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

describe('外接遊戲的房間限制（EXT-03、EXT-03a）', () => {
  it('[EXT-03] 外接遊戲不能建立積分房，沒有房間被建立', async () => {
    const w = await arenaWorld();
    const host = await guest(w);
    expect(await code(w.lobby.create(host, arena({ ranked: true })))).toBe('external-ranked');
    expect(await w.db.selectFrom('rooms').select('id').execute()).toEqual([]);
  });

  it('[EXT-03a] 外接遊戲的房間不能開電腦補位、不能加入電腦座位，也不能快速配對', async () => {
    const w = await arenaWorld();
    const host = await guest(w);
    expect(await code(w.lobby.create(host, arena({ botFill: 'easy' })))).toBe('external-no-bots');
    const room = await w.lobby.create(host, arena({ seats: 3 }));
    w.lobby.join(room.id, host, new Recorder(host.id));
    expect(await code(w.lobby.setBot(room.id, host.id, 1, 'easy'))).toBe('external-no-bots');
    expect(await code(w.lobby.updateSettings(room.id, host.id, { botFill: 'easy' }))).toBe('external-no-bots');
    expect(await code(w.lobby.queue.join(host, new Recorder(host.id), 'arena', 'arena/ffa@1', false, 0))).toBe('external-no-quick');
  });
});

describe('外接對局的開局（EXT-04、EXT-04a）', () => {
  it('[EXT-04] 開始時記錄外接對局，並以簽章的請求通知遊戲伺服器；通知的內容與紀錄一致', async () => {
    const w = await arenaWorld();
    const { room, users } = await readyRoom(w);
    const matchId = await w.lobby.start(room.id, users[0]!.id);

    const row = await matchRow(w, matchId);
    expect(row).toMatchObject({ room_id: room.id, game_id: 'arena', server_id: 'arena', rules_version: '1', ruleset_id: 'arena/ffa@1', category: 'versus', status: 'playing' });
    expect(Number(row.started_at)).toBe(w.clock.now());
    expect(Number(row.expires_at)).toBe(w.clock.now() + 24 * 3600_000);
    expect(JSON.parse(row.seats)).toEqual(users.map((u, seat) => ({ seat, userId: u.id, name: u.name })));
    expect(JSON.parse(row.options)).toEqual({});

    // 房間進入進行中，並指向這場外接對局
    expect(w.lobby.get(room.id)).toMatchObject({ state: 'playing', matchId });

    expect(w.gameServer.calls).toHaveLength(1);
    const call = w.gameServer.calls[0]!;
    expect(call.url).toBe('https://arena.example/platform/start');
    // 簽章：遊戲伺服器用共用密鑰驗證原始內容
    const h = new Map(Object.entries(call.headers));
    expect(authenticate({ headers: (n) => h.get(n), body: call.body, now: w.clock.now(), secretOf: (id) => (id === 'arena' ? ARENA_SECRET : undefined) })).toEqual({ ok: true, serverId: 'arena' });
    const start = externalStartRequest.parse(JSON.parse(call.body));
    expect(start).toMatchObject({ protocol: 1, matchId, gameId: 'arena', rulesVersion: '1', rulesetId: 'arena/ffa@1', options: {}, category: 'versus', startedAt: w.clock.now(), expiresAt: Number(row.expires_at) });
    expect(start.seats).toEqual(users.map((u, seat) => ({ seat, userId: u.id, name: u.name })));
  });

  it('[EXT-04] 外接遊戲不補電腦，真人不足的房間不能開始，也不會通知遊戲伺服器', async () => {
    const w = await arenaWorld();
    const host = await guest(w);
    const room = await w.lobby.create(host, arena({ seats: 2 }));
    w.lobby.join(room.id, host, new Recorder(host.id));
    await w.lobby.ready(room.id, host.id, true);
    expect(await code(w.lobby.start(room.id, host.id))).toBe('start-not-enough');
    expect(w.gameServer.calls).toEqual([]);
  });

  const failures: Array<[string, number | 'error' | 'hang']> = [
    ['遊戲伺服器回應 500', 500],
    ['遊戲伺服器連線失敗', 'error'],
    ['遊戲伺服器逾時沒有回應', 'hang'],
  ];
  for (const [name, mode] of failures) {
    it(`[EXT-04a] ${name}：對局不開始，標記失敗，房間回到等待，玩家沒有被佔住`, async () => {
      const w = await arenaWorld();
      const { room, users } = await readyRoom(w);
      w.gameServer.mode = mode;
      const started = w.lobby.start(room.id, users[0]!.id).then(
        () => 'started',
        (e: LobbyError) => e.code,
      );
      if (mode === 'hang') await w.clock.advance(5_000);
      expect(await started).toBe('external-start-failed');

      const rows = await w.db.selectFrom('external_matches').selectAll().execute();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.status).toBe('failed');
      expect(w.lobby.get(room.id)).toMatchObject({ state: 'waiting', matchId: null });
      expect(w.external.activeOf(users[0]!.id)).toBeNull();
      expect(await w.db.selectFrom('match_reports').select('match_id').execute()).toEqual([]);

      // 之後遊戲伺服器恢復，同一個房間可以再開始
      w.gameServer.mode = 204;
      const again = await w.lobby.start(room.id, users[0]!.id);
      expect((await matchRow(w, again)).status).toBe('playing');
    });
  }
});

describe('對局互斥（EXT-11）', () => {
  it('[EXT-11] 在進行中的外接對局有座位的玩家，不能開始其他房間的託管對局', async () => {
    const w = await arenaWorld();
    const { room, users } = await readyRoom(w);
    // 同一位玩家先入座另一間託管遊戲的房間
    const [other, third] = [await guest(w), await guest(w)];
    const hosted = await w.lobby.create(users[1]!, { ...arena(), gameId: 'sample', rulesetId: 'sample/solo@1', seats: 3 });
    for (const u of [users[1]!, other, third]) w.lobby.join(hosted.id, u, new Recorder(u.id));
    for (const u of [other, third]) await w.lobby.ready(hosted.id, u.id, true);
    await w.lobby.start(room.id, users[0]!.id);
    expect(await code(w.lobby.start(hosted.id, users[1]!.id))).toBe('already-in-match');
    expect(w.external.activeOf(users[1]!.id)).toMatchObject({ roomId: room.id });
  });

  it('[EXT-11] 在進行中的託管對局有座位的玩家，不能開始外接對局', async () => {
    const w = await arenaWorld();
    const [a, b] = [await guest(w), await guest(w)];
    // a、b 先都入座外接房間並準備好；a 之後又在另一間房開始託管對局
    const room = await w.lobby.create(b, arena());
    for (const u of [b, a]) w.lobby.join(room.id, u, new Recorder(u.id));
    for (const u of [a, b]) await w.lobby.ready(room.id, u.id, true);
    const hosted = await w.lobby.create(a, { ...arena(), gameId: 'sample', rulesetId: 'sample/solo@1', seats: 3, botFill: 'easy' });
    w.lobby.join(hosted.id, a, new Recorder(a.id));
    await w.lobby.start(hosted.id, a.id);
    expect(await code(w.lobby.start(room.id, b.id))).toBe('already-in-match');
    expect(w.gameServer.calls).toEqual([]);
  });
});

describe('入場憑證（EXT-05、EXT-05a）', () => {
  it('[EXT-05] 座位玩家取得憑證：內容是這場對局、這位玩家與他的座位，遊戲伺服器能驗證，5 分鐘內到期', async () => {
    const w = await arenaWorld();
    const { room, users } = await readyRoom(w);
    const matchId = await w.lobby.start(room.id, users[0]!.id);
    const entry = await w.external.entryFor(users[1]!.id, matchId);
    expect(entry.playUrl).toBe('https://arena.example/play');
    expect(entry.expiresAt).toBe(w.clock.now() + 5 * 60_000);
    expect(verifyEntry(ARENA_SECRET, entry.token, w.clock.now())).toEqual({ v: 1, matchId, userId: users[1]!.id, seat: 1, exp: entry.expiresAt });
  });

  it('[EXT-05a] 沒有座位的玩家、不存在的對局、已結束的對局都取不到憑證', async () => {
    const w = await arenaWorld();
    const { room, users } = await readyRoom(w);
    const matchId = await w.lobby.start(room.id, users[0]!.id);
    const stranger = await guest(w);
    const denied = async (userId: string, id: string) => {
      try {
        await w.external.entryFor(userId, id);
      } catch (e) {
        expect(e).toBeInstanceOf(ExternalError);
        return (e as ExternalError).code;
      }
      return 'ok';
    };
    expect(await denied(stranger.id, matchId)).toBe('not-in-match');
    expect(await denied(users[0]!.id, 'no-such-match')).toBe('not-in-match');
    await w.db.updateTable('external_matches').set({ status: 'finished' }).where('id', '=', matchId).execute();
    expect(await denied(users[0]!.id, matchId)).toBe('not-in-match');
  });
});

describe('開局通知期間的互斥（EXT-11）', () => {
  /** 開局通知卡住（遊戲伺服器沒有回應）：開局還沒完成，但房間與玩家已經被佔用。回傳時通知已經送出 */
  async function hangingStart(w: World, room: { id: string }, hostId: string) {
    w.gameServer.mode = 'hang';
    const first = w.lobby.start(room.id, hostId).then(
      () => 'started',
      (e: LobbyError) => e.code,
    );
    await vi.waitFor(() => expect(w.gameServer.calls).toHaveLength(1));
    // 包一層：直接回傳 promise 會被 async 函式攤平，變成等開局結束
    return { first };
  }

  it('[EXT-11] 通知還沒回應時，同一間房再按開始被拒絕，遊戲伺服器只收到一次通知；通知失敗後房間可以再開始', async () => {
    const w = await arenaWorld();
    const { room, users } = await readyRoom(w);
    const { first } = await hangingStart(w, room, users[0]!.id);
    expect(await code(w.lobby.start(room.id, users[0]!.id))).toBe('start-in-progress');
    expect(w.gameServer.calls).toHaveLength(1);
    await w.clock.advance(5_000);
    expect(await first).toBe('external-start-failed');
    expect(w.external.activeOf(users[0]!.id)).toBeNull();
    w.gameServer.mode = 204;
    const again = await w.lobby.start(room.id, users[0]!.id);
    expect((await matchRow(w, again)).status).toBe('playing');
    expect((await w.db.selectFrom('external_matches').select('status').execute()).map((r) => r.status).sort()).toEqual(['failed', 'playing']);
  });

  it('[EXT-11] 通知還沒回應時，座位上的玩家在其他房間開始被拒絕；通知失敗後他可以開始', async () => {
    const w = await arenaWorld();
    const { room, users } = await readyRoom(w);
    // users[1] 同時入座另一間託管遊戲的房間（兩間都還沒開始，所以可以入座）
    const [x, y] = [await guest(w), await guest(w)];
    const hosted = await w.lobby.create(x, { ...arena(), gameId: 'sample', rulesetId: 'sample/solo@1', seats: 3 });
    for (const u of [x, users[1]!, y]) w.lobby.join(hosted.id, u, new Recorder(u.id));
    for (const u of [users[1]!, y]) await w.lobby.ready(hosted.id, u.id, true);

    const { first } = await hangingStart(w, room, users[0]!.id);
    expect(await code(w.lobby.start(hosted.id, x.id))).toBe('already-in-match');
    await w.clock.advance(5_000);
    expect(await first).toBe('external-start-failed');
    expect((await w.lobby.start(hosted.id, x.id)).length).toBeGreaterThan(0);
  });

  it('[EXT-11] 外接對局進行中離開房間不會出錯，玩家仍被視為在對局裡（重新連線後可以回來）', async () => {
    const w = await arenaWorld();
    const { room, users } = await readyRoom(w);
    const matchId = await w.lobby.start(room.id, users[0]!.id);
    await w.lobby.leave(room.id, users[1]!.id);
    expect(w.external.activeOf(users[1]!.id)).toEqual({ matchId, roomId: room.id });
    expect(w.lobby.get(room.id)).toMatchObject({ state: 'playing', matchId });
  });

  it('[EXT-11] 外接開局通知等待期間所有真人離房關房：不復活房間也不佔用玩家', async () => {
    const w = await arenaWorld();
    const { room, users } = await readyRoom(w);
    const { first } = await hangingStart(w, room, users[0]!.id);
    for (const u of users) await w.lobby.leave(room.id, u.id);
    expect(w.lobby.get(room.id)).toBeNull();
    w.gameServer.mode = 204;
    await w.clock.advance(5_000);
    // 讓排在最後通知的 response 完成（timeout/close）；無論如何房間不復活且不佔用玩家
    const outcome = await first;
    expect(['no-room', 'external-start-failed']).toContain(outcome);
    expect(w.lobby.get(room.id)).toBeNull();
    expect(w.external.activeOf(users[0]!.id)).toBeNull();
  });

  it('[EXT-11] 外接開局回傳瞬間關房：cancelPendingStart 退回索引並將該筆標為失敗', async () => {
    const w = await arenaWorld();
    const { room, users } = await readyRoom(w);
    const origStart = w.external.start.bind(w.external);
    w.external.start = async (init) => {
      const id = await origStart(init);
      for (const u of users) await w.lobby.leave(room.id, u.id);
      return id;
    };
    expect(await code(w.lobby.start(room.id, users[0]!.id))).toBe('no-room');
    expect(w.lobby.get(room.id)).toBeNull();
    expect(w.external.activeOf(users[0]!.id)).toBeNull();
    expect(await w.db.selectFrom('external_matches').select('status').execute()).toEqual([{ status: 'failed' }]);
  });
});

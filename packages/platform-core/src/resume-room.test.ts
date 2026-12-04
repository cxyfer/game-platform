// 續玩房與暫存清單（match spec：MATCH-30、36、36a；rec spec：REC-07）。用 sample 遊戲（宣告 `resume: 'suspend'`）走完整流程。
import type { RoomSettings, SuspendedMatch } from '@platform/protocol';
import { describe, expect, it } from 'vitest';
import { LobbyError } from './lobby';
import { suspendedOf } from './records';
import { guest, Recorder, registerArena, world, type World } from './testkit';

const SETTINGS: RoomSettings = {
  gameId: 'sample',
  rulesetId: 'sample/solo@1',
  seats: 3,
  visibility: 'public',
  ranked: false,
  timing: 'standard',
  windowMode: 'standard',
  botFill: null,
  spectators: true,
  gameOptions: {},
};
const DAY = 24 * 3600_000;

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(LobbyError);
    return (e as LobbyError).code;
  }
  return 'ok';
};

/** 三位真人在同一間房開局、都在線；可選擇讓其中一位在暫存前離開房間，最後三位同意（或剩下的人同意）暫存 */
async function suspendedMatch(w: World, opts: { leave?: number } = {}) {
  const users = [await guest(w), await guest(w), await guest(w)];
  const recs = users.map((u) => new Recorder(u.id));
  const room = await w.lobby.create(users[0]!, { ...SETTINGS });
  users.forEach((u, i) => w.lobby.join(room.id, u, recs[i]!));
  for (const u of users.slice(1)) await w.lobby.ready(room.id, u.id, true);
  const matchId = await w.lobby.start(room.id, users[0]!.id);
  const m = w.matches.get(matchId)!;
  if (opts.leave !== undefined) await w.lobby.leave(room.id, users[opts.leave]!.id);
  const stay = users.map((_, i) => i).filter((i) => i !== opts.leave);
  await m.suspendAction(recs[stay[0]!]!, 'propose');
  for (const i of stay.slice(1)) await m.suspendAction(recs[i]!, 'agree');
  expect(m.status).toBe('suspended');
  return { users, recs, room, matchId, m };
}

const rowOf = (w: World, id: string) => w.db.selectFrom('matches').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

describe('暫存後原房間關閉（MATCH-30）', () => {
  it('[MATCH-30] 對局暫存：原房間以 suspended 為原因關閉，玩家可以去開始其他對局', async () => {
    const w = await world();
    const { recs, room, users } = await suspendedMatch(w);
    expect(w.lobby.get(room.id)).toBeNull();
    expect(recs[0]!.last('room.closed')).toMatchObject({ roomId: room.id, reason: 'suspended' });
    // 暫存局不算進行中的對局：可以開另一間房並開始
    const other = await w.lobby.create(users[0]!, { ...SETTINGS, botFill: 'easy' });
    w.lobby.join(other.id, users[0]!, new Recorder(users[0]!.id));
    await expect(w.lobby.start(other.id, users[0]!.id)).resolves.toBeTypeOf('string');
  });
});

describe('續玩房（MATCH-36）', () => {
  it('[MATCH-36] 座位上的真人發起續玩，進入同一間續玩房；房間的設定與座位組成不能修改', async () => {
    const w = await world();
    const { users, matchId } = await suspendedMatch(w);
    const [a, b, c] = users as [typeof users[0], typeof users[0], typeof users[0]];
    const [r1, r2] = await Promise.all([w.lobby.openResume(a, matchId), w.lobby.openResume(b, matchId)]);
    expect(r2.id).toBe(r1.id);
    expect(w.lobby.resumeRoomOf(matchId)).toBe(r1.id);
    // 設定與原對局相同、不公開
    expect(r1.settings).toMatchObject({ gameId: 'sample', rulesetId: 'sample/solo@1', seats: 3, ranked: false, timing: 'standard', visibility: 'private', botFill: null });
    expect(w.lobby.list({})).toEqual([]);

    const recs = [a, b, c].map((u) => new Recorder(u.id));
    [a, b, c].forEach((u, i) => w.lobby.join(r1.id, u, recs[i]!));
    // 每個人坐回原本的座位（加入時自動入座）
    expect(recs[0]!.last('room.state')!.room.seats.map((s) => s.user?.id)).toEqual([a.id, b.id, c.id]);
    expect(recs[0]!.last('room.state')!.room.resume).toMatchObject({ matchId, reserved: [{ seat: 0 }, { seat: 1 }, { seat: 2 }] });
    // 鎖住所有改變座位組成的操作
    expect(await codeOf(w.lobby.updateSettings(r1.id, a.id, { timing: 'fast' }))).toBe('resume-locked');
    expect(await codeOf(w.lobby.setBot(r1.id, a.id, 0, 'easy'))).toBe('resume-locked');
    expect(await codeOf(w.lobby.kick(r1.id, a.id, b.id))).toBe('resume-locked');
    // 不能坐到別人保留的座位
    await w.lobby.stand(r1.id, a.id);
    expect(await codeOf(w.lobby.sit(r1.id, a.id, 1))).toBe('seat-reserved');
    await w.lobby.sit(r1.id, a.id, 0);
    // 不在這場對局的人不能發起，進了房間也坐不下
    const stranger = await guest(w);
    expect(await codeOf(w.lobby.openResume(stranger, matchId))).toBe('resume-not-seated');
    w.lobby.join(r1.id, stranger, new Recorder(stranger.id));
    expect(r1.seatOf(stranger.id)).toBe(-1);
    expect(await codeOf(w.lobby.sit(r1.id, stranger.id, 0))).toBe('seat-reserved');
  });

  it('[MATCH-36] 續玩房關閉之後，再按續玩會建立新的房間', async () => {
    const w = await world();
    const { users, matchId } = await suspendedMatch(w);
    const first = await w.lobby.openResume(users[0]!, matchId);
    await w.lobby.close(first, 'idle');
    expect(w.lobby.resumeRoomOf(matchId)).toBeNull();
    const second = await w.lobby.openResume(users[1]!, matchId);
    expect(second.id).not.toBe(first.id);
    expect(second.hostId).toBe(users[1]!.id);
  });

  it('[MATCH-36] 暫存前離開房間的真人不能發起續玩，也不能坐進那個座位；座位在續玩房裡顯示成電腦', async () => {
    const w = await world();
    const { users, matchId } = await suspendedMatch(w, { leave: 2 });
    const [a, , c] = users as [typeof users[0], typeof users[0], typeof users[0]];
    expect(await codeOf(w.lobby.openResume(c, matchId))).toBe('resume-left');
    const room = await w.lobby.openResume(a, matchId);
    expect(room.resume!.reserved.map((x) => x.userId)).toEqual([users[0]!.id, users[1]!.id]);
    const rec = new Recorder(c.id);
    w.lobby.join(room.id, c, rec);
    expect(room.seatOf(c.id)).toBe(-1);
    expect(await codeOf(w.lobby.sit(room.id, c.id, 2))).toBe('seat-reserved');
    expect(rec.last('room.state')!.room.seats[2]).toMatchObject({ user: null, bot: 'normal' });
  });

  it('[MATCH-36] 對局不是暫存狀態（進行中、已結束、外接對局或不存在）時，不能發起續玩', async () => {
    const w = await world();
    const { users, matchId } = await suspendedMatch(w);
    const room = await w.lobby.openResume(users[0]!, matchId);
    users.forEach((u) => w.lobby.join(room.id, u, new Recorder(u.id)));
    for (const u of users.slice(1)) await w.lobby.ready(room.id, u.id, true);
    await w.lobby.start(room.id, users[0]!.id);
    expect(await codeOf(w.lobby.openResume(users[1]!, matchId))).toBe('not-suspended');
    expect(await codeOf(w.lobby.openResume(users[1]!, crypto.randomUUID()))).toBe('not-suspended');
  });
});

describe('外接遊戲沒有暫存（MATCH-36）', () => {
  it('[MATCH-36] 外接對局不在平台的對局資料裡：不能暫存，也不能被當成暫存對局續玩', async () => {
    const w = await world();
    registerArena(w);
    const users = [await guest(w), await guest(w)];
    const room = await w.lobby.create(users[0]!, { ...SETTINGS, gameId: 'arena', rulesetId: 'arena/ffa@1', seats: 2 });
    for (const u of users) w.lobby.join(room.id, u, new Recorder(u.id));
    await w.lobby.ready(room.id, users[1]!.id, true);
    const matchId = await w.lobby.start(room.id, users[0]!.id);
    expect(w.matches.get(matchId)).toBeNull();
    expect(await codeOf(w.lobby.openResume(users[0]!, matchId))).toBe('not-suspended');
    expect(await w.db.selectFrom('match_suspensions').selectAll().execute()).toEqual([]);
    expect(await suspendedOf(w.db, users[0]!.id, 30 * DAY)).toEqual([]);
  });
});

describe('續玩的開始條件（MATCH-36a）', () => {
  it('[MATCH-36a] 有人沒入座、沒準備、在其他進行中的對局時，開始被拒絕；全部就緒才開始，對局以同一個 id 回到進行中', async () => {
    const w = await world();
    const { users, matchId } = await suspendedMatch(w);
    const [a, b, c] = users as [typeof users[0], typeof users[0], typeof users[0]];
    const room = await w.lobby.openResume(a, matchId);
    const recs = [a, b, c].map((u) => new Recorder(u.id));
    w.online.add(a.id);
    w.online.add(b.id);
    w.lobby.join(room.id, a, recs[0]!);
    w.lobby.join(room.id, b, recs[1]!);
    // c 還沒回來
    expect(recs[0]!.last('room.state')!.room.blockedKey).toBe('room.blocked.resume-absent');
    expect(await codeOf(w.lobby.start(room.id, a.id))).toBe('start-resume-absent');
    w.lobby.join(room.id, c, recs[2]!);
    // 還沒準備
    expect(await codeOf(w.lobby.start(room.id, a.id))).toBe('start-not-ready');
    await w.lobby.ready(room.id, b.id, true);
    await w.lobby.ready(room.id, c.id, true);

    // c 在別的進行中對局：c 在另一間房開始一場有電腦的對局，房主就不能開始續玩
    const elsewhere = await w.lobby.create(c, { ...SETTINGS, botFill: 'easy' });
    w.lobby.join(elsewhere.id, c, new Recorder(c.id));
    await w.lobby.start(elsewhere.id, c.id);
    expect(await codeOf(w.lobby.start(room.id, a.id))).toBe('already-in-match');
    expect((await rowOf(w, matchId)).status).toBe('suspended');
  });

  it('[MATCH-36a] 規則版本不可用：開始被拒絕，資料庫狀態不變，對局維持暫存', async () => {
    const w = await world();
    const { users, matchId } = await suspendedMatch(w);
    const room = await w.lobby.openResume(users[0]!, matchId);
    users.forEach((u) => w.lobby.join(room.id, u, new Recorder(u.id)));
    for (const u of users.slice(1)) await w.lobby.ready(room.id, u.id, true);
    await w.db.updateTable('matches').set({ rules_version: '999' }).where('id', '=', matchId).execute();
    const before = await rowOf(w, matchId);
    expect(await codeOf(w.lobby.start(room.id, users[0]!.id))).toBe('rules-unavailable');
    expect(await rowOf(w, matchId)).toEqual(before);
    expect(w.lobby.get(room.id)!.state).toBe('waiting');
    expect(w.matches.get(matchId)).toBeNull();
  });

  it('[MATCH-36a][MATCH-37] 全部就緒：續玩房開始，房間進入對局，離線的真人標為離線，其餘保持連線', async () => {
    const w = await world();
    const { users, matchId } = await suspendedMatch(w);
    const [a, b, c] = users as [typeof users[0], typeof users[0], typeof users[0]];
    const room = await w.lobby.openResume(a, matchId);
    const recs = [a, b, c].map((u) => new Recorder(u.id));
    w.online.add(a.id);
    w.online.add(b.id);
    [a, b, c].forEach((u, i) => w.lobby.join(room.id, u, recs[i]!));
    await w.lobby.ready(room.id, b.id, true);
    await w.lobby.ready(room.id, c.id, true);
    const id = await w.lobby.start(room.id, a.id);
    expect(id).toBe(matchId);
    expect(w.lobby.resumeRoomOf(matchId)).toBeNull();
    const r = w.lobby.get(room.id)!;
    expect(r.state).toBe('playing');
    expect(r.matchId).toBe(matchId);
    expect(r.resume).toBeNull();
    expect(await rowOf(w, matchId)).toMatchObject({ status: 'playing', suspended_at: null, room_id: room.id });
    expect(w.matches.activeMatchOf(a.id)?.id).toBe(matchId);
    expect(recs[0]!.last('view')).toMatchObject({ matchId, roomId: room.id });
    expect(recs[0]!.last('view')!.presence.map((s) => s.connected)).toEqual([true, true, false]);
  });

  it('[MATCH-36a][ROOM-09] 續玩載入期間部分真人離房後立即以觀戰身分重進：對局同步改由電腦代打', async () => {
    const w = await world();
    const { users, matchId } = await suspendedMatch(w);
    const [a, b, c] = users as [typeof users[0], typeof users[0], typeof users[0]];
    const room = await w.lobby.openResume(a, matchId);
    const recs = [a, b, c].map((u) => new Recorder(u.id));
    [a, b, c].forEach((u, i) => w.lobby.join(room.id, u, recs[i]!));
    await w.lobby.ready(room.id, b.id, true);
    await w.lobby.ready(room.id, c.id, true);

    let release!: () => void;
    const origResume = w.matches.resume.bind(w.matches);
    w.matches.resume = async (...args) => {
      await new Promise<void>((res) => {
        release = res;
      });
      return origResume(...args);
    };
    const starting = w.lobby.start(room.id, a.id);
    await new Promise((res) => setTimeout(res, 5));
    await w.lobby.leave(room.id, c.id);
    w.lobby.join(room.id, c, new Recorder(c.id), 'spectator');
    release();
    expect(await starting).toBe(matchId);
    expect(recs[0]!.last('view')!.presence.find((p) => p.seat === 2)).toMatchObject({ left: true, autopilot: true });
  });
});

describe('暫存清單（REC-07）', () => {
  it('[REC-07] 座位上的真人看到自己暫存中的對局與到期時間；已離開房間的座位與別人的清單看不到', async () => {
    const w = await world();
    const { users, matchId } = await suspendedMatch(w, { leave: 2 });
    const at = w.clock.now();
    const list = (userId: string): Promise<SuspendedMatch[]> => suspendedOf(w.db, userId, 30 * DAY);
    const mine = await list(users[0]!.id);
    expect(mine).toEqual([
      expect.objectContaining({
        matchId,
        gameId: 'sample',
        rulesetId: 'sample/solo@1',
        suspendedAt: at,
        expiresAt: at + 30 * DAY,
        reason: 'agreed',
        roomId: null,
      }),
    ]);
    expect(mine[0]!.seats.map((s) => [s.seat, s.left])).toEqual([[0, false], [1, false], [2, true]]);
    expect(await list(users[1]!.id)).toHaveLength(1);
    expect(await list(users[2]!.id)).toEqual([]);
    expect(await list((await guest(w)).id)).toEqual([]);
    // 續玩之後不再列出
    const room = await w.lobby.openResume(users[0]!, matchId);
    users.slice(0, 2).forEach((u) => w.lobby.join(room.id, u, new Recorder(u.id)));
    await w.lobby.ready(room.id, users[1]!.id, true);
    await w.lobby.start(room.id, users[0]!.id);
    expect(await list(users[0]!.id)).toEqual([]);
  });
});

import { canonical, seatViewer, SPECTATOR, stateHash } from '@platform/game-sdk';
import { replay } from '@platform/game-sdk/testing';
import type { ServerMsg } from '@platform/protocol';
import { sample } from '@sample/rules';
import { describe, expect, it } from 'vitest';
import { Recorder, world, type World } from '../testkit';
import { MatchActor, type MatchSeat, type MatchSettings } from './actor';
import { TIME_BANK_MS, TIMING } from './timing';

const SETTINGS: MatchSettings = { timing: 'standard', windowMode: 'standard', ranked: false, spectators: true };

async function startMatch(w: World, seats: MatchSeat[], settings = SETTINGS, rulesetId = 'sample/solo@1') {
  return w.matches.create({ roomId: 'room-1', gameId: 'sample', rulesetId, gameOptions: {}, seats, settings });
}

const bots = (n: number, from = 0): MatchSeat[] => Array.from({ length: n }, (_, i) => ({ seat: from + i, userId: null, bot: 'easy', name: `bot-${i}` }));

/** 讓真人座位用第一個合法指令行動（模擬一個很快的玩家） */
async function actFirstLegal(w: World, m: MatchActor, rec: Recorder, seat: number) {
  const v = rec.last('view')!;
  const legal = sample.legal(v.view as never, seat);
  const cmd = legal.find((c) => c.t === 'pass') ?? legal[0]!;
  await m.submit(rec, { commandId: crypto.randomUUID(), expectedVersion: v.version, payload: cmd });
  await m.idle();
}

describe('MatchActor：全電腦對局', () => {
  it('[SDK-01][SDK-02b][BOT-05] 沒有真人時加速跑完；指令日誌可以完整重播（P-BOT-05、P-REC-01）', async () => {
    const w = await world();
    const m = await startMatch(w, bots(4));
    for (let i = 0; i < 400 && m.status === 'playing'; i++) await w.clock.advance(1_000);
    expect(m.status).toBe('finished');
    const row = await w.db.selectFrom('matches').selectAll().where('id', '=', m.id).executeTakeFirstOrThrow();
    expect(row.status).toBe('finished');
    expect(row.version).toBe(m.version);
    const cmds = await w.db.selectFrom('match_commands').selectAll().where('match_id', '=', m.id).orderBy('version').execute();
    expect(cmds.map((c) => c.version)).toEqual(Array.from({ length: m.version }, (_, i) => i + 1));
    const seed = w.deps.cipher.decrypt(row.seed);
    const s = replay(sample, { rulesetId: 'sample/solo@1', seatCount: 4, seed }, cmds.map((c) => ({ seat: c.seat, cmd: JSON.parse(c.payload) })));
    expect(stateHash(s)).toBe(stateHash(m.stateForTest()));
    const snaps = await w.db.selectFrom('match_snapshots').select('version').where('match_id', '=', m.id).execute();
    expect(snaps.map((x) => x.version)).toContain(m.version);
  });
});

describe('MatchActor：真人與回應窗口', () => {
  async function setup() {
    const w = await world();
    const seats: MatchSeat[] = [{ seat: 0, userId: 'u0', bot: null, name: 'Ann' }, ...bots(3, 1)];
    const m = await startMatch(w, seats);
    const me = new Recorder('u0');
    const spy = new Recorder(null);
    await m.subscribe(me);
    await m.subscribe(spy);
    return { w, m, me, spy };
  }

  /** 推進到真人座位在回應窗口中、而且有其他選項可以回應 */
  async function untilWindow(w: World, m: MatchActor, me: Recorder) {
    for (let i = 0; i < 3000; i++) {
      const v = me.last('view');
      if (v && v.pending.length && v.pending[0]!.window === 'response') return v;
      if (v && v.pending.length) await actFirstLegal(w, m, me, 0);
      else await w.clock.advance(250);
      if (m.status !== 'playing') break;
    }
    throw new Error('never reached a window');
  }

  it('[MATCH-13][MATCH-13b] 窗口內提交只回 queued，版本號不變、其他人收不到任何訊息；過了最短時間才結算', async () => {
    const { w, m, me, spy } = await setup();
    const v = await untilWindow(w, m, me);
    const before = m.version;
    const deadlines = { ...v.deadlines };
    spy.clear();
    const cid = crypto.randomUUID();
    await m.submit(me, { commandId: cid, expectedVersion: v.version, payload: { t: 'pass' } });
    expect(me.last('queued')).toEqual({ type: 'queued', commandId: cid });
    expect(m.version).toBe(before);
    expect(spy.msgs).toEqual([]);
    // 自己的 view 不再有 pending，截止時間與其他人一樣不變
    const mine = me.last('view')!;
    expect(mine.pending).toEqual([]);
    expect(mine.deadlines).toEqual(deadlines);
    expect(mine.queued).toEqual({ t: 'pass' });
    // 從窗口開啟時刻（截止時間減掉回應秒數）起算，最短時間內不結算
    const openedAt = v.deadlines[0]! - TIMING.standard.base.response;
    await w.clock.advance(openedAt + TIMING.standard.minWindowMs - 50 - w.clock.now());
    expect(m.version).toBe(before);
    await w.clock.advance(TIMING.standard.base.response);
    expect(m.version).toBeGreaterThan(before);
    expect(me.of('ack').some((a) => a.commandId === cid)).toBe(true);
  });

  it('[MATCH-12a][MATCH-15] 沒有合法回應的座位由伺服器自動略過；真人開啟自動略過時同樣處理', async () => {
    const { w, m, me } = await setup();
    await m.setAutopass('u0', true);
    for (let i = 0; i < 400 && m.status === 'playing'; i++) {
      const v = me.last('view');
      // 開了自動略過以後，真人永遠不會在窗口中收到 pending
      if (v?.pending[0]) expect(v.pending[0].window).toBeUndefined();
      if (v?.pending.length) await actFirstLegal(w, m, me, 0);
      else await w.clock.advance(500);
    }
    const auto = await w.db.selectFrom('match_commands').select(['seat', 'source']).where('match_id', '=', m.id).where('source', '=', 'auto').execute();
    expect(auto.some((r) => r.seat === 0)).toBe(true);
  });

  it('送給每個座位的 view 都不含其他座位的隱藏資訊（P-RT-02、P-SEC-01）', async () => {
    const w = await world();
    const seats: MatchSeat[] = [
      { seat: 0, userId: 'u0', bot: null, name: 'Ann' },
      { seat: 1, userId: 'u1', bot: null, name: 'Ben' },
      ...bots(2, 2),
    ];
    const m = await startMatch(w, seats);
    const recs = [new Recorder('u0'), new Recorder('u1'), new Recorder(null)];
    let checked = 0;
    for (const r of recs) {
      const orig = r.send.bind(r);
      r.send = (msg: ServerMsg) => {
        if (msg.type === 'view' && msg.status === 'playing') {
          const facts = sample.hiddenFacts(m.stateForTest() as never);
          const json = JSON.stringify(msg);
          const seat = msg.viewer.kind === 'seat' ? msg.viewer.seat : null;
          for (const f of facts) {
            if (seat !== null && f.visibleTo.includes(seat)) continue;
            expect(json.includes(JSON.stringify(f.token)), `${f.id} leaked to ${seat ?? 'spectator'}`).toBe(false);
          }
          checked++;
        }
        orig(msg);
      };
      await m.subscribe(r);
    }
    for (let i = 0; i < 600 && m.status === 'playing'; i++) {
      let acted = false;
      for (const [seat, r] of recs.slice(0, 2).entries()) {
        const v = r.last('view');
        if (v?.pending.length) {
          await actFirstLegal(w, m, r, seat);
          acted = true;
        }
      }
      if (!acted) await w.clock.advance(400);
    }
    expect(checked).toBeGreaterThan(20);
    // 觀戰者的 view 就是 module.view(state, spectator)
    const sv = recs[2]!.last('view')!;
    expect(canonical(sv.view)).toBe(canonical(sample.view(m.stateForTest() as never, SPECTATOR)));
  });

  it('過期的 expectedVersion 被拒絕並要求重新同步；同一個 commandId 重送不會重複執行（以 sample 走一遍整合路徑；MATCH-01、MATCH-02 的主要測試在 session.test.ts）', async () => {
    const { w, m, me } = await setup();
    for (let i = 0; i < 2000; i++) {
      const v = me.last('view')!;
      if (v.pending.length && !v.pending[0]!.window) break;
      if (v.pending.length) await actFirstLegal(w, m, me, 0);
      else await w.clock.advance(250);
    }
    const v = me.last('view')!;
    const legal = sample.legal(v.view as never, 0);
    const stale = crypto.randomUUID();
    await m.submit(me, { commandId: stale, expectedVersion: v.version - 1, payload: legal[0] });
    expect(me.last('reject')).toMatchObject({ commandId: stale, code: 'stale-version', resync: true });
    const cid = crypto.randomUUID();
    await m.submit(me, { commandId: cid, expectedVersion: v.version, payload: legal[0] });
    const ack = me.last('ack')!;
    expect(ack.commandId).toBe(cid);
    await m.submit(me, { commandId: cid, expectedVersion: v.version, payload: legal[0] });
    expect(me.last('ack')).toEqual(ack);
    const rows = await w.db.selectFrom('match_commands').select('version').where('match_id', '=', m.id).where('command_id', '=', cid).execute();
    expect(rows).toHaveLength(1);
  });

  it('[MATCH-10a][MATCH-11a] 逾時：超過基本時間先扣時間銀行，扣完才觸發逾時指令', async () => {
    const { w, m, me } = await setup();
    for (let i = 0; i < 2000; i++) {
      const v = me.last('view')!;
      if (v.pending.length && !v.pending[0]!.window) break;
      if (v.pending.length) await actFirstLegal(w, m, me, 0);
      else await w.clock.advance(250);
    }
    const v = me.last('view')!;
    const cls = v.pending[0]!.timeoutClass;
    const mine = () => w.db.selectFrom('match_commands').selectAll().where('match_id', '=', m.id).where('seat', '=', 0).where('source', '=', 'timeout').execute();
    const startedAt = w.clock.now();
    // 其他座位（電腦）照常行動；座位 0 在基本時間＋時間銀行用完前都不會被逾時
    await w.clock.advance(TIMING.standard.base[cls] + TIME_BANK_MS - 50);
    expect(await mine()).toEqual([]);
    await w.clock.advance(100);
    const rows = await mine();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.created_at) - startedAt).toBe(TIMING.standard.base[cls] + TIME_BANK_MS);
    expect(me.last('view')!.banks[0]).toBe(0);
  });
});

describe('MatchActor：斷線、代打與恢復（MATCH-05、MATCH-06、MATCH-20～22）', () => {
  it('[MATCH-20][MATCH-22] 斷線超過寬限期由電腦代打；重連後收回座位', async () => {
    const w = await world();
    const seats: MatchSeat[] = [{ seat: 0, userId: 'u0', bot: null, name: 'Ann' }, ...bots(3, 1)];
    const m = await startMatch(w, seats);
    const me = new Recorder('u0');
    await m.subscribe(me);
    await m.setConnected('u0', false);
    await w.clock.advance(29_000);
    expect(me.last('presence')?.seats[0]).toMatchObject({ connected: false, autopilot: false });
    await w.clock.advance(2_000);
    expect(me.last('presence')?.seats[0]).toMatchObject({ connected: false, autopilot: true });
    // 一看到代打指令就停：快轉太久的話整局可能已經打完，重連就沒有意義（曾因此偶發失敗）
    const autopilotCount = async () =>
      (await w.db.selectFrom('match_commands').select('source').where('match_id', '=', m.id).where('seat', '=', 0).where('source', '=', 'autopilot').execute()).length;
    for (let i = 0; i < 60 && (await autopilotCount()) === 0; i++) await w.clock.advance(1_000);
    expect(await autopilotCount()).toBeGreaterThan(0);
    expect(m.status).toBe('playing');
    await m.setConnected('u0', true);
    expect(me.last('presence')?.seats[0]).toMatchObject({ connected: true, autopilot: false });
  });

  it('[MATCH-05] 伺服器重啟：用最新快照加上之後的指令恢復，state 完全相同', async () => {
    const w = await world({ snapshotEvery: 7, allBotStep: 100 });
    const m = await startMatch(w, bots(5));
    // 快照（每 7 版一張）之後還要有指令，才測得到「快照＋之後的指令」；一到就停：
    // 固定快轉太久的話，全電腦的對局可能已經打完（曾因此偶發失敗）
    for (let i = 0; i < 300 && m.version < 10 && m.status === 'playing'; i++) await w.clock.advance(100);
    await m.idle();
    expect(m.status).toBe('playing');
    expect(m.version).toBeGreaterThanOrEqual(10);
    const row = await w.db.selectFrom('matches').selectAll().where('id', '=', m.id).executeTakeFirstOrThrow();
    // 版本每跨過 7 的倍數就存一張快照（一批指令跨過時存在批次結束的版本，不一定剛好是 7）：
    // 恢復用的是最新的那一張，不是開局的第 0 版
    const snaps = (await w.db.selectFrom('match_snapshots').select('version').where('match_id', '=', m.id).execute()).map((x) => x.version);
    expect(snaps).toContain(0);
    expect(Math.max(...snaps)).toBeGreaterThanOrEqual(7);
    const loaded = await MatchActor.load(w.deps, {}, row);
    expect(loaded.version).toBe(m.version);
    expect(stateHash(loaded.stateForTest())).toBe(stateHash(m.stateForTest()));
  });

  it('[MATCH-06] 找不到開局版本的引擎時，對局標記為暫停並通知玩家，不改用新版續跑', async () => {
    const w = await world();
    const m = await startMatch(w, bots(3));
    await w.db.updateTable('matches').set({ rules_version: '999' }).where('id', '=', m.id).execute();
    const row = await w.db.selectFrom('matches').selectAll().where('id', '=', m.id).executeTakeFirstOrThrow();
    const loaded = await MatchActor.load(w.deps, {}, row);
    expect(loaded.status).toBe('paused');
    const rec = new Recorder('u0');
    await loaded.subscribe(rec);
    expect(rec.last('error')).toMatchObject({ code: 'match-paused' });
    expect(rec.msgs.some((x) => x.type === 'view')).toBe(false);
    const after = await w.db.selectFrom('matches').select('status').where('id', '=', m.id).executeTakeFirstOrThrow();
    expect(after.status).toBe('paused');
  });

  it('[SDK-04][MATCH-21][BOT-02] 座位 view 由 module.view 產生：電腦代打只拿得到該座位的 view', async () => {
    const w = await world();
    const seen: unknown[] = [];
    const orig = w.deps.bots.decide.bind(w.deps.bots);
    w.deps.bots.decide = async (req) => {
      seen.push(req);
      return orig(req);
    };
    const m = await startMatch(w, bots(3));
    await w.clock.advance(2_000);
    expect(seen.length).toBeGreaterThan(0);
    for (const req of seen as Array<{ view: unknown; seat: number; budgetMs: number; legal: unknown[] }>) {
      expect(JSON.stringify(req)).not.toContain('"rng":{"s"');
      expect((req.view as { seat: number }).seat).toBe(req.seat);
      // 輸入只有畫面、合法指令、思考預算與亂數：沒有完整的對局狀態，畫面也不含全部座位的手牌
      expect(Object.keys(req)).not.toContain('state');
      expect(typeof req.budgetMs).toBe('number');
      expect(Array.isArray(req.legal)).toBe(true);
      expect((req.view as { hands?: unknown }).hands ?? null).toBeNull();
    }
    void m;
    void seatViewer;
  });
});

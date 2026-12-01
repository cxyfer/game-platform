import { sampleBots } from '@sample/bots';
import { sample } from '@sample/rules';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { AttributeError, publicPlayerFields, publicStatKeys, type AttributesPatch } from './attributes';
import { credentialConflict, Identity, IdentityError, LoginThrottle, publicUser, validateNickname } from './identity';
import { fakeHasher, makeReport, member, settleNow, usersWithLadder, verifiedEmailMember, world, type World } from './testkit';
import type { UserRow } from './db/schema';
import { sha256, uuid } from './util';

/** 建立「升級前留下、未驗證 Email 憑證」的會員：直接寫資料庫，不走註冊流程（之後註冊改成先驗證才建立憑證，這個狀態仍然存在） */
async function legacyUnverifiedMember(w: World, email: string, existingUserId?: string) {
  const user = existingUserId ? ((await w.db.selectFrom('users').selectAll().where('id', '=', existingUserId).executeTakeFirstOrThrow()) as UserRow) : await w.identity.createGuest();
  await w.db
    .insertInto('credentials')
    .values({ id: uuid(), user_id: user.id, type: 'password', subject: email, secret_hash: await fakeHasher.hash('legacy-pass'), verified_at: null, created_at: w.clock.now() })
    .execute();
  await w.db.updateTable('users').set({ kind: 'member' }).where('id', '=', user.id).execute();
  return user;
}

/** 把所有資料表的內容攤成一個字串，用來檢查「找不到某個字串」 */
async function dumpDatabase(w: World): Promise<string> {
  const tables = await sql<{ name: string }>`select name from sqlite_master where type = 'table'`.execute(w.db);
  const out: unknown[] = [];
  for (const t of tables.rows) out.push([t.name, (await sql.raw(`select * from "${t.name}"`).execute(w.db)).rows]);
  return JSON.stringify(out);
}

const userRow = (w: World, id: string) => w.db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const passwordCreds = (w: World, userId: string) => w.db.selectFrom('credentials').selectAll().where('user_id', '=', userId).where('type', '=', 'password').execute();

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as IdentityError).code;
  }
  return 'ok';
};

describe('帳號與身分（P-ID）', () => {
  it('[ID-02a] 資料庫只保存 session token 的雜湊，找不到 token 原文', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    const t = await w.identity.createSession(g.id, 'ua');
    const rows = await w.db.selectFrom('sessions').selectAll().execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.token_hash).toBe(sha256(t));
    expect(await dumpDatabase(w)).not.toContain(t);
    expect((await w.identity.userBySession(t))?.id).toBe(g.id);
    expect(await w.identity.userBySession('nope')).toBeNull();
  });

  it('[ID-02b] session 30 天內有效，31 天後帶著同一個 token 被視為沒有 session', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    const t = await w.identity.createSession(g.id, 'ua');
    await w.clock.advance(29 * 24 * 3600_000);
    expect((await w.identity.userBySession(t))?.id).toBe(g.id);
    await w.clock.advance(2 * 24 * 3600_000);
    expect(await w.identity.userBySession(t)).toBeNull();
  });

  it('[ID-01a] 暱稱只接受 2 到 16 個字元：1 與 17 個字元回傳 nickname-format 且暱稱不變，2 與 16 個字元成功', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    for (const bad of ['a', 'a'.repeat(17)]) {
      expect(await code(w.identity.rename(g.id, bad))).toBe('nickname-format');
      expect((await w.db.selectFrom('users').select('display_name').where('id', '=', g.id).executeTakeFirstOrThrow()).display_name).toBe(g.display_name);
    }
    expect((await w.identity.rename(g.id, 'ab')).display_name).toBe('ab');
    expect((await w.identity.rename(g.id, 'a'.repeat(16))).display_name).toBe('a'.repeat(16));
  });

  it('[ID-01b] 暱稱過濾保留字與不當字詞（忽略大小寫與空白），失敗時暱稱不變，不誤擋 modern', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    const name = async () => (await w.db.selectFrom('users').select('display_name').where('id', '=', g.id).executeTakeFirstOrThrow()).display_name;
    expect(await code(w.identity.rename(g.id, 'Admin 01'))).toBe('nickname-reserved');
    expect(await code(w.identity.rename(g.id, '官方小幫手'))).toBe('nickname-reserved');
    expect(await code(w.identity.rename(g.id, 'xFuckx'))).toBe('nickname-blocked');
    expect(await name()).toBe(g.display_name);
    expect((await w.identity.rename(g.id, 'modern')).display_name).toBe('modern');
    expect(await name()).toBe('modern');
  });

  it('[ID-01a][ID-01b] 暱稱驗證函式：長度、保留字（含遊戲名稱）與不當字詞', () => {
    expect(validateNickname('範例牌局玩家')).toEqual({ ok: true, name: '範例牌局玩家' });
    expect(validateNickname('a')).toMatchObject({ ok: false, code: 'nickname-format' });
    expect(validateNickname('Admin 01')).toMatchObject({ ok: false, code: 'nickname-reserved' });
    expect(validateNickname('Bot 7')).toMatchObject({ ok: false, code: 'nickname-reserved' });
    expect(validateNickname('範例牌局官方客服')).toMatchObject({ ok: false, code: 'nickname-reserved' });
    expect(validateNickname('modern')).toMatchObject({ ok: true });
    // 遊戲名稱由遊戲套件提供（D-PLAT-34）；平台本身不認識任何遊戲
    expect(validateNickname('Sample 2')).toMatchObject({ ok: true });
    expect(validateNickname('Sam Ple 2', ['sample', '範例牌局'])).toMatchObject({ ok: false, code: 'nickname-reserved' });
    expect(validateNickname('範例牌局', ['sample', '範例牌局'])).toMatchObject({ ok: false, code: 'nickname-reserved' });
    expect(validateNickname('範例牌局玩家', ['sample', '範例牌局'])).toEqual({ ok: true, name: '範例牌局玩家' });
    expect(validateNickname('xfuckx')).toMatchObject({ ok: false, code: 'nickname-blocked' });
    expect(validateNickname('<script>')).toMatchObject({ ok: false });
  });

  it('[ID-11] 玩家資料：預設沒有，訪客可設定、修改與清除，升級為會員後保留，不出現在公開資料', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    expect(await w.attributes.get(g.id)).toEqual({});
    expect((await w.identity.me(g, await w.attributes.get(g.id))).user.attributes).toEqual({});
    expect(await w.attributes.set(g.id, { sample: { gender: 'female' } })).toEqual({ sample: { gender: 'female' } });
    expect(await w.attributes.set(g.id, { sample: { gender: 'male' } })).toEqual({ sample: { gender: 'male' } });
    const mine = await w.attributes.get(g.id);
    expect((await w.identity.me(g, mine)).user.attributes).toEqual({ sample: { gender: 'male' } });
    // 公開形狀不含玩家資料：房間座位、歡迎訊息用的 UserPublic 只有 id、name、kind
    expect(publicUser(g)).toEqual({ id: g.id, name: g.display_name, kind: 'guest' });
    // 只改暱稱不會動到玩家資料
    await w.identity.rename(g.id, '範例牌局玩家');
    expect(await w.attributes.get(g.id)).toEqual({ sample: { gender: 'male' } });
    // 訪客完成 Email 註冊驗證後升級為會員（ID-04），user id 不變，資料保留
    await w.identity.register(g, 'ann@example.com', 'correct horse');
    await w.identity.verifyEmail(g.id, w.mailer.tokenFor('ann@example.com'));
    expect((await w.db.selectFrom('users').selectAll().where('id', '=', g.id).executeTakeFirstOrThrow()).kind).toBe('member');
    expect(await w.attributes.get(g.id)).toEqual({ sample: { gender: 'male' } });
    // null 清除；清除後回到未設定
    expect(await w.attributes.set(g.id, { sample: { gender: null } })).toEqual({});
  });

  it('[ID-11] 不在宣告內的值、欄位、遊戲都被拒絕，而且同一個請求裡的其他欄位也不變', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    await w.attributes.set(g.id, { sample: { gender: 'female' } });
    const patches: AttributesPatch[] = [
      { sample: { gender: 'other' } },
      { sample: { gender: '' } },
      { sample: { gender: 'Male' } },
      { sample: { nope: 'x' } },
      { ghost: { gender: 'male' } },
      // 第一項合法、第二項不合法：整個請求失敗，第一項也不生效
      { sample: { gender: 'male', nope: 'x' } },
    ];
    for (const patch of patches) {
      expect(() => w.attributes.validate(patch)).toThrow(AttributeError);
      await expect(w.attributes.set(g.id, patch)).rejects.toBeInstanceOf(AttributeError);
    }
    expect(await w.attributes.get(g.id)).toEqual({ sample: { gender: 'female' } });
  });

  it('[ID-11a] 玩家資料按遊戲分開保存：兩款遊戲有同名欄位，修改一邊不影響另一邊', async () => {
    const w = await world();
    const other = { ...sample, id: 'sample-b', rulesets: sample.rulesets.map((r) => ({ ...r, id: r.id.replace('sample/', 'sample-b/'), family: 'sample-b' })) };
    w.registry.register(other, { ...sampleBots, gameId: 'sample-b' });
    const g = await w.identity.createGuest();
    await w.attributes.set(g.id, { sample: { gender: 'male' } });
    await w.attributes.set(g.id, { 'sample-b': { gender: 'female' } });
    expect(await w.attributes.get(g.id)).toEqual({ sample: { gender: 'male' }, 'sample-b': { gender: 'female' } });
    await w.attributes.set(g.id, { 'sample-b': { gender: null } });
    expect(await w.attributes.get(g.id)).toEqual({ sample: { gender: 'male' } });
  });

  it('[ID-11][SDK-06] 沒有宣告欄位的遊戲：任何欄位都被拒絕，公開設定的欄位清單是空的', async () => {
    const w = await world();
    const bare = { ...sample, id: 'bare', playerFields: undefined, rulesets: sample.rulesets.map((r) => ({ ...r, id: r.id.replace('sample/', 'bare/'), family: 'bare' })) };
    w.registry.register(bare, { ...sampleBots, gameId: 'bare' });
    const g = await w.identity.createGuest();
    await expect(w.attributes.set(g.id, { bare: { gender: 'male' } })).rejects.toBeInstanceOf(AttributeError);
    // 公開設定的欄位清單：沒有宣告是空陣列，有宣告的帶出鍵、選項與說明 key（SDK-06）
    expect(publicPlayerFields(w.registry.current('bare')!.module)).toEqual([]);
    expect(publicPlayerFields(w.registry.current('sample')!.module)).toEqual([{ key: 'gender', options: ['male', 'female'], labelKey: 'sample.field.gender', hintKey: 'sample.field.gender.hint' }]);
  });

  it('[SDK-07] 沒有宣告統計鍵的遊戲，公開設定的統計鍵清單是空的；有宣告的帶出名稱、種類與顯示文字 key', async () => {
    const w = await world();
    const bare = { ...sample, id: 'bare', statKeys: undefined };
    expect(publicStatKeys(bare)).toEqual([]);
    expect(publicStatKeys(w.registry.current('sample')!.module)).toEqual([{ key: 'score', kind: 'number', labelKey: 'sample.stat.score' }]);
  });

  it('snapshot：回傳目前的設定，未設定與不存在的使用者都是空物件', async () => {
    const w = await world();
    const [a, b, c] = [await w.identity.createGuest(), await w.identity.createGuest(), await w.identity.createGuest()];
    await w.attributes.set(a.id, { sample: { gender: 'male' } });
    await w.attributes.set(b.id, { sample: { gender: 'female' } });
    const m = await w.attributes.snapshot([a.id, b.id, c.id, 'ghost'], 'sample');
    expect([...m]).toEqual([
      [a.id, { gender: 'male' }],
      [b.id, { gender: 'female' }],
      [c.id, {}],
      ['ghost', {}],
    ]);
    expect((await w.attributes.snapshot([], 'sample')).size).toBe(0);
  });

  it('[ID-04][ID-04q] 申請註冊不建立憑證、仍是訪客；申請中的 Email 不能登入，超過 60 秒後他人也能申請；本人開啟連結後升級為會員', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    await w.identity.register(g, 'V@Example.com', 'correct horse');
    // 申請之後：仍是訪客、沒有任何憑證（申請中的 Email 也沒有），驗證信已寄出
    expect((await userRow(w, g.id)).kind).toBe('guest');
    expect(await w.db.selectFrom('credentials').select('id').where('user_id', '=', g.id).execute()).toEqual([]);
    expect(await w.db.selectFrom('credentials').select('id').where('subject', '=', 'v@example.com').execute()).toEqual([]);
    expect(w.mailer.to('v@example.com')).toHaveLength(1);
    const mine = w.mailer.tokenFor('v@example.com');
    expect((await w.identity.me(await userRow(w, g.id))).user).toMatchObject({ kind: 'guest', pendingEmail: 'v@example.com', emailVerified: false, credentials: [] });
    expect(await w.identity.isVerifiedMember(g.id)).toBe(false);
    // ID-04q：申請中的 Email 以甲設定的密碼登入失敗
    expect(await code(w.identity.login('v@example.com', 'correct horse'))).toBe('bad-credentials');
    // ID-04q：超過 60 秒後乙也以同一個 Email 申請，成功並寄出驗證信
    await w.clock.advance(61_000);
    const other = await w.identity.createGuest();
    expect(await code(w.identity.register(other, 'v@example.com', 'other password'))).toBe('ok');
    expect(w.mailer.to('v@example.com')).toHaveLength(2);
    expect((await w.identity.me(other)).user.pendingEmail).toBe('v@example.com');
    // ID-04：甲開啟自己的連結後升級為會員，user id 不變，可以用這組 Email 與密碼登入
    await w.identity.verifyEmail(g.id, mine);
    const after = await userRow(w, g.id);
    expect(after).toMatchObject({ id: g.id, kind: 'member' });
    expect((await passwordCreds(w, g.id)).map((c) => [c.subject, c.verified_at !== null])).toEqual([['v@example.com', true]]);
    expect((await w.identity.me(after)).user).toMatchObject({ pendingEmail: null, emailVerified: true, credentials: ['password'] });
    expect(await w.identity.isVerifiedMember(g.id)).toBe(true);
    expect((await w.identity.login('v@example.com', 'correct horse')).id).toBe(g.id);
    expect(await code(w.identity.login('v@example.com', 'other password'))).toBe('bad-credentials');
    expect(await code(w.identity.login('nobody@example.com', 'wrong'))).toBe('bad-credentials');
  });

  it('[ID-04r] 改用另一個 Email 申請：先前的連結無效，新的連結註冊成功', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    await w.identity.register(g, 'a@example.com', 'password-a');
    await w.clock.advance(61_000);
    await w.identity.register(g, 'b@example.com', 'password-b');
    expect((await w.identity.me(g)).user.pendingEmail).toBe('b@example.com');
    expect(await code(w.identity.verifyEmail(g.id, w.mailer.tokenFor('a@example.com')))).toBe('bad-token');
    expect(await passwordCreds(w, g.id)).toEqual([]);
    expect((await userRow(w, g.id)).kind).toBe('guest');
    await w.identity.verifyEmail(g.id, w.mailer.tokenFor('b@example.com'));
    expect((await passwordCreds(w, g.id)).map((c) => c.subject)).toEqual(['b@example.com']);
    expect((await w.identity.login('b@example.com', 'password-b')).id).toBe(g.id);
  });

  it('[ID-04r] 冷卻後重寄：收到新的驗證信，舊的連結無效，新的連結以申請時的密碼完成註冊', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    await w.identity.register(g, 'a@example.com', 'password-a');
    const first = w.mailer.tokenFor('a@example.com');
    await w.clock.advance(2 * 60_000);
    await w.identity.resendVerification(g.id);
    expect(w.mailer.to('a@example.com')).toHaveLength(2);
    const second = w.mailer.tokenFor('a@example.com');
    expect(second).not.toBe(first);
    expect((await w.identity.me(g)).user.pendingEmail).toBe('a@example.com');
    expect(await code(w.identity.verifyEmail(g.id, first))).toBe('bad-token');
    await w.identity.verifyEmail(g.id, second);
    expect((await userRow(w, g.id)).kind).toBe('member');
    expect((await w.identity.login('a@example.com', 'password-a')).id).toBe(g.id);
  });

  it('寄信閘門擋下時（C5 的上限接在這裡）：再次申請與重寄都不寄信、不作廢舊連結，pendingEmail 仍是先前的申請，舊連結以先前的密碼完成', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    await w.identity.register(g, 'a@example.com', 'password-a');
    const blocked = { mailGate: () => false };
    await w.identity.register(g, 'a@example.com', 'password-z', blocked);
    await w.identity.register(g, 'b@example.com', 'password-b', blocked);
    await w.identity.resendVerification(g.id, blocked);
    expect(w.mailer.sent).toHaveLength(1);
    expect((await w.identity.me(g)).user.pendingEmail).toBe('a@example.com');
    await w.identity.verifyEmail(g.id, w.mailer.tokenFor('a@example.com'));
    expect((await w.identity.login('a@example.com', 'password-a')).id).toBe(g.id);
    expect(await code(w.identity.login('a@example.com', 'password-z'))).toBe('bad-credentials');
    // 沒有申請中的註冊時被擋下：pendingEmail 是 null
    const h = await w.identity.createGuest();
    await w.identity.register(h, 'c@example.com', 'password-c', blocked);
    expect(w.mailer.to('c@example.com')).toEqual([]);
    expect((await w.identity.me(h)).user.pendingEmail).toBeNull();
  });

  it('申請時先輪換 session（commit 之後交出新的 token），再寄信；檢查失敗時不輪換，舊 session 仍有效', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    const old = await w.identity.createSession(g.id, null);
    const order: string[] = [];
    let fresh = '';
    await w.identity.register(g, 'a@example.com', 'password-a', {
      session: { oldToken: old, userAgent: null, onRotated: (t) => void (order.push(`rotate@${w.mailer.sent.length}`), (fresh = t)) },
    });
    expect(order).toEqual(['rotate@0']);
    expect(w.mailer.sent).toHaveLength(1);
    expect(await w.identity.userBySession(old)).toBeNull();
    expect((await w.identity.userBySession(fresh))?.id).toBe(g.id);
    const { user } = await verifiedEmailMember(w, 'm@example.com', 'password-m');
    const keep = await w.identity.createSession(user.id, null);
    expect(
      await code(w.identity.register(user, 'n@example.com', 'password-n', { session: { oldToken: keep, userAgent: null, onRotated: () => void order.push('bad') } })),
    ).toBe('already-has-password');
    expect(order).toEqual(['rotate@0']);
    expect((await w.identity.userBySession(keep))?.id).toBe(user.id);
  });

  it('[ID-04f] 兩個申請帶著同一個舊 session 同時進行：先完成的輪換成功，後到的回 unauthorized，不留下 session、連結或信件，唯一有效的連結是先到者的密碼', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    const shared = await w.identity.createSession(g.id, null);
    const got: string[] = [];
    const apply = (pw: string) => code(w.identity.register(g, 'victim@example.com', pw, { session: { oldToken: shared, userAgent: null, onRotated: (t) => void got.push(t) } }));
    const results = await Promise.all([apply('victim-password'), apply('attacker-password')]);
    expect(results.sort()).toEqual(['ok', 'unauthorized']);
    expect(got).toHaveLength(1);
    expect((await w.identity.userBySession(got[0]!))?.id).toBe(g.id);
    expect(await w.db.selectFrom('sessions').select('token_hash').where('user_id', '=', g.id).execute()).toEqual([{ token_hash: sha256(got[0]!) }]);
    expect(w.mailer.to('victim@example.com')).toHaveLength(1);
    const winner = results[0] === 'ok' ? 'victim-password' : 'attacker-password';
    const valid = await w.db.selectFrom('email_tokens').select('secret_hash').where('user_id', '=', g.id).where('used_at', 'is', null).execute();
    expect(valid).toEqual([{ secret_hash: await fakeHasher.hash(winner) }]);
  });

  it('[ID-07] 完成註冊驗證時在同一個交易內輪換 session；舊 session 已不在時回 unauthorized，沒有建立憑證，連結仍可使用', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    const s1 = await w.identity.createSession(g.id, null);
    await w.identity.register(g, 'a@example.com', 'password-a');
    const t = w.mailer.tokenFor('a@example.com');
    // 舊 session 已被撤銷（例如在另一個分頁登出）
    await w.identity.logout(s1);
    expect(await code(w.identity.verifyEmail(g.id, t, { oldToken: s1, userAgent: null }))).toBe('unauthorized');
    expect(await passwordCreds(w, g.id)).toEqual([]);
    expect((await userRow(w, g.id)).kind).toBe('guest');
    const s2 = await w.identity.createSession(g.id, null);
    const r = await w.identity.verifyEmail(g.id, t, { oldToken: s2, userAgent: null });
    expect(await w.identity.userBySession(s2)).toBeNull();
    expect((await w.identity.userBySession(r.sessionToken!))?.kind).toBe('member');
  });

  it('[ID-04b] 已有密碼憑證的會員以另一個 Email 申請：回 already-has-password，沒有寄信，仍只有原本的憑證', async () => {
    const w = await world();
    const { user, email } = await verifiedEmailMember(w, 'a@example.com', 'password-a');
    const sent = w.mailer.sent.length;
    expect(await code(w.identity.register(user, 'b@example.com', 'password-b'))).toBe('already-has-password');
    expect(w.mailer.sent).toHaveLength(sent);
    expect(w.mailer.to('b@example.com')).toEqual([]);
    expect((await passwordCreds(w, user.id)).map((c) => c.subject)).toEqual([email]);
    expect((await w.identity.me(user)).user.pendingEmail).toBeNull();
  });

  it('[ID-04b] 同一位訪客同時開啟兩個有效的註冊驗證連結：恰好一個成功，他只有一個密碼憑證', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    await w.identity.register(g, 'a@example.com', 'password-a');
    const tokenA = w.mailer.tokenFor('a@example.com');
    // 異常資料：直接寫入資料庫，讓 b@example.com 的註冊連結也還有效
    const tokenB = 'b'.repeat(43);
    await w.db
      .insertInto('email_tokens')
      .values({ token_hash: sha256(tokenB), user_id: g.id, purpose: 'register', subject: 'b@example.com', secret_hash: await fakeHasher.hash('password-b'), expires_at: w.clock.now() + 3600_000, used_at: null })
      .execute();
    const results = await Promise.allSettled([w.identity.verifyEmail(g.id, tokenA), w.identity.verifyEmail(g.id, tokenB)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((rejected.reason as IdentityError).code).toBe('already-has-password');
    expect(await passwordCreds(w, g.id)).toHaveLength(1);
    expect((await userRow(w, g.id)).kind).toBe('member');
  });

  it('[ID-04b] 以 b@example.com 申請在雜湊時，同一位使用者完成了先前 a@example.com 的驗證：申請回 already-has-password，沒有寄信給 b，申請中的 Email 是空的', async () => {
    const w = await world();
    const p = pausableHashHasher();
    const slow = new Identity(w.db, w.clock, p.hasher, w.mailer, 'http://localhost:5173');
    const g = await w.identity.createGuest();
    await w.identity.register(g, 'a@example.com', 'password-a');
    const ta = w.mailer.tokenFor('a@example.com');
    p.state.slow = true;
    const pending = code(slow.register(g, 'b@example.com', 'password-b'));
    await p.entered;
    await w.identity.verifyEmail(g.id, ta);
    p.release();
    expect(await pending).toBe('already-has-password');
    expect(w.mailer.to('b@example.com')).toEqual([]);
    const me = (await w.identity.me(await userRow(w, g.id))).user;
    expect(me).toMatchObject({ credentials: ['password'], emailVerified: true, pendingEmail: null });
    expect(await code(w.identity.resendVerification(g.id))).toBe('nothing-to-verify');
  });

  it('並發的申請與重寄只留下一個有效的註冊連結：寄出的連結中恰好一個能完成註冊', async () => {
    const w = await world();
    const validTokens = (userId: string) =>
      w.db.selectFrom('email_tokens').select('subject').where('user_id', '=', userId).where('purpose', '=', 'register').where('used_at', 'is', null).where('expires_at', '>=', w.clock.now()).execute();
    const completions = async (userId: string, emails: string[]) => {
      let ok = 0;
      for (const e of emails) for (const m of w.mailer.to(e)) if ((await code(w.identity.verifyEmail(userId, m.text.match(/token=([^\s]+)/)![1]!))) === 'ok') ok++;
      return ok;
    };
    // 兩個申請同時送出
    const g = await w.identity.createGuest();
    await Promise.all([w.identity.register(g, 'a@example.com', 'password-a'), w.identity.register(g, 'b@example.com', 'password-b')]);
    expect(w.mailer.sent).toHaveLength(2);
    expect(await validTokens(g.id)).toHaveLength(1);
    expect(await completions(g.id, ['a@example.com', 'b@example.com'])).toBe(1);
    expect(await passwordCreds(w, g.id)).toHaveLength(1);
    // 申請與重寄同時送出
    const h = await w.identity.createGuest();
    await w.identity.register(h, 'c@example.com', 'password-c');
    await Promise.all([w.identity.register(h, 'd@example.com', 'password-d'), w.identity.resendVerification(h.id)]);
    expect(await validTokens(h.id)).toHaveLength(1);
    expect(await completions(h.id, ['c@example.com', 'd@example.com'])).toBe(1);
    expect(await passwordCreds(w, h.id)).toHaveLength(1);
  });

  it('[ID-04c] 申請已驗證的 Email 回 credential-taken，不寄信，原持有人的憑證不變', async () => {
    const w = await world();
    const { user: owner } = await verifiedEmailMember(w, 'v@example.com', 'password-a');
    const before = await passwordCreds(w, owner.id);
    const sent = w.mailer.sent.length;
    const g = await w.identity.createGuest();
    expect(await code(w.identity.register(g, 'v@example.com', 'password-b'))).toBe('credential-taken');
    expect(w.mailer.sent).toHaveLength(sent);
    expect(await passwordCreds(w, owner.id)).toEqual(before);
    expect((await w.identity.login('v@example.com', 'password-a')).id).toBe(owner.id);
  });

  it('[ID-05] 已有戰績與積分的訪客綁定 Google 或完成 Email 註冊驗證後成為會員，user id、戰績與積分不變', async () => {
    const w = await world();
    const [a, b] = await usersWithLadder(w, 2);
    await settleNow(w, makeReport({ matchId: 'm1', users: [a!, b!], ranked: true }));
    await settleNow(w, makeReport({ matchId: 'm2', users: [b!, a!] }));
    const records = async (id: string) =>
      JSON.stringify([
        await w.db.selectFrom('ratings').selectAll().where('user_id', '=', id).orderBy('ladder_id').execute(),
        await w.db.selectFrom('report_seats').selectAll().where('user_id', '=', id).orderBy('match_id').execute(),
      ]);
    const beforeA = await records(a!);
    const beforeB = await records(b!);
    expect(beforeA).toContain('m1');
    expect((await w.db.selectFrom('ratings').select('user_id').where('user_id', '=', a!).execute()).length).toBeGreaterThan(0);
    // 甲綁定 Google
    await w.identity.oauthComplete(await userRow(w, a!), 'google', 'g-a', null, 'bind');
    expect((await userRow(w, a!)).kind).toBe('member');
    expect(await records(a!)).toBe(beforeA);
    // 乙完成 Email 註冊驗證：申請時仍是訪客，完成後才是會員
    await w.identity.register(await userRow(w, b!), 'b@example.com', 'password-b');
    expect((await userRow(w, b!)).kind).toBe('guest');
    await w.identity.verifyEmail(b!, w.mailer.tokenFor('b@example.com'));
    expect(await userRow(w, b!)).toMatchObject({ id: b, kind: 'member' });
    expect(await records(b!)).toBe(beforeB);
  });

  it('唯一約束錯誤依約束名稱轉換：SQLite 看訊息中的欄位，Postgres 看 constraint 欄位，其他錯誤不轉換', async () => {
    const w = await world();
    const u = await w.identity.createGuest();
    const v = await w.identity.createGuest();
    const insert = (id: string, userId: string, subject: string) =>
      w.db.insertInto('credentials').values({ id, user_id: userId, type: 'password', subject, secret_hash: null, verified_at: null, created_at: 1 }).execute();
    await insert('c1', u.id, 'a@example.com');
    const caught = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);
    expect(credentialConflict(await caught(insert('c2', u.id, 'b@example.com')))).toBe('already-has-password');
    expect(credentialConflict(await caught(insert('c3', v.id, 'a@example.com')))).toBe('credential-taken');
    expect(credentialConflict({ code: '23505', constraint: 'credentials_user_password' })).toBe('already-has-password');
    expect(credentialConflict({ code: '23505', constraint: 'credentials_type_subject' })).toBe('credential-taken');
    expect(credentialConflict({ code: '23505', constraint: 'other_unique' })).toBeNull();
    expect(credentialConflict(new Error('boom'))).toBeNull();
  });

  it('[ID-04g] 重設連結 15 分鐘到期、只能用一次：到期或第二次使用都回 bad-token，密碼不變', async () => {
    const w = await world();
    const { user: g } = await verifiedEmailMember(w, 'b@example.com', 'password-1');
    await w.identity.requestReset('b@example.com');
    const t1 = w.mailer.lastToken();
    await w.clock.advance(15 * 60_000 + 1);
    expect(await code(w.identity.resetPassword(t1, 'password-2'))).toBe('bad-token');
    expect((await w.identity.login('b@example.com', 'password-1')).id).toBe(g.id);
    expect(await code(w.identity.login('b@example.com', 'password-2'))).toBe('bad-credentials');
    await w.identity.requestReset('b@example.com');
    const t2 = w.mailer.lastToken();
    await w.identity.resetPassword(t2, 'password-2');
    expect(await code(w.identity.resetPassword(t2, 'password-3'))).toBe('bad-token');
    expect((await w.identity.login('b@example.com', 'password-2')).id).toBe(g.id);
    expect(await code(w.identity.login('b@example.com', 'password-3'))).toBe('bad-credentials');
    // 不存在的帳號也回應成功，不寄信
    const before = w.mailer.sent.length;
    await w.identity.requestReset('ghost@example.com');
    expect(w.mailer.sent.length).toBe(before);
  });

  it('OAuth：已存在就登入該使用者；綁定別人的憑證被拒絕，不自動合併（P-ID-03、P-ID-06）', async () => {
    const w = await world();
    const a = await w.identity.createGuest();
    const bound = await w.identity.oauthComplete(a, 'discord', 'd-1', 'Ann', 'login');
    expect(bound.id).toBe(a.id);
    expect(bound.kind).toBe('member');
    const b = await w.identity.createGuest();
    expect((await w.identity.oauthComplete(b, 'discord', 'd-1', null, 'login')).id).toBe(a.id);
    expect(await code(w.identity.oauthComplete(b, 'discord', 'd-1', null, 'bind'))).toBe('credential-taken');
  });

  it('[ID-07a] 登出其他裝置：目前的 session 仍有效，同一位使用者的其他 session 失效，別人的不受影響', async () => {
    const w = await world();
    const { user } = await verifiedEmailMember(w, 'dev@example.com', 'password-1');
    const { user: other } = await verifiedEmailMember(w, 'other@example.com', 'password-1');
    const keep = await w.identity.createSession(user.id, null);
    const b = await w.identity.createSession(user.id, null);
    const c = await w.identity.createSession(user.id, null);
    const bystander = await w.identity.createSession(other.id, null);
    expect(await w.identity.logoutOthers(user.id, keep)).toBe(2);
    expect((await w.identity.userBySession(keep))?.id).toBe(user.id);
    expect(await w.identity.userBySession(b)).toBeNull();
    expect(await w.identity.userBySession(c)).toBeNull();
    expect((await w.identity.userBySession(bystander))?.id).toBe(other.id);
  });

  it('liveSessionHashes 只回傳存在且未到期的 session 雜湊（定期檢查用，design Decision 7）', async () => {
    const w = await world();
    const guest = await w.identity.createGuest();
    const live = await w.identity.createSession(guest.id, null);
    const expired = await w.identity.createSession(guest.id, null);
    const gone = await w.identity.createSession(guest.id, null);
    await w.db.updateTable('sessions').set({ expires_at: w.clock.now() - 1 }).where('token_hash', '=', sha256(expired)).execute();
    await w.identity.logout(gone);
    const hashes = [live, expired, gone, 'never-existed'].map(sha256);
    expect(await w.identity.liveSessionHashes([...hashes, sha256(live)])).toEqual(new Set([sha256(live)]));
    expect(await w.identity.liveSessionHashes([])).toEqual(new Set());
  });

  it('[ID-03a] OAuth 只以穩定 id 辨識：訪客第一次綁定升級為會員並採用合法的顯示名稱，之後以同一個 id 登入回到同一位使用者', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    const bound = await w.identity.oauthComplete(g, 'google', 'g-1', '小明', 'login');
    expect(bound).toMatchObject({ id: g.id, kind: 'member', display_name: '小明' });
    const creds = await w.db.selectFrom('credentials').selectAll().where('user_id', '=', g.id).execute();
    expect(creds).toHaveLength(1);
    expect(creds[0]).toMatchObject({ type: 'google', subject: 'g-1', secret_hash: null });
    // 之後換了顯示名稱也以穩定 id 辨識
    const again = await w.identity.oauthComplete(await w.identity.createGuest(), 'google', 'g-1', '換了名字', 'login');
    expect(again).toMatchObject({ id: g.id, display_name: '小明' });
    // 顯示名稱不是合法暱稱時不採用，維持原本的訪客暱稱
    const g2 = await w.identity.createGuest();
    const bad = await w.identity.oauthComplete(g2, 'google', 'g-2', 'Admin', 'login');
    expect(bad).toMatchObject({ id: g2.id, kind: 'member', display_name: g2.display_name });
  });

  it('[ID-04a] 積分局資格只給有 OAuth 憑證或已驗證 Email 的會員：升級前留下的未驗證 Email 沒有資格，驗證後才有', async () => {
    const w = await world();
    const legacy = await legacyUnverifiedMember(w, 'legacy@example.com');
    expect(await w.identity.isVerifiedMember(legacy.id)).toBe(false);
    await w.identity.resendVerification(legacy.id);
    await w.identity.verifyEmail(legacy.id, w.mailer.tokenFor('legacy@example.com'));
    expect(await w.identity.isVerifiedMember(legacy.id)).toBe(true);
    // OAuth 憑證與已驗證 Email 都有資格；訪客沒有
    const oauth = await member(w, '小明');
    expect(await w.identity.isVerifiedMember(oauth.id)).toBe(true);
    const { user } = await verifiedEmailMember(w, 'ok@example.com', 'password-1');
    expect(await w.identity.isVerifiedMember(user.id)).toBe(true);
    expect(await w.identity.isVerifiedMember((await w.identity.createGuest()).id)).toBe(false);
  });

  it('[ID-04i] 重設密碼成功後該使用者所有的 session 失效，別人的不受影響', async () => {
    const w = await world();
    const { user, email } = await verifiedEmailMember(w, 'reset@example.com', 'password-1');
    const { user: other } = await verifiedEmailMember(w, 'other@example.com', 'password-1');
    const s1 = await w.identity.createSession(user.id, 'browser-1');
    const s2 = await w.identity.createSession(user.id, 'browser-2');
    const bystander = await w.identity.createSession(other.id, null);
    await w.identity.requestReset(email);
    await w.identity.resetPassword(w.mailer.tokenFor(email), 'password-2');
    expect(await w.identity.userBySession(s1)).toBeNull();
    expect(await w.identity.userBySession(s2)).toBeNull();
    expect((await w.identity.userBySession(bystander))?.id).toBe(other.id);
  });

  it('[ID-04n] 資料庫不保存密碼原文：申請註冊後與完成驗證後，所有資料表都找不到', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    const password = 'correct horse battery';
    await w.identity.register(g, 'a@example.com', password);
    const afterRegister = await dumpDatabase(w);
    expect(afterRegister).toContain('a@example.com'); // 確認 dump 真的涵蓋申請資料
    expect(afterRegister).not.toContain(password);
    await w.identity.verifyEmail(g.id, w.mailer.tokenFor('a@example.com'));
    const afterVerify = await dumpDatabase(w);
    expect(afterVerify).toContain('a@example.com');
    expect(afterVerify).not.toContain(password);
    // 重設密碼時也不留原文
    await w.identity.requestReset('a@example.com');
    await w.identity.resetPassword(w.mailer.tokenFor('a@example.com'), 'another secret phrase');
    expect(await dumpDatabase(w)).not.toContain('another secret phrase');
  });

  it('[ID-06] 憑證屬於他人時拒絕綁定，不自動合併：兩個帳號的使用者與憑證都不變', async () => {
    const w = await world();
    const owner = await w.identity.createGuest();
    await w.identity.oauthComplete(owner, 'google', 'g-1', '甲', 'login');
    const { user: bob } = await verifiedEmailMember(w, 'bob@example.com', 'password-1');
    const snapshot = async () => JSON.stringify([await w.db.selectFrom('users').selectAll().orderBy('id').execute(), await w.db.selectFrom('credentials').selectAll().orderBy('id').execute()]);
    const before = await snapshot();
    expect(await code(w.identity.oauthComplete(bob, 'google', 'g-1', '乙', 'bind'))).toBe('credential-taken');
    expect(await snapshot()).toBe(before);
    const owned = await w.db.selectFrom('credentials').select('user_id').where('type', '=', 'google').where('subject', '=', 'g-1').executeTakeFirstOrThrow();
    expect(owned.user_id).toBe(owner.id);
  });

  it('[ID-06a] 一個帳號可以綁多種憑證：Email 與 Google 都登入回到同一位使用者', async () => {
    const w = await world();
    const { user, email, password } = await verifiedEmailMember(w, 'multi@example.com', 'password-1');
    await w.identity.oauthComplete(user, 'google', 'g-9', null, 'bind');
    await w.identity.oauthComplete(user, 'discord', 'd-9', null, 'bind');
    const types = (await w.db.selectFrom('credentials').select('type').where('user_id', '=', user.id).execute()).map((c) => c.type).sort();
    expect(types).toEqual(['discord', 'google', 'password']);
    expect((await w.identity.login(email, password)).id).toBe(user.id);
    expect((await w.identity.oauthComplete(await w.identity.createGuest(), 'google', 'g-9', null, 'login')).id).toBe(user.id);
    expect((await w.identity.oauthComplete(await w.identity.createGuest(), 'discord', 'd-9', null, 'login')).id).toBe(user.id);
  });

  it('[ID-09a] 連續登入失敗的延遲逐步增加，成功登入後重置，久未失敗也重置', async () => {
    const w = await world();
    const t = new LoginThrottle(w.clock);
    const key = '1.2.3.4|a@example.com';
    expect(t.delayMs(key)).toBe(0);
    t.fail(key);
    const afterOne = t.delayMs(key);
    t.fail(key);
    t.fail(key);
    const afterThree = t.delayMs(key);
    expect(afterThree).toBeGreaterThan(afterOne);
    // 不同 Email 或位址分開計算
    expect(t.delayMs('1.2.3.4|b@example.com')).toBe(0);
    t.ok(key);
    expect(t.delayMs(key)).toBe(0);
    t.fail(key);
    t.fail(key);
    t.fail(key);
    await w.clock.advance(16 * 60_000);
    expect(t.delayMs(key)).toBe(0);
  });

  it('[ID-10] 沒有寄信設定時停用 Email 註冊、重寄驗證信與重設密碼，訪客與 OAuth 照常可用', async () => {
    const w = await world();
    const noMail = new Identity(w.db, w.clock, fakeHasher, null, 'http://localhost:5173');
    expect(noMail.emailEnabled).toBe(false);
    const g = await noMail.createGuest();
    expect(g.kind).toBe('guest');
    expect(await code(noMail.register(g, 'a@example.com', 'password-1'))).toBe('email-disabled');
    expect(await code(noMail.requestReset('a@example.com'))).toBe('email-disabled');
    const legacy = await legacyUnverifiedMember(w, 'legacy@example.com');
    expect(await code(noMail.resendVerification(legacy.id))).toBe('email-disabled');
    expect(await w.db.selectFrom('email_tokens').selectAll().execute()).toEqual([]);
    expect(await w.db.selectFrom('credentials').select('id').where('user_id', '=', g.id).execute()).toEqual([]);
    expect((await noMail.oauthComplete(g, 'google', 'g-1', '小明', 'login')).kind).toBe('member');
  });
});

/** 可暫停 hash 的 hasher：`slow` 為 true 時，hash 進入時通知 `entered`，等 `release()` 之後才回傳（製造「申請已通過交易外的檢查、還在雜湊」的時序） */
function pausableHashHasher() {
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const enteredP = new Promise<void>((r) => (entered = r));
  const state = { slow: false };
  const hasher = {
    hash: async (p: string) => {
      if (state.slow) {
        entered();
        await gate;
      }
      return fakeHasher.hash(p);
    },
    verify: fakeHasher.verify,
  };
  return { hasher, state, entered: enteredP, release: () => release() };
}

/** 可暫停的 hasher：verify 進入時通知 `entered`，等 `release()` 之後才回傳結果（用來製造「比對已通過、session 尚未發出」的時序） */
function pausableHasher() {
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const enteredP = new Promise<void>((r) => (entered = r));
  const hasher = {
    hash: fakeHasher.hash,
    verify: async (h: string, p: string) => {
      const ok = await fakeHasher.verify(h, p);
      entered();
      await gate;
      return ok;
    },
  };
  return { hasher, entered: enteredP, release: () => release() };
}

describe('完成註冊驗證時取代他人未驗證的同 Email 憑證（ID-04c～04e，harden-login B4）', () => {
  /** 乙申請 `email` 並在自己的瀏覽器開啟連結；回傳 verifyEmail 的結果 */
  async function completeAs(w: World, email: string, password = 'password-b') {
    const b = await w.identity.createGuest();
    await w.identity.register(b, email, password);
    const t = w.mailer.tokenFor(email);
    return { b, result: await w.identity.verifyEmail(b.id, t) };
  }
  const sessionsOf = async (w: World, userId: string) => (await w.db.selectFrom('sessions').select('token_hash').where('user_id', '=', userId).execute()).length;

  it('[ID-04c][ID-06] 乙完成 v@example.com 的註冊驗證：乙擁有已驗證的憑證，甲不再有這個憑證，也無法再以它登入；甲的其他資料不併入乙', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'v@example.com');
    const { b, result } = await completeAs(w, 'v@example.com');
    expect(result).toMatchObject({ userId: b.id, purpose: 'register', email: 'v@example.com', replacedUserId: a.id });
    const owned = await w.db.selectFrom('credentials').selectAll().where('type', '=', 'password').where('subject', '=', 'v@example.com').execute();
    expect(owned).toHaveLength(1);
    expect(owned[0]).toMatchObject({ user_id: b.id });
    expect(owned[0]!.verified_at).not.toBeNull();
    expect(await passwordCreds(w, a.id)).toEqual([]);
    expect(await code(w.identity.login('v@example.com', 'legacy-pass'))).toBe('bad-credentials');
    expect((await w.identity.login('v@example.com', 'password-b')).id).toBe(b.id);
    // 不自動合併：兩位使用者仍是不同的帳號
    expect((await userRow(w, a.id)).id).not.toBe(b.id);
    expect(await w.db.selectFrom('credentials').select('user_id').where('user_id', '=', b.id).execute()).toHaveLength(1);
  });

  it('[ID-04c] 驗證完成之前：乙已申請但還沒開啟連結，甲仍可用自己的密碼登入，憑證不變', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'v@example.com');
    const before = await passwordCreds(w, a.id);
    const b = await w.identity.createGuest();
    await w.identity.register(b, 'v@example.com', 'password-b');
    expect((await w.identity.login('v@example.com', 'legacy-pass')).id).toBe(a.id);
    expect(await passwordCreds(w, a.id)).toEqual(before);
    expect(await w.db.selectFrom('credentials').select('id').where('user_id', '=', b.id).execute()).toEqual([]);
  });

  it('[ID-04c] 這個 Email 在申請後才變成已驗證：完成時回 credential-taken 且連結已消耗，再開一次回 bad-token，甲的憑證不變', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'v@example.com');
    const b = await w.identity.createGuest();
    await w.identity.register(b, 'v@example.com', 'password-b');
    const tb = w.mailer.tokenFor('v@example.com');
    // 甲自己完成升級前留下的驗證
    await w.identity.resendVerification(a.id);
    const ta = w.mailer.tokenFor('v@example.com');
    expect(ta).not.toBe(tb);
    await w.identity.verifyEmail(a.id, ta);
    const before = await passwordCreds(w, a.id);
    expect(before[0]!.verified_at).not.toBeNull();
    expect(await code(w.identity.verifyEmail(b.id, tb))).toBe('credential-taken');
    expect(await code(w.identity.verifyEmail(b.id, tb))).toBe('bad-token');
    expect(await passwordCreds(w, a.id)).toEqual(before);
    expect((await userRow(w, b.id)).kind).toBe('guest');
  });

  it('[ID-04c] 兩位使用者都申請了 v@example.com，乙先完成：甲之後開啟自己的連結回 credential-taken 且連結已消耗，再開一次回 bad-token；甲的申請中 Email 是空的、重寄回 nothing-to-verify', async () => {
    const w = await world();
    const a = await w.identity.createGuest();
    await w.identity.register(a, 'v@example.com', 'password-a');
    const ta = w.mailer.tokenFor('v@example.com');
    await completeAs(w, 'v@example.com');
    expect((await w.identity.me(await userRow(w, a.id))).user.pendingEmail).toBeNull();
    expect(await code(w.identity.resendVerification(a.id))).toBe('nothing-to-verify');
    expect(await code(w.identity.verifyEmail(a.id, ta))).toBe('credential-taken');
    expect(await code(w.identity.verifyEmail(a.id, ta))).toBe('bad-token');
    expect(await passwordCreds(w, a.id)).toEqual([]);
    expect((await userRow(w, a.id)).kind).toBe('guest');
  });

  it('[ID-04c] 申請 v@example.com 在雜湊時，另一位使用者完成了 v@example.com 的驗證：申請回 credential-taken，沒有寄出驗證信，申請中的 Email 是空的', async () => {
    const w = await world();
    const p = pausableHashHasher();
    const slow = new Identity(w.db, w.clock, p.hasher, w.mailer, 'http://localhost:5173');
    const a = await w.identity.createGuest();
    p.state.slow = true;
    const pending = code(slow.register(a, 'v@example.com', 'password-a'));
    await p.entered;
    await completeAs(w, 'v@example.com');
    const mailsBefore = w.mailer.to('v@example.com').length;
    p.release();
    expect(await pending).toBe('credential-taken');
    expect(w.mailer.to('v@example.com')).toHaveLength(mailsBefore);
    expect((await w.identity.me(await userRow(w, a.id))).user.pendingEmail).toBeNull();
  });

  it('[ID-04c] 原持有人進行中的舊密碼登入（比對已通過、session 尚未發出）在取代完成後回 bad-credentials，沒有留下 session', async () => {
    // 對照組：沒有取代時，同樣暫停的登入會成功並發出 session
    {
      const w = await world();
      const a = await legacyUnverifiedMember(w, 'v@example.com');
      const p = pausableHasher();
      const slow = new Identity(w.db, w.clock, p.hasher, w.mailer, 'http://localhost:5173');
      const pending = slow.loginWithSession('v@example.com', 'legacy-pass', null, null);
      await p.entered;
      p.release();
      expect((await pending).user.id).toBe(a.id);
      expect(await sessionsOf(w, a.id)).toBe(1);
    }
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'v@example.com');
    const p = pausableHasher();
    const slow = new Identity(w.db, w.clock, p.hasher, w.mailer, 'http://localhost:5173');
    const pending = code(slow.loginWithSession('v@example.com', 'legacy-pass', null, null));
    await p.entered;
    await completeAs(w, 'v@example.com');
    p.release();
    expect(await pending).toBe('bad-credentials');
    expect(await sessionsOf(w, a.id)).toBe(0);
  });

  it('[ID-04d] 舊的驗證連結：甲在原本的瀏覽器（session 仍有效）開啟取代前收到的驗證連結，回傳連結無效，Email 仍屬於乙', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'v@example.com');
    const sid = await w.identity.createSession(a.id, null);
    await w.identity.resendVerification(a.id);
    const ta = w.mailer.tokenFor('v@example.com');
    await w.clock.advance(61_000);
    const { b } = await completeAs(w, 'v@example.com');
    // 連結還沒過期，失效是因為被取代
    expect((await w.db.selectFrom('email_tokens').select('expires_at').where('token_hash', '=', sha256(ta)).executeTakeFirstOrThrow()).expires_at).toBeGreaterThan(w.clock.now());
    expect((await w.identity.userBySession(sid))?.id).toBe(a.id);
    expect(await code(w.identity.verifyEmail(a.id, ta))).toBe('bad-token');
    const owned = await w.db.selectFrom('credentials').selectAll().where('type', '=', 'password').where('subject', '=', 'v@example.com').executeTakeFirstOrThrow();
    expect(owned.user_id).toBe(b.id);
    expect(owned.verified_at).not.toBeNull();
    expect(await passwordCreds(w, a.id)).toEqual([]);
  });

  it('[ID-04d] 舊的重設連結：甲在取代之前申請的重設連結，取代後使用回傳連結無效，乙的密碼不變', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'v@example.com');
    await w.identity.requestReset('v@example.com');
    const tr = w.mailer.tokenFor('v@example.com');
    const { b } = await completeAs(w, 'v@example.com', 'password-b');
    const hashBefore = (await passwordCreds(w, b.id))[0]!.secret_hash;
    expect((await w.db.selectFrom('email_tokens').select(['expires_at', 'user_id']).where('token_hash', '=', sha256(tr)).executeTakeFirstOrThrow())).toMatchObject({ user_id: a.id });
    const bSession = await w.identity.createSession(b.id, null);
    expect(await code(w.identity.resetPassword(tr, 'hijacked-password'))).toBe('bad-token');
    expect((await passwordCreds(w, b.id))[0]!.secret_hash).toBe(hashBefore);
    expect((await w.identity.login('v@example.com', 'password-b')).id).toBe(b.id);
    expect(await code(w.identity.login('v@example.com', 'hijacked-password'))).toBe('bad-credentials');
    expect((await w.identity.userBySession(bSession))?.id).toBe(b.id);
  });

  it('[ID-04e] 只有一個憑證：甲被取代後降回訪客，user id、暱稱、戰績與 session 都不變', async () => {
    const w = await world();
    const [aId, other] = await usersWithLadder(w, 2);
    await settleNow(w, makeReport({ matchId: 'm1', users: [aId!, other!], ranked: true }));
    await w.identity.rename(aId!, '小甲');
    await legacyUnverifiedMember(w, 'v@example.com', aId);
    const records = async () =>
      JSON.stringify([
        await w.db.selectFrom('ratings').selectAll().where('user_id', '=', aId!).orderBy('ladder_id').execute(),
        await w.db.selectFrom('report_seats').selectAll().where('user_id', '=', aId!).orderBy('match_id').execute(),
      ]);
    const beforeRecords = await records();
    expect(beforeRecords).toContain('m1');
    const sid = await w.identity.createSession(aId!, null);
    expect((await userRow(w, aId!)).kind).toBe('member');
    await completeAs(w, 'v@example.com');
    expect(await userRow(w, aId!)).toMatchObject({ id: aId, kind: 'guest', display_name: '小甲' });
    expect(await records()).toBe(beforeRecords);
    expect((await w.identity.userBySession(sid))?.id).toBe(aId);
    expect(await w.db.selectFrom('credentials').select('id').where('user_id', '=', aId!).execute()).toEqual([]);
  });

  it('[ID-04e] 還有其他憑證：甲有未驗證的 v@example.com 與 Google，被取代後仍是會員，仍可用 Google 登入', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'v@example.com');
    await w.identity.oauthComplete(await userRow(w, a.id) as UserRow, 'google', 'g-a', null, 'bind');
    await completeAs(w, 'v@example.com');
    expect((await userRow(w, a.id)).kind).toBe('member');
    expect(await passwordCreds(w, a.id)).toEqual([]);
    expect((await w.identity.oauthComplete(await w.identity.createGuest(), 'google', 'g-a', null, 'login')).id).toBe(a.id);
  });
});

describe('驗證連結只對所屬的使用者生效（ID-04f，harden-login B5）', () => {
  const tokenRow = (w: World, t: string) => w.db.selectFrom('email_tokens').selectAll().where('token_hash', '=', sha256(t)).executeTakeFirstOrThrow();

  it('[ID-04f] 註冊連結由其他訪客或使用者乙開啟：回 verify-wrong-user，甲仍沒有密碼憑證、連結未消耗；甲本人開啟才註冊成功', async () => {
    const w = await world();
    const a = await w.identity.createGuest();
    await w.identity.register(a, 'a@example.com', 'correct horse');
    const t = w.mailer.tokenFor('a@example.com');
    const stranger = await w.identity.createGuest();
    const { user: b } = await verifiedEmailMember(w, 'b@example.com');
    for (const opener of [stranger.id, b.id]) {
      expect(await code(w.identity.verifyEmail(opener, t))).toBe('verify-wrong-user');
      expect((await tokenRow(w, t)).used_at).toBeNull();
      expect(await passwordCreds(w, a.id)).toEqual([]);
      expect((await userRow(w, a.id)).kind).toBe('guest');
    }
    // 開啟者沒有因此取得任何東西
    expect(await passwordCreds(w, stranger.id)).toEqual([]);
    expect((await userRow(w, stranger.id)).kind).toBe('guest');
    expect((await passwordCreds(w, b.id)).map((c) => c.subject)).toEqual(['b@example.com']);
    await w.identity.verifyEmail(a.id, t);
    expect((await passwordCreds(w, a.id)).map((c) => [c.subject, c.verified_at !== null])).toEqual([['a@example.com', true]]);
    expect((await userRow(w, a.id)).kind).toBe('member');
  });

  it('無效的連結仍回 bad-token（先檢查連結本身，再比對身分）', async () => {
    const w = await world();
    const a = await w.identity.createGuest();
    await w.identity.register(a, 'a@example.com', 'correct horse');
    const t = w.mailer.tokenFor('a@example.com');
    const other = await w.identity.createGuest();
    expect(await code(w.identity.verifyEmail(other.id, 'not-a-real-token-xyz'))).toBe('bad-token');
    await w.clock.advance(24 * 3600_000 + 1);
    expect(await code(w.identity.verifyEmail(other.id, t))).toBe('bad-token');
  });

  it('[ID-04f] 升級前留下的驗證連結由使用者乙開啟：回 verify-wrong-user，Email 仍未驗證、連結未消耗；甲開啟同一個連結就驗證成功', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'a@example.com');
    await w.identity.resendVerification(a.id);
    const t = w.mailer.tokenFor('a@example.com');
    expect((await tokenRow(w, t)).purpose).toBe('verify');
    const { user: b } = await verifiedEmailMember(w, 'b@example.com');
    expect(await code(w.identity.verifyEmail(b.id, t))).toBe('verify-wrong-user');
    expect((await tokenRow(w, t)).used_at).toBeNull();
    expect((await passwordCreds(w, a.id))[0]!.verified_at).toBeNull();
    expect(await w.identity.isVerifiedMember(a.id)).toBe(false);
    await w.identity.verifyEmail(a.id, t);
    expect(await w.identity.isVerifiedMember(a.id)).toBe(true);
  });
});

describe('重設密碼（ID-04g～04j、ID-04o、ID-04t，harden-login B3）', () => {
  const tokenRow = (w: World, t: string) => w.db.selectFrom('email_tokens').selectAll().where('token_hash', '=', sha256(t)).executeTakeFirstOrThrow();
  const sessionsOf = async (w: World, userId: string) => (await w.db.selectFrom('sessions').select('token_hash').where('user_id', '=', userId).execute()).length;

  it('[ID-04g] 同時使用：兩個請求以同一個有效連結設定不同的密碼，只有一個成功，另一個回 bad-token', async () => {
    const w = await world();
    const { user, email } = await verifiedEmailMember(w, 'race@example.com', 'password-1');
    await w.identity.requestReset(email);
    const t = w.mailer.tokenFor(email);
    const results = await Promise.all([code(w.identity.resetPassword(t, 'password-A')), code(w.identity.resetPassword(t, 'password-B'))]);
    expect([...results].sort()).toEqual(['bad-token', 'ok']);
    const winner = results[0] === 'ok' ? 'password-A' : 'password-B';
    const loser = results[0] === 'ok' ? 'password-B' : 'password-A';
    expect((await w.identity.login(email, winner)).id).toBe(user.id);
    expect(await code(w.identity.login(email, loser))).toBe('bad-credentials');
  });

  it('[ID-04h] 連結的 Email 已不在帳號上：回 bad-token，a@example.com 的密碼與驗證狀態、甲的 session、連結與 auth_epoch 都不變', async () => {
    const w = await world();
    const { user: a, email, password } = await verifiedEmailMember(w, 'a@example.com', 'password-1');
    const sid = await w.identity.createSession(a.id, null);
    // 屬於甲、但對應 b@example.com 的重設連結（直接寫資料庫：正常流程只會在 Email 被取代後留下這種連結）
    const t = 'reset-token-for-b-xyz';
    await w.db
      .insertInto('email_tokens')
      .values({ token_hash: sha256(t), user_id: a.id, purpose: 'reset', subject: 'b@example.com', secret_hash: null, expires_at: w.clock.now() + 15 * 60_000, used_at: null })
      .execute();
    const before = await passwordCreds(w, a.id);
    const epochBefore = (await userRow(w, a.id)).auth_epoch;
    expect(await code(w.identity.resetPassword(t, 'hijacked-password'))).toBe('bad-token');
    expect(await passwordCreds(w, a.id)).toEqual(before);
    expect((await w.identity.userBySession(sid))?.id).toBe(a.id);
    expect((await tokenRow(w, t)).used_at).toBeNull();
    expect((await userRow(w, a.id)).auth_epoch).toBe(epochBefore);
    expect((await w.identity.login(email, password)).id).toBe(a.id);
  });

  it('[ID-04j] 舊密碼登入的比對已通過、session 尚未發出時完成重設：那個登入回 bad-credentials，該使用者沒有任何有效 session', async () => {
    // 對照組：沒有重設時，同樣暫停的登入會成功並發出 session
    {
      const w = await world();
      const { user, email, password } = await verifiedEmailMember(w, 'j@example.com', 'password-1');
      const p = pausableHasher();
      const slow = new Identity(w.db, w.clock, p.hasher, w.mailer, 'http://localhost:5173');
      const pending = slow.loginWithSession(email, password, null, null);
      await p.entered;
      p.release();
      expect((await pending).user.id).toBe(user.id);
      expect(await sessionsOf(w, user.id)).toBe(1);
    }
    const w = await world();
    const { user, email, password } = await verifiedEmailMember(w, 'j@example.com', 'password-1');
    await w.identity.requestReset(email);
    const t = w.mailer.tokenFor(email);
    const p = pausableHasher();
    const slow = new Identity(w.db, w.clock, p.hasher, w.mailer, 'http://localhost:5173');
    const pending = code(slow.loginWithSession(email, password, null, null));
    await p.entered;
    await w.identity.resetPassword(t, 'password-2');
    p.release();
    expect(await pending).toBe('bad-credentials');
    expect(await sessionsOf(w, user.id)).toBe(0);
  });

  it('[ID-04o] 先有 Google 再綁的 Email：對未驗證的 typo@example.com 送出重設請求，回應相同但沒有寄出重設信', async () => {
    const w = await world();
    const a = await w.identity.createGuest();
    await w.identity.oauthComplete(a, 'google', 'g-a', null, 'login');
    await legacyUnverifiedMember(w, 'typo@example.com', a.id);
    expect(await code(w.identity.requestReset('typo@example.com'))).toBe('ok');
    expect(w.mailer.to('typo@example.com')).toEqual([]);
    expect(await w.db.selectFrom('email_tokens').selectAll().where('purpose', '=', 'reset').execute()).toEqual([]);
  });

  it('[ID-04o] 先註冊 Email 再綁 Google：對未驗證的 v@example.com 送出重設請求，沒有寄出重設信，甲的 Google 憑證不變', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'v@example.com');
    await w.identity.oauthComplete((await userRow(w, a.id)) as UserRow, 'google', 'g-a', null, 'bind');
    const google = await w.db.selectFrom('credentials').selectAll().where('type', '=', 'google').execute();
    expect(await code(w.identity.requestReset('v@example.com'))).toBe('ok');
    expect(w.mailer.to('v@example.com')).toEqual([]);
    expect(await w.db.selectFrom('credentials').selectAll().where('type', '=', 'google').execute()).toEqual(google);
    expect(google).toHaveLength(1);
    expect(google[0]!.user_id).toBe(a.id);
  });

  it('[ID-04o] 只有這個未驗證的 Email：a@example.com 收到重設信，使用後密碼更新且變成已驗證', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'a@example.com');
    await w.identity.requestReset('a@example.com');
    expect(w.mailer.to('a@example.com')).toHaveLength(1);
    await w.identity.resetPassword(w.mailer.tokenFor('a@example.com'), 'password-2');
    expect((await w.identity.login('a@example.com', 'password-2')).id).toBe(a.id);
    expect((await passwordCreds(w, a.id))[0]!.verified_at).not.toBeNull();
  });

  it('[ID-04t] 寄出重設信後甲才綁上 Google：持有人使用那個連結回 bad-token，v@example.com 仍未驗證，甲的密碼與角色都不變', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'v@example.com');
    await w.identity.requestReset('v@example.com');
    const t = w.mailer.tokenFor('v@example.com');
    await w.identity.oauthComplete((await userRow(w, a.id)) as UserRow, 'google', 'g-a', null, 'bind');
    const before = await passwordCreds(w, a.id);
    const roleBefore = (await userRow(w, a.id)).role;
    expect(await code(w.identity.resetPassword(t, 'hijacked-password'))).toBe('bad-token');
    expect(await passwordCreds(w, a.id)).toEqual(before);
    expect(before[0]!.verified_at).toBeNull();
    expect((await userRow(w, a.id)).role).toBe(roleBefore);
    expect((await w.identity.login('v@example.com', 'legacy-pass')).id).toBe(a.id);
    expect(await code(w.identity.login('v@example.com', 'hijacked-password'))).toBe('bad-credentials');
  });

  it('[ID-04t] 與重設交錯的 OAuth 綁定：callback 開始時讀到的 auth_epoch 在重設後已過時，綁定回 oauth-failed，甲沒有 Google 憑證', async () => {
    const w = await world();
    const a = await legacyUnverifiedMember(w, 'v@example.com');
    await w.identity.requestReset('v@example.com');
    const t = w.mailer.tokenFor('v@example.com');
    // callback 開始（向 provider 換取身分之前）讀到的使用者列
    const atCallbackStart = (await userRow(w, a.id)) as UserRow;
    // 換取身分期間，持有人以連結完成重設（此時甲還沒有其他憑證，重設成功）
    await w.identity.resetPassword(t, 'owner-password');
    expect(await code(w.identity.oauthComplete(atCallbackStart, 'google', 'g-a', null, 'bind'))).toBe('oauth-failed');
    expect(await w.db.selectFrom('credentials').select('type').where('user_id', '=', a.id).execute()).toEqual([{ type: 'password' }]);
    // 重新開始的綁定讀到新的 auth_epoch，照常成功
    await w.identity.oauthComplete((await userRow(w, a.id)) as UserRow, 'google', 'g-a', null, 'bind');
    expect((await w.db.selectFrom('credentials').select('type').where('user_id', '=', a.id).execute()).map((c) => c.type).sort()).toEqual(['google', 'password']);
  });
});

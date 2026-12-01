import { sampleBots } from '@sample/bots';
import { sample } from '@sample/rules';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { AttributeError, publicPlayerFields, publicStatKeys, type AttributesPatch } from './attributes';
import { Identity, IdentityError, LoginThrottle, publicUser, validateNickname } from './identity';
import { fakeHasher, member, verifiedEmailMember, world, type World } from './testkit';
import { sha256, uuid } from './util';

/** 建立「升級前留下、未驗證 Email 憑證」的會員：直接寫資料庫，不走註冊流程（之後註冊改成先驗證才建立憑證，這個狀態仍然存在） */
async function legacyUnverifiedMember(w: World, email: string) {
  const user = await w.identity.createGuest();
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
    // 訪客綁定憑證升級為會員，user id 不變，資料保留
    await w.identity.register(g, 'ann@example.com', 'correct horse');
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

  it('Email：註冊綁到目前的訪客、驗證後才算會員資格；登入錯誤不洩漏帳號是否存在（P-ID-04、P-ID-05）', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    await w.identity.register(g, 'Ann@Example.com', 'correct horse');
    const user = await w.db.selectFrom('users').selectAll().where('id', '=', g.id).executeTakeFirstOrThrow();
    expect(user.kind).toBe('member');
    expect(await w.identity.isVerifiedMember(g.id)).toBe(false);
    await w.identity.verifyEmail(w.mailer.lastToken());
    expect(await w.identity.isVerifiedMember(g.id)).toBe(true);
    expect((await w.identity.login('ann@example.com', 'correct horse')).id).toBe(g.id);
    expect(await code(w.identity.login('ann@example.com', 'wrong'))).toBe('bad-credentials');
    expect(await code(w.identity.login('nobody@example.com', 'wrong'))).toBe('bad-credentials');
  });

  it('重設密碼用一次性 token，15 分鐘到期', async () => {
    const w = await world();
    const { user: g } = await verifiedEmailMember(w, 'b@example.com', 'password-1');
    await w.identity.requestReset('b@example.com');
    const t1 = w.mailer.lastToken();
    await w.clock.advance(15 * 60_000 + 1);
    expect(await code(w.identity.resetPassword(t1, 'password-2'))).toBe('bad-token');
    await w.identity.requestReset('b@example.com');
    const t2 = w.mailer.lastToken();
    await w.identity.resetPassword(t2, 'password-2');
    expect(await code(w.identity.resetPassword(t2, 'password-3'))).toBe('bad-token');
    expect((await w.identity.login('b@example.com', 'password-2')).id).toBe(g.id);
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
    await w.identity.verifyEmail(w.mailer.tokenFor('legacy@example.com'));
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
    await w.identity.verifyEmail(w.mailer.tokenFor('a@example.com'));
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

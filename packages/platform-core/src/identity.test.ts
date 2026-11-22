import { sampleBots } from '@sample/bots';
import { sample } from '@sample/rules';
import { describe, expect, it } from 'vitest';
import { AttributeError, publicPlayerFields, publicStatKeys, type AttributesPatch } from './attributes';
import { IdentityError, publicUser, validateNickname } from './identity';
import { computeRatings, displayScore, DEFAULT_MU, DEFAULT_SIGMA, nextSeason, seasonReset } from './rating';
import { world } from './testkit';
import { sha256 } from './util';

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as IdentityError).code;
  }
  return 'ok';
};

describe('帳號與身分（P-ID）', () => {
  it('訪客與 session：cookie 只放隨機 token，資料庫只存雜湊（P-ID-01、P-ID-02）', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    expect(g.kind).toBe('guest');
    const t = await w.identity.createSession(g.id, 'ua');
    const rows = await w.db.selectFrom('sessions').selectAll().execute();
    expect(rows[0]!.token_hash).toBe(sha256(t));
    expect(JSON.stringify(rows)).not.toContain(t);
    expect((await w.identity.userBySession(t))?.id).toBe(g.id);
    expect(await w.identity.userBySession('nope')).toBeNull();
    await w.clock.advance(31 * 24 * 3600_000);
    expect(await w.identity.userBySession(t)).toBeNull();
  });

  it('暱稱 2–16 字元，過濾保留字與不當字詞', () => {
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
    const g = await w.identity.createGuest();
    await w.identity.register(g, 'b@example.com', 'password-1');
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

  it('登出其他裝置只留下目前的 session（P-ID-07）', async () => {
    const w = await world();
    const g = await w.identity.createGuest();
    const keep = await w.identity.createSession(g.id, null);
    await w.identity.createSession(g.id, null);
    await w.identity.createSession(g.id, null);
    expect(await w.identity.logoutOthers(g.id, keep)).toBe(2);
    expect((await w.identity.userBySession(keep))?.id).toBe(g.id);
  });
});

describe('積分（P-RATE、ADR-0003）', () => {
  it('獲勝隊伍上升、其餘下降；獨立者自成一隊', () => {
    const base = { mu: DEFAULT_MU, sigma: DEFAULT_SIGMA };
    const res = computeRatings([
      { userId: 'a', seat: 0, team: 'tide', win: true, ...base },
      { userId: 'b', seat: 1, team: 'tide', win: true, ...base },
      { userId: 'c', seat: 2, team: 'amber', win: false, ...base },
      { userId: 'd', seat: 3, team: 'drifter:3', win: false, ...base },
    ]);
    const by = Object.fromEntries(res.map((r) => [r.userId, r]));
    expect(by.a!.muAfter).toBeGreaterThan(DEFAULT_MU);
    expect(by.c!.muAfter).toBeLessThan(DEFAULT_MU);
    expect(by.d!.muAfter).toBeLessThan(DEFAULT_MU);
    expect(by.a!.sigmaAfter).toBeLessThan(DEFAULT_SIGMA);
  });

  it('顯示分數與賽季軟重置：保留 μ、提高 σ（P-RATE-03、P-RATE-05）', async () => {
    expect(displayScore(DEFAULT_MU, DEFAULT_SIGMA)).toBe(1000);
    const r = seasonReset(30, 2);
    expect(r.mu).toBe(30);
    expect(r.sigma).toBeGreaterThan(2);
    expect(r.sigma).toBeLessThanOrEqual(DEFAULT_SIGMA);
    const w = await world();
    const next = await nextSeason(w.db, 'sample', w.clock.now(), null);
    expect(next).toBe('sample:s2');
    const seasons = await w.db.selectFrom('seasons').selectAll().orderBy('id').execute();
    expect(seasons.map((s) => [s.id, s.active])).toEqual([
      ['sample:s1', 0],
      ['sample:s2', 1],
    ]);
  });
});

// Postgres 的鎖路徑選用測試（harden-login B4、B3，design Risks「Postgres 的鎖路徑沒有在 CI 測試」）。
// 只在設定 PG_TEST_URL 時執行，例如：PG_TEST_URL=postgres://postgres:pw@127.0.0.1:5432/postgres pnpm vitest run apps/server/test/identity.pg.test.ts
// 沒有設定時整組略過，不影響 CI。
import { randomUUID } from 'node:crypto';
import { FakeClock, Identity, migrate, type Db, type Mailer, type PasswordHasher, type UserRow } from '@platform/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb } from '../src/db';

const PG_URL = process.env.PG_TEST_URL;
const hasher: PasswordHasher = { hash: async (p) => `x:${p}`, verify: async (h, p) => h === `x:${p}` };

class Outbox implements Mailer {
  sent: Array<{ to: string; text: string }> = [];
  async send(to: string, _subject: string, text: string) {
    this.sent.push({ to, text });
  }
  tokenFor(email: string) {
    const m = this.sent.filter((x) => x.to === email).at(-1)!.text.match(/token=([^\s]+)/);
    return decodeURIComponent(m![1]!);
  }
}

describe.skipIf(!PG_URL)('Postgres：完成驗證與原持有人的 OAuth 綁定交錯（ID-04c、ID-04e）', () => {
  let db: Db;
  let identity: Identity;
  const mailer = new Outbox();

  beforeAll(async () => {
    db = openDb(PG_URL!).db;
    await migrate(db);
    identity = new Identity(db, new FakeClock(), hasher, mailer, 'http://localhost:5173');
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it('多輪並發：乙完成 v 的註冊驗證、同時甲綁定 Google；結束時甲的種類與他的憑證一致（有憑證才是會員）', async () => {
    // 取代會把甲的 auth_epoch 加 1（Decision 4a）：取代先 commit 時，甲以舊的使用者列發起的綁定回 oauth-failed，不留下憑證
    for (let round = 0; round < 20; round++) {
      const email = `v-${randomUUID()}@example.com`;
      const a = await identity.createGuest();
      await db
        .insertInto('credentials')
        .values({ id: randomUUID(), user_id: a.id, type: 'password', subject: email, secret_hash: await hasher.hash('legacy-pass'), verified_at: null, created_at: Date.now() })
        .execute();
      await db.updateTable('users').set({ kind: 'member' }).where('id', '=', a.id).execute();
      const b = await identity.createGuest();
      await identity.register(b, email, 'password-b');
      const t = mailer.tokenFor(email);
      const aRow = (await db.selectFrom('users').selectAll().where('id', '=', a.id).executeTakeFirstOrThrow()) as UserRow;
      const [done, bound] = await Promise.allSettled([identity.verifyEmail(b.id, t), identity.oauthComplete(aRow, 'google', `g-${randomUUID()}`, null, 'bind')]);
      expect(done.status).toBe('fulfilled');
      if (bound.status === 'rejected') expect((bound.reason as { code?: string }).code).toBe('oauth-failed');
      const creds = await db.selectFrom('credentials').select(['type', 'user_id']).where('user_id', 'in', [a.id, b.id]).execute();
      const kindOf = async (id: string) => (await db.selectFrom('users').select('kind').where('id', '=', id).executeTakeFirstOrThrow()).kind;
      const aCreds = creds.filter((c) => c.user_id === a.id);
      expect(aCreds.map((c) => c.type)).toEqual(bound.status === 'fulfilled' ? ['google'] : []);
      expect(await kindOf(a.id)).toBe(aCreds.length > 0 ? 'member' : 'guest');
      expect(creds.filter((c) => c.user_id === b.id).map((c) => c.type)).toEqual(['password']);
      expect(await kindOf(b.id)).toBe('member');
    }
  });
});

describe.skipIf(!PG_URL)('Postgres：兩位使用者同時完成同一個 Email 的註冊驗證（ID-04c）', () => {
  let db: Db;
  let identity: Identity;
  const mailer = new Outbox();

  beforeAll(async () => {
    db = openDb(PG_URL!).db;
    await migrate(db);
    identity = new Identity(db, new FakeClock(), hasher, mailer, 'http://localhost:5173');
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it('多輪並發：恰好一位成功，另一位回 credential-taken（不是死結的 500）；結束時只有一個憑證，輸家的申請中 Email 是空的', async () => {
    // 完成驗證只修改已鎖住的使用者自己的列；兩個交易沒有共同的鎖時也不會互相等待對方的 token 列（Decision 5 的鎖順序）
    for (let round = 0; round < 20; round++) {
      const email = `c-${randomUUID()}@example.com`;
      const x = await identity.createGuest();
      await identity.register(x, email, 'password-x');
      const tx = mailer.tokenFor(email);
      const y = await identity.createGuest();
      await identity.register(y, email, 'password-y');
      const ty = mailer.tokenFor(email);
      const results = await Promise.allSettled([identity.verifyEmail(x.id, tx), identity.verifyEmail(y.id, ty)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect((lost.reason as { code?: string }).code, String(lost.reason)).toBe('credential-taken');
      const creds = await db.selectFrom('credentials').select('user_id').where('type', '=', 'password').where('subject', '=', email).execute();
      expect(creds).toHaveLength(1);
      const loser = creds[0]!.user_id === x.id ? y : x;
      const loserRow = (await db.selectFrom('users').selectAll().where('id', '=', loser.id).executeTakeFirstOrThrow()) as UserRow;
      expect((await identity.me(loserRow)).user.pendingEmail).toBeNull();
    }
  });
});

describe.skipIf(!PG_URL)('Postgres：重設密碼與舊密碼登入交錯（ID-04j）', () => {
  let db: Db;
  let identity: Identity;
  const mailer = new Outbox();

  beforeAll(async () => {
    db = openDb(PG_URL!).db;
    await migrate(db);
    identity = new Identity(db, new FakeClock(), hasher, mailer, 'http://localhost:5173');
  });
  afterAll(async () => {
    await db?.destroy();
  });

  /** 直接寫資料庫建立只有已驗證 Email 的會員（這組測試只關心重設與登入的鎖） */
  async function memberWith(email: string, password: string) {
    const u = await identity.createGuest();
    await db
      .insertInto('credentials')
      .values({ id: randomUUID(), user_id: u.id, type: 'password', subject: email, secret_hash: await hasher.hash(password), verified_at: Date.now(), created_at: Date.now() })
      .execute();
    await db.updateTable('users').set({ kind: 'member' }).where('id', '=', u.id).execute();
    return u;
  }
  const sessionsOf = async (userId: string) => (await db.selectFrom('sessions').select('token_hash').where('user_id', '=', userId).execute()).length;

  it('比對已通過時完成重設：登入回 bad-credentials，沒有留下 session', async () => {
    const email = `j-${randomUUID()}@example.com`;
    const u = await memberWith(email, 'password-1');
    await identity.requestReset(email);
    const t = mailer.tokenFor(email);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inVerify = new Promise<void>((r) => (entered = r));
    const paused: PasswordHasher = {
      hash: hasher.hash,
      verify: async (h, p) => {
        const ok = await hasher.verify(h, p);
        entered();
        await gate;
        return ok;
      },
    };
    const slow = new Identity(db, new FakeClock(), paused, mailer, 'http://localhost:5173');
    const login = slow.loginWithSession(email, 'password-1', null, null).then(
      () => 'ok',
      (e: { code?: string }) => e.code,
    );
    await inVerify;
    await identity.resetPassword(t, 'password-2');
    release();
    expect(await login).toBe('bad-credentials');
    expect(await sessionsOf(u.id)).toBe(0);
  });

  it('多輪並發：重設與舊密碼登入同時進行；重設一律成功，結束時該使用者沒有任何 session', async () => {
    for (let round = 0; round < 20; round++) {
      const email = `r-${randomUUID()}@example.com`;
      const u = await memberWith(email, 'password-1');
      await identity.requestReset(email);
      const t = mailer.tokenFor(email);
      const [reset, login] = await Promise.allSettled([identity.resetPassword(t, 'password-2'), identity.loginWithSession(email, 'password-1', null, null)]);
      expect(reset.status).toBe('fulfilled');
      if (login.status === 'rejected') expect((login.reason as { code?: string }).code).toBe('bad-credentials');
      expect(await sessionsOf(u.id)).toBe(0);
    }
  });
});

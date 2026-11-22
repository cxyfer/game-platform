import type { Gender, MeResponse, UserPublic } from '@platform/protocol';
import { nickname } from '@platform/protocol';
import type { Db, UserRow } from './db/schema';
import { sha256, token, uuid, type Clock } from './util';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

export interface Mailer {
  send(to: string, subject: string, text: string): Promise<void>;
}

export const SESSION_TTL_MS = 30 * 24 * 3600_000;
export const RESET_TTL_MS = 15 * 60_000;
export const VERIFY_TTL_MS = 24 * 3600_000;

/**
 * 保留字與不當字詞（P-ID-01）；比對時忽略大小寫與空白。
 * RESERVED：完全相同或只多了數字才擋（避免誤擋 modern、bottle、範例牌局玩家）；
 * IMPERSONATE：冒充管理身分，包含就擋。
 * 遊戲名稱不寫在這裡，由遊戲套件的 manifest.reservedNames 提供（D-PLAT-34）。
 */
const RESERVED = ['admin', 'administrator', 'system', 'moderator', 'mod', '管理員', '系統', '官方', 'official', 'bot', '電腦'];
const IMPERSONATE = ['admin', 'moderator', '管理員', '官方', 'official'];
const BLOCKED = ['fuck', 'shit', 'bitch', 'cunt', 'nigger', 'faggot', '幹你', '靠北', '白癡', '智障', '操你', '他媽', '雞掰'];

const flatten = (s: string) => s.toLowerCase().replace(/[\s_\-·]/g, '');

export function validateNickname(raw: string, extraReserved: readonly string[] = []): { ok: true; name: string } | { ok: false; code: string } {
  const r = nickname.safeParse(raw);
  if (!r.success) return { ok: false, code: 'nickname-format' };
  const flat = flatten(r.data);
  const words = extraReserved.length ? [...RESERVED, ...extraReserved.map(flatten)] : RESERVED;
  const reserved = words.some((w) => flat.startsWith(w) && /^\d*$/.test(flat.slice(w.length)));
  if (reserved || IMPERSONATE.some((w) => flat.includes(w))) return { ok: false, code: 'nickname-reserved' };
  if (BLOCKED.some((w) => flat.includes(w))) return { ok: false, code: 'nickname-blocked' };
  return { ok: true, name: r.data };
}

export function publicUser(u: Pick<UserRow, 'id' | 'display_name' | 'kind'>): UserPublic {
  return { id: u.id, name: u.display_name, kind: u.kind };
}

export class IdentityError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export class Identity {
  constructor(
    private db: Db,
    private clock: Clock,
    private hasher: PasswordHasher,
    private mailer: Mailer | null,
    private publicOrigin: string,
    /** 已載入遊戲提供的保留暱稱（例如遊戲名稱） */
    private reservedNames: readonly string[] = [],
  ) {}

  get emailEnabled(): boolean {
    return this.mailer !== null;
  }

  // ─── 訪客與 session（P-ID-01、P-ID-02） ───

  async createGuest(locale: 'zh-TW' | 'en' = 'zh-TW'): Promise<UserRow> {
    const n = 1000 + Math.floor(Math.random() * 9000);
    const row: UserRow = {
      id: uuid(),
      display_name: locale === 'en' ? `Guest${n}` : `訪客${n}`,
      kind: 'guest',
      role: 'user',
      created_at: this.clock.now(),
      banned_at: null,
      gender: null,
    };
    await this.db.insertInto('users').values(row).execute();
    return row;
  }

  /** 建立 session，回傳要放進 cookie 的隨機 token；資料庫只存雜湊值 */
  async createSession(userId: string, userAgent: string | null): Promise<string> {
    const t = token();
    const now = this.clock.now();
    await this.db
      .insertInto('sessions')
      .values({ token_hash: sha256(t), user_id: userId, created_at: now, last_seen_at: now, expires_at: now + SESSION_TTL_MS, user_agent: userAgent?.slice(0, 200) ?? null })
      .execute();
    return t;
  }

  async userBySession(t: string | undefined | null): Promise<UserRow | null> {
    if (!t || t.length > 100) return null;
    const now = this.clock.now();
    const row = await this.db
      .selectFrom('sessions')
      .innerJoin('users', 'users.id', 'sessions.user_id')
      .selectAll('users')
      .select(['sessions.expires_at', 'sessions.last_seen_at'])
      .where('sessions.token_hash', '=', sha256(t))
      .executeTakeFirst();
    if (!row || Number(row.expires_at) < now) return null;
    if (now - Number(row.last_seen_at) > 3600_000) {
      await this.db.updateTable('sessions').set({ last_seen_at: now }).where('token_hash', '=', sha256(t)).execute();
    }
    const { expires_at: _e, last_seen_at: _l, ...user } = row;
    return user as UserRow;
  }

  /** 登入、登出、綁定時輪換 session（P-ID-07） */
  async rotate(oldToken: string | null, userId: string, userAgent: string | null): Promise<string> {
    if (oldToken) await this.db.deleteFrom('sessions').where('token_hash', '=', sha256(oldToken)).execute();
    return this.createSession(userId, userAgent);
  }

  async logout(t: string): Promise<void> {
    await this.db.deleteFrom('sessions').where('token_hash', '=', sha256(t)).execute();
  }

  async logoutOthers(userId: string, keep: string): Promise<number> {
    const r = await this.db.deleteFrom('sessions').where('user_id', '=', userId).where('token_hash', '!=', sha256(keep)).executeTakeFirst();
    return Number(r.numDeletedRows);
  }

  async rename(userId: string, raw: string): Promise<UserRow> {
    const v = validateNickname(raw, this.reservedNames);
    if (!v.ok) throw new IdentityError(v.code);
    await this.db.updateTable('users').set({ display_name: v.name }).where('id', '=', userId).execute();
    return (await this.db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirstOrThrow()) as UserRow;
  }

  /**
   * 設定或清除（null）玩家性別（P-ID-11）。訪客與會員一樣存在 users.gender，
   * 訪客升級為會員時 user id 不變，所以設定會保留；進行中的對局用的是開局快照，不受影響。
   */
  async setGender(userId: string, gender: Gender | null): Promise<UserRow> {
    await this.db.updateTable('users').set({ gender }).where('id', '=', userId).execute();
    return (await this.db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirstOrThrow()) as UserRow;
  }

  /** 開局時快照用：回傳每位使用者「目前」的性別；查不到的使用者視為未填 */
  async gendersOf(userIds: readonly string[]): Promise<Map<string, Gender | null>> {
    const out = new Map<string, Gender | null>(userIds.map((id) => [id, null]));
    if (!userIds.length) return out;
    const rows = await this.db.selectFrom('users').select(['id', 'gender']).where('id', 'in', [...userIds]).execute();
    for (const r of rows) out.set(r.id, r.gender ?? null);
    return out;
  }

  async me(user: UserRow): Promise<MeResponse> {
    const creds = await this.db.selectFrom('credentials').select(['type', 'verified_at']).where('user_id', '=', user.id).execute();
    return {
      user: {
        ...publicUser(user),
        role: user.role,
        emailVerified: creds.some((c) => c.type === 'password' && c.verified_at !== null),
        credentials: creds.map((c) => c.type),
        gender: user.gender ?? null,
      },
    };
  }

  /** 積分局資格：OAuth 或已驗證 Email（P-ROOM-06、P-ID-04） */
  async isVerifiedMember(userId: string): Promise<boolean> {
    const creds = await this.db.selectFrom('credentials').select(['type', 'verified_at']).where('user_id', '=', userId).execute();
    return creds.some((c) => c.type !== 'password' || c.verified_at !== null);
  }

  // ─── 綁定（P-ID-05、P-ID-06） ───

  private async bind(userId: string, type: 'password' | 'google' | 'discord', subject: string, secretHash: string | null, verified: boolean) {
    const owner = await this.db.selectFrom('credentials').select('user_id').where('type', '=', type).where('subject', '=', subject).executeTakeFirst();
    if (owner && owner.user_id !== userId) throw new IdentityError('credential-taken');
    if (owner) return;
    const now = this.clock.now();
    await this.db.transaction().execute(async (tx) => {
      await tx
        .insertInto('credentials')
        .values({ id: uuid(), user_id: userId, type, subject, secret_hash: secretHash, verified_at: verified ? now : null, created_at: now })
        .execute();
      // 訪客綁定任一憑證就升級為會員，user id 不變（P-ID-05）
      await tx.updateTable('users').set({ kind: 'member' }).where('id', '=', userId).execute();
    });
  }

  // ─── Email／密碼（P-ID-04、P-ID-10） ───

  async register(current: UserRow, emailRaw: string, password: string): Promise<void> {
    if (!this.mailer) throw new IdentityError('email-disabled');
    const email = emailRaw.trim().toLowerCase();
    const mine = await this.db.selectFrom('credentials').select('id').where('user_id', '=', current.id).where('type', '=', 'password').executeTakeFirst();
    if (mine) throw new IdentityError('already-has-password');
    await this.bind(current.id, 'password', email, await this.hasher.hash(password), false);
    await this.sendToken(current.id, 'verify', email);
  }

  async login(emailRaw: string, password: string): Promise<UserRow> {
    const email = emailRaw.trim().toLowerCase();
    const cred = await this.db.selectFrom('credentials').selectAll().where('type', '=', 'password').where('subject', '=', email).executeTakeFirst();
    // 帳號不存在時也做一次雜湊，避免用回應時間猜出帳號是否存在
    const ok = cred?.secret_hash ? await this.hasher.verify(cred.secret_hash, password) : (await this.hasher.hash(password), false);
    if (!cred || !ok) throw new IdentityError('bad-credentials');
    const user = (await this.db.selectFrom('users').selectAll().where('id', '=', cred.user_id).executeTakeFirstOrThrow()) as UserRow;
    if (user.banned_at) throw new IdentityError('banned');
    return user;
  }

  private async sendToken(userId: string, purpose: 'verify' | 'reset', email: string) {
    if (!this.mailer) throw new IdentityError('email-disabled');
    const t = token();
    await this.db
      .insertInto('email_tokens')
      .values({ token_hash: sha256(t), user_id: userId, purpose, subject: email, expires_at: this.clock.now() + (purpose === 'reset' ? RESET_TTL_MS : VERIFY_TTL_MS), used_at: null })
      .execute();
    const link = `${this.publicOrigin}/${purpose === 'verify' ? 'verify' : 'reset'}?token=${encodeURIComponent(t)}`;
    const subject = purpose === 'verify' ? '驗證你的 Email／Verify your email' : '重設密碼／Reset your password';
    const body =
      purpose === 'verify'
        ? `請開啟以下連結完成 Email 驗證（24 小時內有效）：\n${link}\n\nOpen this link to verify your email (valid for 24 hours):\n${link}\n`
        : `請開啟以下連結重設密碼（15 分鐘內有效）：\n${link}\n\nOpen this link to reset your password (valid for 15 minutes):\n${link}\n`;
    await this.mailer.send(email, subject, body);
  }

  private async useToken(t: string, purpose: 'verify' | 'reset') {
    const row = await this.db.selectFrom('email_tokens').selectAll().where('token_hash', '=', sha256(t)).executeTakeFirst();
    if (!row || row.purpose !== purpose || row.used_at !== null || Number(row.expires_at) < this.clock.now()) throw new IdentityError('bad-token');
    await this.db.updateTable('email_tokens').set({ used_at: this.clock.now() }).where('token_hash', '=', row.token_hash).execute();
    return row;
  }

  async verifyEmail(t: string): Promise<string> {
    const row = await this.useToken(t, 'verify');
    await this.db
      .updateTable('credentials')
      .set({ verified_at: this.clock.now() })
      .where('user_id', '=', row.user_id)
      .where('type', '=', 'password')
      .where('subject', '=', row.subject)
      .execute();
    return row.user_id;
  }

  async resendVerification(userId: string): Promise<void> {
    const cred = await this.db.selectFrom('credentials').selectAll().where('user_id', '=', userId).where('type', '=', 'password').executeTakeFirst();
    if (!cred || cred.verified_at !== null) throw new IdentityError('nothing-to-verify');
    await this.sendToken(userId, 'verify', cred.subject);
  }

  /** 不論帳號是否存在都回應成功，避免列舉帳號 */
  async requestReset(emailRaw: string): Promise<void> {
    if (!this.mailer) throw new IdentityError('email-disabled');
    const email = emailRaw.trim().toLowerCase();
    const cred = await this.db.selectFrom('credentials').selectAll().where('type', '=', 'password').where('subject', '=', email).executeTakeFirst();
    if (cred) await this.sendToken(cred.user_id, 'reset', email);
  }

  /** 重設密碼用一次性 token，15 分鐘到期；重設後登出所有裝置 */
  async resetPassword(t: string, password: string): Promise<string> {
    const row = await this.useToken(t, 'reset');
    await this.db
      .updateTable('credentials')
      .set({ secret_hash: await this.hasher.hash(password), verified_at: this.clock.now() })
      .where('user_id', '=', row.user_id)
      .where('type', '=', 'password')
      .execute();
    await this.db.deleteFrom('sessions').where('user_id', '=', row.user_id).execute();
    return row.user_id;
  }

  // ─── OAuth（P-ID-03） ───

  /**
   * provider 回來之後：憑證已存在就登入該使用者；不存在就綁到目前的使用者（訪客升級）。
   * mode='bind' 時（在個人頁按「綁定」）憑證屬於別人就拒絕，不自動合併（P-ID-06）。
   */
  async oauthComplete(current: UserRow, provider: 'google' | 'discord', subject: string, displayName: string | null, mode: 'login' | 'bind'): Promise<UserRow> {
    const cred = await this.db.selectFrom('credentials').selectAll().where('type', '=', provider).where('subject', '=', subject).executeTakeFirst();
    if (cred) {
      if (mode === 'bind' && cred.user_id !== current.id) throw new IdentityError('credential-taken');
      const user = (await this.db.selectFrom('users').selectAll().where('id', '=', cred.user_id).executeTakeFirstOrThrow()) as UserRow;
      if (user.banned_at) throw new IdentityError('banned');
      return user;
    }
    await this.bind(current.id, provider, subject, null, true);
    if (current.kind === 'guest' && displayName) {
      const v = validateNickname(displayName.slice(0, 16), this.reservedNames);
      if (v.ok) await this.db.updateTable('users').set({ display_name: v.name }).where('id', '=', current.id).execute();
    }
    return (await this.db.selectFrom('users').selectAll().where('id', '=', current.id).executeTakeFirstOrThrow()) as UserRow;
  }
}

/** 登入失敗逐步增加延遲（P-ID-09） */
export class LoginThrottle {
  private fails = new Map<string, { n: number; at: number }>();
  constructor(private clock: Clock) {}
  delayMs(key: string): number {
    const f = this.fails.get(key);
    if (!f || this.clock.now() - f.at > 15 * 60_000) return 0;
    return Math.min(8_000, 250 * 2 ** Math.max(0, f.n - 2));
  }
  fail(key: string): void {
    const f = this.fails.get(key);
    this.fails.set(key, { n: (f && this.clock.now() - f.at < 15 * 60_000 ? f.n : 0) + 1, at: this.clock.now() });
  }
  ok(key: string): void {
    this.fails.delete(key);
  }
}

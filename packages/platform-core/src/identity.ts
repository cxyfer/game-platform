import type { MeResponse, UserPublic } from '@platform/protocol';
import { nickname } from '@platform/protocol';
import type { Db, Tx, UserRow } from './db/schema';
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

/**
 * 寫入憑證時的唯一約束錯誤，依約束名稱轉成錯誤碼（design Decision 1）；其他錯誤回 null。
 * Postgres 看錯誤的 `constraint` 欄位；SQLite 的訊息只列出欄位（`UNIQUE constraint failed: credentials.user_id`）。
 */
export function credentialConflict(e: unknown): 'already-has-password' | 'credential-taken' | null {
  if (!e || typeof e !== 'object') return null;
  const err = e as { code?: unknown; constraint?: unknown; message?: unknown };
  if (err.code === '23505') {
    if (err.constraint === 'credentials_user_password') return 'already-has-password';
    if (err.constraint === 'credentials_type_subject') return 'credential-taken';
    return null;
  }
  if (typeof err.code === 'string' && err.code.startsWith('SQLITE_CONSTRAINT') && typeof err.message === 'string') {
    const cols = err.message.replace(/^.*constraint failed:\s*/i, '').split(',').map((c) => c.trim());
    if (cols.length === 1 && cols[0] === 'credentials.user_id') return 'already-has-password';
    if (cols.length === 2 && cols.includes('credentials.type') && cols.includes('credentials.subject')) return 'credential-taken';
  }
  return null;
}

/** 把唯一約束錯誤轉成 IdentityError，其他錯誤原樣丟出（在交易外呼叫） */
function rethrowConflict(e: unknown): never {
  const c = credentialConflict(e);
  throw c ? new IdentityError(c) : e;
}

/**
 * 要輪換的 session（ID-07）：在交易內以條件式刪除舊 session，必須恰好刪到 1 列，否則回 `unauthorized`、整個交易回滾。
 * 舊 session 已不在（被並發的請求輪換掉、登出或撤銷）表示這個請求已過時（ID-04f 的第二個情境）。
 */
export interface SessionRotation {
  oldToken: string;
  userAgent: string | null;
}

/**
 * 申請註冊與重寄的選項（由 HTTP 層提供）：
 * - `session`：通過檢查、算好雜湊後，在鎖住使用者列的同一個交易內輪換 session（ID-07，design Decision 5 第 4 步），不論之後是否寄信；
 *   commit 之後、寄信之前以 `onRotated` 交出新的 token（寄信失敗也不會讓瀏覽器失去 session）。
 * - `mailGate`：帳號信件上限（design Decision 9，由 HTTP 層以 MailLimiter 提供）；回 false 時不作廢舊連結、不建立新的、不寄信。預設放行。
 */
export interface MailOptions {
  session?: SessionRotation & { onRotated: (token: string) => void };
  mailGate?: (purpose: 'verify' | 'reset', email: string) => boolean;
}

/**
 * 完成 Email 驗證的結果：`register` 是新建立憑證並升級（呼叫端要輪換 session），`verify` 是升級前留下的憑證變成已驗證。
 * `replacedUserId`：被取代未驗證同 Email 憑證的原持有人（ID-04c），呼叫端要一併更新他的即時連線身分；沒有就是 null。
 */
export interface VerifyResult {
  userId: string;
  purpose: 'register' | 'verify';
  email: string;
  replacedUserId: string | null;
  /** `register` 完成且傳入了要輪換的 session 時，新 session 的 token；其餘情況是 null */
  sessionToken: string | null;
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
      auth_epoch: 0,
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

  /**
   * OAuth 登入與綁定時輪換 session（P-ID-07）：舊 session 不在也照常發出新的（provider 剛證明過身分；也可能本來就沒有 session）。
   * 申請註冊與完成註冊驗證改在各自的交易內以 `rotateIn` 條件式輪換。
   */
  async rotate(oldToken: string | null, userId: string, userAgent: string | null): Promise<string> {
    if (oldToken) await this.db.deleteFrom('sessions').where('token_hash', '=', sha256(oldToken)).execute();
    return this.createSession(userId, userAgent);
  }

  /** 在交易內輪換：舊 session 必須仍屬於這位使用者且未到期、恰好刪到 1 列，否則回 `unauthorized`（呼叫端的交易回滾） */
  private async rotateIn(tx: Tx, s: SessionRotation, userId: string): Promise<string> {
    const now = this.clock.now();
    const del = await tx
      .deleteFrom('sessions')
      .where('token_hash', '=', sha256(s.oldToken))
      .where('user_id', '=', userId)
      .where('expires_at', '>=', now)
      .executeTakeFirst();
    if (Number(del.numDeletedRows) !== 1) throw new IdentityError('unauthorized');
    const t = token();
    await tx
      .insertInto('sessions')
      .values({ token_hash: sha256(t), user_id: userId, created_at: now, last_seen_at: now, expires_at: now + SESSION_TTL_MS, user_agent: s.userAgent?.slice(0, 200) ?? null })
      .execute();
    return t;
  }

  async logout(t: string): Promise<void> {
    await this.db.deleteFrom('sessions').where('token_hash', '=', sha256(t)).execute();
  }

  async logoutOthers(userId: string, keep: string): Promise<number> {
    const r = await this.db.deleteFrom('sessions').where('user_id', '=', userId).where('token_hash', '!=', sha256(keep)).executeTakeFirst();
    return Number(r.numDeletedRows);
  }

  /**
   * 傳入的 session 雜湊中仍有效（存在且未到期）的那些（design Decision 7 的定期檢查，ID-07d）。
   * 到期的判斷與 userBySession 相同；分批查詢以免超過資料庫的參數上限。
   */
  async liveSessionHashes(hashes: readonly string[]): Promise<Set<string>> {
    const live = new Set<string>();
    const now = this.clock.now();
    const unique = [...new Set(hashes)];
    for (let i = 0; i < unique.length; i += 500) {
      const rows = await this.db
        .selectFrom('sessions')
        .select('token_hash')
        .where('token_hash', 'in', unique.slice(i, i + 500))
        .where('expires_at', '>=', now)
        .execute();
      for (const r of rows) live.add(r.token_hash);
    }
    return live;
  }

  async rename(userId: string, raw: string): Promise<UserRow> {
    const v = validateNickname(raw, this.reservedNames);
    if (!v.ok) throw new IdentityError(v.code);
    await this.db.updateTable('users').set({ display_name: v.name }).where('id', '=', userId).execute();
    return (await this.db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirstOrThrow()) as UserRow;
  }

  /** `attributes` 由呼叫端用 PlayerAttributes 取得（需要遊戲的欄位宣告才能過濾），身分模組不認識任何遊戲 */
  async me(user: UserRow, attributes: MeResponse['user']['attributes'] = {}): Promise<MeResponse> {
    const creds = await this.db.selectFrom('credentials').select(['type', 'verified_at']).where('user_id', '=', user.id).execute();
    const pending = await this.pendingRegistration(this.db, user.id);
    return {
      user: {
        ...publicUser(user),
        role: user.role,
        emailVerified: creds.some((c) => c.type === 'password' && c.verified_at !== null),
        credentials: creds.map((c) => c.type),
        pendingEmail: pending?.subject ?? null,
        attributes,
      },
    };
  }

  /**
   * 仍有效（未使用、未過期）的註冊申請；正常情況最多一個，取最晚到期的。
   * Email 已被（任何人）完成驗證的申請不算：完成驗證不會作廢其他人的 token（design Decision 5），
   * 那個連結開啟時回 credential-taken，畫面上也不該一直顯示等待驗證。
   */
  private async pendingRegistration(db: Db | Tx, userId: string) {
    return db
      .selectFrom('email_tokens')
      .select(['subject', 'secret_hash'])
      .where('user_id', '=', userId)
      .where('purpose', '=', 'register')
      .where('used_at', 'is', null)
      .where('expires_at', '>=', this.clock.now())
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('credentials')
              .select('credentials.id')
              .where('credentials.type', '=', 'password')
              .whereRef('credentials.subject', '=', 'email_tokens.subject')
              .where('credentials.verified_at', 'is not', null),
          ),
        ),
      )
      .orderBy('expires_at', 'desc')
      .executeTakeFirst();
  }

  /** 積分局資格：OAuth 或已驗證 Email（P-ROOM-06、P-ID-04） */
  async isVerifiedMember(userId: string): Promise<boolean> {
    const creds = await this.db.selectFrom('credentials').select(['type', 'verified_at']).where('user_id', '=', userId).execute();
    return creds.some((c) => c.type !== 'password' || c.verified_at !== null);
  }

  // ─── 綁定（P-ID-05、P-ID-06） ───

  /**
   * 把新的 OAuth 憑證綁到使用者。`epoch` 是 callback 一開始（向 provider 換取身分之前）讀到的 `auth_epoch`（design Decision 4a）：
   * 交易內以 `UPDATE users SET auth_epoch = auth_epoch WHERE id = ? AND auth_epoch = ?` 取得使用者列鎖，
   * 0 列表示期間被重設或取代，回 `oauth-failed`（ID-04t 的競態）。
   */
  private async bind(userId: string, type: 'google' | 'discord', subject: string, epoch: number) {
    const owner = await this.db.selectFrom('credentials').select('user_id').where('type', '=', type).where('subject', '=', subject).executeTakeFirst();
    if (owner && owner.user_id !== userId) throw new IdentityError('credential-taken');
    if (owner) return;
    const now = this.clock.now();
    await this.db
      .transaction()
      .execute(async (tx) => {
        // 鎖住使用者列（design Decision 5 的鎖順序），與重設、完成驗證的取代串行，`kind` 才會與憑證一致
        const r = await tx
          .updateTable('users')
          .set((eb) => ({ auth_epoch: eb.ref('auth_epoch') }))
          .where('id', '=', userId)
          .where('auth_epoch', '=', epoch)
          .executeTakeFirst();
        if (Number(r.numUpdatedRows) === 0) throw new IdentityError('oauth-failed');
        await tx
          .insertInto('credentials')
          .values({ id: uuid(), user_id: userId, type, subject, secret_hash: null, verified_at: now, created_at: now })
          .execute();
        // 訪客綁定任一憑證就升級為會員，user id 不變（ID-05）
        await tx.updateTable('users').set({ kind: 'member' }).where('id', '=', userId).execute();
      })
      .catch(rethrowConflict);
  }

  // ─── Email／密碼（ID-04 系列、ID-10） ───

  /**
   * 申請 Email 註冊（ID-04、ID-04q、ID-04r，design Decision 5）：不建立憑證、不改變種類，
   * 只寫入 `register` token（Email＋密碼雜湊，24 小時）並寄出驗證信；本人完成驗證時才建立憑證。
   */
  async register(current: UserRow, emailRaw: string, password: string, opts: MailOptions = {}): Promise<void> {
    if (!this.mailer) throw new IdentityError('email-disabled');
    const email = emailRaw.trim().toLowerCase();
    // 1、2. 交易外先檢查，一般情況不必雜湊就能回錯誤；交易內持有使用者列鎖時再查一次
    await this.assertCanRegister(this.db, current.id, email);
    // 3. 交易前算好雜湊（Decision 3）
    const secretHash = await this.hasher.hash(password);
    const t = token();
    const out = await this.db.transaction().execute(async (tx) => {
      // 鎖住使用者列；完成驗證、重設與 OAuth 綁定也都先依 user id 由小到大取這把鎖（Decision 5 的鎖順序）
      await this.lockUsers(tx, [current.id]);
      // 雜湊期間可能已完成驗證（自己的或別人的同 Email）：重查，失敗時整個回滾，session 也不輪換
      await this.assertCanRegister(tx, current.id, email);
      // 4. 輪換 session，不論之後是否寄信（ID-07）；舊 session 已不在就回 unauthorized，不寫 token、不寄信（ID-04f）
      const sessionToken = opts.session ? await this.rotateIn(tx, opts.session, current.id) : null;
      // 5. 帳號信件上限（Decision 9）：擋下時不作廢舊的申請、不建立新的，pendingEmail 維持仍有效的那個或 null
      if (opts.mailGate && !opts.mailGate('verify', email)) return { sessionToken, mail: false };
      await this.writeRegisterToken(tx, current.id, t, email, secretHash);
      return { sessionToken, mail: true };
    });
    // commit 之後先交出新的 session，再寄信：寄信失敗時瀏覽器仍拿得到新的 cookie
    if (out.sessionToken) opts.session!.onRotated(out.sessionToken);
    // 6. commit 之後寄信
    if (out.mail) await this.mail('register', email, t);
  }

  /** 申請註冊的前置條件（design Decision 5 第 1、2 步）：交易外先查一次，鎖住使用者列後再查一次 */
  private async assertCanRegister(db: Db | Tx, userId: string, email: string): Promise<void> {
    // 1. 已有密碼憑證（ID-04b）
    const mine = await db.selectFrom('credentials').select('id').where('user_id', '=', userId).where('type', '=', 'password').executeTakeFirst();
    if (mine) throw new IdentityError('already-has-password');
    // 2. 這個 Email 已有「已驗證」的密碼憑證；未驗證的不擋，完成驗證時才處理（B4：ID-04c 取代）
    const taken = await db
      .selectFrom('credentials')
      .select('id')
      .where('type', '=', 'password')
      .where('subject', '=', email)
      .where('verified_at', 'is not', null)
      .executeTakeFirst();
    if (taken) throw new IdentityError('credential-taken');
  }

  /**
   * 在呼叫端鎖住使用者列的交易內作廢這位使用者尚未使用的 `register` token，再寫入新的（design Decision 3 的例外、Decision 5）。
   */
  private async writeRegisterToken(tx: Tx, userId: string, t: string, email: string, secretHash: string): Promise<void> {
    const now = this.clock.now();
    await tx
      .updateTable('email_tokens')
      .set({ used_at: now })
      .where('user_id', '=', userId)
      .where('purpose', '=', 'register')
      .where('used_at', 'is', null)
      .execute();
    await tx
      .insertInto('email_tokens')
      .values({ token_hash: sha256(t), user_id: userId, purpose: 'register', subject: email, secret_hash: secretHash, expires_at: now + VERIFY_TTL_MS, used_at: null })
      .execute();
  }

  /** 依 user id 由小到大以條件式 UPDATE 鎖住使用者列（Postgres 取列鎖；SQLite 的交易本來就串行）；回傳實際存在的列數 */
  private async lockUsers(tx: Tx, ids: string[]): Promise<number> {
    let n = 0;
    for (const id of [...new Set(ids)].sort()) {
      const r = await tx.updateTable('users').set((eb) => ({ auth_epoch: eb.ref('auth_epoch') })).where('id', '=', id).executeTakeFirst();
      n += Number(r.numUpdatedRows);
    }
    return n;
  }

  /** 以 Email 與密碼登入，不發出 session（呼叫端自行處理）；與 loginWithSession 一樣檢查 auth_epoch */
  async login(emailRaw: string, password: string): Promise<UserRow> {
    return (await this.passwordLogin(emailRaw, password, null)).user;
  }

  /** 以 Email 與密碼登入，並在檢查 auth_epoch 的同一個交易內輪換 session（ID-07、design Decision 4a） */
  async loginWithSession(emailRaw: string, password: string, oldToken: string | null, userAgent: string | null): Promise<{ user: UserRow; token: string }> {
    const r = await this.passwordLogin(emailRaw, password, { oldToken, userAgent });
    return { user: r.user, token: r.token! };
  }

  /**
   * 密碼登入（design Decision 4a）：讀憑證時一併讀 `auth_epoch`，密碼比對通過後在交易內以
   * `UPDATE users SET auth_epoch = auth_epoch WHERE id = ? AND auth_epoch = ?` 確認期間沒有重設或取代（0 列回 bad-credentials），
   * 再插入新 session、刪除舊 session。Postgres 上這個 UPDATE 會等待持有列鎖的交易結束，再以新值重新比對。
   */
  private async passwordLogin(
    emailRaw: string,
    password: string,
    session: { oldToken: string | null; userAgent: string | null } | null,
  ): Promise<{ user: UserRow; token: string | null }> {
    const email = emailRaw.trim().toLowerCase();
    const cred = await this.db
      .selectFrom('credentials')
      .innerJoin('users', 'users.id', 'credentials.user_id')
      .select(['credentials.user_id', 'credentials.secret_hash', 'users.auth_epoch'])
      .where('credentials.type', '=', 'password')
      .where('credentials.subject', '=', email)
      .executeTakeFirst();
    // 帳號不存在時也做一次雜湊，避免用回應時間猜出帳號是否存在
    const ok = cred?.secret_hash ? await this.hasher.verify(cred.secret_hash, password) : (await this.hasher.hash(password), false);
    if (!cred || !ok) throw new IdentityError('bad-credentials');
    const epoch = Number(cred.auth_epoch);
    const t = session ? token() : null;
    const now = this.clock.now();
    const user = await this.db.transaction().execute(async (tx) => {
      const r = await tx
        .updateTable('users')
        .set((eb) => ({ auth_epoch: eb.ref('auth_epoch') }))
        .where('id', '=', cred.user_id)
        .where('auth_epoch', '=', epoch)
        .executeTakeFirst();
      // 比對之後帳號的密碼被重設、或憑證被取代（ID-04c、ID-04j）：這次登入不算數
      if (Number(r.numUpdatedRows) === 0) throw new IdentityError('bad-credentials');
      const row = (await tx.selectFrom('users').selectAll().where('id', '=', cred.user_id).executeTakeFirstOrThrow()) as UserRow;
      if (row.banned_at) throw new IdentityError('banned');
      if (session && t) {
        if (session.oldToken) await tx.deleteFrom('sessions').where('token_hash', '=', sha256(session.oldToken)).execute();
        await tx
          .insertInto('sessions')
          .values({ token_hash: sha256(t), user_id: row.id, created_at: now, last_seen_at: now, expires_at: now + SESSION_TTL_MS, user_agent: session.userAgent?.slice(0, 200) ?? null })
          .execute();
      }
      return row;
    });
    return { user, token: t };
  }

  /** 建立 `verify` 或 `reset` token 並寄信（commit 之後才呼叫，design Decision 3） */
  private async sendToken(userId: string, purpose: 'verify' | 'reset', email: string) {
    if (!this.mailer) throw new IdentityError('email-disabled');
    const t = token();
    await this.db
      .insertInto('email_tokens')
      .values({ token_hash: sha256(t), user_id: userId, purpose, subject: email, expires_at: this.clock.now() + (purpose === 'reset' ? RESET_TTL_MS : VERIFY_TTL_MS), used_at: null, secret_hash: null })
      .execute();
    await this.mail(purpose, email, t);
  }

  /** 寄出帳號信件；`register` 與 `verify` 用同一個驗證頁 */
  private async mail(purpose: 'verify' | 'register' | 'reset', email: string, t: string) {
    if (!this.mailer) throw new IdentityError('email-disabled');
    const verify = purpose !== 'reset';
    const link = `${this.publicOrigin}/${verify ? 'verify' : 'reset'}?token=${encodeURIComponent(t)}`;
    const subject = verify ? '驗證你的 Email／Verify your email' : '重設密碼／Reset your password';
    const body = verify
      ? `請開啟以下連結完成 Email 驗證（24 小時內有效）：\n${link}\n\nOpen this link to verify your email (valid for 24 hours):\n${link}\n`
      : `請開啟以下連結重設密碼（15 分鐘內有效）：\n${link}\n\nOpen this link to reset your password (valid for 15 minutes):\n${link}\n`;
    await this.mailer.send(email, subject, body);
  }

  /** 以條件式更新消耗 token：未使用、未過期、用途相符才更新，依受影響列數判斷（並發時只有一個成功） */
  private async consume(tx: Tx, tokenHash: string, purpose: 'verify' | 'register' | 'reset'): Promise<boolean> {
    const now = this.clock.now();
    const r = await tx
      .updateTable('email_tokens')
      .set({ used_at: now })
      .where('token_hash', '=', tokenHash)
      .where('purpose', '=', purpose)
      .where('used_at', 'is', null)
      .where('expires_at', '>=', now)
      .executeTakeFirst();
    return Number(r.numUpdatedRows) === 1;
  }

  /**
   * 完成 Email 驗證（design Decision 5、6）。`register`：建立已驗證的密碼憑證並升級為會員（ID-04、ID-05）；
   * `verify`：升級前留下的未驗證憑證變成已驗證。只有 token 所屬（申請）的使用者本人能完成（ID-04f）。
   * 傳入 `session` 時，`register` 在同一個交易內輪換 session（ID-07）：舊 session 已不在就回 `unauthorized`，整個回滾、連結不消耗。
   */
  async verifyEmail(currentUserId: string, t: string, session?: SessionRotation): Promise<VerifyResult> {
    // 先查 token，不消耗
    const row = await this.db.selectFrom('email_tokens').selectAll().where('token_hash', '=', sha256(t)).executeTakeFirst();
    if (!row || (row.purpose !== 'register' && row.purpose !== 'verify') || row.used_at !== null || Number(row.expires_at) < this.clock.now()) {
      throw new IdentityError('bad-token');
    }
    // 先確認連結本身有效，再比對身分：不是 token 的使用者時回 verify-wrong-user，不消耗（ID-04f；register 與 verify 都一樣）
    if (row.user_id !== currentUserId) throw new IdentityError('verify-wrong-user');
    const tokenHash = row.token_hash;
    const email = row.subject;
    const userId = row.user_id;
    const now = this.clock.now();

    if (row.purpose === 'verify') {
      await this.db.transaction().execute(async (tx) => {
        await this.lockUsers(tx, [userId]);
        if (!(await this.consume(tx, tokenHash, 'verify'))) throw new IdentityError('bad-token');
        // 以 (user_id, password, token 的 email) 為條件；憑證已不在（被取代）時 0 列，回滾並回 bad-token（ID-04d）
        const r = await tx
          .updateTable('credentials')
          .set({ verified_at: now })
          .where('user_id', '=', userId)
          .where('type', '=', 'password')
          .where('subject', '=', email)
          .executeTakeFirst();
        if (Number(r.numUpdatedRows) === 0) throw new IdentityError('bad-token');
      });
      return { userId, purpose: 'verify', email, replacedUserId: null, sessionToken: null };
    }

    // register（design Decision 5「完成驗證」）
    // 0. 交易外先讀出這個 Email 是否有他人留下的未驗證密碼憑證，記下原持有人甲
    const unverifiedOf = (db: Db | Tx) =>
      db
        .selectFrom('credentials')
        .select(['id', 'user_id'])
        .where('type', '=', 'password')
        .where('subject', '=', email)
        .where('verified_at', 'is', null)
        .where('user_id', '!=', userId)
        .execute();
    const seen = await unverifiedOf(this.db);
    const holderId = seen[0]?.user_id ?? null;
    const outcome = await this.db
      .transaction()
      .execute(async (tx): Promise<{ sessionToken: string | null } | 'credential-taken'> => {
        // 1. 依 user id 由小到大鎖住完成者與甲，再條件式消耗 token
        await this.lockUsers(tx, holderId ? [userId, holderId] : [userId]);
        if (!(await this.consume(tx, tokenHash, 'register'))) throw new IdentityError('bad-token');
        // 2. 這個 Email 已有已驗證的密碼憑證：token 已消耗，commit（不回滾），再開一次回 bad-token
        const verified = await tx
          .selectFrom('credentials')
          .select('id')
          .where('type', '=', 'password')
          .where('subject', '=', email)
          .where('verified_at', 'is not', null)
          .executeTakeFirst();
        if (verified) return 'credential-taken';
        // 3. 持有甲的鎖後重新讀；與第 0 步不同（包含當時沒有、現在有，那位使用者沒被鎖住）就回滾，token 不消耗
        // （credentials_type_subject 唯一，同一個 Email 最多一個密碼憑證，所以比對 id 即可）
        const again = await unverifiedOf(tx);
        if ((again[0]?.id ?? null) !== (seen[0]?.id ?? null)) throw new IdentityError('credential-taken');
        if (holderId) await this.replaceUnverified(tx, seen[0]!.id, holderId);
        // 4. 建立已驗證的密碼憑證並升級
        await tx
          .insertInto('credentials')
          .values({ id: uuid(), user_id: userId, type: 'password', subject: email, secret_hash: row.secret_hash, verified_at: now, created_at: now })
          .execute();
        await tx.updateTable('users').set({ kind: 'member' }).where('id', '=', userId).execute();
        // 不作廢其他申請者的註冊連結：那會在沒有鎖住他們的使用者列時修改他們的 token 列，Postgres 上兩個完成會互相等待而死結。
        // 他們之後開啟自己的連結時由第 2 步回 credential-taken（token 消耗並 commit）；pendingRegistration 也不再把它算成申請中
        // 輪換 session（ID-07）：舊 session 已不在就回 unauthorized，整個回滾
        return { sessionToken: session ? await this.rotateIn(tx, session, userId) : null };
      })
      .catch(rethrowConflict);
    if (outcome === 'credential-taken') throw new IdentityError(outcome);
    return { userId, purpose: 'register', email, replacedUserId: holderId, sessionToken: outcome.sessionToken };
  }

  /**
   * 取代原持有人甲的未驗證密碼憑證（ID-04c～04e，design Decision 5 第 3 步）；呼叫端已持有甲的列鎖。
   * 刪除憑證、作廢他尚未使用的驗證與重設連結、auth_epoch 加 1（進行中的舊密碼登入失效），沒有憑證時降回訪客；session 保留。
   */
  private async replaceUnverified(tx: Tx, credentialId: string, holderId: string): Promise<void> {
    const del = await tx.deleteFrom('credentials').where('id', '=', credentialId).where('verified_at', 'is', null).executeTakeFirst();
    if (Number(del.numDeletedRows) !== 1) throw new IdentityError('credential-taken');
    await tx
      .updateTable('email_tokens')
      .set({ used_at: this.clock.now() })
      .where('user_id', '=', holderId)
      .where('purpose', 'in', ['verify', 'reset'])
      .where('used_at', 'is', null)
      .execute();
    await tx.updateTable('users').set((eb) => ({ auth_epoch: eb('auth_epoch', '+', 1) })).where('id', '=', holderId).execute();
    const left = await tx.selectFrom('credentials').select('id').where('user_id', '=', holderId).executeTakeFirst();
    if (!left) await tx.updateTable('users').set({ kind: 'guest' }).where('id', '=', holderId).execute();
  }

  /**
   * 重寄驗證信：有仍有效的註冊申請時，以同一組 Email 與密碼雜湊發新的 `register` token、作廢舊的（ID-04r）；
   * 有升級前留下的未驗證憑證時寄 `verify` 連結；都沒有回 nothing-to-verify。
   */
  async resendVerification(userId: string, opts: MailOptions = {}): Promise<void> {
    if (!this.mailer) throw new IdentityError('email-disabled');
    const cred = await this.db.selectFrom('credentials').selectAll().where('user_id', '=', userId).where('type', '=', 'password').executeTakeFirst();
    if (cred) {
      if (cred.verified_at !== null) throw new IdentityError('nothing-to-verify');
      // 帳號信件上限（Decision 9）
      if (opts.mailGate && !opts.mailGate('verify', cred.subject)) return;
      await this.sendToken(userId, 'verify', cred.subject);
      return;
    }
    const pending = await this.pendingRegistration(this.db, userId);
    if (!pending || !pending.secret_hash) throw new IdentityError('nothing-to-verify');
    // 帳號信件上限（Decision 9）：擋下時什麼都不做，舊連結仍有效
    if (opts.mailGate && !opts.mailGate('verify', pending.subject)) return;
    const t = token();
    const email = await this.db.transaction().execute(async (tx) => {
      await this.lockUsers(tx, [userId]);
      // 期間完成了驗證（已有密碼憑證）就沒有要重寄的
      const mine = await tx.selectFrom('credentials').select('id').where('user_id', '=', userId).where('type', '=', 'password').executeTakeFirst();
      if (mine) return null;
      // 交易內重新讀出仍有效的申請（期間可能被並發的申請或重寄換掉），沿用它的 Email 與密碼雜湊
      const p = await this.pendingRegistration(tx, userId);
      if (!p?.secret_hash) return null;
      await this.writeRegisterToken(tx, userId, t, p.subject, p.secret_hash);
      return p.subject;
    });
    if (!email) throw new IdentityError('nothing-to-verify');
    await this.mail('register', email, t);
  }

  /**
   * 請求重設密碼（design Decision 4「請求重設」）：不論帳號是否存在、是否寄信都回應成功，避免列舉帳號。
   * 未驗證、且所屬帳號還有其他憑證的 Email 不寄（ID-04o）。HTTP 層在背景執行這段，先回應再處理（ID-04l）。
   */
  async requestReset(emailRaw: string, opts: Pick<MailOptions, 'mailGate'> = {}): Promise<void> {
    if (!this.mailer) throw new IdentityError('email-disabled');
    const email = emailRaw.trim().toLowerCase();
    // 1. 找出 (password, email) 憑證，沒有就結束
    const cred = await this.db.selectFrom('credentials').select(['id', 'user_id', 'verified_at']).where('type', '=', 'password').where('subject', '=', email).executeTakeFirst();
    if (!cred) return;
    // 2. 未驗證，且同一位使用者還有其他憑證：不寄（ID-04o）
    if (cred.verified_at === null) {
      const other = await this.db.selectFrom('credentials').select('id').where('user_id', '=', cred.user_id).where('id', '!=', cred.id).executeTakeFirst();
      if (other) return;
    }
    // 3. 帳號信件上限（Decision 9），通過才建立 token 並寄信
    if (opts.mailGate && !opts.mailGate('reset', email)) return;
    await this.sendToken(cred.user_id, 'reset', email);
  }

  /**
   * 使用重設連結（design Decision 4「使用重設連結」第 1～6 步）；回傳被重設的 user id。
   * 呼叫端在成功後關閉該使用者所有的即時連線（Decision 7），並執行管理員的單向授予（Decision 10）。
   */
  async resetPassword(t: string, password: string): Promise<string> {
    // 交易前算好雜湊（Decision 3）
    const secretHash = await this.hasher.hash(password);
    const tokenHash = sha256(t);
    // 只為了知道要鎖哪位使用者而先讀，不消耗；有效性由第 2 步的條件式更新判斷
    const row = await this.db.selectFrom('email_tokens').select(['user_id', 'subject', 'purpose']).where('token_hash', '=', tokenHash).executeTakeFirst();
    if (!row || row.purpose !== 'reset') throw new IdentityError('bad-token');
    const { user_id: userId, subject: email } = row;
    const now = this.clock.now();
    // 交易內任何一步丟出 bad-token 都整個回滾：auth_epoch、token、憑證與 session 都不變
    await this.db.transaction().execute(async (tx) => {
      // 1. auth_epoch 加 1，同時鎖住使用者列（Decision 4a）：進行中的舊密碼登入與 OAuth 綁定之後都會失敗
      const bumped = await tx.updateTable('users').set((eb) => ({ auth_epoch: eb('auth_epoch', '+', 1) })).where('id', '=', userId).executeTakeFirst();
      if (Number(bumped.numUpdatedRows) === 0) throw new IdentityError('bad-token');
      // 2. 條件式消耗 token：未使用、未過期、用途相符；並發時只有一個成功（ID-04g）
      if (!(await this.consume(tx, tokenHash, 'reset'))) throw new IdentityError('bad-token');
      // 3. 讀出 (user_id, password, token 的 email) 憑證；Email 已不在帳號上就無效，不刪 session（ID-04h）
      const cred = await tx
        .selectFrom('credentials')
        .select(['id', 'verified_at'])
        .where('user_id', '=', userId)
        .where('type', '=', 'password')
        .where('subject', '=', email)
        .executeTakeFirst();
      if (!cred) throw new IdentityError('bad-token');
      // 4. 未驗證，且帳號此刻有其他憑證（寄信之後才綁上的）：無效（ID-04t）；第 1 步的列鎖讓這個檢查不會與綁定交錯
      if (cred.verified_at === null) {
        const other = await tx.selectFrom('credentials').select('id').where('user_id', '=', userId).where('id', '!=', cred.id).executeTakeFirst();
        if (other) throw new IdentityError('bad-token');
      }
      // 5. 以 user_id、type 加上 token 的 email 為條件更新；只動連結對應的憑證（ID-04h）
      const updated = await tx
        .updateTable('credentials')
        .set({ secret_hash: secretHash, verified_at: now })
        .where('user_id', '=', userId)
        .where('type', '=', 'password')
        .where('subject', '=', email)
        .executeTakeFirst();
      if (Number(updated.numUpdatedRows) !== 1) throw new IdentityError('bad-token');
      // 6. 其他尚未使用的 email token 作廢，並刪除他所有的 session（ID-04i）
      await tx.updateTable('email_tokens').set({ used_at: now }).where('user_id', '=', userId).where('used_at', 'is', null).execute();
      await tx.deleteFrom('sessions').where('user_id', '=', userId).execute();
    });
    return userId;
  }

  // ─── OAuth（P-ID-03） ───

  /**
   * provider 回來之後：憑證已存在就登入該使用者；不存在就綁到目前的使用者（訪客升級）。
   * mode='bind' 時（在個人頁按「綁定」）憑證屬於別人就拒絕，不自動合併（P-ID-06）。
   * `current` 必須是 callback 一開始（向 provider 換取身分之前）讀到的使用者列：綁定新憑證時以它的 `auth_epoch`
   * 確認期間沒有重設或取代，否則回 `oauth-failed`（design Decision 4a）。以 OAuth 登入既有憑證不受影響。
   */
  async oauthComplete(current: UserRow, provider: 'google' | 'discord', subject: string, displayName: string | null, mode: 'login' | 'bind'): Promise<UserRow> {
    const cred = await this.db.selectFrom('credentials').selectAll().where('type', '=', provider).where('subject', '=', subject).executeTakeFirst();
    if (cred) {
      if (mode === 'bind' && cred.user_id !== current.id) throw new IdentityError('credential-taken');
      const user = (await this.db.selectFrom('users').selectAll().where('id', '=', cred.user_id).executeTakeFirstOrThrow()) as UserRow;
      if (user.banned_at) throw new IdentityError('banned');
      return user;
    }
    await this.bind(current.id, provider, subject, Number(current.auth_epoch));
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

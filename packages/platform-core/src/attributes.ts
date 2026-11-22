import type { PlayerFieldDef, SeatAttributes, StatKeyDef } from '@platform/game-sdk';
import type { Db } from './db/schema';
import type { GameRegistry } from './registry';

/** 玩家資料的修改不合法：遊戲、欄位或選項不在遊戲的宣告內（ID-11） */
export class AttributeError extends Error {
  readonly code = 'bad-request';
  constructor(detail: string) {
    super(`bad-request: ${detail}`);
  }
}

/** 公開設定帶出的欄位宣告（SDK-06）：沒有宣告就是空陣列 */
export function publicPlayerFields(module: { playerFields?: readonly PlayerFieldDef[] }): Array<{ key: string; options: string[]; labelKey: string; hintKey: string }> {
  return (module.playerFields ?? []).map((f) => ({ key: f.key, options: [...f.options], labelKey: f.labelKey, hintKey: f.hintKey }));
}

/** 公開設定帶出的統計鍵宣告（SDK-07）：沒有宣告就是空陣列 */
export function publicStatKeys(module: { statKeys?: readonly StatKeyDef[] }): Array<{ key: string; kind: 'category' | 'number'; labelKey: string }> {
  return (module.statKeys ?? []).map((k) => ({ key: k.key, kind: k.kind, labelKey: k.labelKey }));
}

/** `{ [遊戲 id]: { [欄位鍵]: 選項 } }` */
export type UserAttributes = Record<string, Record<string, string>>;
/** 修改內容：值是 null 表示清除 */
export type AttributesPatch = Record<string, Record<string, string | null>>;

/**
 * 玩家資料（ID-11 系列、REC-06）：欄位由遊戲宣告，平台負責保存與驗證。
 * 讀取與快照一律只看「目前」宣告的欄位與選項；不在宣告內的列不顯示也不交給遊戲，但不會被刪除（REC-06b）。
 */
export class PlayerAttributes {
  constructor(
    private db: Db,
    private registry: GameRegistry,
  ) {}

  private fields(gameId: string): readonly PlayerFieldDef[] {
    return this.registry.current(gameId)?.module.playerFields ?? [];
  }

  /** 在目前宣告內才算有效 */
  private valid(gameId: string, key: string, value: string): boolean {
    const f = this.fields(gameId).find((x) => x.key === key);
    return !!f && f.options.includes(value);
  }

  /** 本人的資料：只含目前宣告的欄位與選項；沒有任何設定的遊戲不出現 */
  async get(userId: string): Promise<UserAttributes> {
    const rows = await this.db.selectFrom('user_game_attributes').select(['game_id', 'key', 'value']).where('user_id', '=', userId).execute();
    const out: UserAttributes = {};
    for (const r of rows) if (this.valid(r.game_id, r.key, r.value)) (out[r.game_id] ??= {})[r.key] = r.value;
    return out;
  }

  /**
   * 設定或清除（null）欄位值，訪客與會員一樣（訪客升級為會員時 user id 不變，所以資料保留）。
   * 全部驗證通過才寫入；任何一項不合法就整個失敗，其他欄位也不變。進行中的對局用的是開局快照，不受影響。
   */
  async set(userId: string, patch: AttributesPatch): Promise<UserAttributes> {
    this.validate(patch);
    await this.db.transaction().execute(async (tx) => {
      for (const [gameId, fields] of Object.entries(patch)) {
        for (const [key, value] of Object.entries(fields)) {
          await tx.deleteFrom('user_game_attributes').where('user_id', '=', userId).where('game_id', '=', gameId).where('key', '=', key).execute();
          if (value !== null) await tx.insertInto('user_game_attributes').values({ user_id: userId, game_id: gameId, key, value }).execute();
        }
      }
    });
    return this.get(userId);
  }

  /** 只驗證不寫入：遊戲、欄位與選項都要在目前的宣告內；呼叫端可以先驗證，讓同一個請求的其他修改也不生效 */
  validate(patch: AttributesPatch): void {
    for (const [gameId, fields] of Object.entries(patch)) {
      if (!this.registry.current(gameId)) throw new AttributeError(`unknown game ${gameId}`);
      for (const [key, value] of Object.entries(fields)) {
        if (!this.fields(gameId).some((f) => f.key === key)) throw new AttributeError(`unknown field ${gameId}.${key}`);
        if (value !== null && !this.valid(gameId, key, value)) throw new AttributeError(`bad value for ${gameId}.${key}`);
      }
    }
  }

  /** 開局快照用（REC-06）：每位使用者在該遊戲「目前」的設定，只含目前宣告的欄位與選項；查不到的使用者是空物件 */
  async snapshot(userIds: readonly string[], gameId: string): Promise<Map<string, SeatAttributes>> {
    const out = new Map<string, SeatAttributes>(userIds.map((id) => [id, {}]));
    if (!userIds.length) return out;
    const rows = await this.db
      .selectFrom('user_game_attributes')
      .select(['user_id', 'key', 'value'])
      .where('game_id', '=', gameId)
      .where('user_id', 'in', [...userIds])
      .execute();
    for (const r of rows) if (this.valid(gameId, r.key, r.value)) out.get(r.user_id)![r.key] = r.value;
    return out;
  }
}

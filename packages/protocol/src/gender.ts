/** 玩家性別選項（選填）；獨立成檔，前端引用時不必帶進 zod。與 @platform/game-sdk 的 Gender 相同 */
export const GENDERS = ['male', 'female'] as const;
export type Gender = (typeof GENDERS)[number];

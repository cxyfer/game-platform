import { z } from 'zod';
import type { BigTwoCmd, BigTwoOptions, SuitOrder } from './types';

/** 單副標準 52 張撲克牌識別符（不含大小王與多副前綴） */
const singleDeckCardSchema = z.string().regex(/^[CDHS](10|[2-9JQKA])$/);

export const suitOrderSchema: z.ZodType<SuitOrder> = z.enum(['taiwan', 'hk']);

export const optionsSchema: z.ZodType<BigTwoOptions> = z
  .object({
    suitOrder: suitOrderSchema.default('taiwan'),
    mustStartClubThree: z.boolean().default(true),
  })
  .strict();

export const commandSchema: z.ZodType<BigTwoCmd> = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('play'),
    cards: z.array(singleDeckCardSchema).min(1).max(5),
  }).strict(),
  z.object({
    t: z.literal('pass'),
  }).strict(),
]);

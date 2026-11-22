import { z } from 'zod';
import type { SampleCmd } from './types';

const card = z.string().regex(/^[1-6][a-f]$/);

export const commandSchema: z.ZodType<SampleCmd> = z.discriminatedUnion('t', [
  z.object({ t: z.literal('play'), card }).strict(),
  z.object({ t: z.literal('end') }).strict(),
  z.object({ t: z.literal('pass') }).strict(),
  z.object({ t: z.literal('block'), card }).strict(),
]);

/** 目前沒有可調的選項 */
export const optionsSchema = z.object({}).strict();

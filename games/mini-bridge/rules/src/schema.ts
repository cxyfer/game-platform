import { z } from 'zod';
import type { MiniBridgeCmd } from './types';

const standardCardSchema = z.string().regex(/^[CDHS](10|[2-9JQKA])$/);
const trumpSuitSchema = z.enum(['S', 'H', 'D', 'C', 'NT']);
const contractLevelSchema = z.enum(['part', 'game']);

export const commandSchema: z.ZodType<MiniBridgeCmd> = z.discriminatedUnion('t', [
  z.object({ t: z.literal('declare'), trump: trumpSuitSchema, level: contractLevelSchema }).strict(),
  z.object({ t: z.literal('play'), card: standardCardSchema }).strict(),
]);

export const optionsSchema = z.object({}).strict();

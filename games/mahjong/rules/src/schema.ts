import { mahjongFaceSchema, mahjongTileIdSchema } from '@platform/card-game-kit';
import { z } from 'zod';
import type { MahjongCmd } from './types';

export const commandSchema: z.ZodType<MahjongCmd> = z.discriminatedUnion('t', [
  z.object({ t: z.literal('discard'), tile: mahjongTileIdSchema }).strict(),
  z.object({ t: z.literal('riichi'), tile: mahjongTileIdSchema }).strict(),
  z.object({ t: z.literal('tsumo') }).strict(),
  z.object({ t: z.literal('closedKong'), face: mahjongFaceSchema }).strict(),
  z.object({ t: z.literal('addedKong'), face: mahjongFaceSchema }).strict(),
  z.object({ t: z.literal('hu') }).strict(),
  z.object({ t: z.literal('kong') }).strict(),
  z.object({ t: z.literal('pong') }).strict(),
  z.object({ t: z.literal('chow'), tiles: z.tuple([mahjongTileIdSchema, mahjongTileIdSchema]) }).strict(),
  z.object({ t: z.literal('pass') }).strict(),
]);

export const optionsSchema = z.object({}).strict();

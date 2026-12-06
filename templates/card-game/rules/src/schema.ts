import { cardIdSchema } from '@platform/card-game-kit';
import { z } from 'zod';

export const commandSchema = z.object({
  t: z.literal('play'),
  card: cardIdSchema,
});

export const optionsSchema = z.object({});

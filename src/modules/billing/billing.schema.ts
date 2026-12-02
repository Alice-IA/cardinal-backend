import { z } from 'zod';

export const redeemPromoCodeSchema = z.object({
  code: z
    .string({ error: 'El código es obligatorio' })
    .trim()
    .min(1, 'El código es obligatorio')
    .max(64),
});

export type RedeemPromoCodeInput = z.infer<typeof redeemPromoCodeSchema>;

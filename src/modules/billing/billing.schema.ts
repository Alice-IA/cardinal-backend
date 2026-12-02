import { z } from 'zod';

export const redeemPromoCodeSchema = z.object({
  code: z
    .string({ error: 'El código es obligatorio' })
    .trim()
    .min(1, 'El código es obligatorio')
    .max(64),
});

export const createPaymentRequestSchema = z.object({
  amountCents: z
    .number({ error: 'El monto es obligatorio' })
    .int('El monto debe ser un entero en centavos')
    .gt(0, 'El monto debe ser mayor a 0')
    .lte(100_000, 'El monto no puede superar 100000 centavos'),
  method: z.enum(['transfer', 'stripe_link'], {
    error: 'El método debe ser transfer o stripe_link',
  }),
  reference: z
    .string({ error: 'La referencia es obligatoria' })
    .trim()
    .min(1, 'La referencia no puede estar vacía')
    .max(200, 'La referencia no puede superar los 200 caracteres'),
  note: z.string().trim().min(1, 'La nota no puede estar vacía').max(500).optional(),
});

export const adminListPaymentsQuerySchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const adminPaymentIdParamSchema = z.object({
  id: z.uuid({ error: 'ID de pago inválido' }),
});

export type RedeemPromoCodeInput = z.infer<typeof redeemPromoCodeSchema>;
export type CreatePaymentRequestInput = z.infer<typeof createPaymentRequestSchema>;
export type AdminListPaymentsQuery = z.infer<typeof adminListPaymentsQuerySchema>;

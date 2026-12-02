import { z } from 'zod';

/** Email normalizado (trim + minúsculas) antes de validar formato. */
export const emailField = z
  .string({ error: 'El email es obligatorio' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Email inválido' }).max(254));

export const betaApplySchema = z.object({
  email: emailField,
  name: z.string().trim().min(1, 'El nombre no puede estar vacío').max(100).optional(),
  reason: z.string().trim().min(1, 'El motivo no puede estar vacío').max(1000).optional(),
});

export const betaRegisterSchema = z.object({
  token: z
    .string({ error: 'El token de invitación es obligatorio' })
    .trim()
    .min(1, 'El token de invitación es obligatorio')
    .max(256),
  // Opcional para respetar { token, password, name? }; si viene, debe coincidir
  // con el correo al que se emitió la invitación.
  email: emailField.optional(),
  password: z
    .string({ error: 'La contraseña es obligatoria' })
    .min(12, 'La contraseña debe tener al menos 12 caracteres')
    .max(128, 'La contraseña no puede superar los 128 caracteres'),
  name: z.string().trim().min(1, 'El nombre no puede estar vacío').max(100).optional(),
});

export const verifyEmailSchema = z.object({
  email: emailField,
  code: z
    .string({ error: 'El código es obligatorio' })
    .trim()
    .min(1, 'El código es obligatorio')
    .max(32),
});

export const resendVerificationSchema = z.object({
  email: emailField,
});

export const adminListApplicationsQuerySchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const adminApplicationIdParamSchema = z.object({
  id: z.uuid({ error: 'ID de solicitud inválido' }),
});

export type BetaApplyInput = z.infer<typeof betaApplySchema>;
export type BetaRegisterInput = z.infer<typeof betaRegisterSchema>;
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;
export type ResendVerificationInput = z.infer<typeof resendVerificationSchema>;
export type AdminListApplicationsQuery = z.infer<typeof adminListApplicationsQuerySchema>;

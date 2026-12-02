import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import {
  conflict,
  emailNotVerified,
  forbidden,
  promoCodeInvalid,
  tokenInvalid,
} from '../../utils/errors';
import { hashPromoCode } from '../beta/beta.secrets';
import type { RedeemPromoCodeInput } from './billing.schema';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const ACTIVE_SUBSCRIPTION_INDEX = 'subscriptions_one_active_per_user_key';

function isActiveSubscriptionConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    const target = error.meta?.target;
    if (typeof target === 'string' && target === ACTIVE_SUBSCRIPTION_INDEX) {
      return true;
    }
    if (
      Array.isArray(target) &&
      target.some((item) => item === ACTIVE_SUBSCRIPTION_INDEX || item === 'user_id')
    ) {
      return true;
    }
    return error.message.includes(ACTIVE_SUBSCRIPTION_INDEX);
  }

  return error instanceof Error && error.message.includes(ACTIVE_SUBSCRIPTION_INDEX);
}

export interface RedeemResult {
  status: string;
  periodEnd: string;
}

/**
 * Canjea un código promocional para el usuario autenticado.
 *
 * Reglas:
 * 1. Exige usuario activo y con correo verificado.
 * 2. Valida en orden: hash existente → no vencido → con canjes disponibles →
 *    correo del código igual al del usuario. Cualquier fallo responde el mismo
 *    400 genérico sin indicar qué condición falló.
 * 3. En una transacción: incremento condicional de `redemptions` y creación de
 *    la suscripción `active` con fuente `promo`. Si el usuario ya tiene una
 *    suscripción vigente, el índice único parcial dispara 409 y hace rollback
 *    para no consumir el código.
 */
export async function redeemPromoCode(
  userId: string,
  input: RedeemPromoCodeInput,
): Promise<RedeemResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, emailVerifiedAt: true, status: true },
  });

  if (!user) {
    throw tokenInvalid();
  }
  if (user.status !== 'active') {
    throw forbidden('La cuenta está suspendida');
  }
  if (!user.emailVerifiedAt) {
    throw emailNotVerified();
  }

  const codeHash = hashPromoCode(input.code);
  const userEmail = user.email.trim().toLowerCase();

  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const promo = await tx.promoCode.findUnique({
      where: { codeHash },
    });

    // Orden obligatorio de validación: cualquier fallo responde 400 genérico.
    if (!promo) {
      throw promoCodeInvalid();
    }
    if (promo.expiresAt.getTime() <= now.getTime()) {
      throw promoCodeInvalid();
    }
    if (promo.redemptions >= promo.maxRedemptions) {
      throw promoCodeInvalid();
    }
    if (promo.email.trim().toLowerCase() !== userEmail) {
      throw promoCodeInvalid();
    }

    // UPDATE condicional atómico: evita sobre-canjes bajo concurrencia.
    const updatedRows = await tx.$executeRaw`
      UPDATE promo_codes
      SET redemptions = redemptions + 1
      WHERE id = ${promo.id}::uuid
        AND redemptions < max_redemptions
        AND expires_at > ${now}
    `;
    if (updatedRows !== 1) {
      throw promoCodeInvalid();
    }

    const periodStart = now;
    const periodEnd = new Date(now.getTime() + promo.grantDays * MS_PER_DAY);

    try {
      const subscription = await tx.subscription.create({
        data: {
          userId: user.id,
          status: 'active',
          source: 'promo',
          periodStart,
          periodEnd,
          promoCodeId: promo.id,
        },
      });

      // IMPORTANTE: aquí NO se aprovisiona nada todavía.
      // El disparo del alta del sandbox llega en A7.

      return {
        status: subscription.status,
        periodEnd: subscription.periodEnd.toISOString(),
      };
    } catch (error) {
      if (isActiveSubscriptionConflict(error)) {
        throw conflict('El usuario ya tiene una suscripción vigente');
      }
      throw error;
    }
  });
}

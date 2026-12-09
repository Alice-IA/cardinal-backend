import type { PaymentRequest, Subscription } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma';
import {
  conflict,
  emailNotVerified,
  forbidden,
  notFound,
  promoCodeInvalid,
  rateLimited,
  tokenInvalid,
  upstreamError,
} from '../../utils/errors';
import { hashPromoCode } from '../beta/beta.secrets';
import { resolveStripeDeps, type StripeDeps } from './stripe.service';
import type {
  AdminListPaymentsQuery,
  CreatePaymentRequestInput,
  RedeemPromoCodeInput,
} from './billing.schema';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MANUAL_PAYMENT_GRANT_DAYS = 30;
const MANUAL_PAYMENT_GRANT_MS = MANUAL_PAYMENT_GRANT_DAYS * MS_PER_DAY;
const PAYMENT_DAILY_LIMIT = 5;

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

// ─────────────────────────────────────────────────────────────
// Vistas serializables
// ─────────────────────────────────────────────────────────────

export interface SubscriptionView {
  status: string;
  source: string;
  periodStart: string;
  periodEnd: string;
  daysRemaining: number;
  cancelAtPeriodEnd: boolean;
}

export interface PaymentRequestView {
  id: string;
  userId: string;
  amountCents: number;
  currency: string;
  method: string;
  reference: string;
  note: string | null;
  status: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminPaymentRequestItem extends PaymentRequestView {
  userEmail: string;
  userName: string | null;
}

export interface AdminPaymentList {
  items: AdminPaymentRequestItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export function toSubscriptionView(
  sub: Pick<
    Subscription,
    'status' | 'source' | 'periodStart' | 'periodEnd' | 'cancelAtPeriodEnd'
  >,
  now: Date = new Date(),
): SubscriptionView {
  const diffMs = sub.periodEnd.getTime() - now.getTime();
  // Días completos restantes hasta periodEnd, nunca negativo.
  const daysRemaining = diffMs > 0 ? Math.floor(diffMs / MS_PER_DAY) : 0;

  return {
    status: sub.status,
    source: sub.source,
    periodStart: sub.periodStart.toISOString(),
    periodEnd: sub.periodEnd.toISOString(),
    daysRemaining,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
  };
}

function toPaymentRequestView(row: PaymentRequest): PaymentRequestView {
  return {
    id: row.id,
    userId: row.userId,
    amountCents: row.amountCents,
    currency: row.currency,
    method: row.method,
    reference: row.reference,
    note: row.note,
    status: row.status,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ─────────────────────────────────────────────────────────────
// Canje de código promocional (/billing/redeem y /api/billing/redeem)
// ─────────────────────────────────────────────────────────────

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

// ─────────────────────────────────────────────────────────────
// Suscripción del usuario (/api/billing/subscription*)
// ─────────────────────────────────────────────────────────────

interface LockedSubscriptionRow {
  id: string;
  status: string;
  source: string;
  periodStart: Date;
  periodEnd: Date;
  cancelAtPeriodEnd: boolean;
}

/**
 * Devuelve la suscripción vigente (`active` | `past_due`) del usuario o, si no
 * tiene vigente, su última suscripción histórica. Si nunca tuvo suscripción,
 * devuelve `{ subscription: null }` (no 404).
 */
export async function getUserSubscription(
  userId: string,
): Promise<{ subscription: SubscriptionView | null }> {
  const active = await prisma.subscription.findFirst({
    where: { userId, status: { in: ['active', 'past_due'] } },
  });

  const target =
    active ??
    (await prisma.subscription.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    }));

  if (!target) {
    return { subscription: null };
  }

  return { subscription: toSubscriptionView(target) };
}

/**
 * Programa la cancelación al final del periodo actual.
 * Solo aplica si hay una suscripción en estado `active` o `past_due` (si no,
 * 409). Es idempotente: llamarlo dos veces devuelve 200 con la misma vista.
 *
 * Para `source = 'stripe'`, llama a Stripe ANTES de tocar la base de datos: si
 * Stripe falla, la fila local permanece intacta.
 */
export async function cancelUserSubscription(
  userId: string,
  stripeOverride?: Partial<StripeDeps>,
): Promise<{ subscription: SubscriptionView }> {
  const existing = await prisma.subscription.findFirst({
    where: { userId, status: { in: ['active', 'past_due'] } },
    select: {
      id: true,
      status: true,
      source: true,
      stripeSubscriptionId: true,
      periodStart: true,
      periodEnd: true,
      cancelAtPeriodEnd: true,
    },
  });

  if (!existing) {
    throw conflict('No tienes una suscripción vigente para cancelar');
  }

  if (existing.cancelAtPeriodEnd) {
    return { subscription: toSubscriptionView(existing) };
  }

  if (existing.source === 'stripe') {
    if (!existing.stripeSubscriptionId) {
      throw upstreamError('La suscripción de Stripe no tiene identificador remoto');
    }
    const deps = resolveStripeDeps(stripeOverride);
    let stripeSub: { cancel_at_period_end: boolean };
    try {
      stripeSub = await deps.client.subscriptions.update(existing.stripeSubscriptionId, {
        cancel_at_period_end: true,
      });
    } catch {
      throw upstreamError('No se pudo cancelar la suscripción en Stripe');
    }

    const updated = await prisma.subscription.update({
      where: { id: existing.id },
      data: { cancelAtPeriodEnd: Boolean(stripeSub.cancel_at_period_end) },
    });

    return { subscription: toSubscriptionView(updated) };
  }

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedSubscriptionRow[]>`
      SELECT id,
             status,
             source,
             period_start         AS "periodStart",
             period_end           AS "periodEnd",
             cancel_at_period_end AS "cancelAtPeriodEnd"
      FROM subscriptions
      WHERE user_id = ${userId}::uuid
        AND status IN ('active', 'past_due')
      LIMIT 1
      FOR UPDATE
    `;

    const current = rows[0];
    if (!current) {
      throw conflict('No tienes una suscripción vigente para cancelar');
    }

    if (current.cancelAtPeriodEnd) {
      return { subscription: toSubscriptionView(current) };
    }

    const updated = await tx.subscription.update({
      where: { id: current.id },
      data: { cancelAtPeriodEnd: true },
    });

    return { subscription: toSubscriptionView(updated) };
  });
}

/**
 * Revierte una cancelación programada al fin de periodo.
 * Solo aplica si hay suscripción vigente con `cancelAtPeriodEnd = true` (409 en
 * caso contrario).
 */
export async function resumeUserSubscription(
  userId: string,
  stripeOverride?: Partial<StripeDeps>,
): Promise<{ subscription: SubscriptionView }> {
  const now = new Date();
  const existing = await prisma.subscription.findFirst({
    where: { userId, status: { in: ['active', 'past_due'] } },
    select: {
      id: true,
      status: true,
      source: true,
      stripeSubscriptionId: true,
      periodStart: true,
      periodEnd: true,
      cancelAtPeriodEnd: true,
    },
  });

  if (
    !existing ||
    !existing.cancelAtPeriodEnd ||
    existing.periodEnd.getTime() <= now.getTime()
  ) {
    throw conflict('No hay una cancelación programada para reanudar');
  }

  if (existing.source === 'stripe') {
    if (!existing.stripeSubscriptionId) {
      throw upstreamError('La suscripción de Stripe no tiene identificador remoto');
    }
    const deps = resolveStripeDeps(stripeOverride);
    let stripeSub: { cancel_at_period_end: boolean };
    try {
      stripeSub = await deps.client.subscriptions.update(existing.stripeSubscriptionId, {
        cancel_at_period_end: false,
      });
    } catch {
      throw upstreamError('No se pudo reactivar la suscripción en Stripe');
    }

    const updated = await prisma.subscription.update({
      where: { id: existing.id },
      data: { cancelAtPeriodEnd: Boolean(stripeSub.cancel_at_period_end) },
    });

    return { subscription: toSubscriptionView(updated, now) };
  }

  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedSubscriptionRow[]>`
      SELECT id,
             status,
             source,
             period_start         AS "periodStart",
             period_end           AS "periodEnd",
             cancel_at_period_end AS "cancelAtPeriodEnd"
      FROM subscriptions
      WHERE user_id = ${userId}::uuid
        AND status IN ('active', 'past_due')
      LIMIT 1
      FOR UPDATE
    `;

    const txNow = new Date();
    const current = rows[0];
    if (
      !current ||
      !current.cancelAtPeriodEnd ||
      current.periodEnd.getTime() <= txNow.getTime()
    ) {
      throw conflict('No hay una cancelación programada para reanudar');
    }

    const updated = await tx.subscription.update({
      where: { id: current.id },
      data: { cancelAtPeriodEnd: false },
    });

    return { subscription: toSubscriptionView(updated, txNow) };
  });
}

// ─────────────────────────────────────────────────────────────
// Pagos manuales del usuario (/api/billing/payments)
// ─────────────────────────────────────────────────────────────

export async function listUserPayments(
  userId: string,
): Promise<{ items: PaymentRequestView[] }> {
  const rows = await prisma.paymentRequest.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
  });

  return { items: rows.map(toPaymentRequestView) };
}

/**
 * Registra una solicitud de pago manual del usuario.
 * Serializa sobre la fila del usuario con `FOR UPDATE` para garantizar que:
 * - No se puedan crear más de 5 pagos en las últimas 24 horas (429).
 * - No existan dos pagos `pending` simultáneos del mismo usuario (409).
 */
export async function createUserPayment(
  userId: string,
  input: CreatePaymentRequestInput,
): Promise<{ payment: PaymentRequestView }> {
  return prisma.$transaction(async (tx) => {
    const lockedUsers = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE
    `;
    if (!lockedUsers[0]) {
      throw tokenInvalid();
    }

    const since = new Date(Date.now() - MS_PER_DAY);
    const recentCount = await tx.paymentRequest.count({
      where: { userId, createdAt: { gte: since } },
    });
    if (recentCount >= PAYMENT_DAILY_LIMIT) {
      throw rateLimited();
    }

    const existingPending = await tx.paymentRequest.findFirst({
      where: { userId, status: 'pending' },
      select: { id: true },
    });
    if (existingPending) {
      throw conflict('Ya tienes una solicitud de pago pendiente de revisión');
    }

    const created = await tx.paymentRequest.create({
      data: {
        userId,
        amountCents: input.amountCents,
        currency: 'MXN',
        method: input.method,
        reference: input.reference,
        note: input.note ?? null,
        status: 'pending',
      },
    });

    return { payment: toPaymentRequestView(created) };
  });
}

// ─────────────────────────────────────────────────────────────
// Operador: revisión de pagos manuales (/api/admin/payments*)
// ─────────────────────────────────────────────────────────────

export async function listAdminPayments(
  query: AdminListPaymentsQuery,
): Promise<AdminPaymentList> {
  const where = query.status ? { status: query.status } : {};
  const skip = (query.page - 1) * query.limit;

  const [rows, total] = await Promise.all([
    prisma.paymentRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: query.limit,
      include: {
        user: {
          select: { email: true, name: true },
        },
      },
    }),
    prisma.paymentRequest.count({ where }),
  ]);

  const items: AdminPaymentRequestItem[] = rows.map((row) => ({
    ...toPaymentRequestView(row),
    userEmail: row.user.email,
    userName: row.user.name,
  }));

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

interface LockedPaymentRow {
  id: string;
  userId: string;
  status: string;
}

/**
 * Aprueba un pago manual en estado `pending` de forma atómica e idempotente.
 *
 * - Bloquea la fila con `SELECT ... FOR UPDATE`: si dos operadores aprueban a
 *   la vez, solo el primero extiende y el segundo recibe 409.
 * - Si el usuario no tiene suscripción vigente (`active` | `past_due`), crea
 *   una nueva (`active`, `manual`) por 30 días desde `now`.
 * - Si ya tiene una vigente, extiende `periodEnd = max(now, periodEnd) + 30d`,
 *   asegura `status = 'active'` y limpia `cancelAtPeriodEnd`.
 */
export async function approvePaymentRequest(
  paymentId: string,
  adminUserId: string,
): Promise<{ payment: PaymentRequestView; subscription: SubscriptionView }> {
  return prisma.$transaction(async (tx) => {
    const paymentRows = await tx.$queryRaw<LockedPaymentRow[]>`
      SELECT id,
             user_id AS "userId",
             status
      FROM payment_requests
      WHERE id = ${paymentId}::uuid
      FOR UPDATE
    `;

    const currentPayment = paymentRows[0];
    if (!currentPayment) {
      throw notFound('Solicitud de pago no encontrada');
    }
    if (currentPayment.status !== 'pending') {
      throw conflict('La solicitud de pago ya fue procesada');
    }

    const now = new Date();

    // Bloqueamos cualquier suscripción vigente del usuario para serializar
    // extensiones concurrentes.
    const subRows = await tx.$queryRaw<LockedSubscriptionRow[]>`
      SELECT id,
             status,
             source,
             period_start         AS "periodStart",
             period_end           AS "periodEnd",
             cancel_at_period_end AS "cancelAtPeriodEnd"
      FROM subscriptions
      WHERE user_id = ${currentPayment.userId}::uuid
        AND status IN ('active', 'past_due')
      LIMIT 1
      FOR UPDATE
    `;

    const existingSub = subRows[0];
    let resultingSub: Subscription;

    if (!existingSub) {
      resultingSub = await tx.subscription.create({
        data: {
          userId: currentPayment.userId,
          status: 'active',
          source: 'manual',
          periodStart: now,
          periodEnd: new Date(now.getTime() + MANUAL_PAYMENT_GRANT_MS),
          cancelAtPeriodEnd: false,
        },
      });
    } else {
      const baseMs = Math.max(now.getTime(), existingSub.periodEnd.getTime());
      resultingSub = await tx.subscription.update({
        where: { id: existingSub.id },
        data: {
          status: 'active',
          periodEnd: new Date(baseMs + MANUAL_PAYMENT_GRANT_MS),
          cancelAtPeriodEnd: false,
        },
      });
    }

    const updatedPayment = await tx.paymentRequest.update({
      where: { id: currentPayment.id },
      data: {
        status: 'approved',
        reviewedBy: adminUserId,
        reviewedAt: now,
      },
    });

    // TODO(provision-trigger): disparar aquí el aprovisionamiento del sandbox
    // cuando la suscripción quede activa y el usuario aún no tenga contenedor.

    return {
      payment: toPaymentRequestView(updatedPayment),
      subscription: toSubscriptionView(resultingSub, now),
    };
  });
}

/**
 * Rechaza una solicitud de pago en estado `pending`. No modifica la
 * suscripción del usuario.
 */
export async function rejectPaymentRequest(
  paymentId: string,
  adminUserId: string,
): Promise<{ payment: PaymentRequestView }> {
  return prisma.$transaction(async (tx) => {
    const paymentRows = await tx.$queryRaw<LockedPaymentRow[]>`
      SELECT id,
             user_id AS "userId",
             status
      FROM payment_requests
      WHERE id = ${paymentId}::uuid
      FOR UPDATE
    `;

    const currentPayment = paymentRows[0];
    if (!currentPayment) {
      throw notFound('Solicitud de pago no encontrada');
    }
    if (currentPayment.status !== 'pending') {
      throw conflict('La solicitud de pago ya fue procesada');
    }

    const updatedPayment = await tx.paymentRequest.update({
      where: { id: currentPayment.id },
      data: {
        status: 'rejected',
        reviewedBy: adminUserId,
        reviewedAt: new Date(),
      },
    });

    return { payment: toPaymentRequestView(updatedPayment) };
  });
}

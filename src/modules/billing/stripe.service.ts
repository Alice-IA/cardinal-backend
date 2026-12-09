import { Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import {
  forbidden,
  stripeNotConfigured,
  tokenInvalid,
  upstreamError,
  webhookSignatureInvalid,
} from '../../utils/errors';
import { logger } from '../../utils/logger';
import { toSubscriptionView, type SubscriptionView } from './billing.service';

export interface StripeSubscriptionItemLike {
  current_period_start?: number;
  current_period_end?: number;
  price?: { id?: string } | null;
}

export interface StripeSubscriptionLike {
  id: string;
  customer: string | { id: string } | null;
  status: string;
  cancel_at_period_end: boolean;
  canceled_at?: number | null;
  current_period_start?: number;
  current_period_end?: number;
  metadata?: Record<string, string> | null;
  items?: {
    data: StripeSubscriptionItemLike[];
  };
}

export interface StripeClient {
  customers: {
    create(params: Stripe.CustomerCreateParams): Promise<Pick<Stripe.Customer, 'id'>>;
  };
  checkout: {
    sessions: {
      create(
        params: Stripe.Checkout.SessionCreateParams,
      ): Promise<Pick<Stripe.Checkout.Session, 'id' | 'url'>>;
    };
  };
  subscriptions: {
    retrieve(id: string): Promise<StripeSubscriptionLike>;
    update(
      id: string,
      params: Stripe.SubscriptionUpdateParams,
    ): Promise<StripeSubscriptionLike>;
  };
  webhooks: {
    constructEvent(
      payload: string | Buffer,
      header: string | string[],
      secret: string,
    ): Stripe.Event;
  };
}

export interface StripeDeps {
  client: StripeClient;
  webhookSecret: string;
  priceId: string;
  successUrl: string;
  cancelUrl: string;
}

let cachedStripeSdk: Stripe | null = null;
let testStripeOverride: Partial<StripeDeps> | null = null;

/** Solo para pruebas: permite inyectar un mock del SDK sin tocar la red. */
export function setStripeDepsForTests(deps: Partial<StripeDeps> | null): void {
  testStripeOverride = deps;
}

function getDefaultStripeClient(): StripeClient | null {
  if (!env.STRIPE_ENABLED || !env.STRIPE_SECRET_KEY) {
    return null;
  }
  if (!cachedStripeSdk) {
    cachedStripeSdk = new Stripe(env.STRIPE_SECRET_KEY);
  }
  return cachedStripeSdk as unknown as StripeClient;
}

export function resolveStripeDeps(override?: Partial<StripeDeps>): StripeDeps {
  const merged = {
    ...testStripeOverride,
    ...override,
  };

  const client = merged.client ?? getDefaultStripeClient();
  const webhookSecret = merged.webhookSecret ?? env.STRIPE_WEBHOOK_SECRET;
  const priceId = merged.priceId ?? env.STRIPE_PRICE_ID;
  const successUrl = merged.successUrl ?? env.STRIPE_SUCCESS_URL;
  const cancelUrl = merged.cancelUrl ?? env.STRIPE_CANCEL_URL;

  if (!client || !webhookSecret || !priceId) {
    throw stripeNotConfigured();
  }

  return {
    client,
    webhookSecret,
    priceId,
    successUrl,
    cancelUrl,
  };
}

function extractStripeId(
  value: string | { id: string } | null | undefined,
): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value;
  return typeof value.id === 'string' ? value.id : null;
}

function extractPeriodDates(
  sub: StripeSubscriptionLike,
): { periodStart: Date; periodEnd: Date } {
  const firstItem = sub.items?.data?.[0];
  const startSec = sub.current_period_start ?? firstItem?.current_period_start;
  const endSec = sub.current_period_end ?? firstItem?.current_period_end;

  if (typeof startSec !== 'number' || typeof endSec !== 'number') {
    throw new Error(`La suscripción de Stripe ${sub.id} no incluye periodo`);
  }

  const periodStart = new Date(startSec * 1000);
  const periodEnd = new Date(endSec * 1000);

  if (periodEnd.getTime() <= periodStart.getTime()) {
    throw new Error(`La suscripción de Stripe ${sub.id} tiene periodEnd <= periodStart`);
  }

  return { periodStart, periodEnd };
}

function extractPriceId(sub: StripeSubscriptionLike): string | null {
  const id = sub.items?.data?.[0]?.price?.id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

type LocalSubscriptionStatus = 'active' | 'past_due' | 'canceled';

function mapStripeStatus(status: string): LocalSubscriptionStatus | null {
  switch (status) {
    case 'active':
    case 'trialing':
      return 'active';
    case 'past_due':
    case 'unpaid':
      return 'past_due';
    case 'canceled':
      return 'canceled';
    default:
      return null;
  }
}

export type CheckoutResult =
  | { ok: true; url: string }
  | { ok: false; subscription: SubscriptionView };

/**
 * Crea una sesión de Stripe Checkout en modo suscripción para el usuario.
 * Si ya tiene una suscripción `active` (o `past_due` de Stripe), devuelve
 * `{ ok: false, subscription }` para responder 409 sin abrir una segunda.
 */
export async function createStripeCheckoutSession(
  userId: string,
  override?: Partial<StripeDeps>,
): Promise<CheckoutResult> {
  const deps = resolveStripeDeps(override);

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      name: true,
      status: true,
      stripeCustomerId: true,
    },
  });

  if (!user) {
    throw tokenInvalid();
  }
  if (user.status !== 'active') {
    throw forbidden('La cuenta está suspendida');
  }

  const existingSub = await prisma.subscription.findFirst({
    where: { userId: user.id, status: { in: ['active', 'past_due'] } },
  });

  if (
    existingSub &&
    (existingSub.status === 'active' ||
      (existingSub.status === 'past_due' && existingSub.source === 'stripe'))
  ) {
    return {
      ok: false,
      subscription: toSubscriptionView(existingSub),
    };
  }

  let customerId = user.stripeCustomerId;
  if (!customerId) {
    let createdCustomer: Pick<Stripe.Customer, 'id'>;
    try {
      createdCustomer = await deps.client.customers.create({
        email: user.email,
        ...(user.name ? { name: user.name } : {}),
        metadata: { userId: user.id },
      });
    } catch {
      throw upstreamError('No se pudo crear el cliente en Stripe');
    }

    const updated = await prisma.user.updateMany({
      where: { id: user.id, stripeCustomerId: null },
      data: { stripeCustomerId: createdCustomer.id },
    });

    if (updated.count === 1) {
      customerId = createdCustomer.id;
    } else {
      const fresh = await prisma.user.findUnique({
        where: { id: user.id },
        select: { stripeCustomerId: true },
      });
      customerId = fresh?.stripeCustomerId ?? createdCustomer.id;
    }
  }

  let session: Pick<Stripe.Checkout.Session, 'id' | 'url'>;
  try {
    session = await deps.client.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: deps.priceId, quantity: 1 }],
      success_url: deps.successUrl,
      cancel_url: deps.cancelUrl,
      client_reference_id: user.id,
      metadata: { userId: user.id },
      subscription_data: {
        metadata: { userId: user.id },
      },
    });
  } catch {
    throw upstreamError('No se pudo iniciar la sesión de pago en Stripe');
  }

  if (!session.url) {
    throw upstreamError('Stripe no devolvió una URL de pago');
  }

  return { ok: true, url: session.url };
}

async function resolveUserIdForSubscription(
  tx: Prisma.TransactionClient,
  customerId: string | null,
  metadataUserId?: string | null,
): Promise<string | null> {
  if (metadataUserId) {
    const byId = await tx.user.findUnique({
      where: { id: metadataUserId },
      select: { id: true },
    });
    if (byId) return byId.id;
  }

  if (customerId) {
    const byCustomer = await tx.user.findUnique({
      where: { stripeCustomerId: customerId },
      select: { id: true },
    });
    if (byCustomer) return byCustomer.id;
  }

  return null;
}

async function lockExistingVigentSubscription(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<{ id: string; stripePriceId: string | null; canceledAt: Date | null } | null> {
  const rows = await tx.$queryRaw<
    Array<{ id: string; stripePriceId: string | null; canceledAt: Date | null }>
  >`
    SELECT id,
           stripe_price_id AS "stripePriceId",
           canceled_at     AS "canceledAt"
    FROM subscriptions
    WHERE user_id = ${userId}::uuid
      AND status IN ('active', 'past_due')
    LIMIT 1
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

async function applyStripeSubscriptionUpsert(
  tx: Prisma.TransactionClient,
  userId: string,
  stripeSub: StripeSubscriptionLike,
  status: LocalSubscriptionStatus,
): Promise<void> {
  const { periodStart, periodEnd } = extractPeriodDates(stripeSub);
  const priceId = extractPriceId(stripeSub);
  const cancelAtPeriodEnd = Boolean(stripeSub.cancel_at_period_end);
  const canceledAt =
    status === 'canceled'
      ? stripeSub.canceled_at
        ? new Date(stripeSub.canceled_at * 1000)
        : new Date()
      : null;

  const byStripeId = await tx.subscription.findUnique({
    where: { stripeSubscriptionId: stripeSub.id },
    select: { id: true, stripePriceId: true },
  });

  if (byStripeId) {
    await tx.subscription.update({
      where: { id: byStripeId.id },
      data: {
        status,
        source: 'stripe',
        stripePriceId: priceId ?? byStripeId.stripePriceId,
        periodStart,
        periodEnd,
        cancelAtPeriodEnd,
        canceledAt,
      },
    });
    return;
  }

  const vigent = await lockExistingVigentSubscription(tx, userId);
  if (vigent) {
    await tx.subscription.update({
      where: { id: vigent.id },
      data: {
        status,
        source: 'stripe',
        stripeSubscriptionId: stripeSub.id,
        stripePriceId: priceId ?? vigent.stripePriceId,
        periodStart,
        periodEnd,
        cancelAtPeriodEnd,
        canceledAt,
      },
    });
    return;
  }

  await tx.subscription.create({
    data: {
      userId,
      status,
      source: 'stripe',
      stripeSubscriptionId: stripeSub.id,
      stripePriceId: priceId,
      periodStart,
      periodEnd,
      cancelAtPeriodEnd,
      canceledAt,
    },
  });
}

async function handleCheckoutCompleted(
  tx: Prisma.TransactionClient,
  session: Stripe.Checkout.Session,
  stripeSub: StripeSubscriptionLike | null,
): Promise<void> {
  const customerId =
    extractStripeId(session.customer as string | { id: string } | null) ??
    extractStripeId(stripeSub?.customer);

  const candidateUserId =
    session.client_reference_id ??
    session.metadata?.userId ??
    stripeSub?.metadata?.userId ??
    null;

  const userId = await resolveUserIdForSubscription(tx, customerId, candidateUserId);
  if (!userId) {
    logger.warn({ sessionId: session.id }, 'checkout.session.completed sin usuario asociado');
    return;
  }

  if (customerId) {
    await tx.user.updateMany({
      where: { id: userId, stripeCustomerId: null },
      data: { stripeCustomerId: customerId },
    });
  }

  if (!stripeSub) {
    return;
  }

  const mappedStatus = mapStripeStatus(stripeSub.status) ?? 'active';
  await applyStripeSubscriptionUpsert(tx, userId, stripeSub, mappedStatus);
}

async function handleSubscriptionUpdated(
  tx: Prisma.TransactionClient,
  stripeSub: StripeSubscriptionLike,
): Promise<void> {
  const mappedStatus = mapStripeStatus(stripeSub.status);
  if (!mappedStatus) {
    return;
  }

  const customerId = extractStripeId(stripeSub.customer);
  const existing = await tx.subscription.findUnique({
    where: { stripeSubscriptionId: stripeSub.id },
    select: { id: true, userId: true },
  });

  if (existing) {
    await applyStripeSubscriptionUpsert(tx, existing.userId, stripeSub, mappedStatus);
    return;
  }

  const userId = await resolveUserIdForSubscription(
    tx,
    customerId,
    stripeSub.metadata?.userId ?? null,
  );
  if (!userId || mappedStatus === 'canceled') {
    return;
  }

  await applyStripeSubscriptionUpsert(tx, userId, stripeSub, mappedStatus);
}

async function handleSubscriptionDeleted(
  tx: Prisma.TransactionClient,
  stripeSub: StripeSubscriptionLike,
): Promise<void> {
  const customerId = extractStripeId(stripeSub.customer);
  let targetId: string | null = null;

  const byStripeId = await tx.subscription.findUnique({
    where: { stripeSubscriptionId: stripeSub.id },
    select: { id: true },
  });
  if (byStripeId) {
    targetId = byStripeId.id;
  } else {
    const userId = await resolveUserIdForSubscription(
      tx,
      customerId,
      stripeSub.metadata?.userId ?? null,
    );
    if (userId) {
      const vigentStripe = await tx.subscription.findFirst({
        where: {
          userId,
          source: 'stripe',
          status: { in: ['active', 'past_due'] },
        },
        select: { id: true },
      });
      targetId = vigentStripe?.id ?? null;
    }
  }

  if (!targetId) {
    return;
  }

  const canceledAt = stripeSub.canceled_at
    ? new Date(stripeSub.canceled_at * 1000)
    : new Date();

  let periodData: { periodStart: Date; periodEnd: Date } | undefined;
  try {
    periodData = extractPeriodDates(stripeSub);
  } catch {
    periodData = undefined;
  }

  await tx.subscription.update({
    where: { id: targetId },
    data: {
      status: 'canceled',
      cancelAtPeriodEnd: Boolean(stripeSub.cancel_at_period_end),
      canceledAt,
      ...(periodData ?? {}),
    },
  });
}

async function handleInvoicePaymentFailed(
  tx: Prisma.TransactionClient,
  invoice: Stripe.Invoice & {
    subscription?: string | { id: string } | null;
    parent?: {
      subscription_details?: {
        subscription?: string | { id: string } | null;
      } | null;
    } | null;
  },
): Promise<void> {
  const stripeSubId =
    extractStripeId(invoice.subscription) ??
    extractStripeId(invoice.parent?.subscription_details?.subscription);
  const customerId = extractStripeId(
    invoice.customer as string | { id: string } | null,
  );

  let target: { id: string; status: string } | null = null;

  if (stripeSubId) {
    target = await tx.subscription.findUnique({
      where: { stripeSubscriptionId: stripeSubId },
      select: { id: true, status: true },
    });
  }

  if (!target && customerId) {
    const user = await tx.user.findUnique({
      where: { stripeCustomerId: customerId },
      select: { id: true },
    });
    if (user) {
      target = await tx.subscription.findFirst({
        where: {
          userId: user.id,
          source: 'stripe',
          status: { in: ['active', 'past_due'] },
        },
        select: { id: true, status: true },
      });
    }
  }

  if (!target || target.status === 'canceled') {
    return;
  }

  await tx.subscription.update({
    where: { id: target.id },
    data: { status: 'past_due' },
  });
}

export async function handleStripeWebhook(
  rawBody: unknown,
  signature: string | string[] | undefined,
  override?: Partial<StripeDeps>,
): Promise<{ received: true; duplicate?: true }> {
  if (!Buffer.isBuffer(rawBody) || !signature) {
    // No loguear el cuerpo en fallos de firma.
    logger.warn('webhook de Stripe rechazado por falta de cuerpo raw o firma');
    throw webhookSignatureInvalid();
  }

  const deps = resolveStripeDeps(override);

  let event: Stripe.Event;
  try {
    event = deps.client.webhooks.constructEvent(rawBody, signature, deps.webhookSecret);
  } catch {
    // Nunca loguear el cuerpo cuando la firma es inválida.
    logger.warn('firma de webhook de Stripe inválida');
    throw webhookSignatureInvalid();
  }

  const already = await prisma.stripeEvent.findUnique({
    where: { id: event.id },
    select: { id: true },
  });
  if (already) {
    return { received: true, duplicate: true };
  }

  // Para checkout.session.completed, el objeto Session solo trae el ID de la
  // suscripción; recuperamos la suscripción completa fuera de la transacción
  // para obtener siempre periodStart/periodEnd reales de Stripe.
  let checkoutSub: StripeSubscriptionLike | null = null;
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;
    const subRef = session.subscription as
      | string
      | StripeSubscriptionLike
      | null
      | undefined;
    if (typeof subRef === 'string') {
      try {
        checkoutSub = await deps.client.subscriptions.retrieve(subRef);
      } catch {
        throw upstreamError('No se pudo consultar la suscripción en Stripe');
      }
    } else if (subRef && typeof subRef === 'object') {
      checkoutSub = subRef;
    }
  }

  return prisma.$transaction(async (tx) => {
    const inserted = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO stripe_events (id, type)
      VALUES (${event.id}, ${event.type})
      ON CONFLICT (id) DO NOTHING
      RETURNING id
    `;

    if (inserted.length === 0) {
      return { received: true, duplicate: true };
    }

    switch (event.type) {
      case 'checkout.session.completed':
        await handleCheckoutCompleted(
          tx,
          event.data.object as Stripe.Checkout.Session,
          checkoutSub,
        );
        break;
      case 'customer.subscription.updated':
        await handleSubscriptionUpdated(
          tx,
          event.data.object as unknown as StripeSubscriptionLike,
        );
        break;
      case 'customer.subscription.deleted':
        await handleSubscriptionDeleted(
          tx,
          event.data.object as unknown as StripeSubscriptionLike,
        );
        break;
      case 'invoice.payment_failed':
        await handleInvoicePaymentFailed(
          tx,
          event.data.object as Parameters<typeof handleInvoicePaymentFailed>[1],
        );
        break;
      default:
        break;
    }

    return { received: true };
  });
}

import { Writable } from 'node:stream';
import pino from 'pino';
import type Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../src/config/prisma';
import { buildControlPlaneApp } from '../src/control-plane/app';
import { hashPassword } from '../src/modules/auth/auth.service';
import {
  setStripeDepsForTests,
  type StripeClient,
  type StripeSubscriptionLike,
} from '../src/modules/billing/stripe.service';
import { createLoggerOptions, logger } from '../src/utils/logger';
import { api } from './helpers/client';
import { resetDb } from './helpers/db';
import { makeTicketDeps } from './helpers/ticket-deps';
import { signAccessToken } from './helpers/tokens';

const STRIPE_PRICE_ID = 'price_test_mxn_monthly';
const STRIPE_WEBHOOK_SECRET = 'whsec_test_secret_value_12345';
const STRIPE_SUCCESS_URL = 'http://localhost:5173/facturacion?checkout=success';
const STRIPE_CANCEL_URL = 'http://localhost:5173/facturacion?checkout=cancel';

interface MockStripeBundle {
  client: StripeClient;
  customersCreate: ReturnType<typeof vi.fn>;
  sessionsCreate: ReturnType<typeof vi.fn>;
  subscriptionsRetrieve: ReturnType<typeof vi.fn>;
  subscriptionsUpdate: ReturnType<typeof vi.fn>;
  constructEvent: ReturnType<typeof vi.fn>;
}

function createMockStripe(): MockStripeBundle {
  const customersCreate = vi.fn().mockResolvedValue({ id: 'cus_mock_123' });
  const sessionsCreate = vi.fn().mockResolvedValue({
    id: 'cs_test_123',
    url: 'https://checkout.stripe.com/c/pay/cs_test_123',
  });
  const subscriptionsRetrieve = vi.fn();
  const subscriptionsUpdate = vi.fn();
  const constructEvent = vi.fn();

  const client: StripeClient = {
    customers: { create: customersCreate },
    checkout: { sessions: { create: sessionsCreate } },
    subscriptions: {
      retrieve: subscriptionsRetrieve,
      update: subscriptionsUpdate,
    },
    webhooks: { constructEvent },
  };

  return {
    client,
    customersCreate,
    sessionsCreate,
    subscriptionsRetrieve,
    subscriptionsUpdate,
    constructEvent,
  };
}

let mockStripe: MockStripeBundle;

const controlPlane = buildControlPlaneApp({
  ticketDeps: makeTicketDeps(),
});

async function createUser(options: {
  email: string;
  name?: string;
  stripeCustomerId?: string | null;
}): Promise<{ id: string; email: string; token: string }> {
  const user = await prisma.user.create({
    data: {
      email: options.email,
      passwordHash: await hashPassword('contrasena-segura-12345'),
      name: options.name ?? 'Usuario Prueba',
      role: 'user',
      status: 'active',
      emailVerifiedAt: new Date(),
      ...(options.stripeCustomerId !== undefined
        ? { stripeCustomerId: options.stripeCustomerId }
        : {}),
    },
  });
  const token = await signAccessToken(user.id);
  return { id: user.id, email: user.email, token };
}

beforeAll(async () => {
  await controlPlane.ready();
});

afterAll(async () => {
  await controlPlane.close();
});

beforeEach(async () => {
  await resetDb();
  mockStripe = createMockStripe();
  setStripeDepsForTests({
    client: mockStripe.client,
    webhookSecret: STRIPE_WEBHOOK_SECRET,
    priceId: STRIPE_PRICE_ID,
    successUrl: STRIPE_SUCCESS_URL,
    cancelUrl: STRIPE_CANCEL_URL,
  });
});

afterEach(() => {
  setStripeDepsForTests(null);
  vi.restoreAllMocks();
});

describe('Stripe billing: webhooks y checkout (SDK mockeado)', () => {
  it('1. webhook con firma válida y checkout.session.completed activa suscripción con periodEnd de Stripe', async () => {
    const user = await createUser({ email: 'card1@example.com' });
    const periodStartSec = 1_800_000_000;
    const periodEndSec = 1_802_592_000; // +30d exactos en Stripe

    const stripeSub: StripeSubscriptionLike = {
      id: 'sub_stripe_001',
      customer: 'cus_stripe_001',
      status: 'active',
      cancel_at_period_end: false,
      current_period_start: periodStartSec,
      current_period_end: periodEndSec,
      items: {
        data: [{ price: { id: STRIPE_PRICE_ID } }],
      },
    };
    mockStripe.subscriptionsRetrieve.mockResolvedValueOnce(stripeSub);

    const event: Partial<Stripe.Event> = {
      id: 'evt_checkout_001',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_001',
          mode: 'subscription',
          customer: 'cus_stripe_001',
          subscription: 'sub_stripe_001',
          client_reference_id: user.id,
          metadata: { userId: user.id },
        } as unknown as Stripe.Checkout.Session,
      },
    };
    mockStripe.constructEvent.mockReturnValueOnce(event);

    const res = await api()
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=123,v1=valid')
      .send(JSON.stringify(event));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true });
    expect(mockStripe.subscriptionsRetrieve).toHaveBeenCalledWith('sub_stripe_001');

    const updatedUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(updatedUser.stripeCustomerId).toBe('cus_stripe_001');

    const sub = await prisma.subscription.findFirstOrThrow({ where: { userId: user.id } });
    expect(sub.status).toBe('active');
    expect(sub.source).toBe('stripe');
    expect(sub.stripeSubscriptionId).toBe('sub_stripe_001');
    expect(sub.stripePriceId).toBe(STRIPE_PRICE_ID);
    expect(sub.periodStart.getTime()).toBe(periodStartSec * 1000);
    expect(sub.periodEnd.getTime()).toBe(periodEndSec * 1000);
    expect(sub.cancelAtPeriodEnd).toBe(false);

    const recordedEvent = await prisma.stripeEvent.findUniqueOrThrow({
      where: { id: 'evt_checkout_001' },
    });
    expect(recordedEvent.type).toBe('checkout.session.completed');
  });

  it('2. webhook con firma inválida responde 400, no escribe nada y no loguea el cuerpo', async () => {
    mockStripe.constructEvent.mockImplementationOnce(() => {
      throw new Error('No signatures found matching the expected signature');
    });

    const warnSpy = vi.spyOn(logger, 'warn');
    const errorSpy = vi.spyOn(logger, 'error');
    const secretMarker = 'SENSITIVE_PAYLOAD_MARKER_DO_NOT_LOG';
    const rawPayload = JSON.stringify({ id: 'evt_bad', marker: secretMarker });

    const res = await api()
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=123,v1=invalid')
      .send(rawPayload);

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'WEBHOOK_SIGNATURE_INVALID' } });

    expect(await prisma.stripeEvent.count()).toBe(0);
    expect(await prisma.subscription.count()).toBe(0);

    const loggedCalls = [...warnSpy.mock.calls, ...errorSpy.mock.calls]
      .map((args) => JSON.stringify(args))
      .join('\n');
    expect(loggedCalls).not.toContain(secretMarker);
    expect(loggedCalls).not.toContain('evt_bad');
  });

  it('3. el mismo evento dos veces produce una sola escritura (idempotencia vía stripe_events)', async () => {
    const user = await createUser({
      email: 'idem@example.com',
      stripeCustomerId: 'cus_idem_1',
    });

    const initialStart = new Date(1_800_000_000 * 1000);
    const initialEnd = new Date(1_802_592_000 * 1000);
    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: 'active',
        source: 'stripe',
        stripeSubscriptionId: 'sub_idem_1',
        stripePriceId: STRIPE_PRICE_ID,
        periodStart: initialStart,
        periodEnd: initialEnd,
      },
    });

    const updatedEndSec = 1_805_184_000;
    const event: Partial<Stripe.Event> = {
      id: 'evt_dup_001',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_idem_1',
          customer: 'cus_idem_1',
          status: 'trialing',
          cancel_at_period_end: true,
          current_period_start: 1_802_592_000,
          current_period_end: updatedEndSec,
          items: { data: [{ price: { id: STRIPE_PRICE_ID } }] },
        } as unknown as Stripe.Subscription,
      },
    };

    mockStripe.constructEvent.mockReturnValue(event);

    const first = await api()
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=ok')
      .send(JSON.stringify(event));
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ received: true });

    // Segunda entrega con un payload alterado en el mock: NO debe reprocesarse.
    const tamperedSameIdEvent: Partial<Stripe.Event> = {
      id: 'evt_dup_001',
      type: 'customer.subscription.deleted',
      data: {
        object: {
          id: 'sub_idem_1',
          customer: 'cus_idem_1',
          status: 'canceled',
          cancel_at_period_end: false,
        } as unknown as Stripe.Subscription,
      },
    };
    mockStripe.constructEvent.mockReturnValueOnce(tamperedSameIdEvent);

    const second = await api()
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=ok')
      .send(JSON.stringify(tamperedSameIdEvent));
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ received: true, duplicate: true });

    expect(await prisma.stripeEvent.count({ where: { id: 'evt_dup_001' } })).toBe(1);
    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { stripeSubscriptionId: 'sub_idem_1' },
    });
    expect(sub.status).toBe('active'); // trialing -> active, NO canceled por el duplicado
    expect(sub.cancelAtPeriodEnd).toBe(true);
    expect(sub.periodEnd.getTime()).toBe(updatedEndSec * 1000);
  });

  it('4. invoice.payment_failed marca past_due sin borrar el acceso', async () => {
    const user = await createUser({
      email: 'pastdue@example.com',
      stripeCustomerId: 'cus_pastdue_1',
    });
    const periodStart = new Date(Date.now() - 5 * 86_400_000);
    const periodEnd = new Date(Date.now() + 25 * 86_400_000);

    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: 'active',
        source: 'stripe',
        stripeSubscriptionId: 'sub_pastdue_1',
        stripePriceId: STRIPE_PRICE_ID,
        periodStart,
        periodEnd,
      },
    });

    const event: Partial<Stripe.Event> = {
      id: 'evt_invoice_failed_1',
      type: 'invoice.payment_failed',
      data: {
        object: {
          id: 'in_001',
          customer: 'cus_pastdue_1',
          subscription: 'sub_pastdue_1',
        } as unknown as Stripe.Invoice,
      },
    };
    mockStripe.constructEvent.mockReturnValueOnce(event);

    const res = await api()
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=ok')
      .send(JSON.stringify(event));

    expect(res.status).toBe(200);

    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { stripeSubscriptionId: 'sub_pastdue_1' },
    });
    expect(sub.status).toBe('past_due');
    expect(sub.canceledAt).toBeNull();
    expect(sub.periodEnd.getTime()).toBe(periodEnd.getTime());

    const dbUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(dbUser.status).toBe('active');
  });

  it('5. customer.subscription.deleted marca canceled', async () => {
    const user = await createUser({
      email: 'deleted@example.com',
      stripeCustomerId: 'cus_del_1',
    });
    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: 'active',
        source: 'stripe',
        stripeSubscriptionId: 'sub_del_1',
        stripePriceId: STRIPE_PRICE_ID,
        periodStart: new Date(1_800_000_000 * 1000),
        periodEnd: new Date(1_802_592_000 * 1000),
      },
    });

    const canceledAtSec = 1_801_000_000;
    const event: Partial<Stripe.Event> = {
      id: 'evt_sub_deleted_1',
      type: 'customer.subscription.deleted',
      data: {
        object: {
          id: 'sub_del_1',
          customer: 'cus_del_1',
          status: 'canceled',
          cancel_at_period_end: false,
          canceled_at: canceledAtSec,
          current_period_start: 1_800_000_000,
          current_period_end: 1_802_592_000,
        } as unknown as Stripe.Subscription,
      },
    };
    mockStripe.constructEvent.mockReturnValueOnce(event);

    const res = await api()
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=ok')
      .send(JSON.stringify(event));

    expect(res.status).toBe(200);

    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { stripeSubscriptionId: 'sub_del_1' },
    });
    expect(sub.status).toBe('canceled');
    expect(sub.canceledAt?.getTime()).toBe(canceledAtSec * 1000);
  });

  it('6. checkout sin token responde 401; con suscripción active responde 409 y no crea sesión', async () => {
    const unauth = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/checkout',
    });
    expect(unauth.statusCode).toBe(401);

    const user = await createUser({
      email: 'active-checkout@example.com',
      stripeCustomerId: 'cus_already_1',
    });
    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: 'active',
        source: 'promo',
        periodStart: new Date(Date.now() - 86_400_000),
        periodEnd: new Date(Date.now() + 20 * 86_400_000),
      },
    });

    const res = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/checkout',
      headers: { authorization: `Bearer ${user.token}` },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: { code: 'CONFLICT' },
      subscription: {
        status: 'active',
        source: 'promo',
      },
    });
    expect(mockStripe.customersCreate).not.toHaveBeenCalled();
    expect(mockStripe.sessionsCreate).not.toHaveBeenCalled();
  });

  it('7. checkout sin customer crea uno en Stripe, lo guarda y devuelve url de Checkout Session', async () => {
    const user = await createUser({
      email: 'nocustomer@example.com',
      name: 'Ada Lovelace',
    });
    mockStripe.customersCreate.mockResolvedValueOnce({ id: 'cus_created_999' });
    mockStripe.sessionsCreate.mockResolvedValueOnce({
      id: 'cs_created_999',
      url: 'https://checkout.stripe.com/c/pay/cs_created_999',
    });

    const res = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/checkout',
      headers: { authorization: `Bearer ${user.token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      url: 'https://checkout.stripe.com/c/pay/cs_created_999',
    });

    expect(mockStripe.customersCreate).toHaveBeenCalledWith({
      email: 'nocustomer@example.com',
      name: 'Ada Lovelace',
      metadata: { userId: user.id },
    });
    expect(mockStripe.sessionsCreate).toHaveBeenCalledWith({
      mode: 'subscription',
      customer: 'cus_created_999',
      line_items: [{ price: STRIPE_PRICE_ID, quantity: 1 }],
      success_url: STRIPE_SUCCESS_URL,
      cancel_url: STRIPE_CANCEL_URL,
      client_reference_id: user.id,
      metadata: { userId: user.id },
      subscription_data: { metadata: { userId: user.id } },
    });

    const savedUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(savedUser.stripeCustomerId).toBe('cus_created_999');
  });

  it('8. cancelar con source=stripe llama a Stripe; si Stripe falla, la fila queda intacta', async () => {
    const user = await createUser({
      email: 'cancel-stripe@example.com',
      stripeCustomerId: 'cus_cancel_1',
    });
    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: 'active',
        source: 'stripe',
        stripeSubscriptionId: 'sub_cancel_1',
        stripePriceId: STRIPE_PRICE_ID,
        periodStart: new Date(Date.now() - 86_400_000),
        periodEnd: new Date(Date.now() + 29 * 86_400_000),
        cancelAtPeriodEnd: false,
      },
    });

    // Caso A: Stripe falla -> 502 y la fila local sigue intacta (cancelAtPeriodEnd = false)
    mockStripe.subscriptionsUpdate.mockRejectedValueOnce(new Error('Stripe API down'));

    const failedCancel = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/subscription/cancel',
      headers: { authorization: `Bearer ${user.token}` },
    });

    expect(failedCancel.statusCode).toBe(502);
    expect(mockStripe.subscriptionsUpdate).toHaveBeenCalledWith('sub_cancel_1', {
      cancel_at_period_end: true,
    });

    const untouched = await prisma.subscription.findUniqueOrThrow({
      where: { stripeSubscriptionId: 'sub_cancel_1' },
    });
    expect(untouched.cancelAtPeriodEnd).toBe(false);
    expect(untouched.status).toBe('active');

    // Caso B: Stripe responde OK -> actualiza cancelAtPeriodEnd desde la respuesta
    mockStripe.subscriptionsUpdate.mockResolvedValueOnce({
      id: 'sub_cancel_1',
      customer: 'cus_cancel_1',
      status: 'active',
      cancel_at_period_end: true,
    });

    const okCancel = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/subscription/cancel',
      headers: { authorization: `Bearer ${user.token}` },
    });

    expect(okCancel.statusCode).toBe(200);
    expect(okCancel.json().subscription).toMatchObject({
      status: 'active',
      source: 'stripe',
      cancelAtPeriodEnd: true,
    });

    const updated = await prisma.subscription.findUniqueOrThrow({
      where: { stripeSubscriptionId: 'sub_cancel_1' },
    });
    expect(updated.cancelAtPeriodEnd).toBe(true);
  });

  it('9. regresión: el cuerpo del webhook NO pasa por express.json y llega como Buffer raw exacto', async () => {
    // Formato con espacios/saltos que JSON.stringify(JSON.parse(...)) alteraría.
    const rawPayload = '{\n  "id":   "evt_raw_regression_1",\n  "type": "invoice.paid"\n}';
    let receivedPayload: unknown;

    mockStripe.constructEvent.mockImplementationOnce((payload: unknown) => {
      receivedPayload = payload;
      return {
        id: 'evt_raw_regression_1',
        type: 'invoice.paid',
        data: { object: {} },
      } as Stripe.Event;
    });

    const res = await api()
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=rawcheck')
      .send(rawPayload);

    expect(res.status).toBe(200);
    expect(Buffer.isBuffer(receivedPayload)).toBe(true);
    expect((receivedPayload as Buffer).toString('utf8')).toBe(rawPayload);
  });

  it('logger redacta claves sk_ y whsec_ en propiedades y valores de texto', () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString('utf8'));
        callback();
      },
    });
    const testLogger = pino(createLoggerOptions('info'), stream);

    testLogger.info(
      {
        stripeSecretKey: 'any-key-name-secret',
        stripeWebhookSecret: 'any-wh-secret',
        nested: {
          raw: 'token sk_live_51ABC123xyz and whsec_999ZZZ888',
        },
        err: new Error('falló con sk_test_secretValue99'),
      },
      'llamada fallida con whsec_inlineSecret11',
    );

    const output = chunks.join('');
    expect(output).not.toContain('any-key-name-secret');
    expect(output).not.toContain('any-wh-secret');
    expect(output).not.toContain('sk_live_51ABC123xyz');
    expect(output).not.toContain('whsec_999ZZZ888');
    expect(output).not.toContain('sk_test_secretValue99');
    expect(output).not.toContain('whsec_inlineSecret11');
    expect(output).toContain('[REDACTED]');
  });

  it('customer.subscription.updated traduce estados (trialing->active, unpaid->past_due) y resume sincroniza con Stripe', async () => {
    const user = await createUser({
      email: 'updated-sync@example.com',
      stripeCustomerId: 'cus_sync_1',
    });

    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: 'active',
        source: 'stripe',
        stripeSubscriptionId: 'sub_sync_1',
        stripePriceId: STRIPE_PRICE_ID,
        periodStart: new Date(1_800_000_000 * 1000),
        periodEnd: new Date(1_802_592_000 * 1000),
        cancelAtPeriodEnd: true,
      },
    });

    const unpaidEndSec = 1_805_184_000;
    const unpaidEvent: Partial<Stripe.Event> = {
      id: 'evt_unpaid_1',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_sync_1',
          customer: 'cus_sync_1',
          status: 'unpaid',
          cancel_at_period_end: true,
          current_period_start: 1_802_592_000,
          current_period_end: unpaidEndSec,
          items: { data: [{ price: { id: 'price_new_mxn' } }] },
        } as unknown as Stripe.Subscription,
      },
    };
    mockStripe.constructEvent.mockReturnValueOnce(unpaidEvent);

    const webhookRes = await api()
      .post('/billing/webhook')
      .set('Content-Type', 'application/json')
      .set('stripe-signature', 't=1,v1=ok')
      .send(JSON.stringify(unpaidEvent));
    expect(webhookRes.status).toBe(200);

    const sub = await prisma.subscription.findUniqueOrThrow({
      where: { stripeSubscriptionId: 'sub_sync_1' },
    });
    expect(sub.status).toBe('past_due');
    expect(sub.stripePriceId).toBe('price_new_mxn');
    expect(sub.periodEnd.getTime()).toBe(unpaidEndSec * 1000);

    mockStripe.subscriptionsUpdate.mockResolvedValueOnce({
      id: 'sub_sync_1',
      customer: 'cus_sync_1',
      status: 'past_due',
      cancel_at_period_end: false,
    });

    const resumeRes = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/subscription/resume',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(resumeRes.statusCode).toBe(200);
    expect(resumeRes.json().subscription.cancelAtPeriodEnd).toBe(false);
    expect(mockStripe.subscriptionsUpdate).toHaveBeenCalledWith('sub_sync_1', {
      cancel_at_period_end: false,
    });
  });
});

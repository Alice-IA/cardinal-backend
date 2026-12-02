import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/config/prisma';
import { buildControlPlaneApp } from '../src/control-plane/app';
import { hashPassword } from '../src/modules/auth/auth.service';
import {
  generatePromoCode,
  hashPromoCode,
  promoCodeHint,
} from '../src/modules/beta/beta.secrets';
import { api } from './helpers/client';
import { resetDb } from './helpers/db';
import { makeTicketDeps } from './helpers/ticket-deps';
import { signAccessToken } from './helpers/tokens';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * MS_PER_DAY;

const controlPlane = buildControlPlaneApp({
  ticketDeps: makeTicketDeps(),
});

async function createUser(options: {
  email: string;
  role?: 'user' | 'admin';
  verified?: boolean;
}): Promise<{ id: string; email: string; token: string }> {
  const user = await prisma.user.create({
    data: {
      email: options.email,
      passwordHash: await hashPassword('contrasena-segura-12345'),
      name: options.role === 'admin' ? 'Operador' : 'Usuario',
      role: options.role ?? 'user',
      status: 'active',
      emailVerifiedAt: options.verified === false ? null : new Date(),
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
});

describe('autenticación y autorización de /api/billing/* y /api/admin/payments*', () => {
  it('todos los endpoints nuevos devuelven 401 sin token', async () => {
    const fakeId = randomUUID();
    const calls = [
      { method: 'GET' as const, url: '/api/billing/subscription' },
      { method: 'POST' as const, url: '/api/billing/subscription/cancel' },
      { method: 'POST' as const, url: '/api/billing/subscription/resume' },
      { method: 'GET' as const, url: '/api/billing/payments' },
      { method: 'POST' as const, url: '/api/billing/payments', payload: {} },
      { method: 'GET' as const, url: '/api/billing/usage' },
      { method: 'POST' as const, url: '/api/billing/redeem', payload: { code: 'ABCD2345EFGH' } },
      { method: 'GET' as const, url: '/api/admin/payments' },
      { method: 'POST' as const, url: `/api/admin/payments/${fakeId}/approve` },
      { method: 'POST' as const, url: `/api/admin/payments/${fakeId}/reject` },
    ];

    for (const call of calls) {
      const res = await controlPlane.inject(call);
      expect(res.statusCode, `${call.method} ${call.url} debe devolver 401 sin token`).toBe(401);
      expect(res.json()).toMatchObject({ error: { code: 'TOKEN_INVALID' } });
    }
  });

  it('los tres endpoints de admin devuelven 403 con un usuario que no es admin', async () => {
    const user = await createUser({ email: 'normal@example.com', role: 'user' });
    const fakeId = randomUUID();

    const adminCalls = [
      { method: 'GET' as const, url: '/api/admin/payments' },
      { method: 'POST' as const, url: `/api/admin/payments/${fakeId}/approve` },
      { method: 'POST' as const, url: `/api/admin/payments/${fakeId}/reject` },
    ];

    for (const call of adminCalls) {
      const res = await controlPlane.inject({
        ...call,
        headers: { authorization: `Bearer ${user.token}` },
      });
      expect(res.statusCode, `${call.method} ${call.url} debe devolver 403`).toBe(403);
      expect(res.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    }
  });
});

describe('PublicUser extendido en login y register', () => {
  it('POST /auth/register y POST /auth/login incluyen role y emailVerifiedAt', async () => {
    const regRes = await api().post('/auth/register').send({
      email: 'forma@example.com',
      password: 'una-contrasena-larga-123',
      name: 'Forma',
    });
    expect(regRes.status).toBe(201);
    expect(regRes.body.user).toEqual({
      id: expect.any(String),
      email: 'forma@example.com',
      name: 'Forma',
      role: 'user',
      emailVerifiedAt: null,
    });

    const verifiedAt = new Date();
    await prisma.user.update({
      where: { id: regRes.body.user.id as string },
      data: { emailVerifiedAt: verifiedAt },
    });

    const loginRes = await api().post('/auth/login').send({
      email: 'forma@example.com',
      password: 'una-contrasena-larga-123',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.user).toEqual({
      id: regRes.body.user.id,
      email: 'forma@example.com',
      name: 'Forma',
      role: 'user',
      emailVerifiedAt: verifiedAt.toISOString(),
    });
  });
});

describe('suscripción: GET /api/billing/subscription, cancel, resume y usage', () => {
  it('GET /api/billing/subscription devuelve null para un usuario sin suscripción', async () => {
    const user = await createUser({ email: 'sinsub@example.com' });

    const res = await controlPlane.inject({
      method: 'GET',
      url: '/api/billing/subscription',
      headers: { authorization: `Bearer ${user.token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ subscription: null });
  });

  it('GET /api/billing/subscription calcula daysRemaining con el reloj del servidor y nunca devuelve negativo', async () => {
    const userFuture = await createUser({ email: 'futuro@example.com' });
    const now = Date.now();
    // 10 días y 12 horas en el futuro → 10 días completos.
    await prisma.subscription.create({
      data: {
        userId: userFuture.id,
        status: 'active',
        source: 'manual',
        periodStart: new Date(now - 5 * MS_PER_DAY),
        periodEnd: new Date(now + 10 * MS_PER_DAY + 12 * 60 * 60 * 1000),
      },
    });

    const futureRes = await controlPlane.inject({
      method: 'GET',
      url: '/api/billing/subscription',
      headers: { authorization: `Bearer ${userFuture.token}` },
    });
    expect(futureRes.statusCode).toBe(200);
    expect(futureRes.json().subscription).toMatchObject({
      status: 'active',
      source: 'manual',
      daysRemaining: 10,
      cancelAtPeriodEnd: false,
    });

    // periodEnd ya pasó hace 3 días → daysRemaining debe ser exactamente 0 (nunca negativo).
    const userExpired = await createUser({ email: 'expirado@example.com' });
    await prisma.subscription.create({
      data: {
        userId: userExpired.id,
        status: 'active',
        source: 'manual',
        periodStart: new Date(now - 33 * MS_PER_DAY),
        periodEnd: new Date(now - 3 * MS_PER_DAY),
      },
    });

    const expiredRes = await controlPlane.inject({
      method: 'GET',
      url: '/api/billing/subscription',
      headers: { authorization: `Bearer ${userExpired.token}` },
    });
    expect(expiredRes.statusCode).toBe(200);
    expect(expiredRes.json().subscription.daysRemaining).toBe(0);
  });

  it('cancel sobre suscripción activa marca cancelAtPeriodEnd y llamarlo dos veces es idempotente', async () => {
    const user = await createUser({ email: 'cancel@example.com' });
    const now = Date.now();
    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: 'active',
        source: 'manual',
        periodStart: new Date(now - MS_PER_DAY),
        periodEnd: new Date(now + 15 * MS_PER_DAY),
      },
    });

    const first = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/subscription/cancel',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().subscription.cancelAtPeriodEnd).toBe(true);

    const second = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/subscription/cancel',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().subscription).toMatchObject({
      status: 'active',
      cancelAtPeriodEnd: true,
    });

    // resume revierte la bandera
    const resumed = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/subscription/resume',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(resumed.statusCode).toBe(200);
    expect(resumed.json().subscription.cancelAtPeriodEnd).toBe(false);
  });

  it('cancel sin suscripción devuelve 409 y resume sin cancelación devuelve 409', async () => {
    const noSubUser = await createUser({ email: 'sin@example.com' });

    const cancelNoSub = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/subscription/cancel',
      headers: { authorization: `Bearer ${noSubUser.token}` },
    });
    expect(cancelNoSub.statusCode).toBe(409);

    const activeUser = await createUser({ email: 'activa@example.com' });
    const now = Date.now();
    await prisma.subscription.create({
      data: {
        userId: activeUser.id,
        status: 'active',
        source: 'manual',
        periodStart: new Date(now - MS_PER_DAY),
        periodEnd: new Date(now + 20 * MS_PER_DAY),
        cancelAtPeriodEnd: false,
      },
    });

    const resumeNotCanceled = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/subscription/resume',
      headers: { authorization: `Bearer ${activeUser.token}` },
    });
    expect(resumeNotCanceled.statusCode).toBe(409);
  });

  it('resume sobre una suscripción ya vencida devuelve 409', async () => {
    const now = Date.now();

    // Caso 1: status='active' y cancelAtPeriodEnd=true pero periodEnd ya venció.
    const expiredPeriodUser = await createUser({ email: 'vencida1@example.com' });
    await prisma.subscription.create({
      data: {
        userId: expiredPeriodUser.id,
        status: 'active',
        source: 'manual',
        periodStart: new Date(now - 35 * MS_PER_DAY),
        periodEnd: new Date(now - 5 * MS_PER_DAY),
        cancelAtPeriodEnd: true,
      },
    });

    const resExpiredPeriod = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/subscription/resume',
      headers: { authorization: `Bearer ${expiredPeriodUser.token}` },
    });
    expect(resExpiredPeriod.statusCode).toBe(409);
    expect(resExpiredPeriod.json()).toMatchObject({ error: { code: 'CONFLICT' } });

    // Caso 2: status='canceled' con cancelAtPeriodEnd=true.
    const canceledStatusUser = await createUser({ email: 'vencida2@example.com' });
    await prisma.subscription.create({
      data: {
        userId: canceledStatusUser.id,
        status: 'canceled',
        source: 'manual',
        periodStart: new Date(now - 35 * MS_PER_DAY),
        periodEnd: new Date(now - 5 * MS_PER_DAY),
        cancelAtPeriodEnd: true,
        canceledAt: new Date(now - 5 * MS_PER_DAY),
      },
    });

    const resCanceled = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/subscription/resume',
      headers: { authorization: `Bearer ${canceledStatusUser.token}` },
    });
    expect(resCanceled.statusCode).toBe(409);
  });

  it('GET /api/billing/usage devuelve { configured: false } y POST /api/billing/redeem reutiliza el canje', async () => {
    const user = await createUser({ email: 'redeem@example.com' });

    const usageRes = await controlPlane.inject({
      method: 'GET',
      url: '/api/billing/usage',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(usageRes.statusCode).toBe(200);
    expect(usageRes.json()).toEqual({ configured: false });

    const code = generatePromoCode();
    await prisma.promoCode.create({
      data: {
        codeHash: hashPromoCode(code),
        codeHint: promoCodeHint(code),
        email: user.email,
        maxRedemptions: 1,
        redemptions: 0,
        grantDays: 30,
        expiresAt: new Date(Date.now() + 7 * MS_PER_DAY),
      },
    });

    const redeemRes = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/redeem',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { code },
    });
    expect(redeemRes.statusCode).toBe(200);
    expect(redeemRes.json().status).toBe('active');
    expect(typeof redeemRes.json().periodEnd).toBe('string');
  });
});

describe('pagos manuales: /api/billing/payments y /api/admin/payments*', () => {
  it('POST /api/billing/payments crea pago, rechaza un segundo pending con 409 y limita a 5 en 24h con 429', async () => {
    const user = await createUser({ email: 'pagos@example.com' });

    // Validación Zod: monto fuera de rango o referencia vacía
    const invalidRes = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/payments',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { amountCents: 100_001, method: 'transfer', reference: 'SPEI-1' },
    });
    expect(invalidRes.statusCode).toBe(400);
    expect(invalidRes.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    // Primer pago válido → 201
    const first = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/payments',
      headers: { authorization: `Bearer ${user.token}` },
      payload: {
        amountCents: 29_900,
        method: 'transfer',
        reference: 'SPEI-REF-001',
        note: 'Pago de mayo',
      },
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().payment).toMatchObject({
      userId: user.id,
      amountCents: 29_900,
      currency: 'MXN',
      method: 'transfer',
      reference: 'SPEI-REF-001',
      note: 'Pago de mayo',
      status: 'pending',
    });

    // Segundo pending del mismo usuario → 409
    const secondPending = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/payments',
      headers: { authorization: `Bearer ${user.token}` },
      payload: {
        amountCents: 29_900,
        method: 'stripe_link',
        reference: 'STRIPE-002',
      },
    });
    expect(secondPending.statusCode).toBe(409);
    expect(secondPending.json()).toMatchObject({ error: { code: 'CONFLICT' } });

    // GET /api/billing/payments devuelve el pago del usuario
    const listRes = await controlPlane.inject({
      method: 'GET',
      url: '/api/billing/payments',
      headers: { authorization: `Bearer ${user.token}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().items).toHaveLength(1);

    // Rate limit 24h: si ya tiene 5 pagos en las últimas 24h (aunque rechazados), el 6º da 429.
    await prisma.paymentRequest.updateMany({
      where: { userId: user.id },
      data: { status: 'rejected' },
    });
    for (let i = 0; i < 4; i += 1) {
      await prisma.paymentRequest.create({
        data: {
          userId: user.id,
          amountCents: 10_000,
          method: 'transfer',
          reference: `REF-${i}`,
          status: 'rejected',
        },
      });
    }

    const sixth = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/payments',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { amountCents: 10_000, method: 'transfer', reference: 'REF-6' },
    });
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  });

  it('approve SIN suscripción previa crea una suscripción active de 30 días y aparece en GET /api/admin/payments', async () => {
    const admin = await createUser({ email: 'admin1@example.com', role: 'admin' });
    const user = await createUser({ email: 'nuevo@example.com' });

    const created = await controlPlane.inject({
      method: 'POST',
      url: '/api/billing/payments',
      headers: { authorization: `Bearer ${user.token}` },
      payload: { amountCents: 29_900, method: 'transfer', reference: 'SPEI-NEW' },
    });
    expect(created.statusCode).toBe(201);
    const paymentId = created.json().payment.id as string;

    const adminList = await controlPlane.inject({
      method: 'GET',
      url: '/api/admin/payments?status=pending&page=1&limit=10',
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(adminList.statusCode).toBe(200);
    expect(adminList.json().items).toHaveLength(1);
    expect(adminList.json().pagination).toEqual({ page: 1, limit: 10, total: 1, totalPages: 1 });

    const before = Date.now();
    const approved = await controlPlane.inject({
      method: 'POST',
      url: `/api/admin/payments/${paymentId}/approve`,
      headers: { authorization: `Bearer ${admin.token}` },
    });
    const after = Date.now();

    expect(approved.statusCode).toBe(200);
    const body = approved.json();
    expect(body.payment).toMatchObject({
      id: paymentId,
      status: 'approved',
      reviewedBy: admin.id,
    });
    expect(body.subscription).toMatchObject({
      status: 'active',
      source: 'manual',
      cancelAtPeriodEnd: false,
    });

    const sub = await prisma.subscription.findFirstOrThrow({ where: { userId: user.id } });
    expect(sub.periodStart.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(sub.periodStart.getTime()).toBeLessThanOrEqual(after + 1000);
    expect(sub.periodEnd.getTime() - sub.periodStart.getTime()).toBe(THIRTY_DAYS_MS);
  });

  it('approve extiende exactamente 30 días desde max(now, periodEnd) y limpia cancelAtPeriodEnd', async () => {
    const admin = await createUser({ email: 'admin2@example.com', role: 'admin' });

    // Caso A: suscripción activa con periodEnd en el futuro (10 días adelante) y cancelAtPeriodEnd=true
    const futureUser = await createUser({ email: 'ext-futuro@example.com' });
    const futurePeriodEnd = new Date(Date.now() + 10 * MS_PER_DAY);
    await prisma.subscription.create({
      data: {
        userId: futureUser.id,
        status: 'active',
        source: 'promo',
        periodStart: new Date(Date.now() - 20 * MS_PER_DAY),
        periodEnd: futurePeriodEnd,
        cancelAtPeriodEnd: true,
      },
    });
    const payA = await prisma.paymentRequest.create({
      data: {
        userId: futureUser.id,
        amountCents: 29_900,
        method: 'transfer',
        reference: 'REF-EXT-A',
      },
    });

    const resA = await controlPlane.inject({
      method: 'POST',
      url: `/api/admin/payments/${payA.id}/approve`,
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(resA.statusCode).toBe(200);
    const subA = await prisma.subscription.findFirstOrThrow({ where: { userId: futureUser.id } });
    expect(subA.periodEnd.getTime()).toBe(futurePeriodEnd.getTime() + THIRTY_DAYS_MS);
    expect(subA.cancelAtPeriodEnd).toBe(false);

    // Caso B: suscripción past_due con periodEnd en el pasado → extiende desde now + 30d
    const pastUser = await createUser({ email: 'ext-pasado@example.com' });
    await prisma.subscription.create({
      data: {
        userId: pastUser.id,
        status: 'past_due',
        source: 'manual',
        periodStart: new Date(Date.now() - 35 * MS_PER_DAY),
        periodEnd: new Date(Date.now() - 5 * MS_PER_DAY),
        cancelAtPeriodEnd: true,
      },
    });
    const payB = await prisma.paymentRequest.create({
      data: {
        userId: pastUser.id,
        amountCents: 29_900,
        method: 'stripe_link',
        reference: 'REF-EXT-B',
      },
    });

    const beforeB = Date.now();
    const resB = await controlPlane.inject({
      method: 'POST',
      url: `/api/admin/payments/${payB.id}/approve`,
      headers: { authorization: `Bearer ${admin.token}` },
    });
    const afterB = Date.now();

    expect(resB.statusCode).toBe(200);
    const subB = await prisma.subscription.findFirstOrThrow({ where: { userId: pastUser.id } });
    expect(subB.status).toBe('active');
    expect(subB.cancelAtPeriodEnd).toBe(false);
    expect(subB.periodEnd.getTime()).toBeGreaterThanOrEqual(beforeB + THIRTY_DAYS_MS - 1000);
    expect(subB.periodEnd.getTime()).toBeLessThanOrEqual(afterB + THIRTY_DAYS_MS + 1000);
  });

  it('approve dos veces sobre el mismo pago (secuencial y concurrente) no extiende dos veces y devuelve 409', async () => {
    const admin = await createUser({ email: 'admin3@example.com', role: 'admin' });
    const user = await createUser({ email: 'doble-approve@example.com' });
    const initialEnd = new Date(Date.now() + 5 * MS_PER_DAY);

    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: 'active',
        source: 'manual',
        periodStart: new Date(Date.now() - 25 * MS_PER_DAY),
        periodEnd: initialEnd,
      },
    });

    const pay = await prisma.paymentRequest.create({
      data: {
        userId: user.id,
        amountCents: 29_900,
        method: 'transfer',
        reference: 'REF-RACE',
      },
    });

    // Dos aprobaciones concurrentes: exactamente una gana (200) y la otra recibe 409.
    const [r1, r2] = await Promise.all([
      controlPlane.inject({
        method: 'POST',
        url: `/api/admin/payments/${pay.id}/approve`,
        headers: { authorization: `Bearer ${admin.token}` },
      }),
      controlPlane.inject({
        method: 'POST',
        url: `/api/admin/payments/${pay.id}/approve`,
        headers: { authorization: `Bearer ${admin.token}` },
      }),
    ]);

    expect([r1.statusCode, r2.statusCode].sort((a, b) => a - b)).toEqual([200, 409]);

    // Una tercera aprobación secuencial también devuelve 409.
    const r3 = await controlPlane.inject({
      method: 'POST',
      url: `/api/admin/payments/${pay.id}/approve`,
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(r3.statusCode).toBe(409);

    // La suscripción solo se extendió una vez (+30 días).
    const sub = await prisma.subscription.findFirstOrThrow({ where: { userId: user.id } });
    expect(sub.periodEnd.getTime()).toBe(initialEnd.getTime() + THIRTY_DAYS_MS);
  });

  it('reject pasa el pago a rejected y no modifica la suscripción', async () => {
    const admin = await createUser({ email: 'admin4@example.com', role: 'admin' });
    const user = await createUser({ email: 'reject@example.com' });
    const initialEnd = new Date(Date.now() + 12 * MS_PER_DAY);

    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: 'active',
        source: 'manual',
        periodStart: new Date(Date.now() - 18 * MS_PER_DAY),
        periodEnd: initialEnd,
        cancelAtPeriodEnd: true,
      },
    });

    const pay = await prisma.paymentRequest.create({
      data: {
        userId: user.id,
        amountCents: 29_900,
        method: 'transfer',
        reference: 'REF-FAKE',
      },
    });

    const res = await controlPlane.inject({
      method: 'POST',
      url: `/api/admin/payments/${pay.id}/reject`,
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().payment).toMatchObject({
      id: pay.id,
      status: 'rejected',
      reviewedBy: admin.id,
    });

    const sub = await prisma.subscription.findFirstOrThrow({ where: { userId: user.id } });
    expect(sub.periodEnd.getTime()).toBe(initialEnd.getTime());
    expect(sub.cancelAtPeriodEnd).toBe(true);

    // No se puede aprobar ni rechazar un pago ya rechazado
    const retryApprove = await controlPlane.inject({
      method: 'POST',
      url: `/api/admin/payments/${pay.id}/approve`,
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(retryApprove.statusCode).toBe(409);
  });
});

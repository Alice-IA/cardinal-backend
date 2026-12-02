import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../src/config/prisma';
import { buildControlPlaneApp } from '../src/control-plane/app';
import {
  APPLY_EMAIL_LIMIT,
  APPLY_IP_LIMIT,
  REGISTER_IP_LIMIT,
  RESEND_EMAIL_LIMIT,
  resetBetaRateLimits,
} from '../src/middlewares/beta-rate-limit.middleware';
import { hashPassword } from '../src/modules/auth/auth.service';
import {
  generateInvitationToken,
  generatePromoCode,
  hashInvitationToken,
  hashPromoCode,
  promoCodeHint,
} from '../src/modules/beta/beta.secrets';
import {
  resetEmailSender,
  setEmailSender,
  type EmailMessage,
  type EmailSender,
} from '../src/modules/email';
import { api, refreshCookieRaw } from './helpers/client';
import { resetDb, sqlState } from './helpers/db';
import { makeTicketDeps } from './helpers/ticket-deps';
import { signAccessToken } from './helpers/tokens';

class MemoryEmailSender implements EmailSender {
  readonly messages: EmailMessage[] = [];

  async send(msg: EmailMessage): Promise<void> {
    this.messages.push(msg);
  }

  clear(): void {
    this.messages.length = 0;
  }
}

const mail = new MemoryEmailSender();
const controlPlane = buildControlPlaneApp({
  ticketDeps: makeTicketDeps(),
  emailSender: mail,
});

function extractInviteToken(text: string): string {
  const match = /\?token=([A-Za-z0-9_-]+)/.exec(text);
  if (!match?.[1]) {
    throw new Error(`No se encontró token de invitación en el correo:\n${text}`);
  }
  return match[1];
}

function extractPromoCode(text: string): string {
  const match = /^\s+([23456789ABCDEFGHJKMNPQRSTUVWXYZ]{12})\s*$/m.exec(text);
  if (!match?.[1]) {
    throw new Error(`No se encontró código promocional en el correo:\n${text}`);
  }
  return match[1];
}

function extractVerificationCode(text: string): string {
  const match = /^\s+(\d{6})\s*$/m.exec(text);
  if (!match?.[1]) {
    throw new Error(`No se encontró código de verificación en el correo:\n${text}`);
  }
  return match[1];
}

async function createAdminAndToken(): Promise<{ id: string; token: string }> {
  const admin = await prisma.user.create({
    data: {
      email: 'admin@example.com',
      passwordHash: await hashPassword('admin-contrasena-segura-123'),
      name: 'Admin',
      role: 'admin',
      status: 'active',
      emailVerifiedAt: new Date(),
    },
  });
  const token = await signAccessToken(admin.id);
  return { id: admin.id, token };
}

async function approveFlowFor(email: string, adminToken: string): Promise<{
  applicationId: string;
  inviteToken: string;
  promoCode: string;
}> {
  const applyRes = await api().post('/beta/apply').send({ email, name: 'Usuario Beta' });
  expect(applyRes.status).toBe(202);

  const appRow = await prisma.betaApplication.findFirstOrThrow({
    where: { email: email.trim().toLowerCase() },
  });

  const beforeCount = mail.messages.length;
  const approveRes = await controlPlane.inject({
    method: 'POST',
    url: `/api/admin/applications/${appRow.id}/approve`,
    headers: { authorization: `Bearer ${adminToken}` },
  });
  expect(approveRes.statusCode).toBe(200);
  expect(mail.messages.length).toBe(beforeCount + 1);

  const inviteMsg = mail.messages[mail.messages.length - 1]!;
  return {
    applicationId: appRow.id,
    inviteToken: extractInviteToken(inviteMsg.text),
    promoCode: extractPromoCode(inviteMsg.text),
  };
}

beforeAll(async () => {
  await controlPlane.ready();
});

afterAll(async () => {
  resetEmailSender();
  await controlPlane.close();
});

beforeEach(async () => {
  await resetDb();
  resetBetaRateLimits();
  mail.clear();
  setEmailSender(mail);
});

describe('POST /beta/apply', () => {
  it('aplicar dos veces con el mismo correo deja una sola solicitud y la misma respuesta', async () => {
    const first = await api()
      .post('/beta/apply')
      .send({ email: 'ada@example.com', name: 'Ada', reason: 'Quiero probar Alice' });
    const second = await api()
      .post('/beta/apply')
      .send({ email: 'ada@example.com', name: 'Otro nombre' });

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(second.body).toEqual(first.body);

    const rows = await prisma.betaApplication.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.email).toBe('ada@example.com');
  });

  it('normaliza el correo: Jesus@ y jesus@ son la misma solicitud', async () => {
    const first = await api()
      .post('/beta/apply')
      .send({ email: '  Jesus@Example.COM  ', name: 'Jesus' });
    const second = await api()
      .post('/beta/apply')
      .send({ email: 'jesus@example.com' });

    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(second.body).toEqual(first.body);

    const rows = await prisma.betaApplication.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.email).toBe('jesus@example.com');
  });

  it('aplica rate limit por correo en /beta/apply', async () => {
    for (let i = 0; i < APPLY_EMAIL_LIMIT; i += 1) {
      const res = await api().post('/beta/apply').send({ email: 'spam@example.com' });
      expect(res.status).toBe(202);
    }

    const blocked = await api().post('/beta/apply').send({ email: 'SPAM@example.com' });
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('aplica rate limit por IP en /beta/apply', async () => {
    for (let i = 0; i < APPLY_IP_LIMIT; i += 1) {
      const res = await api().post('/beta/apply').send({ email: `user${i}@example.com` });
      expect(res.status).toBe(202);
    }

    const blocked = await api().post('/beta/apply').send({ email: 'extra@example.com' });
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('endpoints de operador /api/admin/applications*', () => {
  it('requireAdmin devuelve 401 sin token o con token inválido y 403 si el usuario no es admin', async () => {
    const noAuth = await controlPlane.inject({
      method: 'GET',
      url: '/api/admin/applications',
    });
    expect(noAuth.statusCode).toBe(401);

    const normalUser = await prisma.user.create({
      data: {
        email: 'user@example.com',
        passwordHash: 'hash',
        role: 'user',
        status: 'active',
      },
    });
    const userToken = await signAccessToken(normalUser.id);

    const forbiddenRes = await controlPlane.inject({
      method: 'GET',
      url: '/api/admin/applications?status=pending',
      headers: { authorization: `Bearer ${userToken}` },
    });
    expect(forbiddenRes.statusCode).toBe(403);
    expect(forbiddenRes.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
  });

  it('lista solicitudes paginadas filtradas por status e indica si tiene invitación', async () => {
    const { token: adminToken } = await createAdminAndToken();
    await api().post('/beta/apply').send({ email: 'pendiente@example.com', name: 'Pendiente' });
    await approveFlowFor('aprobado@example.com', adminToken);

    const pendingRes = await controlPlane.inject({
      method: 'GET',
      url: '/api/admin/applications?status=pending&page=1&limit=10',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(pendingRes.statusCode).toBe(200);
    const pendingBody = pendingRes.json();
    expect(pendingBody.items).toHaveLength(1);
    expect(pendingBody.items[0]).toMatchObject({
      email: 'pendiente@example.com',
      status: 'pending',
      hasInvitation: false,
      invitation: null,
    });
    expect(pendingBody.pagination).toEqual({ page: 1, limit: 10, total: 1, totalPages: 1 });

    const approvedRes = await controlPlane.inject({
      method: 'GET',
      url: '/api/admin/applications?status=approved',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(approvedRes.statusCode).toBe(200);
    const approvedBody = approvedRes.json();
    expect(approvedBody.items).toHaveLength(1);
    expect(approvedBody.items[0]).toMatchObject({
      email: 'aprobado@example.com',
      status: 'approved',
      hasInvitation: true,
    });
    expect(approvedBody.items[0].invitation.promoCodeHint).toHaveLength(4);
  });

  it('aprobar emite invitación y código; aprobar dos veces devuelve 409 y no emite un segundo', async () => {
    const { id: adminId, token: adminToken } = await createAdminAndToken();
    await api().post('/beta/apply').send({ email: 'ada@example.com', name: 'Ada' });
    const appRow = await prisma.betaApplication.findFirstOrThrow({
      where: { email: 'ada@example.com' },
    });

    const first = await controlPlane.inject({
      method: 'POST',
      url: `/api/admin/applications/${appRow.id}/approve`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(first.statusCode).toBe(200);
    const firstBody = first.json();
    expect(firstBody.application).toMatchObject({
      id: appRow.id,
      status: 'approved',
      decidedBy: adminId,
    });

    const second = await controlPlane.inject({
      method: 'POST',
      url: `/api/admin/applications/${appRow.id}/approve`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ error: { code: 'CONFLICT' } });

    expect(await prisma.invitation.count()).toBe(1);
    expect(await prisma.promoCode.count()).toBe(1);
    expect(mail.messages).toHaveLength(1);
    expect(mail.messages[0]?.to).toBe('ada@example.com');

    // El código promocional viaja una sola vez en promoCode.code y nunca se
    // guarda en claro en BD ni se devuelve en GET /api/admin/applications.
    const inv = await prisma.invitation.findFirstOrThrow();
    const promo = await prisma.promoCode.findFirstOrThrow();
    const rawToken = extractInviteToken(mail.messages[0]!.text);
    const rawPromo = extractPromoCode(mail.messages[0]!.text);
    expect(firstBody.promoCode.code).toBe(rawPromo);
    expect(inv.tokenHash).toBe(hashInvitationToken(rawToken));
    expect(promo.codeHash).toBe(hashPromoCode(rawPromo));
    expect(promo.codeHint).toBe(promoCodeHint(rawPromo));

    const listRes = await controlPlane.inject({
      method: 'GET',
      url: '/api/admin/applications?status=approved',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.body).not.toContain(rawPromo);
  });

  it('rechazar pasa a rejected, no emite invitación ni código y no envía correo', async () => {
    const { id: adminId, token: adminToken } = await createAdminAndToken();
    await api().post('/beta/apply').send({ email: 'rechazado@example.com' });
    const appRow = await prisma.betaApplication.findFirstOrThrow({
      where: { email: 'rechazado@example.com' },
    });

    const res = await controlPlane.inject({
      method: 'POST',
      url: `/api/admin/applications/${appRow.id}/reject`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().application).toMatchObject({
      id: appRow.id,
      status: 'rejected',
      decidedBy: adminId,
    });

    expect(await prisma.invitation.count()).toBe(0);
    expect(await prisma.promoCode.count()).toBe(0);
    expect(mail.messages).toHaveLength(0);

    // No se puede aprobar ni volver a rechazar una solicitud rechazada
    const retryApprove = await controlPlane.inject({
      method: 'POST',
      url: `/api/admin/applications/${appRow.id}/approve`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(retryApprove.statusCode).toBe(409);
  });
});

describe('POST /beta/register y verificación de correo', () => {
  it('registrar con token válido crea usuario sin verificar, marca invitación usada y no devuelve tokens', async () => {
    const { token: adminToken } = await createAdminAndToken();
    const { inviteToken } = await approveFlowFor('nueva@example.com', adminToken);

    const res = await api().post('/beta/register').send({
      token: inviteToken,
      password: 'una-contrasena-segura-123',
      name: 'Nueva',
    });

    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeUndefined();
    expect(refreshCookieRaw(res)).toBeUndefined();
    expect(res.body.user).toMatchObject({ email: 'nueva@example.com', name: 'Nueva' });

    const user = await prisma.user.findFirstOrThrow({ where: { email: 'nueva@example.com' } });
    expect(user.role).toBe('user');
    expect(user.status).toBe('active');
    expect(user.emailVerifiedAt).toBeNull();
    expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);

    const invitation = await prisma.invitation.findFirstOrThrow();
    expect(invitation.usedAt).not.toBeNull();

    // Correo 0 = invitación, Correo 1 = código de verificación
    expect(mail.messages).toHaveLength(2);
    expect(mail.messages[1]?.to).toBe('nueva@example.com');
    const code = extractVerificationCode(mail.messages[1]!.text);
    expect(code).toMatch(/^\d{6}$/);
  });

  it('registrar con token usado falla', async () => {
    const { token: adminToken } = await createAdminAndToken();
    const { inviteToken } = await approveFlowFor('usado@example.com', adminToken);

    const first = await api().post('/beta/register').send({
      token: inviteToken,
      password: 'una-contrasena-segura-123',
    });
    expect(first.status).toBe(201);

    const second = await api().post('/beta/register').send({
      token: inviteToken,
      password: 'otra-contrasena-segura-123',
    });
    expect(second.status).toBe(400);
    expect(second.body).toMatchObject({ error: { code: 'INVITATION_INVALID' } });
  });

  it('registrar con token vencido falla', async () => {
    const { token: adminToken } = await createAdminAndToken();
    const { inviteToken } = await approveFlowFor('vencido@example.com', adminToken);

    await prisma.invitation.updateMany({
      where: { email: 'vencido@example.com' },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const res = await api().post('/beta/register').send({
      token: inviteToken,
      password: 'una-contrasena-segura-123',
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'INVITATION_INVALID' } });
    expect(await prisma.user.findFirst({ where: { email: 'vencido@example.com' } })).toBeNull();
  });

  it('registrar con un correo distinto al de la invitación falla', async () => {
    const { token: adminToken } = await createAdminAndToken();
    const { inviteToken } = await approveFlowFor('invitado@example.com', adminToken);

    const res = await api().post('/beta/register').send({
      token: inviteToken,
      email: 'intruso@example.com',
      password: 'una-contrasena-segura-123',
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'INVITATION_INVALID' } });

    const invitation = await prisma.invitation.findFirstOrThrow({
      where: { email: 'invitado@example.com' },
    });
    expect(invitation.usedAt).toBeNull();
    expect(await prisma.user.findFirst({ where: { email: 'intruso@example.com' } })).toBeNull();
  });

  it('aplica rate limit por IP en POST /beta/register', async () => {
    for (let i = 0; i < REGISTER_IP_LIMIT; i += 1) {
      const res = await api().post('/beta/register').send({
        token: generateInvitationToken(),
        password: 'una-contrasena-segura-123',
      });
      expect(res.status).toBe(400);
    }

    const blocked = await api().post('/beta/register').send({
      token: generateInvitationToken(),
      password: 'una-contrasena-segura-123',
    });
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('el código de verificación incorrecto no activa la cuenta e incrementa attempts', async () => {
    const { token: adminToken } = await createAdminAndToken();
    const { inviteToken } = await approveFlowFor('verify@example.com', adminToken);

    await api().post('/beta/register').send({
      token: inviteToken,
      password: 'una-contrasena-segura-123',
    });

    const realCode = extractVerificationCode(mail.messages[1]!.text);
    const wrongCode = realCode === '000000' ? '111111' : '000000';

    const res = await api().post('/beta/verify-email').send({
      email: 'verify@example.com',
      code: wrongCode,
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'VERIFICATION_INVALID' } });

    const user = await prisma.user.findFirstOrThrow({ where: { email: 'verify@example.com' } });
    expect(user.emailVerifiedAt).toBeNull();

    const verification = await prisma.emailVerification.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(verification.attempts).toBe(1);
    expect(verification.consumedAt).toBeNull();
  });

  it('cinco códigos incorrectos invalidan la verificación (el código bueno deja de servir)', async () => {
    const { token: adminToken } = await createAdminAndToken();
    const { inviteToken } = await approveFlowFor('bruteforce@example.com', adminToken);

    await api().post('/beta/register').send({
      token: inviteToken,
      password: 'una-contrasena-segura-123',
    });

    const realCode = extractVerificationCode(mail.messages[1]!.text);
    const wrongCode = realCode === '999999' ? '888888' : '999999';

    for (let i = 0; i < 5; i += 1) {
      const attemptRes = await api().post('/beta/verify-email').send({
        email: 'bruteforce@example.com',
        code: wrongCode,
      });
      expect(attemptRes.status).toBe(400);
    }

    const user = await prisma.user.findFirstOrThrow({ where: { email: 'bruteforce@example.com' } });
    const verification = await prisma.emailVerification.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(verification.attempts).toBe(5);
    expect(verification.consumedAt).not.toBeNull();

    // Incluso enviando ahora el código correcto, la fila ya está invalidada.
    const sixth = await api().post('/beta/verify-email').send({
      email: 'bruteforce@example.com',
      code: realCode,
    });
    expect(sixth.status).toBe(400);
    const reloadedUser = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(reloadedUser.emailVerifiedAt).toBeNull();
  });

  it('resend invalida el código anterior, emite uno nuevo, responde genérico y limita a 3 por hora', async () => {
    const { token: adminToken } = await createAdminAndToken();
    const { inviteToken } = await approveFlowFor('resend@example.com', adminToken);

    await api().post('/beta/register').send({
      token: inviteToken,
      password: 'una-contrasena-segura-123',
    });
    const firstCode = extractVerificationCode(mail.messages[1]!.text);

    // Resend para cuenta inexistente devuelve exactamente la misma respuesta genérica.
    const ghostRes = await api()
      .post('/beta/verify-email/resend')
      .send({ email: 'noexiste@example.com' });
    expect(ghostRes.status).toBe(200);

    const resend1 = await api()
      .post('/beta/verify-email/resend')
      .send({ email: 'resend@example.com' });
    expect(resend1.status).toBe(200);
    expect(resend1.body).toEqual(ghostRes.body);

    const secondCode = extractVerificationCode(mail.messages[2]!.text);

    // El primer código quedó invalidado
    if (firstCode !== secondCode) {
      const oldAttempt = await api()
        .post('/beta/verify-email')
        .send({ email: 'resend@example.com', code: firstCode });
      expect(oldAttempt.status).toBe(400);
    }

    // Completamos el cupo de 3 resends por hora; el 4º devuelve 429
    for (let i = 1; i < RESEND_EMAIL_LIMIT; i += 1) {
      const r = await api()
        .post('/beta/verify-email/resend')
        .send({ email: 'resend@example.com' });
      expect(r.status).toBe(200);
    }

    const fourth = await api()
      .post('/beta/verify-email/resend')
      .send({ email: 'resend@example.com' });
    expect(fourth.status).toBe(429);
    expect(fourth.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });

    // El último código emitido funciona y activa la cuenta sin devolver tokens
    const latestCode = extractVerificationCode(mail.messages[mail.messages.length - 1]!.text);
    const verifyRes = await api().post('/beta/verify-email').send({
      email: 'resend@example.com',
      code: latestCode,
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.accessToken).toBeUndefined();
    expect(refreshCookieRaw(verifyRes)).toBeUndefined();
  });
});

describe('POST /billing/redeem y suscripciones', () => {
  it('canjear sin correo verificado falla con 403', async () => {
    const { token: adminToken } = await createAdminAndToken();
    const { inviteToken, promoCode } = await approveFlowFor('noverified@example.com', adminToken);

    const regRes = await api().post('/beta/register').send({
      token: inviteToken,
      password: 'una-contrasena-segura-123',
    });
    expect(regRes.status).toBe(201);

    const accessToken = await signAccessToken(regRes.body.user.id);
    const redeemRes = await api()
      .post('/billing/redeem')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ code: promoCode });

    expect(redeemRes.status).toBe(403);
    expect(redeemRes.body).toMatchObject({ error: { code: 'EMAIL_NOT_VERIFIED' } });
  });

  it('canjear con el código de otra persona falla con 400 genérico', async () => {
    const { token: adminToken } = await createAdminAndToken();
    const { promoCode: aliceCode } = await approveFlowFor('alice@example.com', adminToken);

    const bob = await prisma.user.create({
      data: {
        email: 'bob@example.com',
        passwordHash: 'hash',
        role: 'user',
        status: 'active',
        emailVerifiedAt: new Date(),
      },
    });
    const bobToken = await signAccessToken(bob.id);

    const wrongOwnerRes = await api()
      .post('/billing/redeem')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ code: aliceCode });

    const nonexistentRes = await api()
      .post('/billing/redeem')
      .set('Authorization', `Bearer ${bobToken}`)
      .send({ code: '222233334444' });

    expect(wrongOwnerRes.status).toBe(400);
    expect(nonexistentRes.status).toBe(400);
    // Respuesta idéntica: no revela cuál condición falló
    expect(wrongOwnerRes.body).toEqual(nonexistentRes.body);
  });

  it('canjear deja suscripción activa con periodo correcto y canjear dos veces falla', async () => {
    const { token: adminToken } = await createAdminAndToken();
    const { inviteToken, promoCode } = await approveFlowFor('completo@example.com', adminToken);

    // 1. Registro por invitación
    const regRes = await api().post('/beta/register').send({
      token: inviteToken,
      password: 'una-contrasena-segura-123',
      name: 'Usuario Completo',
    });
    expect(regRes.status).toBe(201);

    // 2. Verificación de correo
    const verifyCode = extractVerificationCode(mail.messages[1]!.text);
    const verifyRes = await api().post('/beta/verify-email').send({
      email: 'completo@example.com',
      code: verifyCode,
    });
    expect(verifyRes.status).toBe(200);

    // 3. Login real
    const loginRes = await api().post('/auth/login').send({
      email: 'completo@example.com',
      password: 'una-contrasena-segura-123',
    });
    expect(loginRes.status).toBe(200);
    const accessToken = loginRes.body.accessToken as string;

    // 4. Canje del código promocional
    const beforeRedeem = Date.now();
    const redeemRes = await api()
      .post('/billing/redeem')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ code: promoCode });
    const afterRedeem = Date.now();

    expect(redeemRes.status).toBe(200);
    expect(redeemRes.body.status).toBe('active');
    expect(typeof redeemRes.body.periodEnd).toBe('string');

    const user = await prisma.user.findFirstOrThrow({ where: { email: 'completo@example.com' } });
    const subscription = await prisma.subscription.findFirstOrThrow({
      where: { userId: user.id },
    });
    const promo = await prisma.promoCode.findFirstOrThrow({
      where: { email: 'completo@example.com' },
    });

    expect(subscription.status).toBe('active');
    expect(subscription.source).toBe('promo');
    expect(subscription.promoCodeId).toBe(promo.id);
    expect(promo.redemptions).toBe(1);

    const expectedMs = promo.grantDays * 24 * 60 * 60 * 1000;
    expect(subscription.periodStart.getTime()).toBeGreaterThanOrEqual(beforeRedeem - 1000);
    expect(subscription.periodStart.getTime()).toBeLessThanOrEqual(afterRedeem + 1000);
    expect(subscription.periodEnd.getTime() - subscription.periodStart.getTime()).toBe(expectedMs);
    expect(redeemRes.body.periodEnd).toBe(subscription.periodEnd.toISOString());

    // 5. Canjear el mismo código una segunda vez falla (400 genérico)
    const secondRedeem = await api()
      .post('/billing/redeem')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ code: promoCode });
    expect(secondRedeem.status).toBe(400);
    expect(secondRedeem.body).toMatchObject({ error: { code: 'PROMO_CODE_INVALID' } });
  });

  it('dos suscripciones vigentes para el mismo usuario chocan con el índice único parcial (y /billing/redeem devuelve 409 sin gastar el código)', async () => {
    const user = await prisma.user.create({
      data: {
        email: 'doble@example.com',
        passwordHash: 'hash',
        role: 'user',
        status: 'active',
        emailVerifiedAt: new Date(),
      },
    });
    const now = new Date();
    const thirtyDaysLater = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: 'active',
        source: 'promo',
        periodStart: now,
        periodEnd: thirtyDaysLater,
      },
    });

    // 1. Verificación directa del índice único parcial en Postgres (active + past_due)
    let dbError: unknown;
    try {
      await prisma.subscription.create({
        data: {
          userId: user.id,
          status: 'past_due',
          source: 'manual',
          periodStart: now,
          periodEnd: thirtyDaysLater,
        },
      });
    } catch (error) {
      dbError = error;
    }
    expect(dbError).toBeDefined();
    // Prisma envuelve la violación del índice en P2002 y no siempre expone el
    // SQLSTATE ni el nombre del índice; cualquiera de las tres señales vale.
    const prismaCode = (dbError as { code?: unknown } | null)?.code;
    expect(
      sqlState(dbError) === '23505' ||
        prismaCode === 'P2002' ||
        String(dbError).includes('subscriptions_one_active_per_user_key'),
    ).toBe(true);

    // 2. Verificación HTTP: canjear otro código válido con suscripción vigente responde 409
    //    y hace rollback del incremento de redemptions.
    const secondCode = generatePromoCode();
    const promo = await prisma.promoCode.create({
      data: {
        codeHash: hashPromoCode(secondCode),
        codeHint: promoCodeHint(secondCode),
        email: 'doble@example.com',
        maxRedemptions: 1,
        redemptions: 0,
        grantDays: 30,
        expiresAt: thirtyDaysLater,
      },
    });

    const token = await signAccessToken(user.id);
    const res = await api()
      .post('/billing/redeem')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: secondCode });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: 'CONFLICT' } });

    const reloadedPromo = await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } });
    expect(reloadedPromo.redemptions).toBe(0);
  });

  it('un código vencido falla con el mismo 400 genérico', async () => {
    const user = await prisma.user.create({
      data: {
        email: 'expiredpromo@example.com',
        passwordHash: 'hash',
        role: 'user',
        status: 'active',
        emailVerifiedAt: new Date(),
      },
    });

    const rawCode = generatePromoCode();
    await prisma.promoCode.create({
      data: {
        codeHash: hashPromoCode(rawCode),
        codeHint: promoCodeHint(rawCode),
        email: 'expiredpromo@example.com',
        maxRedemptions: 1,
        redemptions: 0,
        grantDays: 30,
        expiresAt: new Date(Date.now() - 10_000),
      },
    });

    const token = await signAccessToken(user.id);
    const res = await api()
      .post('/billing/redeem')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: rawCode });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: 'PROMO_CODE_INVALID' } });

    // Token falso tampoco confunde al registro
    const badTokenRes = await api().post('/beta/register').send({
      token: generateInvitationToken(),
      password: 'una-contrasena-segura-123',
    });
    expect(badTokenRes.status).toBe(400);
  });
});

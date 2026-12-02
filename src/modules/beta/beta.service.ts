import { Prisma } from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import {
  conflict,
  emailTaken,
  invitationInvalid,
  notFound,
  verificationInvalid,
} from '../../utils/errors';
import { hashPassword, type PublicUser } from '../auth/auth.service';
import {
  getEmailSender,
  renderInvitationEmail,
  renderVerificationEmail,
  type EmailSender,
} from '../email';
import type {
  AdminListApplicationsQuery,
  BetaApplyInput,
  BetaRegisterInput,
  ResendVerificationInput,
  VerifyEmailInput,
} from './beta.schema';
import {
  generateInvitationToken,
  generatePromoCode,
  generateVerificationCode,
  hashesEqual,
  hashInvitationToken,
  hashPromoCode,
  hashVerificationCode,
  INVITATION_TTL_DAYS,
  INVITATION_TTL_MS,
  PROMO_CODE_DEFAULT_GRANT_DAYS,
  PROMO_CODE_TTL_MS,
  promoCodeHint,
  VERIFICATION_MAX_ATTEMPTS,
  VERIFICATION_TTL_MINUTES,
  VERIFICATION_TTL_MS,
} from './beta.secrets';

export interface BetaEmailDeps {
  emailSender?: EmailSender;
  /** Base URL para el enlace de invitación (por defecto primer origen CORS). */
  inviteBaseUrl?: string;
}

const APPLY_GENERIC_MESSAGE =
  'Solicitud recibida. Si tu solicitud es aprobada, te enviaremos una invitación por correo.';

const RESEND_GENERIC_MESSAGE =
  'Si la cuenta existe y está pendiente de verificación, enviamos un nuevo código.';

function targetMatchesConstraint(
  target: unknown,
  indexName: string,
  expectedColumns: readonly string[] = [],
): boolean {
  if (typeof target === 'string') {
    return target === indexName;
  }
  if (Array.isArray(target)) {
    const items = target.filter((v): v is string => typeof v === 'string');
    if (items.includes(indexName)) {
      return true;
    }
    if (
      expectedColumns.length > 0 &&
      items.length === expectedColumns.length &&
      expectedColumns.every((col) => items.includes(col))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Comprueba que el error sea una violación de unicidad del índice esperado
 * (no de cualquier otro UNIQUE de la transacción).
 */
function isUniqueConstraintError(
  error: unknown,
  indexName: string,
  expectedColumns: readonly string[] = [],
): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    if (targetMatchesConstraint(error.meta?.target, indexName, expectedColumns)) {
      return true;
    }
    return error.message.includes(indexName);
  }
  return error instanceof Error && error.message.includes(indexName);
}

function buildInviteUrl(token: string, baseUrl?: string): string {
  const origin = (baseUrl ?? env.PUBLIC_PORTAL_URL).replace(/\/+$/, '');
  return `${origin}/beta/register?token=${encodeURIComponent(token)}`;
}

// ─────────────────────────────────────────────────────────────
// Flujo público (/beta/*)
// ─────────────────────────────────────────────────────────────

/**
 * Registra una solicitud de entrada a la beta.
 * Idempotente por correo normalizado: si ya existía, devuelve exactamente la
 * misma respuesta genérica sin revelar que el correo ya estaba registrado.
 */
export async function applyToBeta(input: BetaApplyInput): Promise<{ message: string }> {
  const existing = await prisma.betaApplication.findFirst({
    where: { email: { equals: input.email, mode: 'insensitive' } },
    select: { id: true },
  });

  if (existing) {
    return { message: APPLY_GENERIC_MESSAGE };
  }

  try {
    await prisma.betaApplication.create({
      data: {
        email: input.email,
        name: input.name ?? null,
        reason: input.reason ?? null,
      },
    });
  } catch (error) {
    // Carrera concurrente contra el índice funcional beta_applications_email_lower_key:
    // respondemos igual que en el caso normal para no filtrar existencia.
    if (!isUniqueConstraintError(error, 'beta_applications_email_lower_key', ['email'])) {
      throw error;
    }
  }

  return { message: APPLY_GENERIC_MESSAGE };
}

interface LockedInvitationRow {
  id: string;
  email: string;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface BetaRegisterResult {
  user: PublicUser;
  message: string;
}

/**
 * Crea la cuenta de un usuario invitado, marca la invitación como usada y
 * emite el código de verificación de 6 dígitos en la misma transacción.
 * No devuelve tokens: el usuario todavía tiene que verificar su correo.
 */
export async function registerWithInvitation(
  input: BetaRegisterInput,
  deps: BetaEmailDeps = {},
): Promise<BetaRegisterResult> {
  const tokenHash = hashInvitationToken(input.token);

  // Verificación rápida previa para no quemar argon2id con tokens inexistentes.
  const precheck = await prisma.invitation.findUnique({
    where: { tokenHash },
    select: { id: true, email: true, usedAt: true, expiresAt: true },
  });
  const nowPrecheck = new Date();
  if (
    !precheck ||
    precheck.usedAt !== null ||
    precheck.expiresAt.getTime() <= nowPrecheck.getTime() ||
    (input.email !== undefined && input.email !== precheck.email.toLowerCase())
  ) {
    throw invitationInvalid();
  }

  // Reutilizamos el helper argon2id de auth.service fuera del lock de BD.
  const passwordHash = await hashPassword(input.password);
  const verificationCode = generateVerificationCode();

  let createdUser: PublicUser;
  try {
    createdUser = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<LockedInvitationRow[]>`
        SELECT id,
               email,
               expires_at AS "expiresAt",
               used_at    AS "usedAt"
        FROM invitations
        WHERE token_hash = ${tokenHash}
        FOR UPDATE
      `;

      const invitation = rows[0];
      const now = new Date();
      if (!invitation) {
        throw invitationInvalid();
      }
      if (invitation.usedAt !== null) {
        throw invitationInvalid();
      }
      if (invitation.expiresAt.getTime() <= now.getTime()) {
        throw invitationInvalid();
      }

      const normalizedInviteEmail = invitation.email.trim().toLowerCase();
      if (input.email !== undefined && input.email !== normalizedInviteEmail) {
        throw invitationInvalid();
      }

      const user = await tx.user.create({
        data: {
          email: normalizedInviteEmail,
          passwordHash,
          name: input.name ?? null,
          role: 'user',
          status: 'active',
          emailVerifiedAt: null,
        },
      });

      await tx.invitation.update({
        where: { id: invitation.id },
        data: { usedAt: now },
      });

      const codeHash = hashVerificationCode(user.id, verificationCode);
      const verificationExpiresAt = new Date(now.getTime() + VERIFICATION_TTL_MS);

      await tx.emailVerification.create({
        data: {
          userId: user.id,
          codeHash,
          attempts: 0,
          expiresAt: verificationExpiresAt,
        },
      });

      return {
        id: user.id,
        email: user.email,
        name: user.name,
      };
    });
  } catch (error) {
    if (isUniqueConstraintError(error, 'users_email_lower_key', ['email'])) {
      throw emailTaken();
    }
    throw error;
  }

  const emailSender = deps.emailSender ?? getEmailSender();
  const rendered = renderVerificationEmail({
    name: createdUser.name,
    code: verificationCode,
    expiresInMinutes: VERIFICATION_TTL_MINUTES,
  });

  await emailSender.send({
    to: createdUser.email,
    subject: rendered.subject,
    text: rendered.text,
  });

  return {
    user: createdUser,
    message: 'Cuenta creada. Revisa tu correo para verificar tu dirección.',
  };
}

interface LockedVerificationRow {
  id: string;
  userId: string;
  codeHash: string;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
}

type VerifyOutcome = { status: 'verified' } | { status: 'invalid' };

/**
 * Verifica el código de 6 dígitos del usuario.
 *
 * Igual que en la rotación de refresh tokens, devolvemos un estado desde la
 * transacción en vez de lanzar en fallo: un throw haría ROLLBACK del incremento
 * de `attempts` y de la invalidación al llegar al 5º intento.
 */
export async function verifyEmail(input: VerifyEmailInput): Promise<{ message: string }> {
  const outcome = await prisma.$transaction<VerifyOutcome>(async (tx) => {
    const user = await tx.user.findFirst({
      where: { email: { equals: input.email, mode: 'insensitive' } },
      select: { id: true, emailVerifiedAt: true },
    });

    if (!user || user.emailVerifiedAt !== null) {
      return { status: 'invalid' };
    }

    const now = new Date();
    const rows = await tx.$queryRaw<LockedVerificationRow[]>`
      SELECT id,
             user_id     AS "userId",
             code_hash   AS "codeHash",
             attempts,
             expires_at  AS "expiresAt",
             consumed_at AS "consumedAt"
      FROM email_verifications
      WHERE user_id = ${user.id}::uuid
        AND consumed_at IS NULL
        AND expires_at > ${now}
      ORDER BY created_at DESC
      LIMIT 1
      FOR UPDATE
    `;

    const current = rows[0];
    if (!current || current.attempts >= VERIFICATION_MAX_ATTEMPTS) {
      return { status: 'invalid' };
    }

    const expectedHash = hashVerificationCode(user.id, input.code);
    if (!hashesEqual(current.codeHash, expectedHash)) {
      const nextAttempts = current.attempts + 1;
      await tx.emailVerification.update({
        where: { id: current.id },
        data: {
          attempts: nextAttempts,
          // Al llegar a 5 intentos fallidos se invalida la fila para impedir
          // cualquier reintento posterior con el código real.
          ...(nextAttempts >= VERIFICATION_MAX_ATTEMPTS ? { consumedAt: now } : {}),
        },
      });
      return { status: 'invalid' };
    }

    await tx.emailVerification.update({
      where: { id: current.id },
      data: { consumedAt: now },
    });

    await tx.user.update({
      where: { id: user.id },
      data: { emailVerifiedAt: now },
    });

    return { status: 'verified' };
  });

  if (outcome.status !== 'verified') {
    throw verificationInvalid();
  }

  return { message: 'Correo verificado correctamente.' };
}

/**
 * Invalida el código de verificación anterior y emite uno nuevo.
 * Devuelve siempre la misma respuesta genérica exista o no la cuenta.
 */
export async function resendVerificationEmail(
  input: ResendVerificationInput,
  deps: BetaEmailDeps = {},
): Promise<{ message: string }> {
  const user = await prisma.user.findFirst({
    where: { email: { equals: input.email, mode: 'insensitive' } },
    select: { id: true, email: true, name: true, emailVerifiedAt: true, status: true },
  });

  if (!user || user.emailVerifiedAt !== null || user.status !== 'active') {
    return { message: RESEND_GENERIC_MESSAGE };
  }

  const code = generateVerificationCode();
  const codeHash = hashVerificationCode(user.id, code);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + VERIFICATION_TTL_MS);

  await prisma.$transaction(async (tx) => {
    await tx.emailVerification.updateMany({
      where: { userId: user.id, consumedAt: null },
      data: { consumedAt: now },
    });

    await tx.emailVerification.create({
      data: {
        userId: user.id,
        codeHash,
        attempts: 0,
        expiresAt,
      },
    });
  });

  const emailSender = deps.emailSender ?? getEmailSender();
  const rendered = renderVerificationEmail({
    name: user.name,
    code,
    expiresInMinutes: VERIFICATION_TTL_MINUTES,
  });

  await emailSender.send({
    to: user.email,
    subject: rendered.subject,
    text: rendered.text,
  });

  return { message: RESEND_GENERIC_MESSAGE };
}

// ─────────────────────────────────────────────────────────────
// Flujo de operador (/api/admin/applications*)
// ─────────────────────────────────────────────────────────────

export interface AdminApplicationItem {
  id: string;
  email: string;
  name: string | null;
  reason: string | null;
  status: string;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
  hasInvitation: boolean;
  invitation: {
    id: string;
    expiresAt: string;
    usedAt: string | null;
    createdAt: string;
    promoCodeHint: string;
  } | null;
}

export interface AdminApplicationList {
  items: AdminApplicationItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export async function listApplications(
  query: AdminListApplicationsQuery,
): Promise<AdminApplicationList> {
  const where = query.status ? { status: query.status } : {};
  const skip = (query.page - 1) * query.limit;

  const [rows, total] = await Promise.all([
    prisma.betaApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: query.limit,
      include: {
        invitations: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            expiresAt: true,
            usedAt: true,
            createdAt: true,
            promoCode: {
              select: { codeHint: true },
            },
          },
        },
      },
    }),
    prisma.betaApplication.count({ where }),
  ]);

  const items: AdminApplicationItem[] = rows.map((row) => {
    const latestInvitation = row.invitations[0] ?? null;
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      reason: row.reason,
      status: row.status,
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      hasInvitation: latestInvitation !== null,
      invitation: latestInvitation
        ? {
            id: latestInvitation.id,
            expiresAt: latestInvitation.expiresAt.toISOString(),
            usedAt: latestInvitation.usedAt ? latestInvitation.usedAt.toISOString() : null,
            createdAt: latestInvitation.createdAt.toISOString(),
            promoCodeHint: latestInvitation.promoCode.codeHint,
          }
        : null,
    };
  });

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

interface LockedApplicationRow {
  id: string;
  email: string;
  name: string | null;
  status: string;
}

export interface ApproveApplicationResult {
  application: {
    id: string;
    email: string;
    status: string;
    decidedBy: string;
    decidedAt: string;
  };
  invitation: {
    id: string;
    expiresAt: string;
  };
  promoCode: {
    id: string;
    /**
     * Código en claro devuelto UNA sola vez en la aprobación para que el
     * operador pueda recuperarlo si el envío de correo falla. Nunca se guarda
     * en claro en la base ni se devuelve en ningún otro endpoint.
     */
    code: string;
    codeHint: string;
    grantDays: number;
    expiresAt: string;
  };
}

/**
 * Aprueba una solicitud en estado `pending`.
 * Usa `FOR UPDATE` para que dos aprobaciones concurrentes nunca emitan dos
 * invitaciones; la segunda siempre recibe 409 CONFLICT.
 */
export async function approveApplication(
  applicationId: string,
  adminUserId: string,
  deps: BetaEmailDeps = {},
): Promise<ApproveApplicationResult> {
  const rawToken = generateInvitationToken();
  const tokenHash = hashInvitationToken(rawToken);
  const rawPromoCode = generatePromoCode();
  const promoCodeHash = hashPromoCode(rawPromoCode);
  const codeHint = promoCodeHint(rawPromoCode);

  const committed = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedApplicationRow[]>`
      SELECT id, email, name, status
      FROM beta_applications
      WHERE id = ${applicationId}::uuid
      FOR UPDATE
    `;

    const application = rows[0];
    if (!application) {
      throw notFound('Solicitud no encontrada');
    }
    if (application.status !== 'pending') {
      throw conflict('La solicitud ya fue procesada');
    }

    const now = new Date();
    const normalizedEmail = application.email.trim().toLowerCase();
    const invitationExpiresAt = new Date(now.getTime() + INVITATION_TTL_MS);
    const promoExpiresAt = new Date(now.getTime() + PROMO_CODE_TTL_MS);

    const updatedApp = await tx.betaApplication.update({
      where: { id: application.id },
      data: {
        status: 'approved',
        decidedBy: adminUserId,
        decidedAt: now,
      },
    });

    const promoCode = await tx.promoCode.create({
      data: {
        codeHash: promoCodeHash,
        codeHint,
        email: normalizedEmail,
        maxRedemptions: 1,
        redemptions: 0,
        grantDays: PROMO_CODE_DEFAULT_GRANT_DAYS,
        expiresAt: promoExpiresAt,
      },
    });

    const invitation = await tx.invitation.create({
      data: {
        applicationId: application.id,
        email: normalizedEmail,
        tokenHash,
        promoCodeId: promoCode.id,
        expiresAt: invitationExpiresAt,
      },
    });

    return {
      application: updatedApp,
      invitation,
      promoCode,
      recipientEmail: normalizedEmail,
      recipientName: application.name,
    };
  });

  const emailSender = deps.emailSender ?? getEmailSender();
  const inviteUrl = buildInviteUrl(rawToken, deps.inviteBaseUrl);
  const rendered = renderInvitationEmail({
    name: committed.recipientName,
    inviteUrl,
    promoCode: rawPromoCode,
    expiresInDays: INVITATION_TTL_DAYS,
  });

  await emailSender.send({
    to: committed.recipientEmail,
    subject: rendered.subject,
    text: rendered.text,
  });

  return {
    application: {
      id: committed.application.id,
      email: committed.application.email,
      status: committed.application.status,
      decidedBy: committed.application.decidedBy!,
      decidedAt: committed.application.decidedAt!.toISOString(),
    },
    invitation: {
      id: committed.invitation.id,
      expiresAt: committed.invitation.expiresAt.toISOString(),
    },
    promoCode: {
      id: committed.promoCode.id,
      code: rawPromoCode,
      codeHint: committed.promoCode.codeHint,
      grantDays: committed.promoCode.grantDays,
      expiresAt: committed.promoCode.expiresAt.toISOString(),
    },
  };
}

export interface RejectApplicationResult {
  application: {
    id: string;
    email: string;
    status: string;
    decidedBy: string;
    decidedAt: string;
  };
}

/**
 * Rechaza una solicitud en estado `pending`. No emite invitación ni envía
 * correo.
 */
export async function rejectApplication(
  applicationId: string,
  adminUserId: string,
): Promise<RejectApplicationResult> {
  const updatedApp = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<LockedApplicationRow[]>`
      SELECT id, email, name, status
      FROM beta_applications
      WHERE id = ${applicationId}::uuid
      FOR UPDATE
    `;

    const application = rows[0];
    if (!application) {
      throw notFound('Solicitud no encontrada');
    }
    if (application.status !== 'pending') {
      throw conflict('La solicitud ya fue procesada');
    }

    const now = new Date();
    return tx.betaApplication.update({
      where: { id: application.id },
      data: {
        status: 'rejected',
        decidedBy: adminUserId,
        decidedAt: now,
      },
    });
  });

  return {
    application: {
      id: updatedApp.id,
      email: updatedApp.email,
      status: updatedApp.status,
      decidedBy: updatedApp.decidedBy!,
      decidedAt: updatedApp.decidedAt!.toISOString(),
    },
  };
}

export interface InvitationEmailParams {
  name?: string | null;
  inviteUrl: string;
  promoCode: string;
  expiresInDays: number;
}

export interface VerificationEmailParams {
  name?: string | null;
  code: string;
  expiresInMinutes: number;
}

export interface RenderedEmail {
  subject: string;
  text: string;
}

function greeting(name?: string | null): string {
  const clean = name?.trim();
  return clean ? `Hola ${clean},` : 'Hola,';
}

/**
 * Plantilla de invitación en texto plano: pensada para leerse bien en
 * cualquier cliente de correo sin depender de HTML.
 */
export function renderInvitationEmail(params: InvitationEmailParams): RenderedEmail {
  const daysLabel = params.expiresInDays === 1 ? '1 día' : `${params.expiresInDays} días`;

  const lines = [
    greeting(params.name),
    '',
    'Tu solicitud de acceso a la beta de Alice fue aprobada.',
    '',
    'Para activar tu cuenta, sigue estos pasos:',
    '',
    '1. Crea tu cuenta usando este enlace personal de invitación:',
    `   ${params.inviteUrl}`,
    '',
    '2. Verifica tu correo electrónico con el código de 6 dígitos que te',
    '   enviaremos al completar el registro.',
    '',
    '3. Una vez verificada tu cuenta, inicia sesión y canjea tu código',
    '   promocional de acceso:',
    '',
    `   ${params.promoCode}`,
    '',
    `Nota: este enlace de invitación es de un solo uso y vence en ${daysLabel}.`,
    'El código promocional está vinculado a tu correo electrónico.',
    '',
    'Si no solicitaste acceso a la beta, puedes ignorar este mensaje.',
    '',
    '— El equipo de Alice',
  ];

  return {
    subject: 'Tu invitación a la beta de Alice',
    text: lines.join('\n'),
  };
}

/**
 * Plantilla de código de verificación en texto plano.
 */
export function renderVerificationEmail(params: VerificationEmailParams): RenderedEmail {
  const minutesLabel =
    params.expiresInMinutes === 1 ? '1 minuto' : `${params.expiresInMinutes} minutos`;

  const lines = [
    greeting(params.name),
    '',
    'Usa el siguiente código para verificar tu correo electrónico:',
    '',
    `   ${params.code}`,
    '',
    `Este código vence en ${minutesLabel} y solo admite unos pocos intentos.`,
    '',
    'Si no creaste una cuenta en Alice, puedes ignorar este correo.',
    '',
    '— El equipo de Alice',
  ];

  return {
    subject: 'Tu código de verificación de Alice',
    text: lines.join('\n'),
  };
}

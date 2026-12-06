import { env } from '../../config/env';
import type { EmailSender } from './email.types';
import { FileEmailSender, type FileEmailSenderOptions } from './file-email.sender';
import { NullEmailSender } from './null-email.sender';
import { ResendEmailSender, type ResendEmailSenderOptions } from './resend-email.sender';

export type { EmailMessage, EmailSender } from './email.types';
export {
  FileEmailSender,
  type FileEmailSenderOptions,
  type WrittenEmailRecord,
} from './file-email.sender';
export { NullEmailSender } from './null-email.sender';
export {
  ResendEmailSender,
  type ResendEmailSenderOptions,
} from './resend-email.sender';
export {
  renderInvitationEmail,
  renderVerificationEmail,
  type InvitationEmailParams,
  type RenderedEmail,
  type VerificationEmailParams,
} from './templates';

export interface CreateEmailSenderOptions extends FileEmailSenderOptions, ResendEmailSenderOptions {
  transport?: 'file' | 'none' | 'resend';
}

/**
 * Selecciona la implementación según EMAIL_TRANSPORT.
 *   file   → escribe .json en disco (desarrollo y pruebas)
 *   resend → envía de verdad por la API de Resend
 *   none   → descarta los correos (tests que no los verifican)
 */
export function createEmailSender(options: CreateEmailSenderOptions = {}): EmailSender {
  const transport = options.transport ?? env.EMAIL_TRANSPORT;
  if (transport === 'none') {
    return new NullEmailSender();
  }
  if (transport === 'resend') {
    return new ResendEmailSender({
      apiKey: options.apiKey,
      from: options.from,
      endpoint: options.endpoint,
      fetchFn: options.fetchFn,
    });
  }
  return new FileEmailSender({
    dir: options.dir,
    from: options.from,
  });
}

let defaultEmailSender: EmailSender = createEmailSender();

/** Devuelve el EmailSender activo del proceso (configurable en tests). */
export function getEmailSender(): EmailSender {
  return defaultEmailSender;
}

/** Permite sustituir el EmailSender por defecto (útil en tests de Express). */
export function setEmailSender(sender: EmailSender): void {
  defaultEmailSender = sender;
}

/** Restaura el EmailSender construido desde `env.EMAIL_TRANSPORT`. */
export function resetEmailSender(): void {
  defaultEmailSender = createEmailSender();
}

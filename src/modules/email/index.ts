import { env } from '../../config/env';
import type { EmailSender } from './email.types';
import { FileEmailSender, type FileEmailSenderOptions } from './file-email.sender';
import { NullEmailSender } from './null-email.sender';

export type { EmailMessage, EmailSender } from './email.types';
export {
  FileEmailSender,
  type FileEmailSenderOptions,
  type WrittenEmailRecord,
} from './file-email.sender';
export { NullEmailSender } from './null-email.sender';
export {
  renderInvitationEmail,
  renderVerificationEmail,
  type InvitationEmailParams,
  type RenderedEmail,
  type VerificationEmailParams,
} from './templates';

export interface CreateEmailSenderOptions extends FileEmailSenderOptions {
  transport?: 'file' | 'none';
}

/** Selecciona la implementación según EMAIL_TRANSPORT (`file` | `none`). */
export function createEmailSender(options: CreateEmailSenderOptions = {}): EmailSender {
  const transport = options.transport ?? env.EMAIL_TRANSPORT;
  if (transport === 'none') {
    return new NullEmailSender();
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

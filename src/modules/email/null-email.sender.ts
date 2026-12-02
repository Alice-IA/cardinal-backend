import type { EmailMessage, EmailSender } from './email.types';

/**
 * Implementación sin efecto. Pensada para tests o entornos donde no interesa
 * escribir archivos ni enviar correos.
 */
export class NullEmailSender implements EmailSender {
  async send(_msg: EmailMessage): Promise<void> {
    // Intencionalmente vacío.
  }
}

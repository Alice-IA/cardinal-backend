/** Mensaje de correo electrónico saliente. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Contrato único de envío de correo. El resto de la app depende de esta
 * interfaz, nunca de una implementación concreta (archivo, SMTP, etc.).
 */
export interface EmailSender {
  send(msg: EmailMessage): Promise<void>;
}

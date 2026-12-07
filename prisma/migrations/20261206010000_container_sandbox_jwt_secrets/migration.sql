-- ─────────────────────────────────────────────────────────────
-- Secretos compartidos cifrados (AES-256-GCM) para firmar JWTs efímeros
-- HS256 por sandbox y por servicio.
--
-- `ws_secret_ciphertext` guarda el secreto compartido con el App Server
-- (audiencia "appserver") y `attach_secret_ciphertext` el del servicio de
-- adjuntos (audiencia "attach").
--
-- Ambas columnas son NULLABLE, sin default ni backfill: las escribirá el
-- aprovisionamiento (o `npm run sandbox:set-secret` mientras no exista
-- aprovisionamiento automatizado). Hoy un contenedor sin ellas hace que
-- POST /internal/credentials o POST /internal/attach-credentials devuelva
-- 404 SANDBOX_NOT_FOUND a propósito.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE "containers"
  ADD COLUMN "ws_secret_ciphertext" TEXT;

ALTER TABLE "containers"
  ADD COLUMN "attach_secret_ciphertext" TEXT;

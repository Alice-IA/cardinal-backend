-- ─────────────────────────────────────────────────────────────
-- Campos de aprovisionamiento VPS (Contabo) y virtual key de LiteLLM
-- en `containers`.
--
-- Todas las columnas son NULLABLE, sin default ni backfill: los
-- contenedores Docker previos las dejan en NULL.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE "containers"
  ADD COLUMN "litellm_key_id" TEXT;

ALTER TABLE "containers"
  ADD COLUMN "litellm_key_ciphertext" TEXT;

ALTER TABLE "containers"
  ADD COLUMN "instance_id" TEXT;

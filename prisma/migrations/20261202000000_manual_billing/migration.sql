-- ─────────────────────────────────────────────────────────────
-- manual-billing: cancelación al fin de periodo y cobro manual.
--
-- El usuario registra su comprobante de pago (transferencia o link);
-- el operador lo valida y la aprobación extiende o activa 30 días de
-- suscripción de forma atómica.
-- ─────────────────────────────────────────────────────────────

-- ── Cancelación programada en suscripciones ──────────────────
ALTER TABLE "subscriptions"
  ADD COLUMN "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false;

-- ── Solicitudes de pago manual ───────────────────────────────
CREATE TABLE "payment_requests" (
  "id"           UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id"      UUID NOT NULL,
  "amount_cents" INTEGER NOT NULL,
  "currency"     TEXT NOT NULL DEFAULT 'MXN',
  "method"       TEXT NOT NULL,
  "reference"    TEXT NOT NULL,
  "note"         TEXT,
  "status"       TEXT NOT NULL DEFAULT 'pending',
  "reviewed_by"  UUID,
  "reviewed_at"  TIMESTAMPTZ(6),
  "created_at"   TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"   TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "payment_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_requests_amount_cents_check" CHECK ("amount_cents" > 0),
  CONSTRAINT "payment_requests_method_check"
    CHECK ("method" IN ('transfer', 'stripe_link')),
  CONSTRAINT "payment_requests_status_check"
    CHECK ("status" IN ('pending', 'approved', 'rejected')),
  CONSTRAINT "payment_requests_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE INDEX "payment_requests_user_idx" ON "payment_requests" ("user_id");
CREATE INDEX "payment_requests_status_created_idx"
  ON "payment_requests" ("status", "created_at");

-- ─────────────────────────────────────────────────────────────
-- stripe-billing: columnas de Stripe en users/subscriptions y
-- tabla stripe_events para idempotencia de webhooks.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE "users"
  ADD COLUMN "stripe_customer_id" TEXT;

CREATE UNIQUE INDEX "users_stripe_customer_id_key"
  ON "users" ("stripe_customer_id");

ALTER TABLE "subscriptions"
  ADD COLUMN "stripe_subscription_id" TEXT,
  ADD COLUMN "stripe_price_id" TEXT;

CREATE UNIQUE INDEX "subscriptions_stripe_subscription_id_key"
  ON "subscriptions" ("stripe_subscription_id");

CREATE TABLE "stripe_events" (
  "id"           TEXT NOT NULL,
  "type"         TEXT NOT NULL,
  "processed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "stripe_events_pkey" PRIMARY KEY ("id")
);

-- ─────────────────────────────────────────────────────────────
-- beta-onboarding: entrada a la beta.
--
-- Solicitud pública → aprobación del operador → invitación con enlace y
-- código → verificación del correo → canje del código promocional.
--
-- Reglas que la base tiene que sostener por sí sola, sin confiar en el
-- código de la aplicación:
--   * un correo no puede tener dos solicitudes (índice funcional lower)
--   * un usuario no puede tener dos suscripciones vigentes (índice parcial)
--   * un código no se canjea más veces de las permitidas (CHECK)
--   * invitation y código de correo se guardan hasheados y con caducidad
-- ─────────────────────────────────────────────────────────────

-- ── Rol y estado del usuario ─────────────────────────────────
ALTER TABLE "users" ADD COLUMN "role" TEXT NOT NULL DEFAULT 'user';
ALTER TABLE "users" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active';

ALTER TABLE "users" ADD CONSTRAINT "users_role_check"
  CHECK ("role" IN ('user', 'admin'));
ALTER TABLE "users" ADD CONSTRAINT "users_status_check"
  CHECK ("status" IN ('active', 'suspended'));

-- ── Solicitudes de acceso ────────────────────────────────────
CREATE TABLE "beta_applications" (
  "id"         UUID NOT NULL DEFAULT gen_random_uuid(),
  "email"      TEXT NOT NULL,
  "name"       TEXT,
  "reason"     TEXT,
  "status"     TEXT NOT NULL DEFAULT 'pending',
  "decided_by" UUID,
  "decided_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "beta_applications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "beta_applications_status_check"
    CHECK ("status" IN ('pending', 'approved', 'rejected'))
);

-- Un correo, una solicitud. `lower()` porque JesusCendejas@ y jesuscendejas@
-- son la misma persona; un índice plano no lo veria.
CREATE UNIQUE INDEX "beta_applications_email_lower_key"
  ON "beta_applications" (lower("email"));
CREATE INDEX "beta_applications_status_idx" ON "beta_applications" ("status");

-- ── Codigos promocionales ────────────────────────────────────
CREATE TABLE "promo_codes" (
  "id"              UUID NOT NULL DEFAULT gen_random_uuid(),
  "code_hash"       TEXT NOT NULL,
  "code_hint"       TEXT NOT NULL,
  "email"           TEXT NOT NULL,
  "max_redemptions" INTEGER NOT NULL DEFAULT 1,
  "redemptions"     INTEGER NOT NULL DEFAULT 0,
  "grant_days"      INTEGER NOT NULL DEFAULT 30,
  "expires_at"      TIMESTAMPTZ(6) NOT NULL,
  "created_at"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "promo_codes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "promo_codes_max_redemptions_check" CHECK ("max_redemptions" >= 1),
  CONSTRAINT "promo_codes_redemptions_check"
    CHECK ("redemptions" >= 0 AND "redemptions" <= "max_redemptions"),
  CONSTRAINT "promo_codes_grant_days_check" CHECK ("grant_days" > 0)
);

CREATE UNIQUE INDEX "promo_codes_code_hash_key" ON "promo_codes" ("code_hash");
CREATE INDEX "promo_codes_email_idx" ON "promo_codes" ("email");

-- ── Invitaciones ─────────────────────────────────────────────
CREATE TABLE "invitations" (
  "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
  "application_id" UUID NOT NULL,
  "email"          TEXT NOT NULL,
  "token_hash"     TEXT NOT NULL,
  "promo_code_id"  UUID NOT NULL,
  "expires_at"     TIMESTAMPTZ(6) NOT NULL,
  "used_at"        TIMESTAMPTZ(6),
  "created_at"     TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "invitations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "invitations_application_id_fkey"
    FOREIGN KEY ("application_id") REFERENCES "beta_applications"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "invitations_promo_code_id_fkey"
    FOREIGN KEY ("promo_code_id") REFERENCES "promo_codes"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX "invitations_token_hash_key" ON "invitations" ("token_hash");
CREATE INDEX "invitations_application_idx" ON "invitations" ("application_id");
CREATE INDEX "invitations_email_idx" ON "invitations" ("email");

-- ── Suscripciones ────────────────────────────────────────────
CREATE TABLE "subscriptions" (
  "id"            UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id"       UUID NOT NULL,
  "status"        TEXT NOT NULL,
  "source"        TEXT NOT NULL,
  "period_start"  TIMESTAMPTZ(6) NOT NULL,
  "period_end"    TIMESTAMPTZ(6) NOT NULL,
  "promo_code_id" UUID,
  "canceled_at"   TIMESTAMPTZ(6),
  "created_at"    TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at"    TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "subscriptions_status_check"
    CHECK ("status" IN ('active', 'past_due', 'suspended', 'canceled')),
  CONSTRAINT "subscriptions_source_check"
    CHECK ("source" IN ('promo', 'manual', 'stripe')),
  CONSTRAINT "subscriptions_period_check" CHECK ("period_end" > "period_start"),
  CONSTRAINT "subscriptions_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION,
  CONSTRAINT "subscriptions_promo_code_id_fkey"
    FOREIGN KEY ("promo_code_id") REFERENCES "promo_codes"("id")
    ON DELETE SET NULL ON UPDATE NO ACTION
);

-- Una sola suscripcion vigente por usuario. `past_due` cuenta como vigente:
-- mientras corre el periodo de gracia el usuario sigue teniendo derecho.
CREATE UNIQUE INDEX "subscriptions_one_active_per_user_key"
  ON "subscriptions" ("user_id") WHERE "status" IN ('active', 'past_due');
CREATE INDEX "subscriptions_user_idx" ON "subscriptions" ("user_id");
CREATE INDEX "subscriptions_period_end_idx" ON "subscriptions" ("period_end");

-- ── Verificacion de correo ───────────────────────────────────
CREATE TABLE "email_verifications" (
  "id"          UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id"     UUID NOT NULL,
  "code_hash"   TEXT NOT NULL,
  "attempts"    INTEGER NOT NULL DEFAULT 0,
  "expires_at"  TIMESTAMPTZ(6) NOT NULL,
  "consumed_at" TIMESTAMPTZ(6),
  "created_at"  TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "email_verifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "email_verifications_attempts_check" CHECK ("attempts" >= 0),
  CONSTRAINT "email_verifications_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE INDEX "email_verifications_user_idx" ON "email_verifications" ("user_id");
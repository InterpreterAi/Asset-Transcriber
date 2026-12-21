import { runMigrations } from "stripe-replit-sync";
import { getStripeSync } from "./lib/stripeClient.js";
import { db, pool, resolvedDatabaseUrl, usersTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { hashPassword } from "./lib/password.js";
import app from "./app.js";
import { logger } from "./lib/logger.js";
import { logAuthEnvBootstrap } from "./lib/authEnv.js";
import { logSessionAndDatabaseStartupStatus } from "./lib/sessionStartupDiagnostics.js";
import { TRIAL_DAILY_LIMIT_MINUTES } from "./lib/trial-constants.js";
import { isOpenAiConfigured } from "./lib/ai-env.js";
import { logHetznerMachineTranslationStartupHint } from "./lib/hetzner-translate.js";
import { logHetznerCoreRouterStartupHint } from "./lib/hetzner-core-router.js";
import { backfillOpenSessionsHetznerMtLanes } from "./lib/hetzner-mt-db-routing.js";
import { isResendConfigured } from "./lib/resend-mail.js";
import { scheduleTrialReminderJob } from "./lib/trial-reminder-job.js";
import { scheduleOnboardingEmailJob } from "./lib/onboarding-email-job.js";
import { scheduleTrialActiveReminderJob } from "./lib/trial-active-reminder-job.js";
import { scheduleSecurityWatchJob } from "./lib/security-watch/job.js";
import { initInterpreterGlossaries } from "./lib/interpreter-glossary.js";
import { initProtectedTerms } from "./lib/protected-terms.js";
import { mirrorAllAdminGlossaryOnStartup } from "./lib/mirror-admin-glossary.js";
import { isTrialLoginBlocked } from "./lib/trial-login-block.js";
import { isGlobalAccessBlocked } from "./lib/global-access-block.js";
import { setPriority } from "node:os";

const rawPort =
  process.env["PORT"] ??
  process.env["RAILWAY_PORT"] ??
  process.env["HTTP_PLATFORM_PORT"] ??
  (process.env.NODE_ENV !== "production" ? "8787" : undefined);
if (!rawPort) {
  throw new Error(
    "PORT is not set. On Railway, use a Web service (PORT is injected automatically). " +
      "For local dev, omit NODE_ENV=production or set PORT (default 8787 in development).",
  );
}

const port = Number(rawPort);
if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// ── Schema migration on startup ───────────────────────────────────────────────
// Idempotent: adds any columns/tables that exist in the Drizzle schema but may
// be missing from an older production database.  Safe to run on every restart.
// On failure we throw (no silent "continuing anyway") so Railway logs show the real SQL error.
//
// The DB is shared with live traffic, so the single migration transaction can
// deadlock (pg 40P01): it holds the `users` lock from early ALTERs while
// waiting on `sessions`, and a concurrent request transaction holds the
// reverse. The migration is idempotent and rolls back cleanly, so deadlocks
// are simply retried with backoff.
async function migrateSchema() {
  const RETRYABLE_PG_CODES = new Set(["40P01" /* deadlock */, "55P03" /* lock timeout */]);
  const MAX_ATTEMPTS = 5;
  for (let attempt = 1; ; attempt++) {
    try {
      await migrateSchemaOnce();
      return;
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (attempt >= MAX_ATTEMPTS || !code || !RETRYABLE_PG_CODES.has(code)) throw err;
      const delayMs = 2000 * attempt;
      logger.warn(
        { pgCode: code, attempt, maxAttempts: MAX_ATTEMPTS, delayMs },
        "Startup schema migration hit a lock conflict — retrying",
      );
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function migrateSchemaOnce() {
  const client = await pool.connect();

  // `ALTER TABLE … ADD COLUMN IF NOT EXISTS` takes an AccessExclusiveLock even
  // when the column already exists. This DB is shared with live traffic, so a
  // boot-time transaction full of those no-op ALTERs queues behind (and
  // deadlocks with) request transactions. Guard each ALTER with a catalog
  // check (AccessShareLock only) so an up-to-date schema runs zero DDL.
  const ADD_COLUMN_RE = /ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+(\w+)/i;
  const run = async (sqlText: string): Promise<void> => {
    const m = ADD_COLUMN_RE.exec(sqlText);
    if (m) {
      const existing = await client.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
        [m[1]!.toLowerCase(), m[2]!.toLowerCase()],
      );
      if ((existing.rowCount ?? 0) > 0) return;
    }
    await client.query(sqlText);
  };

  try {
    logger.info("Running startup schema migration…");
    await run("BEGIN");

    try {
      // ── Core tables (Drizzle schema) — required on a fresh Railway Postgres. ──
      // This app does not use Prisma; schema is applied here on every boot (idempotent).
      await run(`
        CREATE TABLE IF NOT EXISTS users (
          id                     SERIAL PRIMARY KEY,
          username               TEXT NOT NULL UNIQUE,
          email                  TEXT UNIQUE,
          password_hash          TEXT NOT NULL,
          is_admin               BOOLEAN NOT NULL DEFAULT FALSE,
          is_active              BOOLEAN NOT NULL DEFAULT TRUE,
          email_verified         BOOLEAN NOT NULL DEFAULT FALSE,
          plan_type              TEXT NOT NULL DEFAULT 'trial',
          trial_started_at       TIMESTAMP NOT NULL DEFAULT NOW(),
          trial_ends_at          TIMESTAMP NOT NULL,
          daily_limit_minutes    INTEGER NOT NULL DEFAULT ${TRIAL_DAILY_LIMIT_MINUTES},
          minutes_used_today     REAL NOT NULL DEFAULT 0,
          total_minutes_used     REAL NOT NULL DEFAULT 0,
          total_sessions         INTEGER NOT NULL DEFAULT 0,
          last_usage_reset_at    TIMESTAMP NOT NULL DEFAULT NOW(),
          stripe_customer_id     TEXT,
          stripe_subscription_id TEXT,
          google_account_id      TEXT UNIQUE,
          last_activity          TIMESTAMP,
          two_factor_secret      TEXT,
          two_factor_enabled     BOOLEAN NOT NULL DEFAULT FALSE,
          trial_reminder_sent_at TIMESTAMP,
          created_at             TIMESTAMP NOT NULL DEFAULT NOW()
        )
      `);
      await run(`
        CREATE TABLE IF NOT EXISTS password_reset_tokens (
          id         SERIAL PRIMARY KEY,
          user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token      TEXT NOT NULL UNIQUE,
          expires_at TIMESTAMP NOT NULL,
          used_at    TIMESTAMP,
          created_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
      `);
      await run(`
        CREATE TABLE IF NOT EXISTS email_verification_tokens (
          id         SERIAL PRIMARY KEY,
          user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token      TEXT NOT NULL UNIQUE,
          expires_at TIMESTAMP NOT NULL,
          created_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
      `);
      await run(
        `CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user_id ON email_verification_tokens(user_id)`,
      );
      await run(`
        CREATE TABLE IF NOT EXISTS sessions (
          id                       SERIAL PRIMARY KEY,
          user_id                  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          started_at               TIMESTAMP NOT NULL DEFAULT NOW(),
          ended_at                 TIMESTAMP,
          duration_seconds         INTEGER,
          last_activity_at         TIMESTAMP,
          lang_pair                TEXT,
          audio_seconds_processed  INTEGER DEFAULT 0,
          soniox_cost              NUMERIC(10, 6) DEFAULT 0,
          translation_tokens       INTEGER DEFAULT 0,
          translation_cost         NUMERIC(10, 6) DEFAULT 0,
          total_session_cost       NUMERIC(10, 6) DEFAULT 0,
          hetzner_mt_manual_lane   SMALLINT,
          hetzner_mt_assigned_lane SMALLINT
        )
      `);
      await run(`
        CREATE TABLE IF NOT EXISTS feedback (
          id         SERIAL PRIMARY KEY,
          user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          rating     INTEGER NOT NULL,
          recommend  TEXT,
          comment    TEXT,
          source     TEXT,
          created_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
      `);
      await run(`ALTER TABLE feedback ADD COLUMN IF NOT EXISTS email TEXT`);

      // users table – columns added after initial release
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS two_factor_secret TEXT`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_activity TIMESTAMP`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_reminder_sent_at TIMESTAMP`);
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS requires_email_verification BOOLEAN NOT NULL DEFAULT FALSE`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS getting_started_email_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_expired_email_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_confirmation_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_reminder_12h_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_active_reminder_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS translation_architecture_update_email_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS stability_baseline_update_email_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS glossary_feature_announcement_email_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS promo_offer_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS starter_engine_trial_bonus_applied_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS starter_engine_trial_bonus_email_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS starter_engine_trial_reminder_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_canceled_email_sent_at TIMESTAMP`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS payment_receipt_last_invoice_id TEXT`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS daily_limit_reached_email_app_date TEXT`,
      );
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS paypal_subscription_id TEXT`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS paddle_customer_id TEXT`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS paddle_subscription_id TEXT`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_status TEXT`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_plan TEXT`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_started_at TIMESTAMP`);
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS subscription_period_ends_at TIMESTAMP`,
      );
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS default_lang_a TEXT NOT NULL DEFAULT 'en'`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS default_lang_b TEXT NOT NULL DEFAULT 'ar'`);
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS email_reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE`,
      );
      await run(
        `ALTER TABLE users ADD COLUMN IF NOT EXISTS account_deleted_at TIMESTAMP`,
      );
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS session_pay_currency TEXT`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS session_pay_amount REAL`);
      await run(`ALTER TABLE users ADD COLUMN IF NOT EXISTS session_pay_unit TEXT`);

      await run(`
        CREATE TABLE IF NOT EXISTS admin_activity_events (
          id          SERIAL PRIMARY KEY,
          event_type  TEXT NOT NULL,
          user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
          detail      TEXT,
          created_at  TIMESTAMP NOT NULL DEFAULT NOW()
        )
      `);

      await run(`
        CREATE TABLE IF NOT EXISTS trial_consumed_emails (
          email      TEXT PRIMARY KEY,
          created_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
      `);
      // Table retained for legacy DBs; trial gating no longer uses it (every signup gets a full trial).

      // sessions table – columns added after initial release
      await run(`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS lang_pair TEXT`);
      await run(`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS hetzner_mt_manual_lane SMALLINT`);
      await run(`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS hetzner_mt_assigned_lane SMALLINT`);

      // Tables that may not exist in older databases
      await run(`
      CREATE TABLE IF NOT EXISTS glossary_entries (
        id          SERIAL PRIMARY KEY,
        user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        term        TEXT NOT NULL,
        translation TEXT NOT NULL,
        created_at  TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
      await run(`ALTER TABLE glossary_entries ADD COLUMN IF NOT EXISTS enforce_mode TEXT NOT NULL DEFAULT 'strict'`);
      await run(`ALTER TABLE glossary_entries ADD COLUMN IF NOT EXISTS priority INTEGER NOT NULL DEFAULT 0`);
      await run(`ALTER TABLE glossary_entries ADD COLUMN IF NOT EXISTS source_language TEXT`);
      await run(`ALTER TABLE glossary_entries ADD COLUMN IF NOT EXISTS target_language TEXT`);
      await run(`
      CREATE UNIQUE INDEX IF NOT EXISTS glossary_entries_user_id_term_uidx
        ON glossary_entries (user_id, term)
    `);
      await run(`
      CREATE TABLE IF NOT EXISTS support_tickets (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        email      TEXT NOT NULL,
        subject    TEXT NOT NULL,
        message    TEXT NOT NULL,
        status     TEXT NOT NULL DEFAULT 'open',
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
      await run(`
      CREATE TABLE IF NOT EXISTS support_replies (
        id         SERIAL PRIMARY KEY,
        ticket_id  INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
        author_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
        is_admin   BOOLEAN NOT NULL DEFAULT FALSE,
        message    TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
      await run(`
      CREATE TABLE IF NOT EXISTS error_logs (
        id            SERIAL PRIMARY KEY,
        user_id       INTEGER REFERENCES users(id) ON DELETE SET NULL,
        session_id    TEXT,
        endpoint      TEXT NOT NULL,
        method        TEXT NOT NULL DEFAULT 'GET',
        status_code   INTEGER NOT NULL,
        error_type    TEXT NOT NULL,
        error_message TEXT,
        user_agent    TEXT,
        ip_address    TEXT,
        created_at    TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
      await run(`
      CREATE TABLE IF NOT EXISTS login_events (
        id             SERIAL PRIMARY KEY,
        user_id        INTEGER REFERENCES users(id) ON DELETE SET NULL,
        email          TEXT,
        ip_address     TEXT,
        user_agent     TEXT,
        success        BOOLEAN NOT NULL,
        failure_reason TEXT,
        is_2fa         BOOLEAN NOT NULL DEFAULT FALSE,
        created_at     TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);

      await run(`
      CREATE TABLE IF NOT EXISTS referrals (
        id               SERIAL PRIMARY KEY,
        referrer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        referred_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status           TEXT NOT NULL DEFAULT 'pending',
        sessions_count   INTEGER NOT NULL DEFAULT 0,
        created_at       TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
      // Legacy DBs created click-tracking referrals (referrer_id / registered_user_id). Migrate once.
      await run(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'referrals' AND column_name = 'referrer_id'
        ) AND NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'referrals' AND column_name = 'referrer_user_id'
        ) THEN
          ALTER TABLE referrals RENAME TO referrals_legacy_click_tracking;
          CREATE TABLE referrals (
            id               SERIAL PRIMARY KEY,
            referrer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            referred_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            status           TEXT NOT NULL DEFAULT 'pending',
            sessions_count   INTEGER NOT NULL DEFAULT 0,
            created_at       TIMESTAMP NOT NULL DEFAULT NOW()
          );
          INSERT INTO referrals (referrer_user_id, referred_user_id, status, sessions_count, created_at)
          SELECT
            referrer_id,
            registered_user_id,
            CASE WHEN COALESCE(has_started_session, false) THEN 'active' ELSE 'pending' END,
            CASE WHEN COALESCE(has_started_session, false) THEN 1 ELSE 0 END,
            COALESCE(registered_at, created_at, NOW())
          FROM referrals_legacy_click_tracking
          WHERE registered_user_id IS NOT NULL
            AND referrer_id IS NOT NULL
            AND referrer_id <> registered_user_id;
        END IF;
      END $$
    `);
      await run(`
      CREATE UNIQUE INDEX IF NOT EXISTS referrals_referred_user_id_uidx
        ON referrals (referred_user_id)
    `);

      // Session store table — connect-pg-simple; middleware also uses createTableIfMissing as fallback.
      await run(`
      CREATE TABLE IF NOT EXISTS user_sessions (
        sid    VARCHAR NOT NULL COLLATE "default",
        sess   JSON    NOT NULL,
        expire TIMESTAMP(6) NOT NULL,
        CONSTRAINT session_pkey PRIMARY KEY (sid) NOT DEFERRABLE INITIALLY IMMEDIATE
      )
    `);
      await run(`
      CREATE INDEX IF NOT EXISTS idx_session_expire ON user_sessions (expire)
    `);

      await run(`
      CREATE TABLE IF NOT EXISTS share_events (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        platform   TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
      await run(`
      CREATE INDEX IF NOT EXISTS idx_share_events_user ON share_events (user_id)
    `);

      // Security Watch — no FKs to users so first boot never locks the live users table.
      await run(`
      CREATE TABLE IF NOT EXISTS security_ip_sightings (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER NOT NULL,
        ip_address TEXT NOT NULL,
        user_agent TEXT,
        ua_hash    TEXT NOT NULL,
        first_seen TIMESTAMP NOT NULL DEFAULT NOW(),
        last_seen  TIMESTAMP NOT NULL DEFAULT NOW(),
        hits       INTEGER NOT NULL DEFAULT 1
      )
    `);
      await run(`
      CREATE UNIQUE INDEX IF NOT EXISTS security_ip_sightings_user_ip_ua_uidx
        ON security_ip_sightings (user_id, ip_address, ua_hash)
    `);
      await run(`
      CREATE INDEX IF NOT EXISTS security_ip_sightings_last_seen_idx ON security_ip_sightings (last_seen)
    `);
      await run(`
      CREATE TABLE IF NOT EXISTS security_ip_geo (
        ip           TEXT PRIMARY KEY,
        city         TEXT,
        region       TEXT,
        country      TEXT,
        org          TEXT,
        is_vpn       BOOLEAN NOT NULL DEFAULT FALSE,
        looked_up_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
      await run(`
      CREATE TABLE IF NOT EXISTS security_alerts (
        id                SERIAL PRIMARY KEY,
        pair_key          TEXT NOT NULL,
        older_user_id     INTEGER NOT NULL,
        newer_user_id     INTEGER NOT NULL,
        score             INTEGER NOT NULL,
        confidence        TEXT NOT NULL,
        status            TEXT NOT NULL DEFAULT 'open',
        report            JSONB NOT NULL,
        first_detected_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at        TIMESTAMP NOT NULL DEFAULT NOW(),
        emailed_at        TIMESTAMP,
        resolved_at       TIMESTAMP
      )
    `);
      await run(`
      CREATE UNIQUE INDEX IF NOT EXISTS security_alerts_pair_key_uidx ON security_alerts (pair_key)
    `);

      // SET DEFAULT also takes AccessExclusiveLock — skip when already correct.
      const dailyDefault = await client.query<{ column_default: string | null }>(
        `SELECT column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'daily_limit_minutes'`,
      );
      if (dailyDefault.rows[0]?.column_default !== String(TRIAL_DAILY_LIMIT_MINUTES)) {
        await run(
          `ALTER TABLE users ALTER COLUMN daily_limit_minutes SET DEFAULT ${TRIAL_DAILY_LIMIT_MINUTES}`,
        );
      }

      await run(
        `UPDATE users SET plan_type = 'platinum' WHERE plan_type = 'unlimited'`,
      );
      await run(
        `UPDATE users SET subscription_plan = 'platinum' WHERE subscription_plan = 'unlimited'`,
      );

      // Paid tiers: repair missing billing calendar fields (webhooks often omit timestamps).
      await run(`
        UPDATE users
        SET subscription_started_at = created_at
        WHERE subscription_started_at IS NULL
          AND plan_type NOT IN ('trial', 'trial-openai', 'trial-libre')
          AND (
            LOWER(TRIM(COALESCE(subscription_status, ''))) IN ('active', 'trialing')
            OR (subscription_plan IS NOT NULL AND TRIM(subscription_plan) <> '')
            OR (paypal_subscription_id IS NOT NULL AND TRIM(paypal_subscription_id) <> '')
            OR (stripe_subscription_id IS NOT NULL AND TRIM(stripe_subscription_id) <> '')
          )
      `);
      await run(`
        UPDATE users
        SET subscription_period_ends_at = subscription_started_at + INTERVAL '30 days'
        WHERE subscription_period_ends_at IS NULL
          AND subscription_started_at IS NOT NULL
          AND plan_type NOT IN ('trial', 'trial-openai', 'trial-libre')
      `);

      // Do NOT rewrite daily_limit_minutes on boot.
      // Admin-set caps (e.g. Professional at 12h) must stick across deploys.
      // Plan defaults apply only on new signup / PayPal activation / explicit admin plan change.

      await run("COMMIT");
      logger.info("Startup schema migration complete");
    } catch (err) {
      try {
        await run("ROLLBACK");
      } catch {
        /* ignore */
      }
      const code = (err as { code?: string })?.code;
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[FATAL] Startup schema migration failed:", msg, code ? `(pg ${code})` : "");
      console.error(err);
      logger.error({ err, pgCode: code }, "Startup schema migration failed");
      throw err;
    }
  } finally {
    client.release();
  }
}

/** Refuse to serve if Postgres or core tables are unusable — avoids opaque HTTP 500 on every /api/auth call. */
async function requireDatabaseReadyForApi(): Promise<void> {
  try {
    await pool.query("SELECT 1");
  } catch (err) {
    console.error("[FATAL] Postgres not reachable (SELECT 1 failed). Check DATABASE_URL on this Railway service.");
    console.error(err);
    throw err;
  }
  const usersReg = await pool.query<{ r: string | null }>(
    `SELECT to_regclass('public.users') AS r`,
  );
  const sessionsReg = await pool.query<{ r: string | null }>(
    `SELECT to_regclass('public.sessions') AS r`,
  );
  if (!usersReg.rows[0]?.r || !sessionsReg.rows[0]?.r) {
    const msg =
      "Core tables missing after migration: public.users and/or public.sessions. " +
      "See earlier [FATAL] migrate logs for the SQL error.";
    console.error(`[FATAL] ${msg}`);
    throw new Error(msg);
  }
  try {
    await pool.query("SELECT id FROM users LIMIT 1");
  } catch (err) {
    console.error(
      "[FATAL] public.users exists but is not readable — wrong schema, RLS, or permissions?",
    );
    console.error(err);
    throw err;
  }
  logger.info("Startup: database readiness check passed (users + sessions)");
}

// ── Stale session cleanup on startup ─────────────────────────────────────────
async function clearStaleSessions() {
  // Deploy restarts used to mass-close every open billing row older than 60s.
  // Interpreters were still talking; admin went blind. Leave open rows in place.
  logger.info("Startup: leaving open billing sessions in place so live interpreters stay on the admin board");
}

// ── Stripe initialization (graceful — server still starts if Stripe not connected) ──
async function initStripe() {
  if (!process.env.STRIPE_SECRET_KEY) {
    logger.warn("STRIPE_SECRET_KEY not set; Stripe features disabled until integration is connected");
    return;
  }

  try {
    logger.info("Initializing Stripe schema…");
    await runMigrations({ databaseUrl: resolvedDatabaseUrl });
    logger.info("Stripe schema ready");

    const stripeSync = await getStripeSync();

    const webhookBaseUrl = `https://${process.env.REPLIT_DOMAINS?.split(",")[0] ?? "localhost"}`;
    const webhook = await stripeSync.findOrCreateManagedWebhook(
      `${webhookBaseUrl}/api/stripe/webhook`
    );
    logger.info({ webhookUrl: webhook.url }, "Stripe webhook configured");

    stripeSync.syncBackfill()
      .then(() => logger.info("Stripe backfill complete"))
      .catch((err) => logger.error({ err }, "Stripe backfill error"));
  } catch (err) {
    logger.error({ err }, "Stripe init failed — Stripe features will be unavailable");
  }
}

// ── Ensure at least one admin exists; apply ADMIN_PASSWORD to every admin row ─
// Password sync never changes plan_type or daily_limit_minutes.
// Existing admins stay on Trial Soniox X; the daily hour cap is whatever was last saved.
async function ensureAdminUser() {
  try {
    const adminPassword = process.env.ADMIN_PASSWORD?.trim();
    const adminEmail = (process.env.ADMIN_EMAIL || "admin@interpreterai.com").trim().toLowerCase();

    const adminRows = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.isAdmin, true));

    if (adminRows.length === 0) {
      if (!adminPassword) {
        logger.warn(
          "No user with isAdmin=true and ADMIN_PASSWORD is unset; cannot bootstrap admin. " +
            "Set ADMIN_PASSWORD on the running Railway service and redeploy.",
        );
        return;
      }
      const passwordHash = await hashPassword(adminPassword);
      const now = new Date();
      await db.insert(usersTable).values({
        username: "admin",
        email: adminEmail,
        passwordHash,
        isAdmin: true,
        isActive: true,
        emailVerified: true,
        planType: "trial-soniox-x",
        trialStartedAt: now,
        trialEndsAt: new Date("2099-12-31"),
        dailyLimitMinutes: TRIAL_DAILY_LIMIT_MINUTES,
        minutesUsedToday: 0,
        totalMinutesUsed: 0,
        totalSessions: 0,
        lastUsageResetAt: now,
      });
      logger.info({ email: adminEmail }, "Admin user created on Trial Soniox X (no admin existed)");
      return;
    }

    if (adminPassword) {
      const passwordHash = await hashPassword(adminPassword);
      const updated = await db
        .update(usersTable)
        .set({
          passwordHash,
          isActive: true,
        })
        .where(eq(usersTable.isAdmin, true))
        .returning({ id: usersTable.id });
      logger.info(
        { updatedAdminCount: updated.length },
        "ADMIN_PASSWORD applied to all isAdmin users (plan and daily hours left unchanged)",
      );
    }

    // Keep admin accounts on Trial Soniox X. Never rewrite daily_limit_minutes —
    // that value is whatever was last saved in the admin user editor.
    const pinned = await db
      .update(usersTable)
      .set({ planType: "trial-soniox-x", isActive: true })
      .where(and(
        eq(usersTable.isAdmin, true),
        sql`${usersTable.planType} is distinct from 'trial-soniox-x'`,
      ))
      .returning({ id: usersTable.id });
    if (pinned.length > 0) {
      logger.info(
        { pinnedAdminCount: pinned.length },
        "Admin accounts set back to trial-soniox-x; daily hours were not changed",
      );
    }
  } catch (err) {
    logger.error({ err }, "Failed to ensure admin user");
  }
}

async function main() {
  logAuthEnvBootstrap();
  initInterpreterGlossaries();
  initProtectedTerms();
  await migrateSchema();
  await requireDatabaseReadyForApi();
  // Do not run a startup UPDATE that touches trial users' daily_limit_minutes or trial dates.
  // Existing accounts keep whatever `trial_started_at` / `trial_ends_at` / limits are already stored
  // (e.g. 7- vs 14-day cohorts). New trials are set only in auth/signup paths.
  await logSessionAndDatabaseStartupStatus();
  await clearStaleSessions();
  await backfillOpenSessionsHetznerMtLanes();
  await ensureAdminUser();
  await mirrorAllAdminGlossaryOnStartup();
  await initStripe();

  if (isTrialLoginBlocked()) {
    logger.warn(
      "TRIAL_LOGIN_BLOCKED is enabled: trial-like users cannot sign in or sign up; " +
        "existing trial sessions are cleared on the next API request. Paid plans and admins are not blocked.",
    );
  }
  if (isGlobalAccessBlocked()) {
    logger.warn(
      "GLOBAL_ACCESS_BLOCKED is enabled: all /api routes are blocked and active sessions are dropped.",
    );
  }

  app.listen(port, (err) => {
    if (err) {
      logger.error({ err }, "Error listening on port");
      process.exit(1);
    }
    logger.info({ port }, "Server listening");
    if (process.env.API_OS_PROCESS_PRIORITY === "high" && process.platform !== "win32") {
      const raw = process.env.API_OS_NICE?.trim() ?? "-8";
      const nice = Number.parseInt(raw, 10);
      const n = Number.isFinite(nice) && nice >= -20 && nice <= 19 ? nice : -8;
      try {
        setPriority(n);
        logger.info({ nice: n }, "OS scheduling priority raised for API process (API_OS_PROCESS_PRIORITY=high)");
      } catch (err) {
        logger.warn(
          { err, nice: n },
          "API_OS_PROCESS_PRIORITY=high but setPriority failed (may need CAP_SYS_NICE or appropriate ulimit)",
        );
      }
    }
    if (!isOpenAiConfigured()) {
      logger.error(
        "OPENAI_API_KEY (or AI_INTEGRATIONS_OPENAI_BASE_URL + AI_INTEGRATIONS_OPENAI_API_KEY) is missing. " +
          "Live transcription may work via Soniox but POST /api/transcription/translate will return 503 — users see transcript only.",
      );
    }
    logHetznerMachineTranslationStartupHint();
    logHetznerCoreRouterStartupHint();
    scheduleSecurityWatchJob();
    // Scheduled Resend jobs — skip when key missing/placeholder so local boot stays quiet.
    if (!isResendConfigured()) {
      if (process.env.NODE_ENV === "production") {
        logger.warn(
          "RESEND_API_KEY is not set — verification, password reset, support, and scheduled onboarding/trial emails will not send until it is configured.",
        );
      }
      return;
    }
    scheduleTrialReminderJob();
    scheduleOnboardingEmailJob();
    scheduleTrialActiveReminderJob();
  });
}

void main().catch((err) => {
  logger.error({ err }, "Fatal startup error");
  process.exit(1);
});

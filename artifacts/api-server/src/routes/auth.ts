import { Router, type Request, type Response } from "express";
import {
  db,
  usersTable,
  loginEventsTable,
  passwordResetTokensTable,
  emailVerificationTokensTable,
  sessionsTable,
  referralsTable,
  type User,
} from "@workspace/db";
import { and, eq, or, gte, inArray, sql } from "drizzle-orm";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { requireAuth } from "../middlewares/requireAuth.js";
import {
  getBillableMinutesUsedToday,
  getUserWithResetCheck,
  buildUserInfo,
  touchActivity,
  isTrialLikePlanType,
} from "../lib/usage.js";
import { logger } from "../lib/logger.js";
import { sendTelegramNotification } from "../lib/telegram.js";
import { sendPasswordResetEmail } from "../lib/email.js";
import {
  sendAccountVerifiedNoTrialEmail,
  sendEmailVerificationEmail,
  sendPostVerificationWelcomeEmail,
} from "../lib/transactional-email.js";
import {
  isDisposableEmailDomain,
  isValidSignupEmail,
  validateSignupPassword,
  SIGNUP_DISPOSABLE_EMAIL,
  SIGNUP_EMAIL_INVALID,
} from "../lib/signup-validation.js";
import { getStaticPublicBaseUrl } from "../lib/authEnv.js";
import { logLoginEvent } from "../lib/login-events.js";
import { generateTotpSecret, generateQrDataUrl, verifyTotp } from "../lib/totp.js";
import {
  getGoogleClientId,
  getGoogleClientSecret,
  getGoogleOAuthRedirectUri,
} from "../lib/authEnv.js";
import { commitSession } from "../lib/commitSession.js";
import { shouldAutoDisableSignupForSharedIp } from "../lib/signup-fraud.js";
import {
  deactivateUserAccount,
  emailBlockedFromNewSignup,
  findClosedAccountByEmail,
  reactivateClosedAccountForSignup,
} from "../lib/erase-user-account.js";
import { isGoogleOnlyAccount } from "../lib/account-auth.js";
import { isTrialLoginBlocked, TRIAL_LOGIN_BLOCKED_JSON } from "../lib/trial-login-block.js";
import { computeTrialEndsAt, TRIAL_DAILY_LIMIT_MINUTES } from "../lib/trial-constants.js";
import crypto from "node:crypto";

const router = Router();

function errMeta(err: unknown) {
  const e = err as NodeJS.ErrnoException & { code?: string };
  return {
    err,
    errMessage: err instanceof Error ? err.message : String(err),
    errCode: e?.code,
    errStack: err instanceof Error ? err.stack : undefined,
  };
}

/** Railway captures stderr reliably; use alongside pino for auth failures. */
function logAuthToStderr(context: string, err: unknown) {
  console.error(`[auth] ${context}:`, err instanceof Error ? err.message : err);
  if (err instanceof Error && err.stack) {
    console.error(err.stack);
  }
}

/** Pino can throw when serializing exotic `err` values; never let that block `res.json`. */
function safeAuthLoggerError(context: string, err: unknown) {
  logAuthToStderr(context, err);
  try {
    logger.error(errMeta(err), context);
  } catch (logErr) {
    console.error("[auth] logger.error threw while logging failure:", logErr);
  }
}

/** Returned when connect-pg-simple / Postgres session storage fails (common Railway 500 on login + Google). */
const SESSION_PERSIST_FAILED_JSON = {
  error: "Could not save your session.",
  hint:
    "One instance: set Railway variable SESSION_STORE=memory (or unset SESSION_STORE if the image defaults to memory), redeploy. " +
    "Multiple instances: use SESSION_STORE=postgres and ensure the user_sessions table exists and is writable.",
} as const;

/** Never forward DB/driver/stack messages to the browser — they can leak rows, SQL, or user data. */
const SAFE_INTERNAL_AUTH_ERROR =
  "Something went wrong on our end. Please try again in a moment.";

// ── Helpers ─────────────────────────────────────────────────────────────────
function getClientIp(req: import("express").Request): string {
  return (
    (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim()
    ?? req.ip
    ?? "unknown"
  );
}

function parseReferralCookie(req: Request): number | null {
  const raw = (req.cookies?.ia_ref ?? "").toString().trim();
  if (!raw || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * New signups only: `TRIAL_DAYS_NEW_USERS` window and daily cap from constants.
 * Never applied to existing users; their stored trial dates stay as in the database.
 */
function defaultTrialFieldsForNewAccount(accountCreatedAt: Date) {
  return {
    trialStartedAt:    accountCreatedAt,
    trialEndsAt:       computeTrialEndsAt(accountCreatedAt),
    dailyLimitMinutes: TRIAL_DAILY_LIMIT_MINUTES,
  } as const;
}

function trialAccessBlockedForUser(user: User): boolean {
  return isTrialLoginBlocked() && !user.isAdmin && isTrialLikePlanType(user.planType);
}

function parseDevice(ua: string | undefined): string {
  if (!ua) return "Unknown";
  if (/iPhone|Android.*Mobile|Windows Phone/i.test(ua)) return "Mobile";
  if (/iPad|Android(?!.*Mobile)/i.test(ua)) return "Tablet";
  return "Desktop";
}

function isPostgresUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/** Walk drizzle/node-pg error.cause chains for stable codes/messages (never returned to the client). */
function unwrapDriverError(err: unknown): { code?: string; message: string } {
  let cur: unknown = err;
  const seen = new Set<unknown>();
  let code: string | undefined;
  let message = "";
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    const o = cur as { code?: string; message?: string; cause?: unknown };
    if (typeof o.code === "string" && !code) code = o.code;
    if (typeof o.message === "string") message = o.message;
    if (o.cause == null) break;
    cur = o.cause;
  }
  if (!message) message = err instanceof Error ? err.message : String(err);
  return { code, message };
}

/**
 * Map common Postgres / network failures to safe JSON (no raw driver text).
 * Helps operators fix DATABASE_URL / migrations without reading logs first.
 */
function classifyAuthDatabaseFailure(err: unknown): { error: string; hint: string; code: string } | null {
  const { code, message } = unwrapDriverError(err);
  const msg = message;

  if (code === "42P01" || /relation "([^"]+)" does not exist/i.test(msg)) {
    const rel = msg.match(/relation "([^"]+)" does not exist/i)?.[1];
    if (rel === "user_sessions") {
      return {
        error: "Session storage table is missing.",
        hint:
          "Set SESSION_STORE=memory on a single API instance, or ensure the user_sessions table exists and the DB user can write to it.",
        code: "db_user_sessions_missing",
      };
    }
    return {
      error: "Database schema is missing a required table.",
      hint: rel
        ? `Relation "${rel}" is missing — run migrations (Drizzle push/migrate) against the DATABASE_URL used by this API.`
        : "Run database migrations for this deployment.",
      code: "db_relation_missing",
    };
  }

  if (code === "42703" || /column "([^"]+)" does not exist/i.test(msg)) {
    const m = msg.match(/column "([^"]+)"(?: of relation "([^"]+)")? does not exist/i);
    const col = m?.[1];
    const rel = m?.[2];
    return {
      error: "Database schema is out of date.",
      hint: col
        ? `Missing column "${col}"${rel ? ` on table "${rel}"` : ""}. In Railway → your Postgres → Query, paste and run artifacts/api-server/scripts/ensure-users-columns.sql (repo), or from the repo run pnpm db:push:railway.`
        : "Apply migrations: pnpm db:push:railway, or run ensure-users-columns.sql against production Postgres.",
      code: "db_column_missing",
    };
  }

  if (
    code === "ECONNREFUSED" ||
    code === "ETIMEDOUT" ||
    code === "ENOTFOUND" ||
    code === "57P03"
  ) {
    return {
      error: "Cannot connect to the database.",
      hint:
        "Check DATABASE_URL on the API service, that Postgres is running, and use the private/internal URL on Railway if required.",
      code: "db_connection_failed",
    };
  }

  if (code === "28P01" || /password authentication failed/i.test(msg)) {
    return {
      error: "Database rejected the connection.",
      hint: "DATABASE_URL credentials are wrong or were rotated — update the variable and redeploy.",
      code: "db_auth_failed",
    };
  }

  if (code === "3D000" || /database "[^"]+" does not exist/i.test(msg)) {
    return {
      error: "The database in DATABASE_URL does not exist.",
      hint: "Create the database or fix the database name in the connection string.",
      code: "db_database_missing",
    };
  }

  return null;
}

// ── Login ──────────────────────────────────────────────────────────────────
router.post("/login", async (req, res) => {
  try {
    if (!req.session) {
      console.error("[auth] POST /api/auth/login: req.session is missing");
      logger.error("POST /api/auth/login: req.session is missing — session middleware order bug?");
      res.status(500).json({
        error: "Session not initialized",
        code: "no_req_session",
      });
      return;
    }

    const { username, password, email } = req.body as {
      username?: string;
      email?: string;
      password?: string;
    };

    const ip        = getClientIp(req);
    const userAgent = req.headers["user-agent"] ?? null;
    const identifier = (email || username)?.trim().toLowerCase();
    if (!identifier || !password) {
      res.status(400).json({ error: "Email and password are required" });
      return;
    }

    const users = await db
      .select()
      .from(usersTable)
      .where(or(eq(usersTable.username, identifier), eq(usersTable.email, identifier)))
      .limit(1);
    const user = users[0];

    if (!user) {
      void logLoginEvent({ userId: null, email: identifier, ipAddress: ip, userAgent, success: false, failureReason: "user_not_found" });
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }

    if (!user.isActive || user.accountDeletedAt) {
      const reason = user.accountDeletedAt ? "account_deleted" : "account_disabled";
      void logLoginEvent({ userId: user.id, email: user.email, ipAddress: ip, userAgent, success: false, failureReason: reason });
      res.status(401).json({
        error: user.accountDeletedAt
          ? "This account was closed. Sign up again with Google or email to start a new account."
          : "Account is disabled",
        code: user.accountDeletedAt ? "account_closed_reregister" : "account_disabled",
      });
      return;
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      void logLoginEvent({ userId: user.id, email: user.email, ipAddress: ip, userAgent, success: false, failureReason: "wrong_password" });
      res.status(401).json({ error: "Invalid email or password" });
      return;
    }

    if (trialAccessBlockedForUser(user)) {
      void logLoginEvent({
        userId:        user.id,
        email:         user.email,
        ipAddress:     ip,
        userAgent,
        success:       false,
        failureReason: "trial_login_blocked",
      });
      res.status(403).json(TRIAL_LOGIN_BLOCKED_JSON);
      return;
    }

    // ── 2FA check ────────────────────────────────────────────────────────────
    if (user.twoFactorEnabled && user.twoFactorSecret) {
      req.session.pending2faUserId = user.id;
      delete req.session.userId;
      try {
        await commitSession(req);
      } catch (err) {
        safeAuthLoggerError("Login (2FA pending): session.save failed — full stack for Railway", err);
        res.status(500).json({ ...SESSION_PERSIST_FAILED_JSON, code: "session_save_failed" });
        return;
      }
      res.json({ requires2fa: true });
      return;
    }

    // ── Complete login ───────────────────────────────────────────────────────
    req.session.userId  = user.id;
    req.session.isAdmin = Boolean(user.isAdmin);
    delete req.session.pending2faUserId;

    try {
      await commitSession(req);
    } catch (err) {
      safeAuthLoggerError("Login: session.save failed — full stack for Railway", err);
      res.status(500).json({ ...SESSION_PERSIST_FAILED_JSON, code: "session_save_failed" });
      return;
    }

    void touchActivity(user.id).catch((touchErr) => {
      logger.warn({ err: touchErr, userId: user.id }, "touchActivity after login failed");
    });
    void logLoginEvent({ userId: user.id, email: user.email, ipAddress: ip, userAgent, success: true });

    if (user.isAdmin) {
      const device = parseDevice(userAgent ?? undefined);
      const time   = new Date().toISOString().replace("T", " ").substring(0, 19) + " UTC";
      void sendTelegramNotification(
        `🔐 Admin login\n👤 ${user.email}\n🌐 IP: ${ip}\n📱 ${device}\n🕐 ${time}`
      );
    }

    let userPayload: ReturnType<typeof buildUserInfo> & { sessionsToday: number };
    try {
      const freshUser = (await getUserWithResetCheck(user.id)) ?? user;
      let sessionsToday = 0;
      try {
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const sessionsTodayRows = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(sessionsTable)
          .where(
            and(eq(sessionsTable.userId, freshUser.id), gte(sessionsTable.startedAt, todayStart)),
          );
        sessionsToday = Number(sessionsTodayRows[0]?.count ?? 0);
      } catch (countErr) {
        logger.warn({ err: countErr, userId: user.id }, "Login: sessionsToday count failed");
      }
      userPayload = { ...buildUserInfo(freshUser), sessionsToday };
    } catch (enrichErr) {
      logger.warn({ err: enrichErr, userId: user.id }, "Login: profile enrichment failed; returning minimal user");
      try {
        userPayload = { ...buildUserInfo(user), sessionsToday: 0 };
      } catch (fallbackBuildErr) {
        safeAuthLoggerError("Login: buildUserInfo(fallback) failed", fallbackBuildErr);
        userPayload = {
          id: user.id,
          username: user.username,
          email: user.email ?? undefined,
          isAdmin: Boolean(user.isAdmin),
          isActive: user.isActive,
          planType: user.planType ?? "trial-libre",
          translationEnabled: false,
          emailVerified: Boolean(user.emailVerified),
          trialStartedAt: user.trialStartedAt,
          trialEndsAt: user.trialEndsAt,
          trialDaysRemaining: 0,
          trialExpired: false,
          paidCycleDaysRemaining: 0,
          dailyLimitMinutes: Number(user.dailyLimitMinutes) || 0,
          minutesUsedToday: Number(user.minutesUsedToday) || 0,
          minutesRemainingToday: 0,
          totalMinutesUsed: Number(user.totalMinutesUsed) || 0,
          totalSessions: Number(user.totalSessions) || 0,
          isGoogleAccount: isGoogleOnlyAccount(user),
          twoFactorEnabled: Boolean(user.twoFactorEnabled),
          sessionsToday: 0,
        };
      }
    }

    try {
      res.json({ user: userPayload });
    } catch (encodeErr) {
      logAuthToStderr("Login res.json", encodeErr);
      logger.error(errMeta(encodeErr), "Login: res.json failed (non-JSON-serializable user payload?)");
      res.status(500).json({
        error: "Login succeeded but response could not be encoded",
        code: "login_response_encode_failed",
      });
    }
  } catch (err) {
    safeAuthLoggerError("POST /api/auth/login failed — full stack (not necessarily session-related)", err);
    try {
      const pgCode = unwrapDriverError(err).code;
      logger.error(
        {
          ...errMeta(err),
          pgCode: typeof pgCode === "string" ? pgCode : undefined,
        },
        "POST /api/auth/login uncaught — details server-side only",
      );
    } catch {
      /* pino serialization must not block the HTTP response */
    }

    const classified = classifyAuthDatabaseFailure(err);
    if (classified) {
      res.status(500).json(classified);
      return;
    }

    res.status(500).json({
      error: SAFE_INTERNAL_AUTH_ERROR,
      code: "login_uncaught_exception",
    });
  }
});

// ── 2FA: Verify during login ───────────────────────────────────────────────
router.post("/2fa/verify", async (req, res) => {
  try {
    const pending2faUserId = req.session.pending2faUserId;
    if (!pending2faUserId) {
      res.status(400).json({ error: "No pending 2FA session" });
      return;
    }

    const { token } = req.body as { token?: string };
    if (!token) {
      res.status(400).json({ error: "Verification code is required" });
      return;
    }

    const ip        = getClientIp(req);
    const userAgent = req.headers["user-agent"] ?? null;

    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, pending2faUserId)).limit(1);
    if (!user || !user.twoFactorSecret) {
      res.status(400).json({ error: "Invalid session" });
      return;
    }

    const valid = verifyTotp(user.twoFactorSecret, token);
    if (!valid) {
      void logLoginEvent({ userId: user.id, email: user.email, ipAddress: ip, userAgent, success: false, failureReason: "invalid_2fa_token", is2fa: true });
      res.status(401).json({ error: "Invalid or expired verification code" });
      return;
    }

    if (trialAccessBlockedForUser(user)) {
      void logLoginEvent({
        userId:        user.id,
        email:         user.email,
        ipAddress:     ip,
        userAgent,
        success:       false,
        failureReason: "trial_login_blocked",
        is2fa:         true,
      });
      delete req.session.pending2faUserId;
      try {
        await commitSession(req);
      } catch {
        /* best-effort */
      }
      res.status(403).json(TRIAL_LOGIN_BLOCKED_JSON);
      return;
    }

    req.session.userId  = user.id;
    req.session.isAdmin = Boolean(user.isAdmin);
    delete req.session.pending2faUserId;

    try {
      await commitSession(req);
    } catch (err) {
      safeAuthLoggerError("2FA verify: session.save failed — full stack for Railway", err);
      res.status(500).json({ ...SESSION_PERSIST_FAILED_JSON, code: "session_save_failed" });
      return;
    }

    void touchActivity(user.id).catch((touchErr) => {
      logger.warn({ err: touchErr, userId: user.id }, "touchActivity after 2FA verify failed");
    });
    void logLoginEvent({ userId: user.id, email: user.email, ipAddress: ip, userAgent, success: true, is2fa: true });

    if (user.isAdmin) {
      const device = parseDevice(userAgent ?? undefined);
      const time   = new Date().toISOString().replace("T", " ").substring(0, 19) + " UTC";
      void sendTelegramNotification(
        `🔐 Admin login (2FA)\n👤 ${user.email}\n🌐 IP: ${ip}\n📱 ${device}\n🕐 ${time}`
      );
    }

    let userPayload: ReturnType<typeof buildUserInfo> & { sessionsToday: number };
    try {
      const freshUser = (await getUserWithResetCheck(user.id)) ?? user;
      let sessionsToday = 0;
      try {
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const sessionsTodayRows = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(sessionsTable)
          .where(
            and(eq(sessionsTable.userId, freshUser.id), gte(sessionsTable.startedAt, todayStart)),
          );
        sessionsToday = Number(sessionsTodayRows[0]?.count ?? 0);
      } catch (countErr) {
        logger.warn({ err: countErr, userId: user.id }, "2FA verify: sessionsToday count failed");
      }
      userPayload = { ...buildUserInfo(freshUser), sessionsToday };
    } catch (enrichErr) {
      logger.warn({ err: enrichErr, userId: user.id }, "2FA verify: enrichment failed");
      userPayload = { ...buildUserInfo(user), sessionsToday: 0 };
    }

    res.json({ user: userPayload });
  } catch (err) {
    safeAuthLoggerError("POST /api/auth/2fa/verify failed — full stack", err);
    logger.error(errMeta(err), "POST /api/auth/2fa/verify uncaught — details server-side only");
    res.status(500).json({
      error: SAFE_INTERNAL_AUTH_ERROR,
      code: "two_factor_verify_failed",
    });
  }
});

// ── 2FA: Setup (generate secret + QR) ─────────────────────────────────────
router.post("/2fa/setup", requireAuth, async (req, res) => {
  const userId = req.session.userId!;
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!user) { res.status(404).json({ error: "User not found" }); return; }
  if (user.twoFactorEnabled) { res.status(400).json({ error: "2FA is already enabled" }); return; }

  const email = user.email ?? user.username;
  const { secret, otpauthUrl } = generateTotpSecret(email);
  const qrDataUrl = await generateQrDataUrl(otpauthUrl);

  await db.update(usersTable).set({ twoFactorSecret: secret }).where(eq(usersTable.id, userId));

  res.json({ secret, qrDataUrl });
});

// ── 2FA: Enable (confirm setup with token) ─────────────────────────────────
router.post("/2fa/enable", requireAuth, async (req, res) => {
  const userId = req.session.userId!;
  const { token } = req.body as { token?: string };
  if (!token) { res.status(400).json({ error: "Verification code is required" }); return; }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!user?.twoFactorSecret) { res.status(400).json({ error: "Run /2fa/setup first" }); return; }
  if (user.twoFactorEnabled) { res.status(400).json({ error: "2FA is already enabled" }); return; }

  if (!verifyTotp(user.twoFactorSecret, token)) {
    res.status(400).json({ error: "Invalid verification code — check your authenticator app" });
    return;
  }

  await db.update(usersTable).set({ twoFactorEnabled: true }).where(eq(usersTable.id, userId));
  res.json({ ok: true, message: "Two-factor authentication enabled" });
});

// ── 2FA: Disable ───────────────────────────────────────────────────────────
router.post("/2fa/disable", requireAuth, async (req, res) => {
  const userId = req.session.userId!;
  const { token, password } = req.body as { token?: string; password?: string };
  if (!token && !password) {
    res.status(400).json({ error: "Provide your TOTP code or password to disable 2FA" });
    return;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!user) { res.status(404).json({ error: "User not found" }); return; }
  if (!user.twoFactorEnabled) { res.status(400).json({ error: "2FA is not enabled" }); return; }

  let authorized = false;
  if (token && user.twoFactorSecret) {
    authorized = verifyTotp(user.twoFactorSecret, token);
  } else if (password) {
    authorized = await verifyPassword(password, user.passwordHash);
  }

  if (!authorized) {
    res.status(401).json({ error: "Invalid code or password" });
    return;
  }

  await db.update(usersTable)
    .set({ twoFactorEnabled: false, twoFactorSecret: null })
    .where(eq(usersTable.id, userId));

  res.json({ ok: true, message: "Two-factor authentication disabled" });
});

// ── 2FA: Status ────────────────────────────────────────────────────────────
router.get("/2fa/status", requireAuth, async (req, res) => {
  const userId = req.session.userId!;
  const [user] = await db.select({ twoFactorEnabled: usersTable.twoFactorEnabled })
    .from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  res.json({ enabled: user?.twoFactorEnabled ?? false });
});

// ── Sign Up ────────────────────────────────────────────────────────────────
router.post("/signup", async (req, res) => {
  const { email, password, referrerUserId } = req.body as {
    email?: string;
    password?: string;
    referrerUserId?: number | string;
  };

  if (isTrialLoginBlocked()) {
    res.status(403).json(TRIAL_LOGIN_BLOCKED_JSON);
    return;
  }

  if (!email || !password) {
    res.status(400).json({ error: "Email and password are required" });
    return;
  }

  if (!isValidSignupEmail(email)) {
    res.status(400).json({ error: SIGNUP_EMAIL_INVALID });
    return;
  }

  const normalized = email.trim().toLowerCase();
  const cookieReferrerUserId = parseReferralCookie(req);
  const bodyReferrerUserId =
    typeof referrerUserId === "number"
      ? referrerUserId
      : typeof referrerUserId === "string" && /^\d+$/.test(referrerUserId)
        ? Number(referrerUserId)
        : null;
  const resolvedReferrerUserId =
    bodyReferrerUserId && Number.isFinite(bodyReferrerUserId)
      ? bodyReferrerUserId
      : cookieReferrerUserId;

  if (isDisposableEmailDomain(normalized)) {
    res.status(400).json({ error: SIGNUP_DISPOSABLE_EMAIL });
    return;
  }

  const pwErr = validateSignupPassword(password);
  if (pwErr) {
    res.status(400).json({ error: pwErr });
    return;
  }

  const closedExisting = await findClosedAccountByEmail(normalized);
  const passwordHash = await hashPassword(password);
  const accountCreatedAt = new Date();
  const trial            = defaultTrialFieldsForNewAccount(accountCreatedAt);
  const signupIp         = getClientIp(req).trim();
  const autoDisabledForSharedIp = await shouldAutoDisableSignupForSharedIp(signupIp);

  let newUser: User;
  let reopenedClosedAccount = false;

  if (closedExisting) {
    if (closedExisting.isAdmin) {
      res.status(400).json({ error: "This account cannot be reopened." });
      return;
    }
    try {
      newUser = await reactivateClosedAccountForSignup(closedExisting.id, {
        passwordHash,
        googleAccountId: null,
        isActive: !autoDisabledForSharedIp,
      });
      reopenedClosedAccount = true;
    } catch (err) {
      safeAuthLoggerError("POST /api/auth/signup reactivate closed account failed", err);
      res.status(500).json({ error: "Could not reopen account. Please try again." });
      return;
    }
  } else {
    const existing = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(or(eq(usersTable.username, normalized), eq(usersTable.email, normalized)))
      .limit(1);

    if (existing.length > 0) {
      res.status(400).json({
        error: "An account with this email already exists. Sign in instead.",
      });
      return;
    }

    if (await emailBlockedFromNewSignup(normalized)) {
      res.status(400).json({
        error: "This email has already used a free trial. A new trial is not available for this address.",
      });
      return;
    }

    try {
      newUser = await db.transaction(async (tx) => {
        const [u] = await tx
          .insert(usersTable)
          .values({
            username: normalized,
            email: normalized,
            passwordHash,
            isAdmin: false,
            isActive: !autoDisabledForSharedIp,
            emailVerified: true,
            requiresEmailVerification: false,
            planType: "trial-soniox-x",
            trialStartedAt: trial.trialStartedAt,
            trialEndsAt: trial.trialEndsAt,
            dailyLimitMinutes: trial.dailyLimitMinutes,
            minutesUsedToday: 0,
            totalMinutesUsed: 0,
            totalSessions: 0,
            lastUsageResetAt: accountCreatedAt,
            createdAt: accountCreatedAt,
          })
          .returning();
        if (!u) throw new Error("User insert failed");
        return u;
      });
    } catch (err) {
      safeAuthLoggerError("POST /api/auth/signup transaction failed", err);
      res.status(500).json({ error: "Could not create account. Please try again." });
      return;
    }
  }

  if (resolvedReferrerUserId && Number.isFinite(resolvedReferrerUserId) && resolvedReferrerUserId !== newUser.id) {
    const [referrer] = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.id, resolvedReferrerUserId))
      .limit(1);
    if (referrer) {
      try {
        await db.insert(referralsTable).values({
          referrerUserId: referrer.id,
          referredUserId: newUser.id,
          status: "pending",
          sessionsCount: 0,
        });
      } catch (referralErr) {
        logger.error(
          { ...errMeta(referralErr), referrerUserId: referrer.id, referredUserId: newUser.id },
          "signup: referral row insert failed; attribution not recorded",
        );
      }
    }
  }

  void sendTelegramNotification(
    reopenedClosedAccount
      ? `🆕 InterpreterAI account reopened\nEmail: ${normalized}\nMethod: Email Registration (after close)\nPlan: Free Trial (3 days)`
      : `🆕 New InterpreterAI user\nEmail: ${normalized}\nMethod: Email Registration\nPlan: Trial · Soniox X (3 days, 2 hours/day)`,
  );

  const ip        = getClientIp(req);
  const userAgent = req.headers["user-agent"] ?? null;

  if (!newUser.isActive) {
    res.status(201).json({
      accountAutoDisabled: true,
      message:
        "Your account was created but is temporarily disabled for review because of unusual activity from your network. If you believe this is a mistake, contact support.",
    });
    return;
  }

  if (!req.session) {
    console.error("[auth] POST /api/auth/signup: req.session is missing");
    logger.error("POST /api/auth/signup: req.session is missing — session middleware order bug?");
    res.status(500).json({
      error: "Session not initialized",
      code: "no_req_session",
    });
    return;
  }

  req.session.userId  = newUser.id;
  req.session.isAdmin = false;
  delete req.session.pending2faUserId;

  try {
    await commitSession(req);
  } catch (err) {
    safeAuthLoggerError("Signup: session.save failed — full stack for Railway", err);
    res.status(500).json({ ...SESSION_PERSIST_FAILED_JSON, code: "session_save_failed" });
    return;
  }

  void touchActivity(newUser.id).catch((touchErr) => {
    logger.warn({ err: touchErr, userId: newUser.id }, "touchActivity after signup failed");
  });
  void logLoginEvent({
    userId:    newUser.id,
    email:     newUser.email,
    ipAddress: ip,
    userAgent,
    success:   true,
  });

  let userPayload: ReturnType<typeof buildUserInfo> & { sessionsToday: number };
  try {
    const freshUser = (await getUserWithResetCheck(newUser.id)) ?? newUser;
    let sessionsToday = 0;
    try {
      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const sessionsTodayRows = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(sessionsTable)
        .where(
          and(eq(sessionsTable.userId, freshUser.id), gte(sessionsTable.startedAt, todayStart)),
        );
      sessionsToday = Number(sessionsTodayRows[0]?.count ?? 0);
    } catch (countErr) {
      logger.warn({ err: countErr, userId: newUser.id }, "Signup: sessionsToday count failed");
    }
    userPayload = { ...buildUserInfo(freshUser), sessionsToday };
  } catch (enrichErr) {
    logger.warn({ err: enrichErr, userId: newUser.id }, "Signup: profile enrichment failed; returning minimal user");
    try {
      userPayload = { ...buildUserInfo(newUser), sessionsToday: 0 };
    } catch (fallbackBuildErr) {
      safeAuthLoggerError("Signup: buildUserInfo(fallback) failed", fallbackBuildErr);
      userPayload = {
        id: newUser.id,
        username: newUser.username,
        email: newUser.email ?? undefined,
        isAdmin: Boolean(newUser.isAdmin),
        isActive: newUser.isActive,
        planType: newUser.planType ?? "trial-libre",
        translationEnabled: false,
        emailVerified: Boolean(newUser.emailVerified),
        trialStartedAt: newUser.trialStartedAt,
        trialEndsAt: newUser.trialEndsAt,
        trialDaysRemaining: 0,
        trialExpired: false,
        paidCycleDaysRemaining: 0,
        dailyLimitMinutes: Number(newUser.dailyLimitMinutes) || 0,
        minutesUsedToday: Number(newUser.minutesUsedToday) || 0,
        minutesRemainingToday: 0,
        totalMinutesUsed: Number(newUser.totalMinutesUsed) || 0,
        totalSessions: Number(newUser.totalSessions) || 0,
        isGoogleAccount: isGoogleOnlyAccount(newUser),
        twoFactorEnabled: Boolean(newUser.twoFactorEnabled),
        sessionsToday: 0,
      };
    }
  }

  try {
    res.clearCookie("ia_ref", { path: "/" });
    res.status(201).json({ user: userPayload });
  } catch (encodeErr) {
    logAuthToStderr("Signup res.json", encodeErr);
    logger.error(errMeta(encodeErr), "Signup: res.json failed (non-JSON-serializable user payload?)");
    res.status(500).json({
      error: "Account created but response could not be encoded",
      code: "signup_response_encode_failed",
    });
  }
});

// ── Verify email (link from transactional email; 24h token) ───────────────
router.get("/verify-email", async (req, res) => {
  const token = typeof req.query.token === "string" ? req.query.token.trim() : "";
  const base = getStaticPublicBaseUrl().replace(/\/+$/, "");
  if (!token) {
    res.redirect(`${base}/login?verify=missing`);
    return;
  }

  try {
    const rows = await db
      .select()
      .from(emailVerificationTokensTable)
      .where(eq(emailVerificationTokensTable.token, token))
      .limit(1);
    const row = rows[0];
    if (!row || new Date() > row.expiresAt) {
      res.redirect(`${base}/login?verify=invalid`);
      return;
    }

    const [acct] = await db.select().from(usersTable).where(eq(usersTable.id, row.userId)).limit(1);
    if (!acct?.email) {
      res.redirect(`${base}/login?verify=invalid`);
      return;
    }

    await db.delete(emailVerificationTokensTable).where(eq(emailVerificationTokensTable.id, row.id));
    await db
      .update(usersTable)
      .set({ emailVerified: true, requiresEmailVerification: false })
      .where(eq(usersTable.id, acct.id));

    const trialActive =
      new Date(acct.trialEndsAt).getTime() > Date.now() && Number(acct.dailyLimitMinutes) > 0;
    try {
      if (trialActive) {
        await sendPostVerificationWelcomeEmail(acct.email, acct.trialEndsAt, null, acct.id);
      } else {
        await sendAccountVerifiedNoTrialEmail(acct.email, acct.id);
      }
    } catch (err) {
      logger.error({ err, userId: acct.id }, "verify-email: post-verification email failed (user is verified)");
    }

    res.redirect(`${base}/login?verify=ok`);
  } catch (err) {
    safeAuthLoggerError("GET /api/auth/verify-email failed", err);
    res.redirect(`${base}/login?verify=error`);
  }
});

// ── Resend verification email ──────────────────────────────────────────────
router.post("/resend-verification", async (req, res) => {
  const { email } = req.body as { email?: string };
  if (!email?.trim()) {
    res.status(400).json({ error: "Email is required" });
    return;
  }

  const ident = email.trim().toLowerCase();
  const users = await db
    .select()
    .from(usersTable)
    .where(or(eq(usersTable.email, ident), eq(usersTable.username, ident)))
    .limit(1);

  if (users.length === 0) {
    res.json({ ok: true, message: "If an account exists and needs verification, we sent an email." });
    return;
  }

  const u = users[0]!;
  if (!u.requiresEmailVerification || u.emailVerified || !u.email) {
    res.json({ ok: true, message: "If an account exists and needs verification, we sent an email." });
    return;
  }

  const verifyToken = crypto.randomBytes(32).toString("hex");
  const verifyExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.delete(emailVerificationTokensTable).where(eq(emailVerificationTokensTable.userId, u.id));
  await db.insert(emailVerificationTokensTable).values({
    userId: u.id,
    token: verifyToken,
    expiresAt: verifyExpires,
  });

  try {
    await sendEmailVerificationEmail(u.email, verifyToken, u.id);
  } catch (err) {
    logger.error({ err, userId: u.id }, "resend-verification: send failed");
    res.status(503).json({
      error:
        "Could not send the verification email. Try again in a few minutes or contact support if this persists.",
    });
    return;
  }

  res.json({ ok: true, message: "If an account exists and needs verification, we sent an email." });
});

// ── Delete account (LGPD / GDPR self-service) ───────────────────────────────
router.post("/delete-account", requireAuth, async (req, res) => {
  const userId = req.session.userId!;
  const body = (req.body ?? {}) as {
    password?: string;
    totpToken?: string;
    confirmEmail?: string;
  };

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  if (user.isAdmin) {
    res.status(403).json({
      error: "Admin accounts cannot be self-deleted. Contact another administrator.",
      code: "ADMIN_SELF_DELETE_BLOCKED",
    });
    return;
  }

  if (user.accountDeletedAt || !user.isActive) {
    res.status(400).json({ error: "This account is already closed.", code: "ACCOUNT_ALREADY_CLOSED" });
    return;
  }

  const password = typeof body.password === "string" ? body.password : "";
  const totpToken = typeof body.totpToken === "string" ? body.totpToken.trim() : "";
  const confirmEmail =
    typeof body.confirmEmail === "string" ? body.confirmEmail.trim().toLowerCase() : "";

  let authorized = false;
  if (user.twoFactorEnabled) {
    if (totpToken && user.twoFactorSecret) {
      authorized = verifyTotp(user.twoFactorSecret, totpToken);
    } else if (password && !isGoogleOnlyAccount(user)) {
      authorized = await verifyPassword(password, user.passwordHash);
    }
  } else if (isGoogleOnlyAccount(user)) {
    const expected = (user.email ?? user.username).trim().toLowerCase();
    authorized = Boolean(expected) && confirmEmail === expected;
  } else if (password) {
    authorized = await verifyPassword(password, user.passwordHash);
  }

  if (!authorized) {
    res.status(401).json({
      error: user.twoFactorEnabled
        ? "Enter your password or authenticator code to confirm deletion."
        : isGoogleOnlyAccount(user)
          ? "Type your account email exactly to confirm deletion."
          : "Enter your password to confirm deletion.",
      code: "DELETE_CONFIRMATION_FAILED",
    });
    return;
  }

  try {
    const result = await deactivateUserAccount(userId, { hardDelete: false });
    req.session.destroy(() => {
      res.json({
        message: "Your account has been closed. You can no longer sign in with this email, and a new free trial is not available for this address.",
        paypalSubscriptionCancelled: result.paypalCancelled,
        stripeSubscriptionCancelled: result.stripeCancelled,
      });
    });
  } catch (err) {
    safeAuthLoggerError("POST /delete-account failed", err);
    res.status(503).json({
      error:
        "We could not complete account deletion (billing or database error). Please try again or contact support.",
      code: "DELETE_ACCOUNT_FAILED",
    });
  }
});

// ── Logout ─────────────────────────────────────────────────────────────────
router.post("/logout", (req, res) => {
  req.session.destroy(() => {
    res.json({ message: "Logged out" });
  });
});

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(t);
        resolve(value);
      },
      (err) => {
        clearTimeout(t);
        reject(err);
      },
    );
  });
}

// ── Me ─────────────────────────────────────────────────────────────────────
/** This account's workspace rate. Empty until they save one. Not shared with other accounts. */
router.get("/session-pay", requireAuth, async (req, res) => {
  try {
    const [row] = await db
      .select({
        sessionPayCurrency: usersTable.sessionPayCurrency,
        sessionPayAmount: usersTable.sessionPayAmount,
        sessionPayUnit: usersTable.sessionPayUnit,
      })
      .from(usersTable)
      .where(eq(usersTable.id, req.session.userId!))
      .limit(1);
    const amount = Number(row?.sessionPayAmount);
    const currency = row?.sessionPayCurrency ?? null;
    const unit = row?.sessionPayUnit === "hour" || row?.sessionPayUnit === "minute" ? row.sessionPayUnit : null;
    const saved = Number.isFinite(amount) && amount > 0 && typeof currency === "string" && /^[A-Z]{3}$/.test(currency) && unit
      ? { currency, amount, unit }
      : { currency: null, amount: null, unit: null };
    res.json(saved);
  } catch (err) {
    logger.error({ err, userId: req.session.userId }, "GET /session-pay failed");
    res.status(500).json({ error: "Could not load your pay rate." });
  }
});

/** Workspace pay chip. Their own rate, not a charge. Amount null clears it. */
router.put("/session-pay", requireAuth, async (req, res) => {
  const body = (req.body ?? {}) as { currency?: unknown; amount?: unknown; unit?: unknown };
  const currency =
    typeof body.currency === "string" && /^[A-Z]{3}$/.test(body.currency) ? body.currency : "USD";
  const unit = body.unit === "hour" ? "hour" : "minute";
  const amount =
    typeof body.amount === "number" && Number.isFinite(body.amount) && body.amount > 0 ? body.amount : null;
  try {
    await db
      .update(usersTable)
      .set({
        sessionPayCurrency: amount == null ? null : currency,
        sessionPayAmount: amount,
        sessionPayUnit: amount == null ? null : unit,
      })
      .where(eq(usersTable.id, req.session.userId!));
    res.json({
      currency: amount == null ? null : currency,
      amount,
      unit: amount == null ? null : unit,
    });
  } catch (err) {
    logger.error({ err, userId: req.session.userId }, "PUT /session-pay failed");
    res.status(500).json({ error: "Could not save your pay rate." });
  }
});

router.get("/me", requireAuth, async (req, res) => {
  try {
    const user = await withTimeout(getUserWithResetCheck(req.session.userId!), 8_000);
    if (!user) {
      res.status(401).json({ error: "Not authenticated" });
      return;
    }
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const usedFallback = Number(user.minutesUsedToday) || 0;
    let sessionsToday = 0;
    let minutesUsedTodayLive = usedFallback;
    try {
      const extras = Promise.all([
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(sessionsTable)
          .where(
            and(eq(sessionsTable.userId, user.id), gte(sessionsTable.startedAt, todayStart)),
          ),
        getBillableMinutesUsedToday(user.id),
      ]);
      const [sessionsTodayRows, minutes] = await withTimeout(extras, 5_000);
      sessionsToday = Number(sessionsTodayRows[0]?.count ?? 0);
      minutesUsedTodayLive = Number(minutes ?? usedFallback);
    } catch (extraErr) {
      logger.warn({ err: extraErr, userId: user.id }, "GET /me: usage extras timed out; using stored minutes");
    }
    const base = buildUserInfo(user);
    const dailyLimit = Number(base.dailyLimitMinutes);
    const minutesRemainingToday = Math.max(
      0,
      (Number.isFinite(dailyLimit) ? dailyLimit : 0) - minutesUsedTodayLive,
    );
    res.json({
      ...base,
      minutesUsedToday: minutesUsedTodayLive,
      minutesRemainingToday,
      sessionsToday,
    });
  } catch (err) {
    logger.error({ err, userId: req.session.userId }, "GET /me failed");
    res.status(500).json({ error: "Could not load your account. Please try again.", code: "me_failed" });
  }
});

// ── Change Password ────────────────────────────────────────────────────────
router.post("/change-password", requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body as {
    currentPassword?: string;
    newPassword?: string;
  };

  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: "Current and new password are required" });
    return;
  }

  if (newPassword.length < 8) {
    res.status(400).json({ error: "New password must be at least 8 characters" });
    return;
  }

  const users = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, req.session.userId!))
    .limit(1);
  const user = users[0];
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const valid = await verifyPassword(currentPassword, user.passwordHash);
  if (!valid) {
    res.status(401).json({ error: "Current password is incorrect" });
    return;
  }

  const passwordHash = await hashPassword(newPassword);
  await db
    .update(usersTable)
    .set({ passwordHash })
    .where(eq(usersTable.id, req.session.userId!));

  res.json({ message: "Password updated" });
});

// ── Forgot Password ────────────────────────────────────────────────────────
router.post("/forgot-password", async (req, res) => {
  const { email } = req.body as { email?: string };
  if (!email) {
    res.status(400).json({ error: "Email is required" });
    return;
  }

  const ident = String(email).trim().toLowerCase();
  if (!ident) {
    res.status(400).json({ error: "Email is required" });
    return;
  }

  const users = await db
    .select()
    .from(usersTable)
    .where(or(eq(usersTable.email, ident), eq(usersTable.username, ident)))
    .limit(1);

  // Always return success to avoid user enumeration
  if (users.length === 0) {
    res.json({ message: "If an account exists, a reset link has been sent" });
    return;
  }

  const user = users[0]!;
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

  await db.delete(passwordResetTokensTable).where(eq(passwordResetTokensTable.userId, user.id));

  await db.insert(passwordResetTokensTable).values({
    userId: user.id,
    token,
    expiresAt,
  });

  const recipient =
    user.email?.trim().toLowerCase() ??
    (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ident) ? ident : null);
  const isDev = process.env.NODE_ENV !== "production";

  if (recipient) {
    try {
      await sendPasswordResetEmail(recipient, token, user.id);
    } catch (err) {
      logger.error(
        { err, userId: user.id, recipient },
        "Forgot password: sendPasswordResetEmail failed — check RESEND_API_KEY and getStaticPublicBaseUrl()",
      );
      if (isDev) {
        res.status(503).json({
          error:
            "Could not send the reset email. In development, verify RESEND_API_KEY and that the API can reach Resend.",
        });
        return;
      }
    }
  } else {
    logger.warn({ userId: user.id }, "Forgot password: user has no email address; reset link not emailed");
  }

  res.json({
    message: "If an account exists, a reset link has been sent",
    ...(isDev ? { devToken: token } : {}),
  });
});

// ── Google OAuth (Express — not NextAuth.js; there is no GoogleProvider/authOptions in this repo) ──
// Credentials: getGoogleClientId() / getGoogleClientSecret() in production read only
// process.env.GOOGLE_CLIENT_ID and process.env.GOOGLE_CLIENT_SECRET (see authEnv.ts).
// Callback: GET /api/auth/google/callback and GET /api/auth/callback/google (same handler).
// redirect_uri from getGoogleOAuthRedirectUri(req) — must match Google Cloud Console.

// Step 1 — redirect to Google's consent screen.
router.get("/google", async (req, res) => {
  try {
    if (!req.session) {
      console.error("[auth] GET /api/auth/google: req.session missing");
      res.status(500).json({
        error: "Session not initialized",
        code: "no_req_session",
      });
      return;
    }
    const clientId = getGoogleClientId();
    if (!clientId) {
      logger.warn(
        "GET /api/auth/google: GOOGLE_CLIENT_ID missing " +
          (process.env.NODE_ENV === "production" ? "(production reads only GOOGLE_CLIENT_ID)." : "(see authEnv aliases in dev)."),
      );
      res.status(503).json({
        error: "Google login is not configured. Add GOOGLE_CLIENT_ID.",
        code: "google_not_configured",
      });
      return;
    }
    const stateNonce = crypto.randomBytes(16).toString("hex");
    req.session.oauthState = stateNonce;
    const refRaw = typeof req.query.ref === "string" ? req.query.ref : undefined;
    const cookieRef = parseReferralCookie(req);
    const ref = refRaw && /^\d+$/.test(refRaw) ? Number(refRaw) : cookieRef ?? undefined;
    if (ref && Number.isFinite(ref)) {
      req.session.oauthReferralUserId = ref;
    } else {
      delete req.session.oauthReferralUserId;
    }
    const refSuffix = ref && Number.isFinite(ref) && ref > 0 ? String(ref) : "0";
    const oauthState = `${stateNonce}.${refSuffix}`;

    const redirectUri = getGoogleOAuthRedirectUri(req);

    const params = new URLSearchParams({
      client_id:     clientId,
      redirect_uri:  redirectUri,
      response_type: "code",
      scope:         "openid email profile",
      state:         oauthState,
      access_type:   "online",
      prompt:        "select_account",
    });
    await commitSession(req);
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  } catch (err) {
    safeAuthLoggerError("GET /api/auth/google: failed — full stack for Railway", err);
    logger.error(errMeta(err), "GET /api/auth/google uncaught — details server-side only");
    res.status(500).json({
      error: SAFE_INTERNAL_AUTH_ERROR,
      code: "google_oauth_start_failed",
      hint: SESSION_PERSIST_FAILED_JSON.hint,
    });
  }
});

// Step 2 — Google redirects back with ?code=...
// Registered at both paths so Google Console can use either our default or NextAuth’s URI shape.
const handleGoogleOAuthCallback = async (req: Request, res: Response) => {
  const { code, state, error } = req.query as Record<string, string | undefined>;

  if (error || !code) {
    res.redirect("/login?error=google_cancelled");
    return;
  }
  if (!req.session) {
    console.error("[auth] GET /api/auth/google/callback: req.session missing");
    res.redirect("/login?error=session_failed");
    return;
  }
  const stateRaw = state ?? "";
  const dot = stateRaw.indexOf(".");
  const stateNonce = dot >= 0 ? stateRaw.slice(0, dot) : stateRaw;
  const refFromStateRaw = dot >= 0 ? stateRaw.slice(dot + 1) : "0";
  const refFromState =
    /^\d+$/.test(refFromStateRaw) && refFromStateRaw !== "0" ? Number(refFromStateRaw) : undefined;
  if (!stateNonce || stateNonce !== req.session.oauthState) {
    res.redirect("/login?error=invalid_state");
    return;
  }
  delete req.session.oauthState;
  const oauthReferralUserId =
    typeof req.session.oauthReferralUserId === "number" && Number.isFinite(req.session.oauthReferralUserId)
      ? req.session.oauthReferralUserId
      : undefined;
  const cookieReferralUserId = parseReferralCookie(req);
  const resolvedOauthReferralUserId = oauthReferralUserId ?? cookieReferralUserId ?? refFromState;
  delete req.session.oauthReferralUserId;

  try {
    await commitSession(req);
  } catch (err) {
    safeAuthLoggerError(
      "Google callback: session.save after clearing oauth state failed — full stack for Railway",
      err,
    );
    res.redirect("/login?error=session_failed");
    return;
  }

  const clientId     = getGoogleClientId();
  const clientSecret = getGoogleClientSecret();
  if (!clientId || !clientSecret) {
    logger.error("Google OAuth callback: client id or secret missing after authorize step");
    res.redirect("/login?error=not_configured");
    return;
  }

  const redirectUri = getGoogleOAuthRedirectUri(req);

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method:  "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body:    new URLSearchParams({
        code,
        client_id:     clientId,
        client_secret: clientSecret,
        redirect_uri:  redirectUri,
        grant_type:    "authorization_code",
      }),
    });
    const tokens = (await tokenRes.json()) as { access_token?: string; error?: string };
    if (!tokenRes.ok || !tokens.access_token) {
      logger.error({ status: tokenRes.status, tokens }, "Google token exchange failed");
      res.redirect("/login?error=token_failed");
      return;
    }

    const profileRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    const profile = (await profileRes.json()) as {
      sub?: string; email?: string; name?: string; email_verified?: boolean;
    };
    if (!profileRes.ok) {
      logger.error({ status: profileRes.status, profile }, "Google userinfo failed");
      res.redirect("/login?error=profile_failed");
      return;
    }

    const googleId    = profile.sub;
    const googleEmail = profile.email?.toLowerCase();
    if (!googleId || !googleEmail) {
      res.redirect("/login?error=profile_failed");
      return;
    }

    let [user] = await db
      .select()
      .from(usersTable)
      .where(or(eq(usersTable.googleAccountId, googleId), eq(usersTable.email, googleEmail)))
      .limit(1);

    let isNewUser = false;
    if (user) {
      const isClosed =
        Boolean(user.accountDeletedAt) ||
        (!user.isActive && user.passwordHash.startsWith("$deleted$"));

      if (isClosed) {
        if (user.isAdmin) {
          res.redirect("/login?error=account_closed");
          return;
        }
        if (isTrialLoginBlocked()) {
          const base = getStaticPublicBaseUrl();
          res.redirect(`${base}/login?oauthError=${encodeURIComponent(TRIAL_LOGIN_BLOCKED_JSON.error)}`);
          return;
        }
        const googleSignupIp = getClientIp(req).trim();
        const googleAutoDisabled = await shouldAutoDisableSignupForSharedIp(googleSignupIp);
        try {
          user = await reactivateClosedAccountForSignup(user.id, {
            passwordHash: `$google$${googleId}`,
            googleAccountId: googleId,
            isActive: !googleAutoDisabled,
          });
          isNewUser = true;
        } catch (reactErr) {
          safeAuthLoggerError("Google callback: reactivate closed account failed", reactErr);
          res.redirect("/login?error=auth_failed");
          return;
        }
      } else if (!user.isActive) {
        res.redirect("/login?error=account_closed");
        return;
      } else if (!user.googleAccountId) {
        try {
          await db
            .update(usersTable)
            .set({ googleAccountId: googleId })
            .where(eq(usersTable.id, user.id));
          const [refetched] = await db
            .select()
            .from(usersTable)
            .where(eq(usersTable.id, user.id))
            .limit(1);
          if (refetched) user = refetched;
        } catch (linkErr) {
          logger.warn({ err: linkErr, userId: user.id }, "Google callback: googleAccountId back-fill failed");
        }
      }
    } else {
      if (isTrialLoginBlocked()) {
        const base = getStaticPublicBaseUrl();
        res.redirect(`${base}/login?oauthError=${encodeURIComponent(TRIAL_LOGIN_BLOCKED_JSON.error)}`);
        return;
      }
      isNewUser = true;
      if (isDisposableEmailDomain(googleEmail)) {
        res.redirect("/login?error=disposable_email");
        return;
      }
      if (await emailBlockedFromNewSignup(googleEmail)) {
        res.redirect("/login?error=trial_email_used");
        return;
      }
      const googleAccountAt = new Date();
      const googleTrial     = defaultTrialFieldsForNewAccount(googleAccountAt);
      const googleSignupIp  = getClientIp(req).trim();
      const googleAutoDisabled = await shouldAutoDisableSignupForSharedIp(googleSignupIp);

      const localPart    = googleEmail.split("@")[0] ?? "user";
      const baseUsername = localPart.replace(/[^a-z0-9._-]/gi, "_").slice(0, 48) || "user";

      let created: User | undefined;
      for (let n = 0; n < 12; n++) {
        const username = n === 0 ? baseUsername : `${baseUsername}_${n}`;
        try {
          created = await db.transaction(async (tx) => {
            const [row] = await tx
              .insert(usersTable)
              .values({
                username,
                email:            googleEmail,
                passwordHash:     `$google$${googleId}`,
                googleAccountId:  googleId,
                isAdmin:          false,
                isActive:         !googleAutoDisabled,
                emailVerified:    true,
                requiresEmailVerification: false,
                planType:         "trial-soniox-x",
                trialStartedAt:   googleTrial.trialStartedAt,
                trialEndsAt:      googleTrial.trialEndsAt,
                dailyLimitMinutes: googleTrial.dailyLimitMinutes,
                minutesUsedToday:  0,
                totalMinutesUsed:  0,
                totalSessions:     0,
                lastUsageResetAt:  googleAccountAt,
                createdAt:         googleAccountAt,
              })
              .returning();
            if (!row) throw new Error("Google user insert failed");
            return row;
          });
          break;
        } catch (insErr) {
          if (!isPostgresUniqueViolation(insErr)) throw insErr;
        }
      }
      if (!created) {
        logger.error({ googleEmail, baseUsername }, "Google signup: could not allocate unique username");
        res.redirect("/login?error=auth_failed");
        return;
      }
      user = created;
    }

    void sendTelegramNotification(
      isNewUser
        ? `🆕 New InterpreterAI user\nEmail: ${googleEmail}\nMethod: Google Sign-Up\nPlan: Free Trial (3 days, 2 hours/day)`
        : `🔑 InterpreterAI Google Login\nEmail: ${googleEmail}\nMethod: Google Login`,
    );
    if (isNewUser) {
      if (resolvedOauthReferralUserId && resolvedOauthReferralUserId !== user!.id) {
        const [referrer] = await db
          .select({ id: usersTable.id })
          .from(usersTable)
          .where(eq(usersTable.id, resolvedOauthReferralUserId))
          .limit(1);
        if (referrer) {
          try {
            await db.insert(referralsTable).values({
              referrerUserId: referrer.id,
              referredUserId: user!.id,
              status: "pending",
              sessionsCount: 0,
            });
          } catch (referralErr) {
            logger.error(
              {
                ...errMeta(referralErr),
                referrerUserId: referrer.id,
                referredUserId: user!.id,
                resolvedOauthReferralUserId,
              },
              "Google signup: referral row insert failed; attribution not recorded",
            );
          }
        } else {
          logger.warn(
            { resolvedOauthReferralUserId, referredUserId: user!.id },
            "Google signup: referral id present but referrer user not found",
          );
        }
      }
      void sendPostVerificationWelcomeEmail(googleEmail, user!.trialEndsAt, profile.name ?? null, user!.id).catch(
        (err) => {
          logger.error({ err, userId: user!.id }, "Google signup: welcome email failed");
        },
      );
    }
    void touchActivity(user!.id).catch((touchErr) => {
      logger.warn({ err: touchErr, userId: user!.id }, "touchActivity after Google login failed");
    });

    if (trialAccessBlockedForUser(user!)) {
      const base = getStaticPublicBaseUrl();
      res.redirect(`${base}/login?oauthError=${encodeURIComponent(TRIAL_LOGIN_BLOCKED_JSON.error)}`);
      return;
    }

    req.session.userId  = user!.id;
    req.session.isAdmin = Boolean(user!.isAdmin);

    try {
      await commitSession(req);
    } catch (sessErr) {
      safeAuthLoggerError(
        "Google callback: session.save after login failed — full stack for Railway",
        sessErr,
      );
      res.redirect("/login?error=session_failed");
      return;
    }
    res.clearCookie("ia_ref", { path: "/" });

    res.redirect("/workspace");
  } catch (err) {
    safeAuthLoggerError("Google OAuth callback error — full stack for Railway", err);
    res.redirect("/login?error=auth_failed");
  }
};

router.get("/google/callback", handleGoogleOAuthCallback);
router.get("/callback/google", handleGoogleOAuthCallback);

// ── Reset Password ─────────────────────────────────────────────────────────
router.post("/reset-password", async (req, res) => {
  const { token, newPassword } = req.body as {
    token?: string;
    newPassword?: string;
  };

  if (!token || !newPassword) {
    res.status(400).json({ error: "Token and new password are required" });
    return;
  }

  if (newPassword.length < 8) {
    res.status(400).json({ error: "Password must be at least 8 characters" });
    return;
  }

  const rows = await db
    .select()
    .from(passwordResetTokensTable)
    .where(eq(passwordResetTokensTable.token, token))
    .limit(1);

  const resetToken = rows[0];
  if (!resetToken) {
    res.status(400).json({ error: "Invalid or expired reset token" });
    return;
  }

  if (resetToken.usedAt) {
    res.status(400).json({ error: "Reset token has already been used" });
    return;
  }

  if (new Date() > resetToken.expiresAt) {
    res.status(400).json({ error: "Reset token has expired" });
    return;
  }

  const passwordHash = await hashPassword(newPassword);

  await db.update(usersTable)
    .set({ passwordHash })
    .where(eq(usersTable.id, resetToken.userId));

  await db.update(passwordResetTokensTable)
    .set({ usedAt: new Date() })
    .where(eq(passwordResetTokensTable.id, resetToken.id));

  res.json({ message: "Password reset successfully" });
});

// ── Session heartbeat — keeps session alive during active use ─────────────────
router.post("/heartbeat", requireAuth, (req, res) => {
  req.session.touch();
  res.json({ ok: true, expiresAt: req.session.cookie.expires });
});

export default router;

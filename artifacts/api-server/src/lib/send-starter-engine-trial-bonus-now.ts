import "../env-bootstrap.js";
import { db, usersTable } from "@workspace/db";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { logger } from "./logger.js";
import { isResendConfigured } from "./resend-mail.js";
import { sendStarterEngineTrialBonusEmailWithResult } from "./transactional-email.js";
import { isPostgresEnvConfigured } from "../postgres-env.js";
import { TRIAL_LIKE_PLAN_TYPES } from "./usage.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_BATCH_DELAY_MS = 600;
const PAID_PLANS = new Set(["starter", "basic", "professional", "platinum", "unlimited"]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

/** A trial plan row that PayPal/Paddle already marked as a paid subscription. */
function isLaggedPaidSubscriber(row: {
  subscriptionStatus: string | null;
  subscriptionPlan: string | null;
  paypalSubscriptionId: string | null;
  paddleSubscriptionId: string | null;
  stripeSubscriptionId: string | null;
}): boolean {
  const status = (row.subscriptionStatus ?? "").trim().toLowerCase();
  if (status !== "active") return false;
  const plan = (row.subscriptionPlan ?? "").trim().toLowerCase();
  if (PAID_PLANS.has(plan)) return true;
  return Boolean(row.paypalSubscriptionId || row.paddleSubscriptionId || row.stripeSubscriptionId);
}

function nextTrialEnd(current: Date, now: Date): Date {
  const base = current.getTime() > now.getTime() ? current.getTime() : now.getTime();
  return new Date(base + TWO_DAYS_MS);
}

/**
 * One-time: 2 extra trial days + Starter engine email.
 * Audience: every non-admin trial account that is not deleted and not a paid subscriber,
 * including trials that already ended. One email per account.
 * People who turned off product emails are counted and skipped.
 *
 * CONFIRM_STARTER_ENGINE_BONUS=1 sends. STARTER_ENGINE_BONUS_DRY_RUN=1 only counts.
 */
export async function runSendStarterEngineTrialBonusNow(): Promise<void> {
  const dryRun = process.env.STARTER_ENGINE_BONUS_DRY_RUN === "1";

  if (!dryRun && process.env.CONFIRM_STARTER_ENGINE_BONUS !== "1") {
    const msg =
      "STARTER ENGINE BONUS: Refusing to send. Set CONFIRM_STARTER_ENGINE_BONUS=1 (or STARTER_ENGINE_BONUS_DRY_RUN=1 to count only).";
    console.error(msg);
    logger.error(msg);
    process.exitCode = 1;
    return;
  }

  if (!isPostgresEnvConfigured()) {
    const msg = "STARTER ENGINE BONUS: No database URL in env (set DATABASE_URL). Aborting.";
    console.error(msg);
    logger.error(msg);
    process.exitCode = 1;
    return;
  }
  if (!dryRun && !isResendConfigured()) {
    const msg = "STARTER ENGINE BONUS: RESEND_API_KEY not set. Aborting.";
    console.error(msg);
    logger.error(msg);
    process.exitCode = 1;
    return;
  }

  await db.execute(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS starter_engine_trial_bonus_applied_at TIMESTAMP`);
  await db.execute(sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS starter_engine_trial_bonus_email_sent_at TIMESTAMP`);

  const rows = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      isActive: usersTable.isActive,
      isAdmin: usersTable.isAdmin,
      planType: usersTable.planType,
      trialEndsAt: usersTable.trialEndsAt,
      emailRemindersEnabled: usersTable.emailRemindersEnabled,
      subscriptionStatus: usersTable.subscriptionStatus,
      subscriptionPlan: usersTable.subscriptionPlan,
      paypalSubscriptionId: usersTable.paypalSubscriptionId,
      paddleSubscriptionId: usersTable.paddleSubscriptionId,
      stripeSubscriptionId: usersTable.stripeSubscriptionId,
      bonusAppliedAt: usersTable.starterEngineTrialBonusAppliedAt,
      emailSentAt: usersTable.starterEngineTrialBonusEmailSentAt,
    })
    .from(usersTable)
    .where(
      and(
        eq(usersTable.isAdmin, false),
        isNull(usersTable.accountDeletedAt),
        isNotNull(usersTable.email),
        inArray(usersTable.planType, [...TRIAL_LIKE_PLAN_TYPES]),
      ),
    );

  const now = new Date();
  const trialAccounts = rows.filter((row) => !isLaggedPaidSubscriber(row));
  const unsubscribed = trialAccounts.filter((row) => row.isActive && !row.emailRemindersEnabled);
  const disabled = trialAccounts.filter((row) => !row.isActive);
  const selected = trialAccounts.filter((row) => row.isActive && row.emailRemindersEnabled);
  const alreadyEmailed = selected.filter((row) => row.emailSentAt);
  const pending = selected.filter((row) => !row.emailSentAt);
  const ended = pending.filter((row) => row.trialEndsAt.getTime() <= now.getTime());
  const stillRunning = pending.length - ended.length;

  const batchSize = parsePositiveInt(process.env.REMINDER_BATCH_SIZE, DEFAULT_BATCH_SIZE);
  const batchDelayMs = parsePositiveInt(process.env.REMINDER_BATCH_DELAY_MS, DEFAULT_BATCH_DELAY_MS);

  const countReport = {
    campaign: "starter_engine_trial_bonus",
    dryRun,
    trialAccounts: trialAccounts.length,
    endedTrials: trialAccounts.filter((row) => row.trialEndsAt.getTime() <= now.getTime()).length,
    stillRunningTrials: trialAccounts.filter((row) => row.trialEndsAt.getTime() > now.getTime()).length,
    disabledAccountsSkipped: disabled.length,
    unsubscribedSkipped: unsubscribed.length,
    alreadyEmailed: alreadyEmailed.length,
    willEmail: pending.length,
    ofWhichTrialAlreadyEnded: ended.length,
    ofWhichTrialStillRunning: stillRunning,
  };

  logger.info(countReport, "STARTER ENGINE BONUS: audience counted");
  console.log(JSON.stringify(countReport, null, 2));

  if (dryRun) return;

  let attempted = 0;
  let daysAdded = 0;
  let emailsSent = 0;
  let emailsFailed = 0;
  let skippedInvalidEmail = 0;

  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    for (const row of batch) {
      const to = row.email?.trim().toLowerCase() ?? "";
      if (!to || !EMAIL_RE.test(to)) {
        skippedInvalidEmail++;
        continue;
      }

      const trialEndsAt = nextTrialEnd(row.trialEndsAt, now);
      if (!row.bonusAppliedAt) {
        await db
          .update(usersTable)
          .set({
            trialEndsAt,
            starterEngineTrialBonusAppliedAt: now,
          })
          .where(and(eq(usersTable.id, row.id), isNull(usersTable.starterEngineTrialBonusAppliedAt)));
        daysAdded++;
      }

      attempted++;
      const resendResult = await sendStarterEngineTrialBonusEmailWithResult(to, { userId: row.id });
      if (resendResult.ok) {
        await db
          .update(usersTable)
          .set({ starterEngineTrialBonusEmailSentAt: new Date() })
          .where(eq(usersTable.id, row.id));
        emailsSent++;
        logger.info(
          { campaign: "starter_engine_trial_bonus", userId: row.id, email: to, messageId: resendResult.messageId },
          "STARTER ENGINE BONUS: sent",
        );
      } else {
        emailsFailed++;
        logger.error(
          { campaign: "starter_engine_trial_bonus", userId: row.id, email: to, resendResult },
          "STARTER ENGINE BONUS: send failed (days stay; email can be retried)",
        );
      }
    }
    if (i + batchSize < pending.length) await sleep(batchDelayMs);
  }

  const summary = {
    ...countReport,
    daysAdded,
    attempted,
    emailsSent,
    emailsFailed,
    skippedInvalidEmail,
  };
  logger.info(summary, "STARTER ENGINE BONUS: execution finished");
  console.log(JSON.stringify(summary, null, 2));

  if (attempted > 0 && emailsSent === 0 && emailsFailed > 0) {
    process.exitCode = 1;
  }
}

void runSendStarterEngineTrialBonusNow().catch((err) => {
  console.error("STARTER ENGINE BONUS: execution failed:", err instanceof Error ? err.message : err);
  logger.error({ err }, "STARTER ENGINE BONUS: execution failed");
  process.exitCode = 1;
});

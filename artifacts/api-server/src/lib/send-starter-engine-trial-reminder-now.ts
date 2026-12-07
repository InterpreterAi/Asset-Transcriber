import "../env-bootstrap.js";
import { db, usersTable } from "@workspace/db";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { logger } from "./logger.js";
import { isResendConfigured } from "./resend-mail.js";
import { sendStarterEngineTrialReminderEmailWithResult } from "./transactional-email.js";
import { isPostgresEnvConfigured } from "../postgres-env.js";
import { TRIAL_LIKE_PLAN_TYPES } from "./usage.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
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

function isDailyQuota(result: {
  resendError?: { name?: string; message?: string; statusCode?: number };
  exceptionMessage?: string;
}): boolean {
  const status = result.resendError?.statusCode;
  const name = (result.resendError?.name ?? "").toLowerCase();
  const msg = `${result.resendError?.message ?? ""} ${result.exceptionMessage ?? ""}`.toLowerCase();
  return status === 429 || name.includes("quota") || msg.includes("quota");
}

/**
 * Monday reminder for trial accounts that already received the 2-day email.
 * Does not add days. One email per account.
 *
 * CONFIRM_TRIAL_WEEK_REMINDER=1 sends. TRIAL_WEEK_REMINDER_DRY_RUN=1 only counts.
 */
export async function runSendStarterEngineTrialReminderNow(): Promise<void> {
  const dryRun = process.env.TRIAL_WEEK_REMINDER_DRY_RUN === "1";

  if (!dryRun && process.env.CONFIRM_TRIAL_WEEK_REMINDER !== "1") {
    const msg =
      "TRIAL WEEK REMINDER: Refusing to send. Set CONFIRM_TRIAL_WEEK_REMINDER=1 (or TRIAL_WEEK_REMINDER_DRY_RUN=1 to count only).";
    console.error(msg);
    logger.error(msg);
    process.exitCode = 1;
    return;
  }

  if (!isPostgresEnvConfigured()) {
    const msg = "TRIAL WEEK REMINDER: No database URL in env (set DATABASE_URL). Aborting.";
    console.error(msg);
    logger.error(msg);
    process.exitCode = 1;
    return;
  }
  if (!dryRun && !isResendConfigured()) {
    const msg = "TRIAL WEEK REMINDER: RESEND_API_KEY not set. Aborting.";
    console.error(msg);
    logger.error(msg);
    process.exitCode = 1;
    return;
  }

  await db.execute(
    sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS starter_engine_trial_reminder_sent_at TIMESTAMP`,
  );

  const rows = await db
    .select({
      id: usersTable.id,
      email: usersTable.email,
      isActive: usersTable.isActive,
      planType: usersTable.planType,
      emailRemindersEnabled: usersTable.emailRemindersEnabled,
      subscriptionStatus: usersTable.subscriptionStatus,
      subscriptionPlan: usersTable.subscriptionPlan,
      paypalSubscriptionId: usersTable.paypalSubscriptionId,
      paddleSubscriptionId: usersTable.paddleSubscriptionId,
      stripeSubscriptionId: usersTable.stripeSubscriptionId,
      reminderSentAt: usersTable.starterEngineTrialReminderSentAt,
    })
    .from(usersTable)
    .where(
      and(
        eq(usersTable.isAdmin, false),
        isNull(usersTable.accountDeletedAt),
        isNotNull(usersTable.email),
        isNotNull(usersTable.starterEngineTrialBonusEmailSentAt),
        inArray(usersTable.planType, [...TRIAL_LIKE_PLAN_TYPES]),
      ),
    );

  const receivedYesterday = rows.filter((row) => !isLaggedPaidSubscriber(row));
  const noLongerTrial = rows.length - receivedYesterday.length;
  const unsubscribed = receivedYesterday.filter((row) => row.isActive && !row.emailRemindersEnabled);
  const disabled = receivedYesterday.filter((row) => !row.isActive);
  const selected = receivedYesterday.filter((row) => row.isActive && row.emailRemindersEnabled);
  const alreadyEmailed = selected.filter((row) => row.reminderSentAt);
  const pending = selected.filter((row) => !row.reminderSentAt);

  const batchSize = parsePositiveInt(process.env.REMINDER_BATCH_SIZE, DEFAULT_BATCH_SIZE);
  const batchDelayMs = parsePositiveInt(process.env.REMINDER_BATCH_DELAY_MS, DEFAULT_BATCH_DELAY_MS);

  const countReport = {
    campaign: "starter_engine_trial_week_reminder",
    dryRun,
    receivedYesterdayEmail: rows.length,
    noLongerTrialSkipped: noLongerTrial,
    disabledAccountsSkipped: disabled.length,
    unsubscribedSkipped: unsubscribed.length,
    alreadyReminded: alreadyEmailed.length,
    willEmail: pending.length,
  };

  logger.info(countReport, "TRIAL WEEK REMINDER: audience counted");
  console.log(JSON.stringify(countReport, null, 2));

  if (dryRun) return;

  let attempted = 0;
  let emailsSent = 0;
  let emailsFailed = 0;
  let skippedInvalidEmail = 0;
  let stoppedForQuota = false;

  for (let i = 0; i < pending.length; i += batchSize) {
    const batch = pending.slice(i, i + batchSize);
    for (const row of batch) {
      const to = row.email?.trim().toLowerCase() ?? "";
      if (!to || !EMAIL_RE.test(to)) {
        skippedInvalidEmail++;
        continue;
      }

      attempted++;
      const resendResult = await sendStarterEngineTrialReminderEmailWithResult(to, { userId: row.id });
      if (resendResult.ok) {
        await db
          .update(usersTable)
          .set({ starterEngineTrialReminderSentAt: new Date() })
          .where(and(eq(usersTable.id, row.id), isNull(usersTable.starterEngineTrialReminderSentAt)));
        emailsSent++;
        logger.info(
          { campaign: "starter_engine_trial_week_reminder", userId: row.id, messageId: resendResult.messageId },
          "TRIAL WEEK REMINDER: sent",
        );
      } else {
        emailsFailed++;
        logger.error(
          {
            campaign: "starter_engine_trial_week_reminder",
            userId: row.id,
            statusCode: resendResult.resendError?.statusCode ?? null,
            errorName: resendResult.resendError?.name ?? null,
          },
          "TRIAL WEEK REMINDER: send failed",
        );
        if (isDailyQuota(resendResult)) {
          stoppedForQuota = true;
          break;
        }
      }
    }
    if (stoppedForQuota) break;
    if (i + batchSize < pending.length) await sleep(batchDelayMs);
  }

  const summary = {
    ...countReport,
    attempted,
    emailsSent,
    emailsFailed,
    skippedInvalidEmail,
    stoppedForQuota,
    remaining: Math.max(0, pending.length - emailsSent - skippedInvalidEmail),
  };
  logger.info(summary, "TRIAL WEEK REMINDER: execution finished");
  console.log(JSON.stringify(summary, null, 2));

  if (attempted > 0 && emailsSent === 0 && emailsFailed > 0) {
    process.exitCode = 1;
  }
}

void runSendStarterEngineTrialReminderNow().catch((err) => {
  console.error("TRIAL WEEK REMINDER: execution failed:", err instanceof Error ? err.message : err);
  logger.error({ err }, "TRIAL WEEK REMINDER: execution failed");
  process.exitCode = 1;
});

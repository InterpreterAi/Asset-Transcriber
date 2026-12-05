import { db, usersTable, sessionsTable } from "@workspace/db";
import { and, eq, gte, sql } from "drizzle-orm";
import type { User } from "@workspace/db";
import { appCalendarDayChanged, startOfAppDay } from "@workspace/app-timezone";
import { logger } from "./logger.js";
import { isGoogleOnlyAccount } from "./account-auth.js";
import { subscriptionPeriodEndFallback, dbPlanTypeFromPayPalBilling } from "./paypal.js";
import { effectiveSessionSecondsSql } from "./session-billable-seconds.js";
import { TRIAL_DAILY_LIMIT_MINUTES } from "./trial-constants.js";

export type TranslationRoutingUser = {
  planType: string | null | undefined;
  trialEndsAt: Date | string | null | undefined;
  dailyLimitMinutes: number | string | null | undefined;
  subscriptionStatus?: string | null | undefined;
  subscriptionPlan?: string | null | undefined;
  isAdmin?: boolean | null | undefined;
};

export async function touchActivity(userId: number): Promise<void> {
  await db
    .update(usersTable)
    .set({ lastActivity: new Date() })
    .where(eq(usersTable.id, userId));
}

export function resetDailyUsageIfNeeded(user: User): boolean {
  const now = new Date();
  const lastReset = new Date(user.lastUsageResetAt);
  if (!Number.isFinite(lastReset.getTime())) return false;
  // Calendar day in America/New_York (product timezone for daily limits)
  return appCalendarDayChanged(lastReset, now);
}

export function getTrialDaysRemaining(user: User): number {
  const daily = Number(user.dailyLimitMinutes);
  if (!Number.isFinite(daily) || daily <= 0) return 0;
  const now = new Date();
  const end = new Date(user.trialEndsAt);
  if (!Number.isFinite(end.getTime()) || end.getTime() <= 0) return 0;
  const diff = end.getTime() - now.getTime();
  if (!Number.isFinite(diff)) return 0;
  return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
}

/** Calendar days until paid subscription period end (PayPal next billing or start + 30d). Trials / admins → null. */
export function getPaidCycleDaysRemaining(user: User): number | null {
  if (user.isAdmin) return null;
  if (isTrialLikePlanType(user.planType)) return null;

  const startedRaw = user.subscriptionStartedAt ?? user.createdAt;
  if (!startedRaw) return null;
  const startDate = new Date(startedRaw as Date | string);
  if (!Number.isFinite(startDate.getTime())) return null;

  const endDate = user.subscriptionPeriodEndsAt
    ? new Date(user.subscriptionPeriodEndsAt as Date | string)
    : subscriptionPeriodEndFallback(startDate);
  if (!Number.isFinite(endDate.getTime())) return null;
  if (endDate.getTime() <= startDate.getTime()) return null;

  const now = Date.now();
  if (now >= endDate.getTime()) return 0;

  return Math.max(0, Math.ceil((endDate.getTime() - now) / 86_400_000));
}

/** Isolated official Soniox live STT+translation (no POST /translate, no Hetzner/Libre/OpenAI MT). */
export function planUsesTrialSonioxX(planType: string | null | undefined): boolean {
  const p = (planType ?? "").trim().toLowerCase();
  return (
    p === "trial-soniox-x" ||
    p === "trial-hetzner" ||
    p === "starter-soniox-x" ||
    p === "basic-soniox-x" ||
    p === "professional-soniox-x"
  );
}

/** DB `plan_type` values treated as trial for expiry, reminders, and admin filters. */
export const TRIAL_LIKE_PLAN_TYPES = ["trial", "trial-openai", "trial-libre", "trial-hetzner", "trial-soniox-x"] as const;

/** Trial-like plans: default signup `trial-soniox-x`, plus legacy `trial` / `trial-openai` / `trial-libre` / `trial-hetzner`. */
export function isTrialLikePlanType(planType: string | null | undefined): boolean {
  const p = (planType ?? "").trim().toLowerCase();
  return (TRIAL_LIKE_PLAN_TYPES as readonly string[]).includes(p);
}

/**
 * True when POST /translate must use the Libre/machine stack (not OpenAI).
 * Final Boss 3: Basic and Professional (*-libre paid tiers) use Libre/machine.
 * `trial-soniox-x` / `basic-soniox-x` / `professional-soniox-x` / `trial-hetzner` use isolated Soniox live translation (not this stack).
 * OpenAI interpreter: `trial`, `trial-openai`, `trial-libre` (full trial window), platinum family, unlimited, etc.
 */
export function planUsesMachineTranslationStack(planType: string | null | undefined): boolean {
  const p = (planType ?? "").trim().toLowerCase();
  if (planUsesTrialSonioxX(p)) return false;
  if (
    p === "trial" ||
    p === "trial-openai" ||
    p === "trial-libre" ||
    p === "morsy-urgent" ||
    p === "legacy2" ||
    p === "platinum" ||
    p === "platinum-libre" ||
    p === "unlimited"
  ) {
    return false;
  }
  return true;
}

/**
 * OpenAI interpreter SKUs on **Basic · Legacy 2 Morsy** clean translation (minimal OpenAI path).
 * Includes `legacy2`, `morsy-urgent`, trial/*-openai/platinum; excludes Libre/Hetzner machine stack.
 */
export function planUsesOpenAiLegacy2CleanStack(planType: string | null | undefined): boolean {
  const p = (planType ?? "").trim().toLowerCase();
  if (!p || planUsesTrialSonioxX(p)) return false;
  if (
    p === "trial-libre" ||
    p === "basic-libre" ||
    p === "basic-hetzner" ||
    p === "professional-libre" ||
    p === "platinum-libre"
  ) {
    return false;
  }
  if (p.includes("-openai")) return true;
  if (p === "legacy2" || p === "trial" || p === "trial-openai" || p === "morsy-urgent") return true;
  if (p === "platinum" || p === "unlimited") return true;
  if (p === "basic" || p === "professional") return false;
  return false;
}

/** @deprecated Alias for {@link planUsesOpenAiLegacy2CleanStack}. */
export function planUsesOpenAiMorsyInterpreterStack(planType: string | null | undefined): boolean {
  return planUsesOpenAiLegacy2CleanStack(planType);
}

/**
 * Deprecated trial-hetzner clean stack — trial-hetzner now uses the same machine MT path as basic-hetzner
 * (`translateBasicProfessional` via `planUsesMachineTranslationStack`).
 */
export function planUsesTrialHetznerCleanStack(_planType: string | null | undefined): boolean {
  return false;
}

/** Runtime translation engine selector for /translate. */
export function userUsesMachineTranslationStack(user: TranslationRoutingUser): boolean {
  const eff = effectivePlanTypeForTranslation(user as User);
  return planUsesMachineTranslationStack(eff);
}

/**
 * Single source of truth for POST /translate and admin live-session routing.
 * Applies effective plan, `*-openai` hard force to OpenAI, and `trial-libre` OpenAI-only exception.
 */
export type LiveTranslateEngineRouting = {
  useMachineTranslation: boolean;
  effectivePlanTypeForTranslation: string;
  planLower: string;
  rawPlanLower: string;
  forcedOpenAiPlan: boolean;
  prefersMachineStack: boolean;
};

export function getLiveTranslateEngineRouting(user: TranslationRoutingUser): LiveTranslateEngineRouting {
  const u = user as User;
  const effectivePlanTypeResolved = effectivePlanTypeForTranslation(u);
  const planLower = effectivePlanTypeResolved.trim().toLowerCase();
  const rawPlanLower = (user.planType ?? "").trim().toLowerCase();
  const prefersMachineStack = planUsesMachineTranslationStack(planLower);
  const forcedOpenAiPlan = planLower.includes("openai");
  let useMachineTranslation = forcedOpenAiPlan ? false : prefersMachineStack;
  if (rawPlanLower === "trial-libre") {
    useMachineTranslation = false;
  }
  return {
    useMachineTranslation,
    effectivePlanTypeForTranslation: effectivePlanTypeResolved,
    planLower,
    rawPlanLower,
    forcedOpenAiPlan,
    prefersMachineStack,
  };
}

export function liveTranslateUsesMachineTranslation(user: TranslationRoutingUser): boolean {
  return getLiveTranslateEngineRouting(user).useMachineTranslation;
}

function isPaidTranslationPlan(eff: string): boolean {
  const e = eff.trim().toLowerCase();
  return (
    e === "basic" ||
    e === "basic-openai" ||
    e === "basic-libre" ||
    e === "basic-hetzner" ||
    e === "starter-soniox-x" ||
    e === "basic-soniox-x" ||
    e === "morsy-basic" ||
    e === "professional" ||
    e === "professional-openai" ||
    e === "professional-libre" ||
    e === "professional-soniox-x" ||
    e === "platinum" ||
    e === "platinum-openai" ||
    e === "platinum-libre" ||
    e === "unlimited"
  );
}

function billingProviderId(user: User): string {
  return (
    `${user.paddleSubscriptionId ?? ""}`.trim() ||
    `${user.paypalSubscriptionId ?? ""}`.trim() ||
    `${user.stripeSubscriptionId ?? ""}`.trim()
  );
}

/** Admin-granted paid SKU (Basic/Pro/etc.) with an end date and no PayPal/Stripe subscription. */
export function isAdminComplimentaryPaidGrant(user: User): boolean {
  if (user.isAdmin) return false;
  if (isTrialLikePlanType(user.planType)) return false;
  if (billingProviderId(user)) return false;
  const end = user.subscriptionPeriodEndsAt;
  if (!end) return false;
  return Number.isFinite(new Date(end as Date | string).getTime());
}

export function isAdminComplimentaryExpired(user: User): boolean {
  if (!isAdminComplimentaryPaidGrant(user)) return false;
  const end = new Date(user.subscriptionPeriodEndsAt as Date | string);
  return Date.now() >= end.getTime();
}

/** Same access outcome as an expired trial: default Soniox X trial SKU, already ended. PayPal cancel path is unchanged. */
export function adminComplimentaryExpirePatch(): Partial<User> {
  return {
    planType: "trial-soniox-x",
    dailyLimitMinutes: TRIAL_DAILY_LIMIT_MINUTES,
    subscriptionStatus: "inactive",
    subscriptionPlan: null,
    subscriptionStartedAt: null,
    subscriptionPeriodEndsAt: null,
    trialEndsAt: new Date(Date.now() - 1000),
  };
}

export async function expireAdminComplimentaryIfDue(user: User): Promise<User> {
  if (!isAdminComplimentaryExpired(user)) return user;
  const patch = adminComplimentaryExpirePatch();
  try {
    await db.update(usersTable).set(patch).where(eq(usersTable.id, user.id));
    Object.assign(user, patch);
    logger.info({ userId: user.id }, "admin complimentary grant expired; reverted to trial-soniox-x");
  } catch (err) {
    logger.warn({ err, userId: user.id }, "admin complimentary expire skipped");
  }
  return user;
}

/** True only when the user is on a trial-like plan, was granted a real trial window, and that window has ended. */
export function isTrialExpired(user: User): boolean {
  if (!isTrialLikePlanType(user.planType)) return false;
  const daily = Number(user.dailyLimitMinutes);
  if (!Number.isFinite(daily) || daily <= 0) return false;
  const end = new Date(user.trialEndsAt);
  if (!Number.isFinite(end.getTime()) || end.getTime() <= 0) return false;
  return new Date() > end;
}

/**
 * When PayPal/webhooks lag, `plan_type` can stay trial-like while `subscription_plan` + `subscription_status`
 * already reflect paid Basic/Professional/Platinum. Use the subscription row for translation gating/engine
 * only in that case so paid tiers keep the correct stack (default Soniox X; Chuck preserved when already on it).
 */
export function effectivePlanTypeForTranslation(user: User): string {
  const p = (user.planType ?? "trial-soniox-x").trim().toLowerCase();
  const sub = (user.subscriptionStatus ?? "").trim().toLowerCase();
  const sp = (user.subscriptionPlan ?? "").trim().toLowerCase();
  const originalPlanWasOpenAi = p.includes("openai");
  if (
    sub === "active" &&
    (sp === "starter" || sp === "basic" || sp === "professional" || sp === "platinum" || sp === "unlimited") &&
    isTrialLikePlanType(user.planType)
  ) {
    if (sp === "starter" || sp === "basic" || sp === "professional") {
      return dbPlanTypeFromPayPalBilling(sp as "starter" | "basic" | "professional", p);
    }
    // Trial-like + active PayPal: mirror billing mapping even while plan_type lags.
    if (p === "trial-libre") {
      if (sp === "platinum") return "platinum";
      if (sp === "unlimited") return "unlimited";
    }
    if (originalPlanWasOpenAi && (sp === "professional" || sp === "platinum")) {
      return `${sp}-openai`;
    }
    return sp;
  }
  return p;
}

/** Trial-only throttle guard used by trial AI hard wall middleware. */
export function appliesStrictTrialAiThrottle(user: TranslationRoutingUser): boolean {
  if (user.isAdmin) return false;
  const eff = effectivePlanTypeForTranslation(user as User);
  if (isPaidTranslationPlan(eff)) return false;
  return isTrialLikePlanType(user.planType) && !isTrialExpired(user as User);
}

/**
 * Translation (POST /translate): which plans may call the translation endpoint.
 * Engine choice follows `plan_type`: `*-libre` tiers use machine translation; others use the OpenAI
 * interpreter stack when the key is configured (`transcription.ts`).
 */
export function translationEnabledForUser(user: User): boolean {
  const eff = effectivePlanTypeForTranslation(user);
  // Basic · Morsy Urgent: paid SKU historically hid UI translation; interpreter uses OpenAI (not Hetzner) per engine routing.
  if (eff === "morsy-urgent") return true;
  if (eff === "legacy2") return true;
  if (isPaidTranslationPlan(eff)) return true;
  if (isTrialLikePlanType(user.planType)) return !isTrialExpired(user);
  return false;
}

/**
 * Billable minutes credited today (app calendar), aligned with admin session-history
 * effective duration (duration/audio when > 0, then activity / wall-clock fallbacks).
 * Open sessions prefer reported PCM audio, else elapsed wall time.
 */
export async function getBillableMinutesUsedToday(userId: number): Promise<number> {
  const todayStart = startOfAppDay();
  const [row] = await db
    .select({
      minutesToday: sql<number>`
        COALESCE(SUM(${effectiveSessionSecondsSql()}), 0) / 60.0`,
    })
    .from(sessionsTable)
    .where(and(eq(sessionsTable.userId, userId), gte(sessionsTable.startedAt, todayStart)));
  return Number(row?.minutesToday ?? 0);
}

export async function getUserWithResetCheck(userId: number): Promise<User | undefined> {
  const users = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  const user = users[0];
  if (!user) return undefined;

  try {
    const needsReset = resetDailyUsageIfNeeded(user);
    if (needsReset) {
      await db
        .update(usersTable)
        .set({ minutesUsedToday: 0, lastUsageResetAt: new Date() })
        .where(eq(usersTable.id, userId));
      user.minutesUsedToday = 0;
      user.lastUsageResetAt = new Date();
    }
  } catch (err) {
    logger.warn({ err, userId }, "getUserWithResetCheck: daily reset skipped");
  }

  const afterComplimentary = await expireAdminComplimentaryIfDue(user);
  try {
    const { expireCanceledPaddleAccessIfDue } = await import("./paddle.js");
    return expireCanceledPaddleAccessIfDue(afterComplimentary);
  } catch (err) {
    logger.warn({ err, userId }, "getUserWithResetCheck: Paddle cancel-expiry skipped");
    return afterComplimentary;
  }
}

export function buildUserInfo(user: User) {
  const trialDaysRemaining = getTrialDaysRemaining(user);
  const trialExpired = isTrialExpired(user);
  const dailyLimit = Number(user.dailyLimitMinutes);
  const usedToday = Number(user.minutesUsedToday);
  const minutesRemainingToday = Math.max(
    0,
    (Number.isFinite(dailyLimit) ? dailyLimit : 0) - (Number.isFinite(usedToday) ? usedToday : 0),
  );
  return {
    id: user.id,
    username: user.username,
    email: user.email ?? undefined,
    isAdmin: user.isAdmin,
    isActive: user.isActive,
    planType: user.planType ?? "trial-libre",
    translationEnabled: translationEnabledForUser(user),
    emailVerified: user.emailVerified ?? false,
    trialStartedAt: user.trialStartedAt,
    trialEndsAt: user.trialEndsAt,
    trialDaysRemaining,
    trialExpired,
    paidCycleDaysRemaining: getPaidCycleDaysRemaining(user),
    dailyLimitMinutes: Number.isFinite(dailyLimit) ? dailyLimit : user.dailyLimitMinutes,
    minutesUsedToday: Number.isFinite(usedToday) ? usedToday : user.minutesUsedToday,
    minutesRemainingToday,
    totalMinutesUsed: Number(user.totalMinutesUsed) || 0,
    totalSessions: Number(user.totalSessions) || 0,
    isGoogleAccount: isGoogleOnlyAccount(user),
    twoFactorEnabled: Boolean(user.twoFactorEnabled),
  };
}

import { Router } from "express";
import {
  db,
  pool,
  usersTable,
  trialConsumedEmailsTable,
  feedbackTable,
  sessionsTable,
  supportTicketsTable,
  supportRepliesTable,
  errorLogsTable,
  loginEventsTable,
  shareEventsTable,
  adminActivityEventsTable,
} from "@workspace/db";
import { eq, sql, gt, isNull, isNotNull, and, desc, gte, lt, inArray, notInArray } from "drizzle-orm";
import { requireAdmin } from "../middlewares/requireAuth.js";
import { hashPassword } from "../lib/password.js";
import {
  getTrialDaysRemaining,
  isTrialLikePlanType,
  liveTranslateUsesMachineTranslation,
  expireAdminComplimentaryIfDue,
  planUsesTrialSonioxX,
  TRIAL_LIKE_PLAN_TYPES,
} from "../lib/usage.js";
import {
  closeOpenSessionById,
  closeOpenSessionsForUser,
  planSwitchRemountsWorkspace,
  reconcileUserMinutesUsedToday,
} from "../lib/close-open-sessions.js";
import {
  effectiveSessionSecondsSql,
  effectiveSessionSecondsSqlAliasS,
} from "../lib/session-billable-seconds.js";
import {
  dbPlanTypeFromPayPalBilling,
  billingPlanBenefitsLine,
  billingPlanTierDisplayName,
  billingProductKeyFromPlanType,
  extractPayPalCustomId,
  extractPayPalSubscriptionNextBillingTime,
  extractPayPalSubscriptionPlanId,
  extractPayPalSubscriptionStartTime,
  fetchPayPalSubscription,
  fetchPayPalSubscriptionTransactions,
  inferPlanTypeFromPayPalPlanId,
  paypalPlanConfig,
  PUBLIC_BASIC_DAILY_LIMIT_MINUTES,
  PUBLIC_PROFESSIONAL_DAILY_LIMIT_MINUTES,
  PUBLIC_STARTER_DAILY_LIMIT_MINUTES,
  subscriptionPeriodEndFallback,
} from "../lib/paypal.js";
import { sessionStore, liveSessionPresence } from "../lib/session-store.js";
import { logger } from "../lib/logger.js";
import { deactivateUserAccount } from "../lib/erase-user-account.js";
import { effectiveMtLane } from "../lib/hetzner-mt-db-routing.js";
import {
  getHetznerLaneBaseUrl,
  getHetznerRoutingNumSlots,
  hetznerLaneBaseIsDistinctAmongActive,
  hetznerWorkerHostGroupLabel,
  isHetznerLaneActiveInRouter,
  type CoreLane,
} from "../lib/hetzner-core-router.js";
import { langConfig, updateLangConfig, ALL_LANGUAGES } from "../lib/lang-config.js";
import { sendAdminReplyEmail, sendTicketResolvedEmail } from "../lib/email.js";
import { computeTrialEndsAt, TRIAL_DAILY_LIMIT_MINUTES } from "../lib/trial-constants.js";
import {
  sendSubscriptionConfirmationEmail,
  sendSubscriptionRenewalEmail,
  sendTrialExtensionActivatedEmail,
} from "../lib/transactional-email.js";
import { formatEmailDate } from "../lib/email-template.js";
import {
  appCalendarDayIsoKeyForDaysAgo,
  appCalendarStartOfDayPlusDays,
  appMonthRangeUtc,
  appYearMonthContaining,
  countAppTimezoneWeekdaysInclusive,
  countAppCalendarDaysInclusive,
  startOfAppDay,
  startOfAppDayFromIsoDate,
  startOfAppDayMinusDays,
  startOfAppMonth,
} from "@workspace/app-timezone";

const router = Router();

function billingPlanFromCustomIdSegment(raw: string): "starter" | "basic" | "professional" | "platinum" | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === "unlimited") return "platinum";
  if (s === "starter" || s === "starter-soniox-x") return "starter";
  if (s === "basic" || s === "basic-libre" || s === "basic-hetzner" || s === "basic-openai" || s === "basic-soniox-x" || s === "morsy-basic") {
    return "basic";
  }
  if (s === "professional" || s === "professional-libre" || s === "professional-openai" || s === "professional-soniox-x") return "professional";
  if (s === "platinum" || s === "platinum-libre" || s === "platinum-openai") return "platinum";
  return null;
}

/** Same 30-day fallback as PayPal when `subscription_period_ends_at` is missing (admin UI uses this for estimates). */
const BILLING_FALLBACK_MS = 30 * 24 * 60 * 60 * 1000;

// ── Cost constants ─────────────────────────────────────────────────────────
// STT is always Soniox. Native translation (Chunk v2) is billed in the same
// Soniox stream — Soniox publishes ~$0.06/hr extra output tokens (~$0.001/min).
// Stored translation_cost is OpenAI /translate only (legacy leftover plans).
const SONIOX_STT_COST_PER_MIN = 0.0025;
const SONIOX_COST_PER_MIN = SONIOX_STT_COST_PER_MIN;
const SONIOX_NATIVE_TRANSLATION_COST_PER_MIN = 0.001;
const SONIOX_COMBINED_COST_PER_MIN = SONIOX_STT_COST_PER_MIN + SONIOX_NATIVE_TRANSLATION_COST_PER_MIN;
/** One paid month = 30 days of the plan’s daily hours (Basic 5h, Professional/Platinum 12h). */
const PAID_BILLING_DAYS_PER_MONTH = 30;

function roundAdminHours(n: number): number {
  return Math.round(n * 100) / 100;
}
function roundAdminUsd(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

const SONIOX_COMBINED_COST_PER_HOUR = SONIOX_COMBINED_COST_PER_MIN * 60;

function planProductDailyHours(planType: string): number {
  const p = (planType ?? "").trim().toLowerCase();
  if (
    p === "professional" ||
    p === "professional-libre" ||
    p === "professional-openai" ||
    p === "professional-soniox-x" ||
    p === "platinum" ||
    p === "platinum-libre" ||
    p === "platinum-openai" ||
    p === "unlimited"
  ) {
    return PUBLIC_PROFESSIONAL_DAILY_LIMIT_MINUTES / 60;
  }
  if (p === "starter" || p === "starter-soniox-x") {
    return PUBLIC_STARTER_DAILY_LIMIT_MINUTES / 60;
  }
  if (p === "trial" || p === "trial-openai" || p === "trial-libre" || p === "trial-hetzner" || p === "trial-soniox-x") {
    return TRIAL_DAILY_LIMIT_MINUTES / 60;
  }
  if (p === "basic" || p === "basic-openai" || p === "basic-libre" || p === "basic-hetzner" || p === "basic-soniox-x") {
    return PUBLIC_BASIC_DAILY_LIMIT_MINUTES / 60;
  }
  return 0;
}

function sonioxUsdFromHours(hours: number): number {
  return roundAdminUsd(Math.max(0, hours) * SONIOX_COMBINED_COST_PER_HOUR);
}

type PaidSubscriberRangeMode = "month" | "since_subscribe" | "custom";

async function buildPaidSubscriberReport(opts: {
  mode: PaidSubscriberRangeMode;
  month?: string;
  from?: string;
  to?: string;
}): Promise<
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: number; error: string }
> {
  const now = new Date();
  const mode = opts.mode;
  let rangeStart: Date;
  let rangeEndExclusive: Date;
  let label: string;
  let monthKey: string | null = null;

  if (mode === "since_subscribe") {
    rangeStart = new Date("2000-01-01T00:00:00.000Z");
    rangeEndExclusive = now;
    label = "Every session, any plan";
  } else if (mode === "custom") {
    const from = startOfAppDayFromIsoDate(opts.from ?? "");
    const toDay = startOfAppDayFromIsoDate(opts.to ?? "");
    if (!from || !toDay) {
      return { ok: false, status: 400, error: "Custom range needs from and to as YYYY-MM-DD." };
    }
    if (from.getTime() > toDay.getTime()) {
      return { ok: false, status: 400, error: "Custom range from must be on or before to." };
    }
    rangeStart = from;
    rangeEndExclusive = appCalendarStartOfDayPlusDays(toDay, 1);
    label = `${opts.from} → ${opts.to}`;
  } else {
    const ym = opts.month && /^\d{4}-\d{2}$/.test(opts.month)
      ? opts.month
      : appYearMonthContaining(now);
    const monthRange = appMonthRangeUtc(ym);
    if (!monthRange) {
      return { ok: false, status: 400, error: "Month must be YYYY-MM." };
    }
    rangeStart = monthRange.start;
    rangeEndExclusive = monthRange.endExclusive;
    monthKey = ym;
    label = ym;
  }

  const periodLastInclusive = new Date(Math.max(rangeStart.getTime(), rangeEndExclusive.getTime() - 1));
  const entitledLastInclusive = mode === "since_subscribe" ? now : periodLastInclusive;
  const calendarDays = mode === "since_subscribe"
    ? 0
    : Math.max(1, countAppCalendarDaysInclusive(rangeStart, entitledLastInclusive));
  const calendarWeekdays = mode === "since_subscribe"
    ? 0
    : countAppTimezoneWeekdaysInclusive(rangeStart, entitledLastInclusive);
  const calendarWeekendDays = Math.max(0, calendarDays - calendarWeekdays);

  const usageRows = await db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      email: usersTable.email,
      planType: usersTable.planType,
      createdAt: usersTable.createdAt,
      minutes: sql<number>`COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 60.0`,
      sessions: sql<number>`COUNT(*) FILTER (WHERE (${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0)::int`,
    })
    .from(sql`sessions s`)
    .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
    .where(and(
      sql`s.started_at >= ${rangeStart}`,
      sql`s.started_at < ${rangeEndExclusive}`,
    ))
    .groupBy(usersTable.id, usersTable.username, usersTable.email, usersTable.planType, usersTable.createdAt)
    .having(sql`COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) > 0`);

  const users = usageRows.map((u) => {
    const minutesUsed = Math.max(0, Number(u.minutes) || 0);
    const hoursUsed = roundAdminHours(minutesUsed / 60);
    const sessions = Math.max(0, Number(u.sessions) || 0);
    const usedCostUsd = sonioxUsdFromHours(hoursUsed);
    const dailyHours = planProductDailyHours(u.planType);
    return {
      username: u.username,
      email: u.email ?? null,
      planType: u.planType,
      subscribedAt: u.createdAt.toISOString(),
      paidStartEstimated: false,
      monthsPaid: 1,
      sessions,
      dailyCapHours: dailyHours,
      hoursEntitled: 0,
      hoursUsed,
      hoursUnused: 0,
      hoursOverage: 0,
      usedCostUsd,
      unusedCostUsd: 0,
      entitledCostUsd: 0,
      months: [] as Array<{
        month: string;
        billingDays: number;
        dailyHours: number;
        hoursEntitled: number;
        hoursUsed: number;
        hoursUnused: number;
        hoursOverage: number;
        usedCostUsd: number;
        unusedCostUsd: number;
        entitledCostUsd: number;
      }>,
    };
  }).sort((a, b) => b.hoursUsed - a.hoursUsed || a.username.localeCompare(b.username));

  const totalMinutes = usageRows.reduce((sum, row) => sum + Math.max(0, Number(row.minutes) || 0), 0);

  const totals = users.reduce(
    (acc, u) => {
      acc.paidUsers += 1;
      acc.sessions += u.sessions;
      acc.monthsPaid += u.monthsPaid;
      acc.hoursEntitled += u.hoursEntitled;
      acc.hoursUsed += u.hoursUsed;
      acc.hoursUnused += u.hoursUnused;
      acc.hoursOverage += u.hoursOverage;
      acc.usedCostUsd += u.usedCostUsd;
      acc.unusedCostUsd += u.unusedCostUsd;
      acc.entitledCostUsd += u.entitledCostUsd;
      return acc;
    },
    {
      paidUsers: 0,
      sessions: 0,
      monthsPaid: 0,
      hoursEntitled: 0,
      hoursUsed: 0,
      hoursUnused: 0,
      hoursOverage: 0,
      usedCostUsd: 0,
      unusedCostUsd: 0,
      entitledCostUsd: 0,
    },
  );

  return {
    ok: true,
    body: {
      mode,
      label,
      month: monthKey,
      rangeStart: rangeStart.toISOString(),
      rangeEnd: new Date(rangeEndExclusive.getTime() - 1).toISOString(),
      includesWeekends: true,
      billingDaysPerMonth: PAID_BILLING_DAYS_PER_MONTH,
      basicHoursPerMonth: (PUBLIC_BASIC_DAILY_LIMIT_MINUTES / 60) * PAID_BILLING_DAYS_PER_MONTH,
      professionalHoursPerMonth: (PUBLIC_PROFESSIONAL_DAILY_LIMIT_MINUTES / 60) * PAID_BILLING_DAYS_PER_MONTH,
      calendarDays,
      calendarWeekdays,
      calendarWeekendDays,
      costPerMinCombined: SONIOX_COMBINED_COST_PER_MIN,
      costPerHourCombined: SONIOX_COMBINED_COST_PER_HOUR,
      totals: {
        paidUsers: totals.paidUsers,
        sessions: totals.sessions,
        monthsPaid: totals.monthsPaid,
        hoursEntitled: roundAdminHours(totals.hoursEntitled),
        hoursUsed: roundAdminHours(totalMinutes / 60),
        hoursUnused: roundAdminHours(totals.hoursUnused),
        hoursOverage: roundAdminHours(totals.hoursOverage),
        usedCostUsd: sonioxUsdFromHours(totalMinutes / 60),
        unusedCostUsd: roundAdminUsd(totals.unusedCostUsd),
        entitledCostUsd: roundAdminUsd(totals.entitledCostUsd),
        estSonioxCostUsd: sonioxUsdFromHours(totalMinutes / 60),
      },
      users,
    },
  };
}

type UsageLedgerSlice = {
  days: number;
  dailyHours: number;
  hoursEntitled: number;
  hoursUsed: number;
  hoursLeft: number;
  usedCostUsd: number;
  leftCostUsd: number;
};

function emptyUsageSlice(hoursUsed: number, dailyHours: number): UsageLedgerSlice {
  const used = roundAdminHours(hoursUsed);
  return {
    days: 0,
    dailyHours,
    hoursEntitled: 0,
    hoursUsed: used,
    hoursLeft: 0,
    usedCostUsd: sonioxUsdFromHours(used),
    leftCostUsd: 0,
  };
}

/** Hours left for one calendar month, starting on the subscribe day through the end of that month. */
function usageSliceForMonth(opts: {
  paidAt: Date | null;
  isPaid: boolean;
  dailyHours: number;
  monthStart: Date;
  monthEndExclusive: Date;
  hoursUsed: number;
}): UsageLedgerSlice {
  const used = roundAdminHours(Math.max(0, opts.hoursUsed));
  const usedCostUsd = sonioxUsdFromHours(used);
  if (!opts.isPaid || !opts.paidAt || opts.dailyHours <= 0 || opts.paidAt.getTime() >= opts.monthEndExclusive.getTime()) {
    return { ...emptyUsageSlice(used, opts.dailyHours), usedCostUsd };
  }
  const windowStart = opts.paidAt.getTime() > opts.monthStart.getTime() ? opts.paidAt : opts.monthStart;
  const lastInclusive = new Date(opts.monthEndExclusive.getTime() - 1);
  const days = countAppCalendarDaysInclusive(windowStart, lastInclusive);
  const hoursEntitled = roundAdminHours(opts.dailyHours * days);
  const hoursLeft = roundAdminHours(Math.max(0, hoursEntitled - used));
  return {
    days,
    dailyHours: opts.dailyHours,
    hoursEntitled,
    hoursUsed: used,
    hoursLeft,
    usedCostUsd,
    leftCostUsd: sonioxUsdFromHours(hoursLeft),
  };
}

async function buildUsageLedger(): Promise<Record<string, unknown>> {
  const now = new Date();
  const thisMonth = appYearMonthContaining(now);
  const thisRange = appMonthRangeUtc(thisMonth);
  if (!thisRange) {
    throw new Error("Could not resolve the current month");
  }
  const previousMonth = appYearMonthContaining(new Date(thisRange.start.getTime() - 1));
  const previousRange = appMonthRangeUtc(previousMonth);
  if (!previousRange) {
    throw new Error("Could not resolve the previous month");
  }
  const yesterdayStart = startOfAppDayMinusDays(now, 1);
  const todayStart = startOfAppDay(now);
  const seconds = sql.raw(effectiveSessionSecondsSqlAliasS());

  const [people, usageRows] = await Promise.all([
    db
      .select({
        id: usersTable.id,
        username: usersTable.username,
        email: usersTable.email,
        planType: usersTable.planType,
        subscriptionStartedAt: usersTable.subscriptionStartedAt,
        subscriptionPeriodEndsAt: usersTable.subscriptionPeriodEndsAt,
        createdAt: usersTable.createdAt,
        dailyLimitMinutes: usersTable.dailyLimitMinutes,
      })
      .from(usersTable)
      .where(eq(usersTable.isAdmin, false)),
    db
      .select({
        userId: sql<number>`s.user_id`,
        thisMinutes: sql<number>`COALESCE(SUM((${seconds})) FILTER (WHERE s.started_at >= ${thisRange.start} AND s.started_at < ${thisRange.endExclusive}), 0) / 60.0`,
        previousMinutes: sql<number>`COALESCE(SUM((${seconds})) FILTER (WHERE s.started_at >= ${previousRange.start} AND s.started_at < ${previousRange.endExclusive}), 0) / 60.0`,
        yesterdayMinutes: sql<number>`COALESCE(SUM((${seconds})) FILTER (WHERE s.started_at >= ${yesterdayStart} AND s.started_at < ${todayStart}), 0) / 60.0`,
        allMinutes: sql<number>`COALESCE(SUM((${seconds})), 0) / 60.0`,
      })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(eq(usersTable.isAdmin, false))
      .groupBy(sql`s.user_id`),
  ]);

  const usageByUser = new Map<number, {
    thisMinutes: number;
    previousMinutes: number;
    yesterdayMinutes: number;
    allMinutes: number;
  }>();
  for (const row of usageRows) {
    usageByUser.set(Number(row.userId), {
      thisMinutes: Math.max(0, Number(row.thisMinutes) || 0),
      previousMinutes: Math.max(0, Number(row.previousMinutes) || 0),
      yesterdayMinutes: Math.max(0, Number(row.yesterdayMinutes) || 0),
      allMinutes: Math.max(0, Number(row.allMinutes) || 0),
    });
  }

  const users = people.map((person) => {
    const usage = usageByUser.get(person.id) ?? {
      thisMinutes: 0,
      previousMinutes: 0,
      yesterdayMinutes: 0,
      allMinutes: 0,
    };
    const isPaid = !isTrialLikePlanType(person.planType);
    const paid = isPaid
      ? resolvePaidStartedAt({
          subscriptionStartedAt: person.subscriptionStartedAt,
          subscriptionPeriodEndsAt: person.subscriptionPeriodEndsAt,
          createdAt: person.createdAt,
        })
      : null;
    const storedHours = Number(person.dailyLimitMinutes) / 60;
    const productHours = planProductDailyHours(person.planType);
    const dailyHours = Number.isFinite(storedHours) && storedHours > 0 && storedHours <= 12
      ? storedHours
      : productHours;
    const thisMonthSlice = usageSliceForMonth({
      paidAt: paid?.at ?? null,
      isPaid,
      dailyHours,
      monthStart: thisRange.start,
      monthEndExclusive: thisRange.endExclusive,
      hoursUsed: usage.thisMinutes / 60,
    });
    const previousMonthSlice = usageSliceForMonth({
      paidAt: paid?.at ?? null,
      isPaid,
      dailyHours,
      monthStart: previousRange.start,
      monthEndExclusive: previousRange.endExclusive,
      hoursUsed: usage.previousMinutes / 60,
    });
    const yesterdayHours = roundAdminHours(usage.yesterdayMinutes / 60);
    const allHours = roundAdminHours(usage.allMinutes / 60);
    const active =
      isPaid ||
      thisMonthSlice.hoursUsed > 0 ||
      previousMonthSlice.hoursUsed > 0 ||
      yesterdayHours > 0 ||
      allHours > 0;
    if (!active) return null;
    return {
      username: person.username,
      email: person.email ?? null,
      planType: person.planType,
      subscribedAt: paid ? paid.at.toISOString() : null,
      paidStartEstimated: paid?.estimated ?? false,
      dailyCapHours: dailyHours,
      thisMonth: thisMonthSlice,
      previousMonth: previousMonthSlice,
      yesterday: {
        hoursUsed: yesterdayHours,
        usedCostUsd: sonioxUsdFromHours(yesterdayHours),
      },
      allTime: {
        hoursUsed: allHours,
        usedCostUsd: sonioxUsdFromHours(allHours),
      },
    };
  }).filter((row): row is NonNullable<typeof row> => row != null)
    .sort((a, b) =>
      b.thisMonth.hoursUsed - a.thisMonth.hoursUsed ||
      b.previousMonth.hoursUsed - a.previousMonth.hoursUsed ||
      b.allTime.hoursUsed - a.allTime.hoursUsed ||
      a.username.localeCompare(b.username),
    );

  const totals = users.reduce(
    (acc, user) => {
      acc.users += 1;
      acc.thisMonthUsed += user.thisMonth.hoursUsed;
      acc.thisMonthLeft += user.thisMonth.hoursLeft;
      acc.thisMonthUsedCost += user.thisMonth.usedCostUsd;
      acc.thisMonthLeftCost += user.thisMonth.leftCostUsd;
      acc.previousMonthUsed += user.previousMonth.hoursUsed;
      acc.previousMonthLeft += user.previousMonth.hoursLeft;
      acc.previousMonthUsedCost += user.previousMonth.usedCostUsd;
      acc.previousMonthLeftCost += user.previousMonth.leftCostUsd;
      acc.yesterdayUsed += user.yesterday.hoursUsed;
      acc.yesterdayCost += user.yesterday.usedCostUsd;
      acc.allTimeUsed += user.allTime.hoursUsed;
      acc.allTimeCost += user.allTime.usedCostUsd;
      return acc;
    },
    {
      users: 0,
      thisMonthUsed: 0,
      thisMonthLeft: 0,
      thisMonthUsedCost: 0,
      thisMonthLeftCost: 0,
      previousMonthUsed: 0,
      previousMonthLeft: 0,
      previousMonthUsedCost: 0,
      previousMonthLeftCost: 0,
      yesterdayUsed: 0,
      yesterdayCost: 0,
      allTimeUsed: 0,
      allTimeCost: 0,
    },
  );

  return {
    thisMonth,
    previousMonth,
    yesterday: appCalendarDayIsoKeyForDaysAgo(now, 1),
    timeZone: "America/New_York",
    costPerHourCombined: SONIOX_COMBINED_COST_PER_HOUR,
    totals: {
      users: totals.users,
      thisMonth: {
        hoursUsed: roundAdminHours(totals.thisMonthUsed),
        hoursLeft: roundAdminHours(totals.thisMonthLeft),
        usedCostUsd: roundAdminUsd(totals.thisMonthUsedCost),
        leftCostUsd: roundAdminUsd(totals.thisMonthLeftCost),
      },
      previousMonth: {
        hoursUsed: roundAdminHours(totals.previousMonthUsed),
        hoursLeft: roundAdminHours(totals.previousMonthLeft),
        usedCostUsd: roundAdminUsd(totals.previousMonthUsedCost),
        leftCostUsd: roundAdminUsd(totals.previousMonthLeftCost),
      },
      yesterday: {
        hoursUsed: roundAdminHours(totals.yesterdayUsed),
        usedCostUsd: roundAdminUsd(totals.yesterdayCost),
      },
      allTime: {
        hoursUsed: roundAdminHours(totals.allTimeUsed),
        usedCostUsd: roundAdminUsd(totals.allTimeCost),
      },
    },
    users,
  };
}

function resolvePaidStartedAt(u: {
  subscriptionStartedAt: Date | null;
  subscriptionPeriodEndsAt: Date | null;
  createdAt: Date;
}): { at: Date; estimated: boolean } {
  if (u.subscriptionStartedAt && Number.isFinite(u.subscriptionStartedAt.getTime())) {
    return { at: u.subscriptionStartedAt, estimated: false };
  }
  if (u.subscriptionPeriodEndsAt && Number.isFinite(u.subscriptionPeriodEndsAt.getTime())) {
    return {
      at: new Date(u.subscriptionPeriodEndsAt.getTime() - BILLING_FALLBACK_MS),
      estimated: true,
    };
  }
  return { at: u.createdAt, estimated: true };
}

function paidBillingWindowForUser(
  u: (typeof usersTable)["$inferSelect"],
  minutesInPeriod: number,
): Record<string, string | number | boolean> | null {
  if (u.isAdmin || isTrialLikePlanType(u.planType)) return null;
  const start = new Date(u.subscriptionStartedAt ?? u.createdAt);
  const end = new Date(
    u.subscriptionPeriodEndsAt?.getTime() ?? start.getTime() + BILLING_FALLBACK_MS,
  );
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return null;
  if (end.getTime() <= start.getTime()) return null;
  const periodMs = end.getTime() - start.getTime();
  const daysInPeriod = Math.min(366, Math.max(1, Math.ceil(periodMs / 86_400_000)));
  const weekdaysInPeriod = Math.min(
    daysInPeriod,
    Math.max(0, countAppTimezoneWeekdaysInclusive(start, new Date(end.getTime() - 1))),
  );
  const weekendDaysInPeriod = Math.max(0, daysInPeriod - weekdaysInPeriod);
  const dailyCapMin = Number(u.dailyLimitMinutes);
  if (!Number.isFinite(dailyCapMin) || dailyCapMin <= 0) return null;
  const dailyHours = dailyCapMin / 60;
  const eligibleHours = dailyHours * daysInPeriod;
  const eligibleHoursWeekdaysOnly = dailyHours * weekdaysInPeriod;
  const now = Date.now();
  const sliceEnd = Math.min(now, end.getTime());
  const elapsedMs = Math.max(0, sliceEnd - start.getTime());
  /** Avoid divide-by-zero on brand-new periods; extrapolate from at least ~1h elapsed. */
  const elapsedDays = Math.max(elapsedMs / 86_400_000, 1 / 24);
  const usedHours = minutesInPeriod / 60;
  const projectedHours = Math.min(eligibleHours, (usedHours / elapsedDays) * daysInPeriod);
  const estSonioxCostUsd =
    Math.round(
      (minutesInPeriod * (SONIOX_STT_COST_PER_MIN + SONIOX_NATIVE_TRANSLATION_COST_PER_MIN) +
        Number.EPSILON) *
        100,
    ) / 100;

  return {
    paidBillingPeriodStartAt: start.toISOString(),
    paidBillingPeriodEndAt: end.toISOString(),
    paidBillingPeriodDays: daysInPeriod,
    paidBillingWeekdaysInPeriod: weekdaysInPeriod,
    paidBillingWeekendDaysInPeriod: weekendDaysInPeriod,
    /** Eligible hours use full calendar days (Sat/Sun included). */
    paidBillingIncludesWeekends: true,
    paidBillingDailyCapHours: Math.round((dailyCapMin / 60) * 100) / 100,
    paidBillingEligibleHours: Math.round(eligibleHours * 10) / 10,
    paidBillingEligibleHoursWeekdaysOnly: Math.round(eligibleHoursWeekdaysOnly * 10) / 10,
    paidBillingMinutesUsedInPeriod: Math.round(minutesInPeriod * 10) / 10,
    paidBillingHoursUsedInPeriod: Math.round(usedHours * 10) / 10,
    paidBillingProjectedHoursAtPeriodEnd: Math.round(projectedHours * 10) / 10,
    paidBillingEstSonioxCostUsd: estSonioxCostUsd,
    paidBillingUsesSignupProxyForStart: !u.subscriptionStartedAt,
    paidBillingUsesEstimatedPeriodEnd: !u.subscriptionPeriodEndsAt,
  };
}

const SONIOX_NATIVE_ANALYTICS_WHERE = sql`(
  LOWER(${usersTable.planType}) IN ('trial-openai', 'basic-hetzner', 'professional-libre', 'trial-soniox-x', 'trial-hetzner', 'starter-soniox-x', 'basic-soniox-x', 'professional-soniox-x')
)`;
const HETZNER_MT_ANALYTICS_WHERE = sql`(
  LOWER(${usersTable.planType}) IN ('basic-libre', 'basic', 'professional')
)`;
const OPENAI_MT_ANALYTICS_WHERE = sql`(
  NOT (${SONIOX_NATIVE_ANALYTICS_WHERE}) AND NOT (${HETZNER_MT_ANALYTICS_WHERE})
)`;

function stackKeyFromPlanType(planType: string | null | undefined): "soniox" | "hetzner" | "openai" {
  const p = (planType ?? "").trim().toLowerCase();
  if (
    p === "trial-openai" ||
    p === "basic-hetzner" ||
    p === "professional-libre" ||
    p === "trial-soniox-x" ||
    p === "trial-hetzner" ||
    p === "starter-soniox-x" ||
    p === "basic-soniox-x" ||
    p === "professional-soniox-x"
  ) return "soniox";
  if (p === "basic-libre" || p === "basic" || p === "professional") return "hetzner";
  return "openai";
}

const PLAN_PRICES: Record<string, number> = {
  basic: 59,
  "morsy-urgent":      59,
  "legacy2":           59,
  "basic-libre":       59,
  "basic-hetzner":     59,
  "basic-soniox-x":    59,
  "basic-openai":      59,
  professional:        99,
  "professional-libre": 99,
  "professional-soniox-x": 99,
  "professional-openai": 99,
  platinum:            179,
  "platinum-openai":   179,
  "platinum-libre":    179,
  unlimited:           179,
  trial:               0,
  "trial-openai":      0,
  "trial-libre":       0,
  "trial-hetzner":     0,
  "trial-soniox-x":    0,
  starter:             35,
  "starter-soniox-x":  35,
};

/** Plans the admin picker can assign. Leftover DB values stay valid on save if the user already has them. */
const ADMIN_ASSIGNABLE_PLAN_TYPES = new Set([
  "trial-openai",
  "basic-hetzner",
  "professional-libre",
  "trial-soniox-x",
  "starter-soniox-x",
  "basic-soniox-x",
  "professional-soniox-x",
]);

function defaultDailyLimitMinutesForPlanType(planType: string): number | null {
  const p = (planType ?? "").trim().toLowerCase();
  if (!p) return null;
  if (isTrialLikePlanType(p)) return TRIAL_DAILY_LIMIT_MINUTES;
  // Public Professional only. Leftover professional / professional-openai stay on the historic 12h cap.
  if (p === "professional-libre") return paypalPlanConfig("professional").dailyLimitMinutes;
  if (p === "professional" || p === "professional-openai") return 720;
  const billingKey = billingProductKeyFromPlanType(p);
  if (!billingKey) return null;
  return paypalPlanConfig(billingKey).dailyLimitMinutes;
}

type ActiveSessionRow = {
  sessionId: number;
  userId: number;
  startedAt: Date;
  lastActivityAt?: Date | null;
  langPair: string | null;
  username: string;
  email: string | null;
  planType: string | null;
  trialEndsAt: Date | null;
  dailyLimitMinutes: number | null;
  subscriptionStatus: string | null;
  subscriptionPlan: string | null;
  hetznerMtManualLane: number | null;
  hetznerMtAssignedLane: number | null;
  sessionPayCurrency?: string | null;
  sessionPayAmount?: number | null;
  sessionPayUnit?: string | null;
};

function sessionPayFields(row: {
  sessionPayCurrency?: string | null;
  sessionPayAmount?: number | null;
  sessionPayUnit?: string | null;
}): {
  sessionPayCurrency: string | null;
  sessionPayAmount: number | null;
  sessionPayUnit: "minute" | "hour" | null;
} {
  const amount = Number(row.sessionPayAmount);
  const unit = row.sessionPayUnit === "hour" ? "hour" : row.sessionPayUnit === "minute" ? "minute" : null;
  const currency =
    typeof row.sessionPayCurrency === "string" && /^[A-Z]{3}$/.test(row.sessionPayCurrency)
      ? row.sessionPayCurrency
      : null;
  if (!Number.isFinite(amount) || amount <= 0 || !unit || !currency) {
    return { sessionPayCurrency: null, sessionPayAmount: null, sessionPayUnit: null };
  }
  return { sessionPayCurrency: currency, sessionPayAmount: amount, sessionPayUnit: unit };
}

type FraudWatchUserLite = {
  id: number;
  username: string;
  email: string | null;
  planType: string;
  createdAt: Date;
  googleAccountId: string | null;
  paypalSubscriptionId: string | null;
  stripeSubscriptionId: string | null;
};

type FraudWatchLoginLite = {
  userId: number | null;
  ip: string | null;
  ua: string | null;
  success: boolean;
  createdAt: Date;
};

type CoreLaneColor = "blue" | "violet";
type EnrichedCorePlacement = {
  coreLane: CoreLane;
  coreLaneColor: CoreLaneColor;
  coreNodeLabel: string;
};

function planUsesChunkV2SonioxNative(planType: string | null | undefined): boolean {
  const p = (planType ?? "").trim().toLowerCase();
  return p === "trial-openai" || p === "basic-hetzner" || p === "professional-libre";
}

function computeCorePlacement(rows: ActiveSessionRow[]): Map<number, EnrichedCorePlacement> {
  const out = new Map<number, EnrichedCorePlacement>();

  for (const r of rows) {
    if (!liveTranslateUsesMachineTranslation(r)) continue;
    const eff = effectiveMtLane(r.hetznerMtManualLane, r.hetznerMtAssignedLane);
    if (eff == null) continue;

    const baseUrlRaw = getHetznerLaneBaseUrl(eff).trim();
    const coreNodeLabel = baseUrlRaw ? hetznerWorkerHostGroupLabel(baseUrlRaw) : "HZ";
    const coreLaneColor: CoreLaneColor = eff >= 3 ? "violet" : "blue";
    out.set(r.sessionId, { coreLane: eff, coreLaneColor, coreNodeLabel });
  }
  return out;
}

/** Human-readable live `/translate` path + Hetzner lane from DB (`sessions.hetzner_mt_*`). */
function buildTranslationRouteDetail(
  r: ActiveSessionRow,
  translationStack: "libre" | "openai" | "soniox",
  coreLane: CoreLane | null,
): string {
  if (translationStack === "soniox") {
    return "Live translation: Soniox native (Chunk v2)";
  }
  if (translationStack === "openai") {
    return "Live /translate: OpenAI";
  }
  if (coreLane != null) {
    const base = getHetznerLaneBaseUrl(coreLane).trim();
    const hz = base ? hetznerWorkerHostGroupLabel(base) : "HZ";
    return `Live /translate: Hetzner · ${hz} · Core ${coreLane}${base ? ` · ${base}` : ""}`;
  }
  return "Live /translate: Hetzner (lane unassigned)";
}

/**
 * Per-user open-session counts and ordinal (detect duplicate DB rows for one customer).
 */
function enrichActiveSessionRows<T extends ActiveSessionRow>(
  rows: T[],
): Array<
  T & {
    openSessionsForUser: number;
    openSessionOrdinal: number;
    translationStack: "libre" | "openai" | "soniox";
    translationRouteDetail: string;
    coreLane: CoreLane | null;
    coreLaneColor: CoreLaneColor | null;
    coreNodeLabel: string | null;
  }
> {
  const corePlacementBySessionId = computeCorePlacement(rows);
  const byUser = new Map<number, T[]>();
  for (const r of rows) {
    const list = byUser.get(r.userId) ?? [];
    list.push(r);
    byUser.set(r.userId, list);
  }
  for (const list of byUser.values()) {
    list.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  }
  const ordinalBySessionId = new Map<number, number>();
  for (const list of byUser.values()) {
    list.forEach((r, i) => {
      ordinalBySessionId.set(r.sessionId, i + 1);
    });
  }
  return rows.map((r) => {
    const translationStack = planUsesChunkV2SonioxNative(r.planType) || planUsesTrialSonioxX(r.planType)
      ? "soniox"
      : (liveTranslateUsesMachineTranslation(r) ? "libre" : "openai");
    const coreLane = corePlacementBySessionId.get(r.sessionId)?.coreLane ?? null;
    return {
      ...r,
      openSessionsForUser: byUser.get(r.userId)?.length ?? 1,
      openSessionOrdinal: ordinalBySessionId.get(r.sessionId) ?? 1,
      translationStack,
      translationRouteDetail: buildTranslationRouteDetail(r, translationStack, coreLane),
      coreLane,
      coreLaneColor: corePlacementBySessionId.get(r.sessionId)?.coreLaneColor ?? null,
      coreNodeLabel: corePlacementBySessionId.get(r.sessionId)?.coreNodeLabel ?? null,
    };
  });
}

function hetznerLiveSessionAdminPayloadFromDb(row: {
  hetznerMtManualLane: number | null;
  hetznerMtAssignedLane: number | null;
}): {
  hetznerCoreRoutingMode: "auto" | "manual";
  hetznerManualCoreLane: CoreLane | null;
  liveHetznerLane: CoreLane | null;
  liveHetznerBaseUrl: string | null;
  liveHetznerNodeLabel: string | null;
} {
  const manualRaw = row.hetznerMtManualLane;
  const manualValid =
    manualRaw != null && Number.isFinite(Number(manualRaw))
      ? (Math.trunc(Number(manualRaw)) as CoreLane)
      : null;
  const mode: "auto" | "manual" =
    manualValid != null && manualValid >= 1 && manualValid <= 4 ? "manual" : "auto";

  const eff = effectiveMtLane(row.hetznerMtManualLane, row.hetznerMtAssignedLane);
  if (eff == null) {
    return {
      hetznerCoreRoutingMode: mode,
      hetznerManualCoreLane: mode === "manual" ? manualValid : null,
      liveHetznerLane: null,
      liveHetznerBaseUrl: null,
      liveHetznerNodeLabel: null,
    };
  }

  const baseUrl = getHetznerLaneBaseUrl(eff).trim();
  return {
    hetznerCoreRoutingMode: mode,
    hetznerManualCoreLane: mode === "manual" ? manualValid : null,
    liveHetznerLane: eff,
    liveHetznerBaseUrl: baseUrl || null,
    liveHetznerNodeLabel: baseUrl ? hetznerWorkerHostGroupLabel(baseUrl) : null,
  };
}

/** Live Sessions list row: real router fields for Libre; no heuristic core badges. */
function packAdminLiveSessionRow(s: {
  sessionId: number;
  userId: number;
  username: string;
  email: string | null;
  planType: string;
  langPair: string | null;
  startedAt: Date;
  durationSeconds: number;
  hasSnapshot: boolean;
  micLabel: string | null;
  tabTitle: string | null;
  openSessionsForUser: number;
  openSessionOrdinal: number;
  translationStack: "libre" | "openai" | "soniox";
  translationRouteDetail: string;
  hetznerMtManualLane: number | null;
  hetznerMtAssignedLane: number | null;
  minutesUsedToday: number;
  dailyLimitMinutes: number;
  sessionPayCurrency?: string | null;
  sessionPayAmount?: number | null;
  sessionPayUnit?: string | null;
}) {
  const libre = s.translationStack === "libre";
  const hz = libre
    ? hetznerLiveSessionAdminPayloadFromDb({
        hetznerMtManualLane: s.hetznerMtManualLane,
        hetznerMtAssignedLane: s.hetznerMtAssignedLane,
      })
    : {
        hetznerCoreRoutingMode: "auto" as const,
        hetznerManualCoreLane: null,
        liveHetznerLane: null,
        liveHetznerBaseUrl: null,
        liveHetznerNodeLabel: null,
      };
  const translationRouteDetail =
    libre && hz.liveHetznerBaseUrl && hz.liveHetznerLane != null && hz.liveHetznerNodeLabel
      ? `Live /translate: Hetzner · ${hz.liveHetznerNodeLabel} · Core ${hz.liveHetznerLane} · ${hz.liveHetznerBaseUrl}`
      : s.translationRouteDetail;
  return {
    sessionId: s.sessionId,
    userId: s.userId,
    username: s.username,
    email: s.email,
    planType: s.planType,
    langPair: s.langPair,
    startedAt: s.startedAt,
    durationSeconds: s.durationSeconds,
    hasSnapshot: s.hasSnapshot,
    micLabel: s.micLabel,
    tabTitle: s.tabTitle,
    openSessionsForUser: s.openSessionsForUser,
    openSessionOrdinal: s.openSessionOrdinal,
    translationStack: s.translationStack,
    translationRouteDetail,
    minutesUsedToday: Math.round(Number(s.minutesUsedToday) * 10) / 10,
    dailyLimitMinutes: Number(s.dailyLimitMinutes) || 0,
    ...sessionPayFields(s),
    ...hz,
  };
}

function parseHetznerAdminCoreLaneBody(body: unknown): CoreLane | null {
  if (body == null || typeof body !== "object") {
    throw new Error("Expected JSON body");
  }
  const raw = (body as { lane?: unknown }).lane;
  if (raw === null || raw === undefined) return null;
  if (raw === "auto") return null;
  const n = typeof raw === "string" ? Number.parseInt(raw, 10) : Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 4) {
    throw new Error("lane must be null, \"auto\", or an integer 1–4");
  }
  return n as CoreLane;
}

function liveSessionSummaryFromEnriched(
  enriched: Array<{ userId: number; openSessionsForUser: number }>,
): { totalSessions: number; usersWithMultipleOpen: number } {
  const usersWithMulti = new Set<number>();
  for (const r of enriched) {
    if (r.openSessionsForUser > 1) usersWithMulti.add(r.userId);
  }
  return { totalSessions: enriched.length, usersWithMultipleOpen: usersWithMulti.size };
}

async function todayMinutesMapForUserIds(userIds: number[]): Promise<Map<number, number>> {
  const ids = [...new Set(userIds.filter((id) => Number.isFinite(id) && id > 0))];
  if (ids.length === 0) return new Map();
  const todayStartNy = startOfAppDay();
  const rows = await db
    .select({
      userId: sessionsTable.userId,
      minutesToday: sql<number>`
        COALESCE(SUM(${effectiveSessionSecondsSql()}), 0) / 60.0`,
    })
    .from(sessionsTable)
    .where(and(inArray(sessionsTable.userId, ids), gte(sessionsTable.startedAt, todayStartNy)))
    .groupBy(sessionsTable.userId);
  return new Map(rows.map((r) => [r.userId, Number(r.minutesToday) || 0]));
}

function normalizeForCompare(v: string | null | undefined): string {
  return (v ?? "").trim().toLowerCase();
}

function setIntersectionCount(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let small = a;
  let big = b;
  if (a.size > b.size) {
    small = b;
    big = a;
  }
  let count = 0;
  for (const item of small) {
    if (big.has(item)) count += 1;
  }
  return count;
}

// ── List users ───────────────────────────────────────────────────────────────
router.get("/users", requireAdmin, async (_req, res) => {
  const now = new Date();
  const todayStartNy = startOfAppDay(now);
  const monthStartNy = startOfAppMonth(now);
  // Do not await — a table-wide users UPDATE here blocked login/GET /me while admin was open.
  void db
    .update(usersTable)
    .set({ minutesUsedToday: 0, lastUsageResetAt: now })
    .where(lt(usersTable.lastUsageResetAt, todayStartNy))
    .catch((err) => logger.warn({ err }, "admin GET /users: daily usage reset skipped"));

  const [usersRaw, shareCounts, todayUsageRows, lifetimeUsageRows, loginIpStats, userLoginIps, paidBillingRows, calendarMonthUsageRows] = await Promise.all([
    db.select().from(usersTable).orderBy(usersTable.createdAt),
    db.select({
      userId: shareEventsTable.userId,
      count:  sql<number>`COUNT(*)`,
    }).from(shareEventsTable).groupBy(shareEventsTable.userId),
    db.select({
      userId: sessionsTable.userId,
      minutesToday: sql<number>`
        COALESCE(SUM(${effectiveSessionSecondsSql()}), 0) / 60.0`,
    })
      .from(sessionsTable)
      .where(gte(sessionsTable.startedAt, todayStartNy))
      .groupBy(sessionsTable.userId),
    db.select({
      userId: sessionsTable.userId,
      totalMinutes: sql<number>`
        COALESCE(SUM(${effectiveSessionSecondsSql()}), 0) / 60.0`,
      sessionCount: sql<number>`COUNT(*) FILTER (WHERE (${effectiveSessionSecondsSql()}) > 0)::int`,
    })
      .from(sessionsTable)
      .groupBy(sessionsTable.userId),
    // IPs where 2+ distinct users have had at least one successful login (same person, multiple accounts).
    db
      .select({
        ip: loginEventsTable.ipAddress,
        accountCount: sql<number>`count(distinct ${loginEventsTable.userId})::int`,
      })
      .from(loginEventsTable)
      .where(
        and(
          eq(loginEventsTable.success, true),
          isNotNull(loginEventsTable.userId),
          isNotNull(loginEventsTable.ipAddress),
          sql`trim(${loginEventsTable.ipAddress}) <> ''`,
        ),
      )
      .groupBy(loginEventsTable.ipAddress)
      .having(sql`count(distinct ${loginEventsTable.userId}) >= 2`),
    db
      .selectDistinct({
        userId: loginEventsTable.userId,
        ip: loginEventsTable.ipAddress,
      })
      .from(loginEventsTable)
      .where(
        and(
          eq(loginEventsTable.success, true),
          isNotNull(loginEventsTable.userId),
          isNotNull(loginEventsTable.ipAddress),
          sql`trim(${loginEventsTable.ipAddress}) <> ''`,
        ),
      ),
    pool.query<{
      user_id: number;
      minutes_in_period: string | number;
    }>(`
      SELECT u.id AS user_id,
        COALESCE((
          SELECT SUM((${effectiveSessionSecondsSqlAliasS()})) / 60.0
          FROM sessions s
          WHERE s.user_id = u.id
            AND s.started_at >= COALESCE(u.subscription_started_at, u.created_at)
            AND s.started_at < COALESCE(
              u.subscription_period_ends_at,
              COALESCE(u.subscription_started_at, u.created_at) + interval '30 days'
            )
        ), 0)::double precision AS minutes_in_period
      FROM users u
      WHERE u.is_admin = false
        AND LOWER(TRIM(COALESCE(u.plan_type, ''))) NOT IN ('trial', 'trial-libre', 'trial-openai', 'trial-hetzner', 'trial-soniox-x')
    `),
    db.select({
      userId: sessionsTable.userId,
      minutesMonth: sql<number>`
        COALESCE(SUM(${effectiveSessionSecondsSql()}), 0) / 60.0`,
    })
      .from(sessionsTable)
      .where(gte(sessionsTable.startedAt, monthStartNy))
      .groupBy(sessionsTable.userId),
  ]);

  const users = await Promise.all(usersRaw.map((u) => expireAdminComplimentaryIfDue(u)));

  const paidMinuteMap = new Map<number, number>(
    paidBillingRows.rows.map((r) => [Number(r.user_id), Number(r.minutes_in_period)]),
  );

  const shareMap = new Map(shareCounts.map(s => [s.userId, Number(s.count)]));
  const todayUsageMap = new Map(todayUsageRows.map((r) => [r.userId, Number(r.minutesToday)]));
  const calendarMonthUsageMap = new Map(
    calendarMonthUsageRows.map((r) => [r.userId, Number(r.minutesMonth) || 0]),
  );
  const lifetimeUsageMap = new Map(
    lifetimeUsageRows.map((r) => [
      r.userId,
      { minutes: Number(r.totalMinutes), sessions: Number(r.sessionCount) },
    ]),
  );

  const ipAccountCount = new Map<string, number>();
  for (const row of loginIpStats) {
    const ip = row.ip?.trim();
    if (ip) ipAccountCount.set(ip, Number(row.accountCount));
  }

  const userToIps = new Map<number, string[]>();
  for (const row of userLoginIps) {
    const uid = row.userId;
    const ip = row.ip?.trim();
    if (uid == null || !ip) continue;
    const list = userToIps.get(uid);
    if (list) {
      if (!list.includes(ip)) list.push(ip);
    } else {
      userToIps.set(uid, [ip]);
    }
  }

  function loginIpDupMetrics(userId: number): { sharedLoginIpMaxAccounts: number; sharedLoginIps: string[] } {
    const ips = userToIps.get(userId) ?? [];
    let maxAc = 1;
    const flagged: string[] = [];
    for (const ip of ips) {
      const c = ipAccountCount.get(ip) ?? 1;
      if (c > maxAc) maxAc = c;
      if (c >= 2) flagged.push(ip);
    }
    return { sharedLoginIpMaxAccounts: maxAc, sharedLoginIps: flagged.slice(0, 8) };
  }

  const userById = new Map(users.map((u) => [u.id, u]));

  const ipToUserIdSet = new Map<string, Set<number>>();
  for (const row of userLoginIps) {
    const ip = row.ip?.trim();
    const uid = row.userId;
    if (!ip || uid == null) continue;
    if ((ipAccountCount.get(ip) ?? 1) < 2) continue;
    let set = ipToUserIdSet.get(ip);
    if (!set) {
      set = new Set();
      ipToUserIdSet.set(ip, set);
    }
    set.add(uid);
  }

  function accountsOnSharedIp(ip: string): Array<{ id: number; username: string; email: string | null }> {
    const ids = ipToUserIdSet.get(ip);
    if (!ids?.size) return [];
    return [...ids]
      .sort((a, b) => a - b)
      .map((id) => {
        const row = userById.get(id)!;
        return { id: row.id, username: row.username, email: row.email ?? null };
      });
  }

  function sharedLoginIpClustersForUser(userId: number): Array<{
    ip: string;
    accountCount: number;
    accounts: Array<{ id: number; username: string; email: string | null }>;
  }> {
    const ips = userToIps.get(userId) ?? [];
    const out: Array<{
      ip: string;
      accountCount: number;
      accounts: Array<{ id: number; username: string; email: string | null }>;
    }> = [];
    for (const ip of ips) {
      const c = ipAccountCount.get(ip) ?? 1;
      if (c < 2) continue;
      const accounts = accountsOnSharedIp(ip);
      if (accounts.length < 2) continue;
      out.push({
        ip,
        accountCount: Math.max(c, accounts.length),
        accounts,
      });
    }
    return out.sort((a, b) => b.accountCount - a.accountCount || a.ip.localeCompare(b.ip));
  }

  let paidBillingRollupEligible = 0;
  let paidBillingRollupUsed = 0;
  let paidBillingRollupProjected = 0;
  let paidBillingRollupUserCount = 0;
  let paidBillingRollupCost = 0;
  let paidCalendarMonthHours = 0;
  let paidCalendarMonthCost = 0;
  let paidCalendarMonthUserCount = 0;

  const monthEndNy = new Date(monthStartNy);
  monthEndNy.setMonth(monthEndNy.getMonth() + 1);
  const calendarMonthDays = Math.max(
    1,
    Math.ceil((monthEndNy.getTime() - monthStartNy.getTime()) / 86_400_000),
  );
  const calendarMonthWeekdays = countAppTimezoneWeekdaysInclusive(
    monthStartNy,
    new Date(monthEndNy.getTime() - 1),
  );
  const calendarMonthWeekendDays = Math.max(0, calendarMonthDays - calendarMonthWeekdays);
  const calendarMonthDaysElapsed = Math.min(
    calendarMonthDays,
    Math.max(1, Math.ceil((now.getTime() - monthStartNy.getTime()) / 86_400_000)),
  );

  const userPayloads = users.map((u) => {
    const dup = loginIpDupMetrics(u.id);
    const sharedLoginIpClusters = sharedLoginIpClustersForUser(u.id);
    const minutesInPaidWindow = paidMinuteMap.get(u.id) ?? 0;
    const paidBilling = paidBillingWindowForUser(u, minutesInPaidWindow);
    if (paidBilling) {
      paidBillingRollupUserCount++;
      paidBillingRollupEligible += Number(paidBilling.paidBillingEligibleHours);
      paidBillingRollupUsed += Number(paidBilling.paidBillingHoursUsedInPeriod);
      paidBillingRollupProjected += Number(paidBilling.paidBillingProjectedHoursAtPeriodEnd);
      paidBillingRollupCost += Number(paidBilling.paidBillingEstSonioxCostUsd);
    }
    const monthMinutes = calendarMonthUsageMap.get(u.id) ?? 0;
    let calendarMonth: Record<string, string | number | boolean> | null = null;
    if (monthMinutes > 0) {
      const monthHours = monthMinutes / 60;
      const monthCost =
        Math.round(
          (monthMinutes * (SONIOX_STT_COST_PER_MIN + SONIOX_NATIVE_TRANSLATION_COST_PER_MIN) +
            Number.EPSILON) *
            100,
        ) / 100;
      paidCalendarMonthUserCount++;
      paidCalendarMonthHours += monthHours;
      paidCalendarMonthCost += monthCost;
      calendarMonth = {
        calendarMonthMinutesUsed: Math.round(monthMinutes * 10) / 10,
        calendarMonthHoursUsed: Math.round(monthHours * 10) / 10,
        calendarMonthEstSonioxCostUsd: monthCost,
        calendarMonthDaysTotal: calendarMonthDays,
        calendarMonthDaysElapsed: calendarMonthDaysElapsed,
        calendarMonthWeekdays: calendarMonthWeekdays,
        calendarMonthWeekendDays: calendarMonthWeekendDays,
        calendarMonthIncludesWeekends: true,
      };
    }
    return {
      id:                 u.id,
      username:           u.username,
      email:              u.email ?? null,
      isAdmin:            u.isAdmin,
      isActive:           u.isActive,
      accountDeletedAt:   u.accountDeletedAt ?? null,
      planType:           u.planType,
      trialStartedAt:     u.trialStartedAt,
      trialEndsAt:        u.trialEndsAt,
      subscriptionStatus: u.subscriptionStatus ?? null,
      subscriptionPlan:   u.subscriptionPlan ?? null,
      subscriptionStartedAt: u.subscriptionStartedAt ?? null,
      subscriptionPeriodEndsAt: u.subscriptionPeriodEndsAt ?? null,
      paypalSubscriptionId: u.paypalSubscriptionId ?? null,
      stripeSubscriptionId: u.stripeSubscriptionId ?? null,
      trialDaysRemaining: getTrialDaysRemaining(u),
      dailyLimitMinutes:  u.dailyLimitMinutes,
      // Live-accurate "today" usage for admin table/pills (same effective seconds as session history).
      minutesUsedToday:   todayUsageMap.get(u.id) ?? u.minutesUsedToday,
      totalMinutesUsed:   lifetimeUsageMap.get(u.id)?.minutes ?? u.totalMinutesUsed,
      totalSessions:      lifetimeUsageMap.get(u.id)?.sessions ?? u.totalSessions,
      totalShares:        shareMap.get(u.id) ?? 0,
      defaultLangA:       (u as { defaultLangA?: string }).defaultLangA ?? "en",
      defaultLangB:       (u as { defaultLangB?: string }).defaultLangB ?? "ar",
      lastActivityAt:     u.lastActivity ?? null,
      createdAt:          u.createdAt,
      ...sessionPayFields(u),
      /** Max distinct accounts seen on any single login IP for this user (1 = no sharing detected). */
      sharedLoginIpMaxAccounts: dup.sharedLoginIpMaxAccounts,
      /** Login IPs (successful) that also appear for other accounts — sample for review. */
      sharedLoginIps:           dup.sharedLoginIps,
      sharedLoginIpClusters,
      ...(paidBilling ?? {}),
      ...(calendarMonth ?? {}),
    };
  });

  res.json({
    users: userPayloads,
    paidBillingRollup: {
      paidUsersInRollup: paidBillingRollupUserCount,
      totalEligibleHoursThisPeriod: Math.round(paidBillingRollupEligible * 10) / 10,
      totalHoursUsedThisPeriod: Math.round(paidBillingRollupUsed * 10) / 10,
      totalProjectedHoursAtPeriodEnd: Math.round(paidBillingRollupProjected * 10) / 10,
      totalEstSonioxCostUsdThisPeriod: Math.round(paidBillingRollupCost * 100) / 100,
      includesWeekends: true,
      description:
        "Admin-only estimate: non-admin paid plans. Billing window = subscription_started_at (or signup created_at) through subscription_period_ends_at (or start + 30 days). Eligible hours = (daily_limit_minutes/60) × calendar days in that window (Sat/Sun included). Session minutes counted when session started inside the window. Soniox cost ≈ STT ($0.0025/min) + native translation ($0.001/min).",
    },
    paidCalendarMonthRollup: {
      paidUsersInRollup: paidCalendarMonthUserCount,
      totalHoursUsedThisCalendarMonth: Math.round(paidCalendarMonthHours * 10) / 10,
      totalEstSonioxCostUsdThisCalendarMonth: Math.round(paidCalendarMonthCost * 100) / 100,
      calendarMonthDaysTotal: calendarMonthDays,
      calendarMonthDaysElapsed: calendarMonthDaysElapsed,
      calendarMonthWeekdays: calendarMonthWeekdays,
      calendarMonthWeekendDays: calendarMonthWeekendDays,
      includesWeekends: true,
      description:
        "Hours from every session this America/New_York calendar month, any plan including trial. Same seconds as the dashboard month total.",
    },
  });
});

router.get("/trial-identity-watch", requireAdmin, async (_req, res) => {
  const [users, loginEvents] = await Promise.all([
    db
      .select({
        id: usersTable.id,
        username: usersTable.username,
        email: usersTable.email,
        planType: usersTable.planType,
        createdAt: usersTable.createdAt,
        googleAccountId: usersTable.googleAccountId,
        paypalSubscriptionId: usersTable.paypalSubscriptionId,
        stripeSubscriptionId: usersTable.stripeSubscriptionId,
      })
      .from(usersTable)
      .where(eq(usersTable.isAdmin, false)),
    db
      .select({
        userId: loginEventsTable.userId,
        ip: loginEventsTable.ipAddress,
        ua: loginEventsTable.userAgent,
        success: loginEventsTable.success,
        createdAt: loginEventsTable.createdAt,
      })
      .from(loginEventsTable)
      .where(and(isNotNull(loginEventsTable.userId), eq(loginEventsTable.success, true))),
  ]);

  const allUsers = users as FraudWatchUserLite[];
  const allLogins = loginEvents as FraudWatchLoginLite[];
  const trialUsers = allUsers.filter((u) => isTrialLikePlanType(u.planType));

  const ipsByUser = new Map<number, Set<string>>();
  const uasByUser = new Map<number, Set<string>>();
  const latestLoginAtByUser = new Map<number, Date | null>();
  for (const row of allLogins) {
    const uid = row.userId;
    if (uid == null) continue;
    const ip = normalizeForCompare(row.ip);
    const ua = normalizeForCompare(row.ua);
    if (ip) {
      const set = ipsByUser.get(uid) ?? new Set<string>();
      set.add(ip);
      ipsByUser.set(uid, set);
    }
    if (ua) {
      const set = uasByUser.get(uid) ?? new Set<string>();
      set.add(ua);
      uasByUser.set(uid, set);
    }
    const prev = latestLoginAtByUser.get(uid) ?? null;
    if (!prev || row.createdAt > prev) latestLoginAtByUser.set(uid, row.createdAt);
  }

  const nowMs = Date.now();
  const matches = trialUsers.map((trial) => {
    const trialIps = ipsByUser.get(trial.id) ?? new Set<string>();
    const trialUas = uasByUser.get(trial.id) ?? new Set<string>();
    const trialCreatedMs = trial.createdAt.getTime();
    const candidates = allUsers
      .filter((peer) => peer.id !== trial.id)
      .map((peer) => {
        const peerIps = ipsByUser.get(peer.id) ?? new Set<string>();
        const peerUas = uasByUser.get(peer.id) ?? new Set<string>();
        const sharedIpCount = setIntersectionCount(trialIps, peerIps);
        const sharedUaCount = setIntersectionCount(trialUas, peerUas);
        const sameGoogle =
          normalizeForCompare(trial.googleAccountId) &&
          normalizeForCompare(trial.googleAccountId) === normalizeForCompare(peer.googleAccountId);
        const samePaypal =
          normalizeForCompare(trial.paypalSubscriptionId) &&
          normalizeForCompare(trial.paypalSubscriptionId) === normalizeForCompare(peer.paypalSubscriptionId);
        const sameStripe =
          normalizeForCompare(trial.stripeSubscriptionId) &&
          normalizeForCompare(trial.stripeSubscriptionId) === normalizeForCompare(peer.stripeSubscriptionId);
        const sameEmail =
          normalizeForCompare(trial.email) &&
          normalizeForCompare(trial.email) === normalizeForCompare(peer.email);

        let score = 0;
        const reasons: string[] = [];
        if (sameGoogle) {
          score += 100;
          reasons.push("same_google_account_id");
        }
        if (samePaypal) {
          score += 100;
          reasons.push("same_paypal_subscription_id");
        }
        if (sameStripe) {
          score += 100;
          reasons.push("same_stripe_subscription_id");
        }
        if (sameEmail) {
          score += 100;
          reasons.push("same_email");
        }
        if (sharedIpCount > 0) {
          score += 35;
          reasons.push(`shared_ip_x${sharedIpCount}`);
        }
        if (sharedUaCount > 0) {
          score += 15;
          reasons.push(`shared_user_agent_x${sharedUaCount}`);
        }
        if (sharedIpCount > 0 && sharedUaCount > 0) {
          score += 20;
          reasons.push("shared_ip_and_user_agent");
        }
        const signupGapMs = Math.abs(trialCreatedMs - peer.createdAt.getTime());
        if (sharedIpCount > 0 && signupGapMs <= 24 * 60 * 60 * 1000) {
          score += 15;
          reasons.push("shared_ip_signup_within_24h");
        }

        let confidence: "none" | "low" | "medium" | "high" = "none";
        if (score >= 90) confidence = "high";
        else if (score >= 55) confidence = "medium";
        else if (score >= 35) confidence = "low";

        return {
          peerUserId: peer.id,
          peerUsername: peer.username,
          peerEmail: peer.email ?? null,
          peerPlanType: peer.planType,
          peerCreatedAt: peer.createdAt,
          sharedIpCount,
          sharedUserAgentCount: sharedUaCount,
          score,
          confidence,
          reasons,
        };
      })
      .filter((c) => c.score >= 35)
      .sort((a, b) => b.score - a.score || b.sharedIpCount - a.sharedIpCount || a.peerUserId - b.peerUserId)
      .slice(0, 8);

    return {
      trialUserId: trial.id,
      trialUsername: trial.username,
      trialEmail: trial.email ?? null,
      trialPlanType: trial.planType,
      trialCreatedAt: trial.createdAt,
      trialAgeHours: Math.max(0, Math.round(((nowMs - trialCreatedMs) / (60 * 60 * 1000)) * 10) / 10),
      loginSignal: {
        successfulLoginIpCount: trialIps.size,
        successfulLoginUserAgentCount: trialUas.size,
        latestSuccessfulLoginAt: latestLoginAtByUser.get(trial.id) ?? null,
      },
      matches: candidates,
    };
  });

  const sorted = matches.sort(
    (a, b) => (b.matches[0]?.score ?? 0) - (a.matches[0]?.score ?? 0) || a.trialUserId - b.trialUserId,
  );
  const high = sorted.filter((r) => (r.matches[0]?.confidence ?? "none") === "high").length;
  const medium = sorted.filter((r) => (r.matches[0]?.confidence ?? "none") === "medium").length;
  const low = sorted.filter((r) => (r.matches[0]?.confidence ?? "none") === "low").length;

  res.json({
    generatedAt: new Date().toISOString(),
    totals: {
      trialUsers: trialUsers.length,
      flaggedTrials: sorted.filter((r) => r.matches.length > 0).length,
      highConfidence: high,
      mediumConfidence: medium,
      lowConfidence: low,
    },
    rows: sorted,
  });
});

// ── Enhanced stats ───────────────────────────────────────────────────────────
router.get("/stats", requireAdmin, async (_req, res) => {
  const now            = new Date();
  const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
  // Midnight America/New_York so "today" is a calendar day in app time, not a rolling 24h window.
  const startOfToday   = startOfAppDay(now);
  const startOfMonth   = startOfAppMonth(now);
  const sevenDaysAgo   = new Date(Date.now() - 7  * 24 * 60 * 60 * 1000);
  const thirtyDaysAgo  = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const [
    activeRow,
    customerTotalRow,
    dauRow,
    minutesTodayRow,
    minutesWeekRow,
    minutesMonthRow,
    costTodayRow,
    activeSessionRows,
    allUsersForMrr,
    avgSessionRow,
    sessionsTodayRow,
    payingUsersRow,
    trialUsersRow,
    sessionsTodayCustomerRow,
    allRegisteredUsersRow,
    stackMinutesTodayRows,
  ] = await Promise.all([
    // Active users: someone in a session in the last 5 minutes (any plan, including trial).
    db.select({ count: sql<number>`COUNT(DISTINCT s.user_id)` })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`(s.ended_at IS NULL OR s.started_at >= ${fiveMinutesAgo} OR s.ended_at >= ${fiveMinutesAgo})`,
        sql`(${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0`,
      )),

    // Non-admin users only — SaaS / MRR segment
    db.select({ count: sql<number>`COUNT(*)` })
      .from(usersTable)
      .where(sql`${usersTable.isAdmin} = false`),

    // Daily active users: distinct people with session time since midnight (America/New_York).
    db.select({ count: sql<number>`COUNT(DISTINCT s.user_id)` })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${startOfToday}`,
        sql`(${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0`,
      )),

    // Minutes used today — every account, including admins (since midnight America/New_York).
    // Includes live sessions by using elapsed time when duration_seconds is not yet set.
    db.select({ total: sql<number>`COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 60.0` })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(sql`s.started_at >= ${startOfToday}`),

    // Minutes used this week — every account, including admins
    db.select({ total: sql<number>`COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 60.0` })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(sql`s.started_at > ${sevenDaysAgo}`),

    // Minutes used this calendar month (America/New_York) — every account, including admins.
    db.select({ total: sql<number>`COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 60.0` })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(sql`s.started_at >= ${startOfMonth}`),

    // Real API cost breakdown today — every account, including admins (since midnight America/New_York).
    // Completed sessions: use real stored soniox_cost and translation_cost.
    // Live sessions: real translation_cost so far + Soniox estimate from elapsed time.
    db.select({
      soniox:      sql<number>`
        COALESCE(SUM(CASE
          WHEN s.ended_at IS NOT NULL
            THEN COALESCE(s.soniox_cost, 0)
          ELSE
            EXTRACT(EPOCH FROM (NOW() - s.started_at)) / 60.0 * ${SONIOX_COST_PER_MIN}
        END), 0)`,
      translation: sql<number>`
        COALESCE(SUM(COALESCE(s.translation_cost, 0)), 0)`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${startOfToday}`,
        sql`(${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0`,
      )),

    // Open (live) sessions — same list as /active-sessions, admins included
    db.select({
      sessionId:  sessionsTable.id,
      userId:     sessionsTable.userId,
      startedAt:  sessionsTable.startedAt,
      lastActivityAt: sessionsTable.lastActivityAt,
      langPair:   sessionsTable.langPair,
      username:   usersTable.username,
      email:      usersTable.email,
      planType:   usersTable.planType,
      trialEndsAt: usersTable.trialEndsAt,
      dailyLimitMinutes: usersTable.dailyLimitMinutes,
      subscriptionStatus: usersTable.subscriptionStatus,
      subscriptionPlan: usersTable.subscriptionPlan,
      hetznerMtManualLane: sessionsTable.hetznerMtManualLane,
      hetznerMtAssignedLane: sessionsTable.hetznerMtAssignedLane,
      sessionPayCurrency: usersTable.sessionPayCurrency,
      sessionPayAmount: usersTable.sessionPayAmount,
      sessionPayUnit: usersTable.sessionPayUnit,
    })
      .from(sessionsTable)
      .innerJoin(usersTable, eq(sessionsTable.userId, usersTable.id))
      .where(isNull(sessionsTable.endedAt))
      .orderBy(sessionsTable.startedAt),

    // All non-admin users for MRR calculation
    db.select({ planType: usersTable.planType })
      .from(usersTable)
      .where(sql`${usersTable.isAdmin} = false`),

    // Average completed session duration (all accounts, last 30 days)
    db.select({ avg: sql<number>`COALESCE(AVG((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0)` })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at > ${thirtyDaysAgo}`,
        sql`s.ended_at IS NOT NULL`,
        sql`(${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0`,
      )),

    // Session count today — all users (since midnight America/New_York).
    db.select({ count: sql<number>`COUNT(*)` })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${startOfToday}`,
        sql`(${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0`,
      )),

    // Paying (non-trial, non-admin) users
    db.select({ count: sql<number>`COUNT(*)` })
      .from(usersTable)
      .where(and(
        notInArray(usersTable.planType, [...TRIAL_LIKE_PLAN_TYPES]),
        sql`${usersTable.isAdmin} = false`,
      )),

    // Trial users (non-admin)
    db.select({ count: sql<number>`COUNT(*)` })
      .from(usersTable)
      .where(and(
        inArray(usersTable.planType, [...TRIAL_LIKE_PLAN_TYPES]),
        sql`${usersTable.isAdmin} = false`,
      )),

    // Sessions today — all accounts (pairs with costTodayRow for cost/session)
    db.select({ count: sql<number>`COUNT(*)` })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${startOfToday}`,
        sql`(${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0`,
      )),

    // All registered users (admins + customers) — headline "Total Users"
    db.select({ count: sql<number>`COUNT(*)` }).from(usersTable),

    // Minutes + stored costs today by live engine (default = Soniox native).
    db.select({
      stack: sql<string>`
        CASE
          WHEN LOWER(${usersTable.planType}) IN ('trial-openai', 'basic-hetzner', 'professional-libre', 'trial-soniox-x', 'trial-hetzner', 'starter-soniox-x', 'basic-soniox-x', 'professional-soniox-x') THEN 'soniox'
          WHEN LOWER(${usersTable.planType}) IN ('basic-libre', 'basic', 'professional') THEN 'hetzner'
          ELSE 'openai'
        END`,
      minutes: sql<number>`COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 60.0`,
      sessions: sql<number>`COUNT(*)`,
      soniox: sql<number>`
        COALESCE(SUM(CASE
          WHEN s.ended_at IS NOT NULL THEN COALESCE(s.soniox_cost, 0)
          ELSE EXTRACT(EPOCH FROM (NOW() - s.started_at)) / 60.0 * ${SONIOX_STT_COST_PER_MIN}
        END), 0)`,
      translation: sql<number>`COALESCE(SUM(COALESCE(s.translation_cost, 0)), 0)`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${startOfToday}`,
        sql`(${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0`,
      ))
      .groupBy(sql`
        CASE
          WHEN LOWER(${usersTable.planType}) IN ('trial-openai', 'basic-hetzner', 'professional-libre', 'trial-soniox-x', 'trial-hetzner', 'starter-soniox-x', 'basic-soniox-x', 'professional-soniox-x') THEN 'soniox'
          WHEN LOWER(${usersTable.planType}) IN ('basic-libre', 'basic', 'professional') THEN 'hetzner'
          ELSE 'openai'
        END`),
  ]);

  // Display minutes: every account, including admins
  const minutesToday = Number(minutesTodayRow[0]?.total ?? 0);
  const minutesWeek  = Number(minutesWeekRow[0]?.total  ?? 0);
  const minutesMonth = Number(minutesMonthRow[0]?.total ?? 0);

  const emptyStack = { users: 0, minutesToday: 0, sessionsToday: 0, liveSessions: 0, sttCost: 0, translationCost: 0 };
  const stackMix = {
    sonioxNative: { ...emptyStack },
    hetznerMt: { ...emptyStack },
    openaiMt: { ...emptyStack },
  };
  for (const u of allUsersForMrr) {
    const key = stackKeyFromPlanType(u.planType);
    if (key === "soniox") stackMix.sonioxNative.users += 1;
    else if (key === "hetzner") stackMix.hetznerMt.users += 1;
    else stackMix.openaiMt.users += 1;
  }
  for (const row of stackMinutesTodayRows) {
    const minutes = Number(row.minutes ?? 0);
    const stt = +(Number(row.soniox ?? 0)).toFixed(4);
    const storedMt = +(Number(row.translation ?? 0)).toFixed(4);
    const sessionsN = Number(row.sessions ?? 0);
    const bucket =
      row.stack === "soniox" ? stackMix.sonioxNative :
      row.stack === "hetzner" ? stackMix.hetznerMt :
      stackMix.openaiMt;
    bucket.minutesToday = +minutes.toFixed(2);
    bucket.sessionsToday = sessionsN;
    bucket.sttCost = +stt;
    bucket.translationCost = row.stack === "soniox"
      ? +(minutes * SONIOX_NATIVE_TRANSLATION_COST_PER_MIN).toFixed(4)
      : +storedMt;
  }

  // Real API cost: Soniox STT (all) + Soniox native translation estimate + leftover OpenAI /translate.
  const sonioxCostToday    = +(Number(costTodayRow[0]?.soniox      ?? 0)).toFixed(4);
  const sonioxTranslationEstToday = stackMix.sonioxNative.translationCost;
  const openaiTranslationCostToday = stackMix.openaiMt.translationCost;
  const hetznerTranslationCostToday = stackMix.hetznerMt.translationCost;
  const translateCostToday = +(sonioxTranslationEstToday + openaiTranslationCostToday + hetznerTranslationCostToday).toFixed(4);
  const totalCostToday     = +(sonioxCostToday + translateCostToday).toFixed(4);

  // MRR estimate: sum up plan prices for all non-admin, non-trial users
  const mrrEstimate = allUsersForMrr.reduce((sum, u) => {
    return sum + (PLAN_PRICES[u.planType] ?? 0);
  }, 0);

  const payingCount    = Number(payingUsersRow[0]?.count ?? 0);
  const trialCount     = Number(trialUsersRow[0]?.count  ?? 0);
  const totalNonAdmin  = payingCount + trialCount;
  const conversionRate = totalNonAdmin > 0 ? +((payingCount / totalNonAdmin) * 100).toFixed(1) : 0;
  const customerUsers  = Number(customerTotalRow[0]?.count ?? 0);
  const allRegistered  = Number(allRegisteredUsersRow[0]?.count ?? 0);

  const avgSessionMin  = +(Number(avgSessionRow[0]?.avg ?? 0) / 60).toFixed(1);
  const sessionsToday  = Number(sessionsTodayRow[0]?.count ?? 0);
  const sessionsTodayCustomer = Number(sessionsTodayCustomerRow[0]?.count ?? 0);
  const costPerSession =
    sessionsTodayCustomer > 0 ? +(totalCostToday / sessionsTodayCustomer).toFixed(4) : 0;

  const enrichedLive = enrichActiveSessionRows(activeSessionRows);
  const liveSessionSummary = liveSessionSummaryFromEnriched(enrichedLive);
  const liveTodayMap = await todayMinutesMapForUserIds(enrichedLive.map((s) => s.userId));
  const liveByStack = { soniox: 0, hetzner: 0, openai: 0 };
  for (const s of enrichedLive) {
    if (s.translationStack === "soniox") liveByStack.soniox += 1;
    else if (s.translationStack === "libre") liveByStack.hetzner += 1;
    else liveByStack.openai += 1;
  }
  stackMix.sonioxNative.liveSessions = liveByStack.soniox;
  stackMix.hetznerMt.liveSessions = liveByStack.hetzner;
  stackMix.openaiMt.liveSessions = liveByStack.openai;

  const impliedMonthlyCogs = totalCostToday * 30;
  const estimatedGrossMarginPct =
    mrrEstimate > 0 ? +((1 - impliedMonthlyCogs / mrrEstimate) * 100).toFixed(1) : null;

  res.json({
    activeUsers:       Number(activeRow[0]?.count  ?? 0),
    /** Every row in `users` (admins included). */
    totalUsers:        allRegistered,
    /** Non-admin accounts — SaaS metrics / costs still use this segment where noted. */
    customerUsers,
    dailyActiveUsers:  Number(dauRow[0]?.count     ?? 0),
    minutesToday,
    minutesWeek,
    minutesMonth,
    sonioxCostToday,
    sonioxTranslationEstToday,
    openaiTranslationCostToday,
    hetznerTranslationCostToday,
    translateCostToday,
    totalCostToday,
    estimatedGrossMarginPct,
    stackMix,
    // SaaS metrics
    mrrEstimate,
    conversionRate,
    avgSessionMin,
    sessionsToday,
    costPerSession,
    payingUsers:   payingCount,
    trialUsers:    trialCount,
    // Live sessions (every account, including admins; duplicate opens per user surfaced in UI)
    activeSessions: enrichedLive.map(s =>
      packAdminLiveSessionRow({
        sessionId: s.sessionId,
        userId: s.userId,
        username: s.username,
        email: s.email ?? null,
        planType: s.planType,
        langPair: s.langPair ?? null,
        startedAt: s.startedAt,
        durationSeconds: Math.round((Date.now() - s.startedAt.getTime()) / 1000),
        ...liveSessionPresence(s.sessionId, s.lastActivityAt),
        openSessionsForUser: s.openSessionsForUser,
        openSessionOrdinal: s.openSessionOrdinal,
        translationStack: s.translationStack,
        translationRouteDetail: s.translationRouteDetail,
        hetznerMtManualLane: s.hetznerMtManualLane,
        hetznerMtAssignedLane: s.hetznerMtAssignedLane,
        minutesUsedToday: liveTodayMap.get(s.userId) ?? 0,
        dailyLimitMinutes: Number(s.dailyLimitMinutes) || 0,
        sessionPayCurrency: s.sessionPayCurrency,
        sessionPayAmount: s.sessionPayAmount,
        sessionPayUnit: s.sessionPayUnit,
      }),
    ),
    liveSessionSummary,
  });
});

// ── Analytics endpoint ────────────────────────────────────────────────────────
router.get("/analytics", requireAdmin, async (_req, res) => {
  const now          = new Date();
  const todayStartNy = startOfAppDay(now);
  const thirtyAgo    = startOfAppDayMinusDays(now, 29);
  const fourteenAgo  = startOfAppDayMinusDays(now, 13);
  const startOfMonthNy = startOfAppMonth(now);

  const [
    growthRows,
    dauRows,
    usageTodayRow,
    usageMonthRow,
    conversionRows,
    topUsersRows,
    sonioxNativeHoursMonthRow,
    hetznerHoursMonthRow,
    openAiHoursMonthRow,
    monthCostRow,
    paidUsersNowRow,
    churnSignalsRow,
  ] = await Promise.all([
    // New signups per day — last 30 days
    db.select({
      day:   sql<string>`TO_CHAR(DATE_TRUNC('day', timezone('America/New_York', ${usersTable.createdAt})), 'YYYY-MM-DD')`,
      count: sql<number>`COUNT(*)`,
    })
      .from(usersTable)
      .where(and(gte(usersTable.createdAt, thirtyAgo), sql`${usersTable.isAdmin} = false`))
      .groupBy(sql`DATE_TRUNC('day', timezone('America/New_York', ${usersTable.createdAt}))`)
      .orderBy(sql`DATE_TRUNC('day', timezone('America/New_York', ${usersTable.createdAt}))`),

    // Daily active users — unique users with a real session each day, last 14 days (admins included)
    db.select({
      day:   sql<string>`TO_CHAR(DATE_TRUNC('day', timezone('America/New_York', s.started_at)), 'YYYY-MM-DD')`,
      count: sql<number>`COUNT(DISTINCT s.user_id)`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${fourteenAgo}`,
        sql`(${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0`,
      ))
      .groupBy(sql`DATE_TRUNC('day', timezone('America/New_York', s.started_at))`)
      .orderBy(sql`DATE_TRUNC('day', timezone('America/New_York', s.started_at))`),

    // Minutes and real cost today — every account, including admins
    db.select({
      minutes:     sql<number>`COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 60.0`,
      sonioxNativeMinutes: sql<number>`
        COALESCE(SUM(CASE
          WHEN LOWER(${usersTable.planType}) IN ('trial-openai', 'basic-hetzner', 'professional-libre', 'trial-soniox-x', 'trial-hetzner', 'starter-soniox-x', 'basic-soniox-x', 'professional-soniox-x')
            THEN (${sql.raw(effectiveSessionSecondsSqlAliasS())})
          ELSE 0
        END), 0) / 60.0`,
      sessions:    sql<number>`COUNT(*)`,
      costToday:   sql<number>`
        COALESCE(SUM(CASE
          WHEN s.ended_at IS NOT NULL
            THEN COALESCE(s.total_session_cost, 0)
          ELSE
            COALESCE(s.translation_cost, 0)
            + EXTRACT(EPOCH FROM (NOW() - s.started_at)) / 60.0 * ${SONIOX_STT_COST_PER_MIN}
        END), 0)`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${todayStartNy}`,
        sql`(${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0`,
      )),

    // Minutes transcribed this month — every account, including admins. Same seconds as today.
    db.select({
      minutes: sql<number>`COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 60.0`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(sql`s.started_at >= ${startOfMonthNy}`),

    // Conversion metrics
    db.select({
      planType: usersTable.planType,
      count:    sql<number>`COUNT(*)`,
    })
      .from(usersTable)
      .where(sql`${usersTable.isAdmin} = false`)
      .groupBy(usersTable.planType),

    // Top 10 users by live-accurate usage today (session-derived, admins included)
    db.select({
      username: usersTable.username,
      minutesToday: sql<number>`
        COALESCE(
          SUM(
${sql.raw(effectiveSessionSecondsSqlAliasS())}
          ),
          0
        ) / 60.0`,
      totalMinutes: usersTable.totalMinutesUsed,
      planType: usersTable.planType,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(sql`s.started_at >= ${todayStartNy}`)
      .groupBy(usersTable.id, usersTable.username, usersTable.totalMinutesUsed, usersTable.planType)
      .having(sql`COALESCE(
          SUM(
${sql.raw(effectiveSessionSecondsSqlAliasS())}
          ),
          0
        ) > 0`)
      .orderBy(desc(sql`COALESCE(
          SUM(
${sql.raw(effectiveSessionSecondsSqlAliasS())}
          ),
          0
        )`))
      .limit(10),

    db.select({
      hours: sql<number>`
        COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 3600.0`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${startOfMonthNy}`,
        SONIOX_NATIVE_ANALYTICS_WHERE,
      )),

    db.select({
      hours: sql<number>`
        COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 3600.0`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${startOfMonthNy}`,
        HETZNER_MT_ANALYTICS_WHERE,
      )),

    db.select({
      hours: sql<number>`
        COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 3600.0`,
      storedTranslation: sql<number>`COALESCE(SUM(COALESCE(s.translation_cost, 0)), 0)`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${startOfMonthNy}`,
        OPENAI_MT_ANALYTICS_WHERE,
      )),

    db.select({
      stt: sql<number>`COALESCE(SUM(COALESCE(s.soniox_cost, 0)), 0)`,
      storedTranslation: sql<number>`COALESCE(SUM(COALESCE(s.translation_cost, 0)), 0)`,
      minutes: sql<number>`COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 60.0`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(sql`s.started_at >= ${startOfMonthNy}`),

    // Active paid base (current).
    db.select({ count: sql<number>`COUNT(*)` })
      .from(usersTable)
      .where(and(
        sql`${usersTable.isAdmin} = false`,
        notInArray(usersTable.planType, [...TRIAL_LIKE_PLAN_TYPES]),
      )),

    // Monthly churn signals among paid users.
    db.select({ count: sql<number>`COUNT(*)` })
      .from(usersTable)
      .where(and(
        sql`${usersTable.isAdmin} = false`,
        notInArray(usersTable.planType, [...TRIAL_LIKE_PLAN_TYPES]),
        sql`(
          COALESCE(${usersTable.subscriptionStatus}, '') ILIKE 'cancel%'
          OR COALESCE(${usersTable.subscriptionStatus}, '') ILIKE 'inactive%'
          OR ${usersTable.isActive} = false
        )`,
      )),
  ]);

  // Fill missing days with 0 for growth chart (last 30 days)
  const growthMap = new Map(growthRows.map(r => [r.day, Number(r.count)]));
  const growthChart: { day: string; users: number }[] = [];
  for (let i = 29; i >= 0; i--) {
    const key = appCalendarDayIsoKeyForDaysAgo(now, i);
    growthChart.push({ day: key, users: growthMap.get(key) ?? 0 });
  }

  // Fill missing days with 0 for DAU chart (last 14 days)
  const dauMap = new Map(dauRows.map(r => [r.day, Number(r.count)]));
  const dauChart: { day: string; users: number }[] = [];
  for (let i = 13; i >= 0; i--) {
    const key = appCalendarDayIsoKeyForDaysAgo(now, i);
    dauChart.push({ day: key, users: dauMap.get(key) ?? 0 });
  }

  const minutesToday       = Number(usageTodayRow[0]?.minutes   ?? 0);
  const minutesMonth       = Number(usageMonthRow[0]?.minutes   ?? 0);
  const sessionsTodayCount = Number(usageTodayRow[0]?.sessions  ?? 0);
  const sonioxNativeHoursMtd = +Number(sonioxNativeHoursMonthRow[0]?.hours ?? 0).toFixed(2);
  const hetznerMtHoursMtd = +Number(hetznerHoursMonthRow[0]?.hours ?? 0).toFixed(2);
  const openAiMtHoursMtd = +Number(openAiHoursMonthRow[0]?.hours ?? 0).toFixed(2);
  const openaiTranslationStoredMtd = +Number(openAiHoursMonthRow[0]?.storedTranslation ?? 0).toFixed(4);
  const sttMonthStored = +Number(monthCostRow[0]?.stt ?? 0).toFixed(4);
  const sttMonthFallback = +(minutesMonth * SONIOX_STT_COST_PER_MIN).toFixed(4);
  const sonioxSttCostMtd = sttMonthStored > 0 ? +sttMonthStored : +sttMonthFallback;
  const sonioxTranslationEstMtd = +(sonioxNativeHoursMtd * 60 * SONIOX_NATIVE_TRANSLATION_COST_PER_MIN).toFixed(4);
  const sonioxNativeMinutesToday = Number(usageTodayRow[0]?.sonioxNativeMinutes ?? 0);
  const realCostToday = +(
    Number(usageTodayRow[0]?.costToday ?? 0) +
    sonioxNativeMinutesToday * SONIOX_NATIVE_TRANSLATION_COST_PER_MIN
  ).toFixed(4);
  const realCostMonth = +(
    Number(sonioxSttCostMtd) + Number(sonioxTranslationEstMtd) + Number(openaiTranslationStoredMtd)
  ).toFixed(4);
  const churnPercentMonthly = (() => {
    const paidNow = Number(paidUsersNowRow[0]?.count ?? 0);
    const churnCount = Number(churnSignalsRow[0]?.count ?? 0);
    return paidNow > 0 ? +((churnCount / paidNow) * 100).toFixed(2) : 0;
  })();

  const planMap = new Map(conversionRows.map(r => [r.planType, Number(r.count)]));
  const trialCount  = [...planMap.entries()]
    .filter(([k]) => isTrialLikePlanType(k))
    .reduce((s, [, v]) => s + v, 0);
  const payingCount = [...planMap.entries()].filter(([k]) => !isTrialLikePlanType(k)).reduce((s, [, v]) => s + v, 0);
  const totalCount  = trialCount + payingCount;
  const activeMrr = [...planMap.entries()].reduce((sum, [planType, count]) => {
    const price = PLAN_PRICES[planType] ?? 0;
    return sum + price * count;
  }, 0);
  const ltvEstimate = churnPercentMonthly > 0 ? +(activeMrr / churnPercentMonthly).toFixed(2) : null;
  const estimatedGrossMarginPct = activeMrr > 0 ? +((1 - Number(realCostMonth) / activeMrr) * 100).toFixed(1) : null;

  const paidSubscribersMonth = await buildPaidSubscriberReport({ mode: "month" });

  res.json({
    userGrowth:  growthChart,
    dau:         dauChart,
    usageStats: {
      minutesToday:    +minutesToday.toFixed(1),
      minutesMonth:    +minutesMonth.toFixed(1),
      costToday:       realCostToday,
      costMonth:       realCostMonth,
      sessionsToday:   sessionsTodayCount,
    },
    businessMetrics: {
      sonioxNativeHoursMtd,
      hetznerMtHoursMtd,
      openAiMtHoursMtd,
      sonioxSttCostMtd,
      sonioxTranslationEstMtd,
      openaiTranslationCostMtd: openaiTranslationStoredMtd,
      cogsMtd: realCostMonth,
      estimatedGrossMarginPct,
      ltvEstimate,
      churnPercentMonthly,
      activeMrr,
    },
    conversion: {
      totalUsers:     totalCount,
      trialUsers:     trialCount,
      paidUsers:      payingCount,
      conversionRate: totalCount > 0 ? +((payingCount / totalCount) * 100).toFixed(1) : 0,
    },
    topUsers: topUsersRows.map(u => ({
      username:     u.username,
      minutesToday: +Number(u.minutesToday).toFixed(1),
      totalMinutes: +Number(u.totalMinutes).toFixed(1),
      planType:     u.planType,
    })),
    paidSubscribersMonth: paidSubscribersMonth.ok ? paidSubscribersMonth.body : null,
  });
});

router.get("/analytics/usage-ledger", requireAdmin, async (_req, res) => {
  try {
    res.json(await buildUsageLedger());
  } catch (err) {
    logger.error({ err }, "GET /api/admin/analytics/usage-ledger failed");
    res.status(500).json({ error: "Failed to load usage ledger" });
  }
});

router.get("/analytics/paid-subscribers", requireAdmin, async (req, res) => {
  const rawMode = String(req.query.mode ?? "month");
  const mode: PaidSubscriberRangeMode =
    rawMode === "since_subscribe" || rawMode === "custom" ? rawMode : "month";
  const report = await buildPaidSubscriberReport({
    mode,
    month: typeof req.query.month === "string" ? req.query.month : undefined,
    from: typeof req.query.from === "string" ? req.query.from : undefined,
    to: typeof req.query.to === "string" ? req.query.to : undefined,
  });
  if (!report.ok) {
    res.status(report.status).json({ error: report.error });
    return;
  }
  res.json(report.body);
});

// ── Extended analytics endpoint (new panels, time-filtered) ─────────────────
// Provides: cost breakdown, efficiency metrics, active session load, top trial users.
// Does NOT change the existing /analytics endpoint at all.
router.get("/analytics/extended", requireAdmin, async (req, res) => {
  const now = new Date();

  // ── Resolve time range ────────────────────────────────────────────────────
  let rangeStart: Date;
  let rangeEndExclusive: Date | null = null;
  const range = (req.query.range as string) ?? "30d";
  const fromQ  = req.query.from as string | undefined;
  const toQ    = req.query.to   as string | undefined;

  if (range === "custom" && fromQ && toQ) {
    const from = startOfAppDayFromIsoDate(fromQ);
    const toDay = startOfAppDayFromIsoDate(toQ);
    if (!from || !toDay) {
      res.status(400).json({ error: "Custom range needs from and to as YYYY-MM-DD." });
      return;
    }
    if (from.getTime() > toDay.getTime()) {
      res.status(400).json({ error: "Custom range from must be on or before to." });
      return;
    }
    rangeStart = from;
    rangeEndExclusive = appCalendarStartOfDayPlusDays(toDay, 1);
  } else if (range === "24h") {
    rangeStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  } else if (range === "7d") {
    rangeStart = new Date(now.getTime() - 7  * 24 * 60 * 60 * 1000);
  } else {
    rangeStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  }

  const rangeWhere = and(
    sql`s.started_at >= ${rangeStart}`,
    rangeEndExclusive ? sql`s.started_at < ${rangeEndExclusive}` : sql`TRUE`,
    sql`(${sql.raw(effectiveSessionSecondsSqlAliasS())}) > 0`,
  );

  const [costRows, activeRows, trialRows] = await Promise.all([

    // ── Cost breakdown for the period ────────────────────────────────────────
    db.select({
      sonioxCost:      sql<number>`
        COALESCE(SUM(CASE
          WHEN s.ended_at IS NOT NULL
            THEN COALESCE(s.soniox_cost, 0)
          ELSE
            EXTRACT(EPOCH FROM (NOW() - s.started_at)) / 60.0 * ${SONIOX_STT_COST_PER_MIN}
        END), 0)`,
      translationCost: sql<number>`COALESCE(SUM(COALESCE(s.translation_cost, 0)), 0)`,
      sonioxNativeMinutes: sql<number>`
        COALESCE(SUM(CASE
          WHEN LOWER(${usersTable.planType}) IN ('trial-openai', 'basic-hetzner', 'professional-libre', 'trial-soniox-x', 'trial-hetzner', 'starter-soniox-x', 'basic-soniox-x', 'professional-soniox-x')
            THEN (${sql.raw(effectiveSessionSecondsSqlAliasS())})
          ELSE 0
        END), 0) / 60.0`,
      totalCost:       sql<number>`
        COALESCE(SUM(CASE
          WHEN s.ended_at IS NOT NULL
            THEN COALESCE(s.total_session_cost, 0)
          ELSE
            COALESCE(s.translation_cost, 0)
            + EXTRACT(EPOCH FROM (NOW() - s.started_at)) / 60.0 * ${SONIOX_STT_COST_PER_MIN}
        END), 0)`,
      sessions:        sql<number>`COUNT(*)`,
      uniqueUsers:     sql<number>`COUNT(DISTINCT s.user_id)`,
      minutes:         sql<number>`COALESCE(SUM((${sql.raw(effectiveSessionSecondsSqlAliasS())})), 0) / 60.0`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(rangeWhere),

    // ── Live sessions load (always real-time — ignores range; admins included) ─
    db.select({
      count:           sql<number>`COUNT(*)`,
      minutesLive:     sql<number>`COALESCE(SUM(EXTRACT(EPOCH FROM (NOW() - s.started_at)) / 60.0), 0)`,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(sql`s.ended_at IS NULL`),

    // ── Top trial users by live-accurate usage today ────────────────────────
    db.select({
      username: usersTable.username,
      minutesToday: sql<number>`
        COALESCE(
          SUM(
${sql.raw(effectiveSessionSecondsSqlAliasS())}
          ),
          0
        ) / 60.0`,
      dailyLimit: usersTable.dailyLimitMinutes,
    })
      .from(sql`sessions s`)
      .innerJoin(usersTable, sql`s.user_id = ${usersTable.id}`)
      .where(and(
        sql`s.started_at >= ${startOfAppDay(now)}`,
        inArray(usersTable.planType, [...TRIAL_LIKE_PLAN_TYPES]),
      ))
      .groupBy(usersTable.id, usersTable.username, usersTable.dailyLimitMinutes)
      .having(sql`COALESCE(
          SUM(
${sql.raw(effectiveSessionSecondsSqlAliasS())}
          ),
          0
        ) > 0`)
      .orderBy(desc(sql`COALESCE(
          SUM(
${sql.raw(effectiveSessionSecondsSqlAliasS())}
          ),
          0
        )`))
      .limit(10),
  ]);

  const cr            = costRows[0];
  const sonioxCost    = +(Number(cr?.sonioxCost    ?? 0)).toFixed(4);
  const openaiTranslateCost = +(Number(cr?.translationCost ?? 0)).toFixed(4);
  const sonioxTranslationEst = +(Number(cr?.sonioxNativeMinutes ?? 0) * SONIOX_NATIVE_TRANSLATION_COST_PER_MIN).toFixed(4);
  const translateCost = +(Number(openaiTranslateCost) + Number(sonioxTranslationEst)).toFixed(4);
  const totalCost     = +(Number(cr?.totalCost ?? 0) + Number(sonioxTranslationEst)).toFixed(4);
  const sessions      =   Number(cr?.sessions      ?? 0);
  const uniqueUsers   =   Number(cr?.uniqueUsers   ?? 0);
  const hoursUsed     =   +((Number(cr?.minutes ?? 0)) / 60).toFixed(1);

  const ar            = activeRows[0];

  res.json({
    range: { label: range, start: rangeStart.toISOString() },
    costBreakdown: {
      sonioxCost,
      sonioxTranslationEst,
      openaiTranslateCost,
      translateCost,
      totalCost,
      sessions,
      uniqueUsers,
      hoursUsed,
    },
    efficiency: {
      costPerSession: sessions  > 0 ? +(totalCost / sessions ).toFixed(4) : 0,
      costPerUser:    uniqueUsers > 0 ? +(totalCost / uniqueUsers).toFixed(4) : 0,
    },
    activeSessions: {
      count:        Number(ar?.count       ?? 0),
      minutesLive:  +(Number(ar?.minutesLive ?? 0)).toFixed(1),
    },
    topTrialUsers: trialRows.map(u => ({
      username:    u.username,
      minutesToday: +Number(u.minutesToday).toFixed(1),
      dailyLimit:   Number(u.dailyLimit),
      pctUsed:      u.dailyLimit > 0 ? +(Number(u.minutesToday) / Number(u.dailyLimit) * 100).toFixed(1) : 0,
    })),
  });
});

// ── Lightweight active-sessions poll (for fast user-list status badges) ─────
// Returns only the fields needed to render Online/Offline badges.
// Much cheaper than /stats — single query + in-memory store lookup.
router.get("/active-sessions", requireAdmin, async (req, res) => {
  const rows = await db
    .select({
      sessionId:  sessionsTable.id,
      userId:     sessionsTable.userId,
      startedAt:  sessionsTable.startedAt,
      lastActivityAt: sessionsTable.lastActivityAt,
      langPair:   sessionsTable.langPair,
      username:   usersTable.username,
      email:      usersTable.email,
      planType:   usersTable.planType,
      trialEndsAt: usersTable.trialEndsAt,
      dailyLimitMinutes: usersTable.dailyLimitMinutes,
      subscriptionStatus: usersTable.subscriptionStatus,
      subscriptionPlan: usersTable.subscriptionPlan,
      hetznerMtManualLane: sessionsTable.hetznerMtManualLane,
      hetznerMtAssignedLane: sessionsTable.hetznerMtAssignedLane,
      sessionPayCurrency: usersTable.sessionPayCurrency,
      sessionPayAmount: usersTable.sessionPayAmount,
      sessionPayUnit: usersTable.sessionPayUnit,
    })
    .from(sessionsTable)
    .innerJoin(usersTable, eq(sessionsTable.userId, usersTable.id))
    .where(isNull(sessionsTable.endedAt))
    .orderBy(sessionsTable.startedAt);

  const enriched = enrichActiveSessionRows(rows);
  const liveTodayMap = await todayMinutesMapForUserIds(enriched.map((s) => s.userId));
  res.json({
    activeSessions: enriched.map(s =>
      packAdminLiveSessionRow({
        sessionId: s.sessionId,
        userId: s.userId,
        username: s.username,
        email: s.email ?? null,
        planType: s.planType,
        langPair: s.langPair ?? null,
        startedAt: s.startedAt,
        durationSeconds: Math.round((Date.now() - s.startedAt.getTime()) / 1000),
        ...liveSessionPresence(s.sessionId, s.lastActivityAt),
        openSessionsForUser: s.openSessionsForUser,
        openSessionOrdinal: s.openSessionOrdinal,
        translationStack: s.translationStack,
        translationRouteDetail: s.translationRouteDetail,
        hetznerMtManualLane: s.hetznerMtManualLane,
        hetznerMtAssignedLane: s.hetznerMtAssignedLane,
        minutesUsedToday: liveTodayMap.get(s.userId) ?? 0,
        dailyLimitMinutes: Number(s.dailyLimitMinutes) || 0,
        sessionPayCurrency: s.sessionPayCurrency,
        sessionPayAmount: s.sessionPayAmount,
        sessionPayUnit: s.sessionPayUnit,
      }),
    ),
    liveSessionSummary: liveSessionSummaryFromEnriched(enriched),
  });
});

// ── View live session snapshot ───────────────────────────────────────────────
router.get("/session/:sessionId", requireAdmin, async (req, res) => {
  const sessionId = parseInt(String(req.params.sessionId));
  if (isNaN(sessionId)) { res.status(400).json({ error: "Invalid session ID" }); return; }

  const rows = await db
    .select({
      id:              sessionsTable.id,
      userId:          sessionsTable.userId,
      startedAt:       sessionsTable.startedAt,
      endedAt:         sessionsTable.endedAt,
      durationSeconds: sessionsTable.durationSeconds,
      langPair:        sessionsTable.langPair,
      username:        usersTable.username,
      email:           usersTable.email,
      planType:        usersTable.planType,
    })
    .from(sessionsTable)
    .innerJoin(usersTable, eq(sessionsTable.userId, usersTable.id))
    .where(eq(sessionsTable.id, sessionId))
    .limit(1);

  if (!rows.length) { res.status(404).json({ error: "Session not found" }); return; }

  const session  = rows[0]!;
  const snapshot = sessionStore.get(sessionId) ?? null;

  const durationSeconds = session.endedAt
    ? (session.durationSeconds ?? 0)
    : Math.round((Date.now() - session.startedAt.getTime()) / 1000);

  res.json({
    sessionId:       session.id,
    userId:          session.userId,
    username:        session.username,
    email:           session.email ?? null,
    planType:        session.planType,
    langPair:        session.langPair ?? (snapshot ? `${snapshot.langA}↔${snapshot.langB}` : null),
    startedAt:       session.startedAt,
    endedAt:         session.endedAt ?? null,
    durationSeconds,
    isLive:          !session.endedAt,
    snapshot,
  });
});

// ── Terminate a live session ─────────────────────────────────────────────────
// Bills usage like a normal stop, then clients learn via heartbeat `sessionEnded`
// and force-close locally so the user can start a fresh session immediately.
router.post("/session/:sessionId/terminate", requireAdmin, async (req, res) => {
  const sessionId = parseInt(String(req.params.sessionId));
  if (isNaN(sessionId)) { res.status(400).json({ error: "Invalid session ID" }); return; }

  const result = await closeOpenSessionById(sessionId);
  if (!result.closed) {
    res.status(404).json({ error: "Session not found or already ended" });
    return;
  }

  res.json({
    ok: true,
    message: "Session terminated",
    userId: result.userId,
    minutesUsed: result.minutesUsed,
  });
});

// ── Manual Hetzner core pin (Postgres `sessions.hetzner_mt_manual_lane`; live MT only) ──
router.post("/session/:sessionId/hetzner-core-override", requireAdmin, async (req, res) => {
  const sessionId = Number.parseInt(String(req.params.sessionId), 10);
  if (!Number.isFinite(sessionId) || sessionId <= 0) {
    res.status(400).json({ error: "Invalid session ID" });
    return;
  }

  let lane: CoreLane | null;
  try {
    lane = parseHetznerAdminCoreLaneBody(req.body);
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : "Invalid body" });
    return;
  }

  const open = await db
    .select({ id: sessionsTable.id })
    .from(sessionsTable)
    .where(and(eq(sessionsTable.id, sessionId), isNull(sessionsTable.endedAt)))
    .limit(1);

  if (!open.length) {
    res.status(404).json({ error: "Session not found or already ended" });
    return;
  }

  if (lane != null) {
    const numSlots = getHetznerRoutingNumSlots();
    if (!isHetznerLaneActiveInRouter(lane)) {
      res.status(400).json({
        error: `Core ${lane} is not active on this API (${numSlots}-lane router). Set HETZNER_CORE3_TRANSLATE_BASE and HETZNER_CORE4_TRANSLATE_BASE (non-empty) with HETZNER_FOUR_LANE_ROUTER=1, then redeploy.`,
        numSlots,
        lane,
      });
      return;
    }
    if (!hetznerLaneBaseIsDistinctAmongActive(lane)) {
      const base = getHetznerLaneBaseUrl(lane).trim();
      res.status(400).json({
        error: `Core ${lane} resolves to the same worker URL as another lane (${base}). Fix Railway env so Core 3/4 point at the secondary Hetzner host — otherwise server graphs for Core 3/4 will not move independently.`,
        numSlots,
        lane,
        liveHetznerBaseUrl: base || null,
      });
      return;
    }
  }

  await db
    .update(sessionsTable)
    .set({ hetznerMtManualLane: lane })
    .where(and(eq(sessionsTable.id, sessionId), isNull(sessionsTable.endedAt)));

  const [after] = await db
    .select({
      hetznerMtManualLane: sessionsTable.hetznerMtManualLane,
      hetznerMtAssignedLane: sessionsTable.hetznerMtAssignedLane,
    })
    .from(sessionsTable)
    .where(eq(sessionsTable.id, sessionId))
    .limit(1);

  const hz = hetznerLiveSessionAdminPayloadFromDb(after!);

  res.json({
    ok: true,
    hetznerCoreRoutingMode: hz.hetznerCoreRoutingMode,
    hetznerManualCoreLane: hz.hetznerManualCoreLane,
    liveHetznerLane: hz.liveHetznerLane,
    liveHetznerBaseUrl: hz.liveHetznerBaseUrl,
    liveHetznerNodeLabel: hz.liveHetznerNodeLabel,
  });
});

// ── Session history for a user ───────────────────────────────────────────────
router.get("/users/:userId/sessions", requireAdmin, async (req, res) => {
  const userId = parseInt(String(req.params.userId));
  if (isNaN(userId)) { res.status(400).json({ error: "Invalid user ID" }); return; }
  const effectiveDurationSecondsSql = effectiveSessionSecondsSql();

  const rows = await db
    .select({
      id:              sessionsTable.id,
      startedAt:       sessionsTable.startedAt,
      endedAt:         sessionsTable.endedAt,
      durationSeconds: effectiveDurationSecondsSql,
      langPair:        sessionsTable.langPair,
      lastActivityAt:  sessionsTable.lastActivityAt,
      sonioxCost:      sessionsTable.sonioxCost,
      translationCost: sessionsTable.translationCost,
    })
    .from(sessionsTable)
    .where(eq(sessionsTable.userId, userId))
    .orderBy(desc(sessionsTable.startedAt))
    .limit(100);

  res.json({
    sessions: rows.map(s => ({
      id:              s.id,
      startedAt:       s.startedAt,
      endedAt:         s.endedAt ?? null,
      durationSeconds: s.durationSeconds ?? 0,
      langPair:       s.langPair ?? null,
      minutesUsed:    +(Math.max(0, Number(s.durationSeconds ?? 0)) / 60).toFixed(2),
      isLive:         !s.endedAt,
      sonioxCost:     +(Number(s.sonioxCost ?? 0)),
      translationCost: +(Number(s.translationCost ?? 0)),
    })),
  });
});

// ── Language config (read) ───────────────────────────────────────────────────
router.get("/config/languages", requireAdmin, async (_req, res) => {
  res.json({
    allLanguages:     ALL_LANGUAGES,
    enabledLanguages: langConfig.enabledLanguages,
    defaultLangA:     langConfig.defaultLangA,
    defaultLangB:     langConfig.defaultLangB,
  });
});

// ── Language config (write) ──────────────────────────────────────────────────
router.put("/config/languages", requireAdmin, async (req, res) => {
  const { enabledLanguages, defaultLangA, defaultLangB } = req.body as {
    enabledLanguages?: string[];
    defaultLangA?:     string;
    defaultLangB?:     string;
  };

  const allowed = new Set(ALL_LANGUAGES.map(l => l.value));
  let nextEnabled = enabledLanguages;
  if (enabledLanguages) {
    nextEnabled = [...new Set(enabledLanguages)].filter(c => allowed.has(c));
    if (nextEnabled.length < 2) {
      res.status(400).json({ error: "At least 2 configured languages must be enabled" });
      return;
    }
  }

  if (defaultLangA && !allowed.has(defaultLangA)) {
    res.status(400).json({ error: "defaultLangA must be one of the configured languages" });
    return;
  }
  if (defaultLangB && !allowed.has(defaultLangB)) {
    res.status(400).json({ error: "defaultLangB must be one of the configured languages" });
    return;
  }

  updateLangConfig({
    ...(nextEnabled && { enabledLanguages: nextEnabled }),
    ...(defaultLangA    && { defaultLangA }),
    ...(defaultLangB    && { defaultLangB }),
  });

  res.json({ ok: true, config: langConfig });
});

// ── Create user ──────────────────────────────────────────────────────────────
router.post("/users", requireAdmin, async (req, res) => {
  const { username, password, isAdmin, dailyLimitMinutes } = req.body as {
    username?: string;
    password?: string;
    isAdmin?: boolean;
    dailyLimitMinutes?: number;
  };

  if (!username || !password) {
    res.status(400).json({ error: "Username and password are required" });
    return;
  }

  const existing = await db.select().from(usersTable).where(eq(usersTable.username, username)).limit(1);
  if (existing.length > 0) {
    res.status(400).json({ error: "Username already exists" });
    return;
  }

  const passwordHash = await hashPassword(password);
  const trialStartedAt = new Date();
  const trialEndsAt    = computeTrialEndsAt(trialStartedAt);

  const result = await db.insert(usersTable).values({
    username,
    passwordHash,
    isAdmin: isAdmin ?? false,
    isActive: true,
    planType: "trial-soniox-x",
    trialStartedAt,
    trialEndsAt,
    dailyLimitMinutes: dailyLimitMinutes ?? TRIAL_DAILY_LIMIT_MINUTES,
    minutesUsedToday: 0,
    totalMinutesUsed: 0,
    totalSessions: 0,
    lastUsageResetAt: new Date(),
  }).returning();

  const user = result[0]!;
  res.status(201).json({
    id:                 user.id,
    username:           user.username,
    email:              user.email ?? null,
    isAdmin:            user.isAdmin,
    isActive:           user.isActive,
    planType:           user.planType,
    trialStartedAt:     user.trialStartedAt,
    trialEndsAt:        user.trialEndsAt,
    trialDaysRemaining: getTrialDaysRemaining(user),
    dailyLimitMinutes:  user.dailyLimitMinutes,
    minutesUsedToday:   user.minutesUsedToday,
    totalMinutesUsed:   user.totalMinutesUsed,
    totalSessions:      user.totalSessions,
    totalShares:        0,
    defaultLangA:       (user as { defaultLangA?: string }).defaultLangA ?? "en",
    defaultLangB:       (user as { defaultLangB?: string }).defaultLangB ?? "ar",
    lastActivityAt:     user.lastActivity ?? null,
    createdAt:          user.createdAt,
    sharedLoginIpMaxAccounts: 1,
    sharedLoginIps:           [],
    sharedLoginIpClusters:    [],
  });
});

// ── Update user ──────────────────────────────────────────────────────────────
router.patch("/users/:userId", requireAdmin, async (req, res) => {
  const userId = parseInt(String(req.params.userId));
  if (isNaN(userId)) {
    res.status(400).json({ error: "Invalid user ID" });
    return;
  }

  const rawBody = req.body as Record<string, unknown>;
  const { isActive, isAdmin, dailyLimitMinutes, password, planType, trialEndsAt, minutesUsedToday, defaultLangA, defaultLangB } = req.body as {
    isActive?: boolean;
    isAdmin?: boolean;
    dailyLimitMinutes?: number;
    password?: string;
    planType?: string;
    trialEndsAt?: string | null;
    minutesUsedToday?: number;
    defaultLangA?: string;
    defaultLangB?: string;
  };

  const [existing] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  if (!existing) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  if (planType) {
    const pt = planType.toLowerCase();
    const current = (existing.planType ?? "").trim().toLowerCase();
    if (!ADMIN_ASSIGNABLE_PLAN_TYPES.has(pt) && pt !== current) {
      res.status(400).json({ error: "Invalid plan type" });
      return;
    }
  }

  const updates: Partial<typeof usersTable.$inferSelect> = {};
  if (isActive !== undefined)             updates.isActive = isActive;
  if (isAdmin !== undefined)              updates.isAdmin = isAdmin;
  if (dailyLimitMinutes !== undefined)    updates.dailyLimitMinutes = dailyLimitMinutes;
  if (planType) updates.planType = planType.toLowerCase();
  if (password)                           updates.passwordHash = await hashPassword(password);
  let trialEndsAtParsed: Date | null = null;
  if (trialEndsAt !== undefined && trialEndsAt) {
    trialEndsAtParsed = new Date(trialEndsAt);
    updates.trialEndsAt = trialEndsAtParsed;
  }
  if (minutesUsedToday !== undefined && minutesUsedToday >= 0) updates.minutesUsedToday = minutesUsedToday;
  if (defaultLangA && defaultLangA.trim()) (updates as Record<string, unknown>).defaultLangA = defaultLangA.trim();
  if (defaultLangB && defaultLangB.trim()) (updates as Record<string, unknown>).defaultLangB = defaultLangB.trim();

  if (
    (updates as Record<string, unknown>).defaultLangA &&
    (updates as Record<string, unknown>).defaultLangB &&
    (updates as Record<string, unknown>).defaultLangA === (updates as Record<string, unknown>).defaultLangB
  ) {
    res.status(400).json({ error: "Default language pair must use two different languages" });
    return;
  }

  const planTypeEffectiveInput = planType ?? existing.planType;
  const effectivePlanLower = planTypeEffectiveInput.trim().toLowerCase();
  const subscriptionDatesApply = !isTrialLikePlanType(effectivePlanLower);
  if (
    trialEndsAtParsed &&
    Number.isFinite(trialEndsAtParsed.getTime()) &&
    trialEndsAtParsed.getTime() > Date.now() &&
    isTrialLikePlanType(effectivePlanLower)
  ) {
    // Immediate access after admin trial extension: restore today's available minutes.
    updates.minutesUsedToday = 0;
  }

  if (planType) {
    const pt = planType.toLowerCase();
    const planChanged = pt !== (existing.planType ?? "").trim().toLowerCase();
    // Only apply plan-default hours when the plan actually changes AND the admin
    // did not send an explicit dailyLimitMinutes in this request. Never overwrite
    // a custom admin cap (e.g. Professional kept at 12h) on unrelated saves.
    if (planChanged && dailyLimitMinutes === undefined) {
      const normalizedDefaultLimit = defaultDailyLimitMinutesForPlanType(pt);
      if (normalizedDefaultLimit != null) {
        updates.dailyLimitMinutes = normalizedDefaultLimit;
      }
    }
    if (isTrialLikePlanType(pt)) {
      updates.subscriptionPlan = null;
      updates.subscriptionPeriodEndsAt = null;
      updates.subscriptionStartedAt = null;
    } else {
      const key = billingProductKeyFromPlanType(pt);
      if (key) {
        // Keep billing tier aligned with admin plan row (Basic / Pro / Platinum product key).
        updates.subscriptionPlan = key;

        const startInBody = "subscriptionStartedAt" in rawBody;
        const endInBody = "subscriptionPeriodEndsAt" in rawBody;

        // Backfill only when admin did not send explicit calendar fields this request.
        // Do not infer billing start from account createdAt (misleading for long-ago signups).
        if (!startInBody && !existing.subscriptionStartedAt) {
          const start = new Date();
          updates.subscriptionStartedAt = start;
          if (!endInBody) {
            updates.subscriptionPeriodEndsAt = subscriptionPeriodEndFallback(start);
          }
        } else if (!endInBody && !existing.subscriptionPeriodEndsAt && existing.subscriptionStartedAt) {
          updates.subscriptionPeriodEndsAt = subscriptionPeriodEndFallback(
            new Date(existing.subscriptionStartedAt),
          );
        }
      }
    }
  }

  function parseAdminDateField(label: string, v: unknown): Date | null | "invalid" {
    if (v === null || v === undefined || v === "") return null;
    const d = new Date(String(v));
    if (!Number.isFinite(d.getTime())) return "invalid";
    return d;
  }

  if (subscriptionDatesApply) {
    const hasStartKey = "subscriptionStartedAt" in rawBody;
    const hasEndKey = "subscriptionPeriodEndsAt" in rawBody;
    if (hasStartKey) {
      const parsed = parseAdminDateField("subscriptionStartedAt", rawBody.subscriptionStartedAt);
      if (parsed === "invalid") {
        res.status(400).json({ error: "Invalid subscriptionStartedAt (use ISO 8601 date-time)." });
        return;
      }
      updates.subscriptionStartedAt = parsed;
      // Single-field save: new period start without explicit end → same rule as PayPal fallback (30 days).
      if (parsed !== null && !hasEndKey) {
        updates.subscriptionPeriodEndsAt = subscriptionPeriodEndFallback(parsed);
      }
    }
    if (hasEndKey) {
      const parsed = parseAdminDateField("subscriptionPeriodEndsAt", rawBody.subscriptionPeriodEndsAt);
      if (parsed === "invalid") {
        res.status(400).json({ error: "Invalid subscriptionPeriodEndsAt (use ISO 8601 date-time)." });
        return;
      }
      updates.subscriptionPeriodEndsAt = parsed;
    }
  }

  const result = await db.update(usersTable).set(updates).where(eq(usersTable.id, userId)).returning();
  if (result.length === 0) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const user = result[0]!;
  const previousPlanType = (existing.planType ?? "").trim().toLowerCase();
  const nextPlanType = (user.planType ?? "").trim().toLowerCase();
  if (planSwitchRemountsWorkspace(previousPlanType, nextPlanType)) {
    await closeOpenSessionsForUser(userId);
  }
  const previousTrialEndsAtMs = existing.trialEndsAt?.getTime() ?? null;
  const nextTrialEndsAtMs = user.trialEndsAt?.getTime() ?? null;
  const nowMs = Date.now();
  const trialDateWasExplicitlyProvided = trialEndsAt !== undefined;
  const trialDateMovedLater =
    previousTrialEndsAtMs !== null &&
    nextTrialEndsAtMs !== null &&
    nextTrialEndsAtMs > previousTrialEndsAtMs;
  const explicitTrialExtension =
    trialDateWasExplicitlyProvided &&
    trialDateMovedLater &&
    nextTrialEndsAtMs !== null &&
    nextTrialEndsAtMs > nowMs;
  const switchedIntoMixedTrial =
    nextPlanType === "trial-libre" &&
    previousPlanType !== "trial-libre";

  // Email users only for:
  // 1) explicit extension of trial end date to a later future date, or
  // 2) an explicit switch into the mixed trial plan.
  const shouldSendTrialActivationEmail =
    isTrialLikePlanType(nextPlanType) &&
    (explicitTrialExtension || switchedIntoMixedTrial);

  if (shouldSendTrialActivationEmail) {
    const email = user.email?.trim().toLowerCase();
    if (email) {
      const daysRemaining = getTrialDaysRemaining(user);
      if (daysRemaining > 0) {
        void sendTrialExtensionActivatedEmail(
          email,
          user.username ?? null,
          user.trialEndsAt!,
          TRIAL_DAILY_LIMIT_MINUTES,
          user.id,
        );
      }
    }
  }
  const [shareAgg] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(shareEventsTable)
    .where(eq(shareEventsTable.userId, userId));
  res.json({
    id:                 user.id,
    username:           user.username,
    email:              user.email ?? null,
    isAdmin:            user.isAdmin,
    isActive:           user.isActive,
    planType:           user.planType,
    trialStartedAt:     user.trialStartedAt,
    trialEndsAt:        user.trialEndsAt,
    subscriptionStatus: user.subscriptionStatus ?? null,
    subscriptionPlan:   user.subscriptionPlan ?? null,
    subscriptionStartedAt: user.subscriptionStartedAt ?? null,
    subscriptionPeriodEndsAt: user.subscriptionPeriodEndsAt ?? null,
    paypalSubscriptionId: user.paypalSubscriptionId ?? null,
    stripeSubscriptionId: user.stripeSubscriptionId ?? null,
    trialDaysRemaining: getTrialDaysRemaining(user),
    dailyLimitMinutes:  user.dailyLimitMinutes,
    minutesUsedToday:   user.minutesUsedToday,
    totalMinutesUsed:   user.totalMinutesUsed,
    totalSessions:      user.totalSessions,
    totalShares:        Number(shareAgg?.count ?? 0),
    defaultLangA:       (user as { defaultLangA?: string }).defaultLangA ?? "en",
    defaultLangB:       (user as { defaultLangB?: string }).defaultLangB ?? "ar",
    lastActivityAt:     user.lastActivity ?? null,
    createdAt:          user.createdAt,
    sharedLoginIpMaxAccounts: 1,
    sharedLoginIps:           [],
    sharedLoginIpClusters:    [],
  });
});

/** Minutes at or above this are treated as "unlimited style" and skipped by bulk floor bumps. */
const ADMIN_DAILY_LIMIT_UNLIMITED_THRESHOLD = 9000;

// ── Bulk: raise daily limit floor (non-admin, below unlimited threshold) ─────
router.post("/users/bump-daily-limit-floor", requireAdmin, async (req, res) => {
  const raw = (req.body as { floorMinutes?: unknown }).floorMinutes;
  const floor = Math.floor(Number(raw));
  if (!Number.isFinite(floor) || floor < 1 || floor > 100_000) {
    res.status(400).json({ error: "floorMinutes must be between 1 and 100000" });
    return;
  }

  const rows = await db
    .update(usersTable)
    .set({
      dailyLimitMinutes: sql`GREATEST(${usersTable.dailyLimitMinutes}, ${floor})`,
    })
    .where(
      and(eq(usersTable.isAdmin, false), lt(usersTable.dailyLimitMinutes, ADMIN_DAILY_LIMIT_UNLIMITED_THRESHOLD)),
    )
    .returning({ id: usersTable.id });

  res.json({ updatedCount: rows.length, floorMinutes: floor });
});

// ── Delete user ──────────────────────────────────────────────────────────────
router.delete("/users/:userId", requireAdmin, async (req, res) => {
  const userId = parseInt(String(req.params.userId));
  if (isNaN(userId)) {
    res.status(400).json({ error: "Invalid user ID" });
    return;
  }

  const adminId = req.session.userId!;
  if (userId === adminId) {
    res.status(400).json({ error: "You cannot delete your own admin account from this panel." });
    return;
  }

  const [row] = await db
    .select({ id: usersTable.id, isAdmin: usersTable.isAdmin })
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);
  if (!row) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  try {
    await deactivateUserAccount(userId, { hardDelete: false });
    res.json({ message: "User deactivated (record kept for admin audit)" });
  } catch (err) {
    logger.error({ err, userId, adminId }, "Admin delete user failed");
    res.status(503).json({ error: "Could not delete user (billing cancel or database error)." });
  }
});

// ── Reset daily usage ────────────────────────────────────────────────────────
router.post("/users/:userId/reset-usage", requireAdmin, async (req, res) => {
  const userId = parseInt(String(req.params.userId));
  if (isNaN(userId)) {
    res.status(400).json({ error: "Invalid user ID" });
    return;
  }

  await db.update(usersTable)
    .set({ minutesUsedToday: 0, lastUsageResetAt: new Date() })
    .where(eq(usersTable.id, userId));

  res.json({ message: "Usage reset" });
});

// ── Reconcile minutes_used_today from session history (source of truth) ───────
router.post("/users/:userId/reconcile-usage", requireAdmin, async (req, res) => {
  const userId = parseInt(String(req.params.userId));
  if (isNaN(userId)) {
    res.status(400).json({ error: "Invalid user ID" });
    return;
  }
  try {
    const result = await reconcileUserMinutesUsedToday(userId);
    res.json({
      message: "Usage reconciled from session history",
      userId,
      previousMinutes: result.previousMinutes,
      reconciledMinutes: result.reconciledMinutes,
    });
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : "User not found" });
  }
});

// Lookup by username then reconcile (for ops fixes like undercounted Terminate).
router.post("/users/reconcile-usage-by-username", requireAdmin, async (req, res) => {
  const username = String((req.body as { username?: unknown })?.username ?? "").trim();
  if (!username) {
    res.status(400).json({ error: "username required" });
    return;
  }
  const [user] = await db
    .select({ id: usersTable.id, username: usersTable.username, minutesUsedToday: usersTable.minutesUsedToday })
    .from(usersTable)
    .where(eq(usersTable.username, username))
    .limit(1);
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  const result = await reconcileUserMinutesUsedToday(user.id);
  res.json({
    message: "Usage reconciled from session history",
    userId: user.id,
    username: user.username,
    previousMinutes: result.previousMinutes,
    reconciledMinutes: result.reconciledMinutes,
  });
});

// ── Feedback ─────────────────────────────────────────────────────────────────
router.get("/feedback", requireAdmin, async (_req, res) => {
  const rows = await db
    .select({
      id:        feedbackTable.id,
      userId:    feedbackTable.userId,
      username:  usersTable.username,
      email:     feedbackTable.email,
      userEmail: usersTable.email,
      rating:    feedbackTable.rating,
      recommend: feedbackTable.recommend,
      comment:   feedbackTable.comment,
      source:    feedbackTable.source,
      createdAt: feedbackTable.createdAt,
    })
    .from(feedbackTable)
    .innerJoin(usersTable, eq(feedbackTable.userId, usersTable.id))
    .orderBy(desc(feedbackTable.createdAt));

  res.json({
    feedback: rows.map((r) => ({
      id:        r.id,
      userId:    r.userId,
      username:  r.username,
      email:     r.email ?? r.userEmail ?? null,
      rating:    r.rating,
      recommend: r.recommend ?? null,
      comment:   r.comment ?? null,
      source:    r.source ?? null,
      createdAt: r.createdAt,
    })),
  });
});

// Delete a feedback entry (admin only)
router.delete("/feedback/:id", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: "Invalid feedback id" });
    return;
  }
  const deleted = await db
    .delete(feedbackTable)
    .where(eq(feedbackTable.id, id))
    .returning({ id: feedbackTable.id });
  if (deleted.length === 0) {
    res.status(404).json({ error: "Feedback not found" });
    return;
  }
  res.json({ ok: true, id });
});

// ── Support ticket management ─────────────────────────────────────────────────

// List all tickets
router.get("/support", requireAdmin, async (_req, res) => {
  const tickets = await db
    .select({
      id:        supportTicketsTable.id,
      userId:    supportTicketsTable.userId,
      email:     supportTicketsTable.email,
      subject:   supportTicketsTable.subject,
      message:   supportTicketsTable.message,
      status:    supportTicketsTable.status,
      createdAt: supportTicketsTable.createdAt,
      updatedAt: supportTicketsTable.updatedAt,
      username:  usersTable.username,
    })
    .from(supportTicketsTable)
    .leftJoin(usersTable, eq(supportTicketsTable.userId, usersTable.id))
    .orderBy(desc(supportTicketsTable.createdAt));

  // Fetch reply counts
  const replyCountRows = await db
    .select({
      ticketId: supportRepliesTable.ticketId,
      cnt:      sql<number>`COUNT(*)`,
    })
    .from(supportRepliesTable)
    .groupBy(supportRepliesTable.ticketId);

  const replyCounts = Object.fromEntries(replyCountRows.map(r => [r.ticketId, Number(r.cnt)]));

  res.json({
    tickets: tickets.map(t => ({
      ...t,
      replyCount: replyCounts[t.id] ?? 0,
    })),
  });
});

// Get a single ticket with all replies
router.get("/support/:id", requireAdmin, async (req, res) => {
  const ticketId = parseInt(String(req.params.id), 10);
  if (isNaN(ticketId)) { res.status(400).json({ error: "Invalid ID" }); return; }

  const [ticket] = await db
    .select({
      id:        supportTicketsTable.id,
      userId:    supportTicketsTable.userId,
      email:     supportTicketsTable.email,
      subject:   supportTicketsTable.subject,
      message:   supportTicketsTable.message,
      status:    supportTicketsTable.status,
      createdAt: supportTicketsTable.createdAt,
      username:  usersTable.username,
    })
    .from(supportTicketsTable)
    .leftJoin(usersTable, eq(supportTicketsTable.userId, usersTable.id))
    .where(eq(supportTicketsTable.id, ticketId));

  if (!ticket) { res.status(404).json({ error: "Ticket not found." }); return; }

  const replies = await db
    .select({
      id:        supportRepliesTable.id,
      isAdmin:   supportRepliesTable.isAdmin,
      message:   supportRepliesTable.message,
      createdAt: supportRepliesTable.createdAt,
      username:  usersTable.username,
    })
    .from(supportRepliesTable)
    .leftJoin(usersTable, eq(supportRepliesTable.authorId, usersTable.id))
    .where(eq(supportRepliesTable.ticketId, ticketId))
    .orderBy(supportRepliesTable.createdAt);

  res.json({ ticket, replies });
});

// Admin reply
router.post("/support/:id/reply", requireAdmin, async (req, res) => {
  const ticketId = parseInt(String(req.params.id), 10);
  const { message } = req.body as { message?: string };
  if (isNaN(ticketId) || !message?.trim()) {
    res.status(400).json({ error: "Message is required." }); return;
  }

  const [ticket] = await db.select().from(supportTicketsTable).where(eq(supportTicketsTable.id, ticketId));
  if (!ticket) { res.status(404).json({ error: "Ticket not found." }); return; }

  const [reply] = await db.insert(supportRepliesTable).values({
    ticketId,
    authorId: req.session.userId ?? null,
    isAdmin:  true,
    message:  message.trim(),
  }).returning();

  // Re-open on any non-open status (legacy closed statuses included) when admin replies.
  await db.update(supportTicketsTable)
    .set({ status: "open", updatedAt: new Date() })
    .where(eq(supportTicketsTable.id, ticketId));

  // Email user
  void sendAdminReplyEmail(ticket.email, ticket.id, ticket.subject, message.trim(), ticket.userId);

  res.status(201).json({ reply });
});

// Update ticket status
router.put("/support/:id/status", requireAdmin, async (req, res) => {
  const ticketId = parseInt(String(req.params.id), 10);
  const { status } = req.body as { status?: string };
  if (isNaN(ticketId) || !["open", "resolved"].includes(status ?? "")) {
    res.status(400).json({ error: "Status must be 'open' or 'resolved'." }); return;
  }

  const [before] = await db.select().from(supportTicketsTable).where(eq(supportTicketsTable.id, ticketId));
  if (!before) { res.status(404).json({ error: "Ticket not found." }); return; }

  const [updated] = await db
    .update(supportTicketsTable)
    .set({ status: status!, updatedAt: new Date() })
    .where(eq(supportTicketsTable.id, ticketId))
    .returning();

  // Email user when ticket is resolved
  if (status === "resolved" && before.status !== "resolved") {
    void sendTicketResolvedEmail(updated.email, updated.id, updated.subject, updated.userId);
  }

  res.json({ ticket: updated });
});

// ── Error logs ────────────────────────────────────────────────────────────────

router.get("/errors", requireAdmin, async (req, res) => {
  const limit    = Math.min(Number(req.query.limit ?? 100), 500);
  const type     = req.query.type as string | undefined;
  const since    = req.query.since ? new Date(req.query.since as string) : undefined;

  const conditions: ReturnType<typeof and>[] = [];
  if (type && type !== "all") conditions.push(eq(errorLogsTable.errorType, type));
  if (since) conditions.push(gte(errorLogsTable.createdAt, since));

  const rows = await db
    .select({
      id:           errorLogsTable.id,
      userId:       errorLogsTable.userId,
      username:     usersTable.username,
      email:        usersTable.email,
      sessionId:    errorLogsTable.sessionId,
      endpoint:     errorLogsTable.endpoint,
      method:       errorLogsTable.method,
      statusCode:   errorLogsTable.statusCode,
      errorType:    errorLogsTable.errorType,
      errorMessage: errorLogsTable.errorMessage,
      userAgent:    errorLogsTable.userAgent,
      ipAddress:    errorLogsTable.ipAddress,
      createdAt:    errorLogsTable.createdAt,
    })
    .from(errorLogsTable)
    .leftJoin(usersTable, eq(errorLogsTable.userId, usersTable.id))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(errorLogsTable.createdAt))
    .limit(limit);

  res.json({ errors: rows });
});

router.get("/errors/summary", requireAdmin, async (_req, res) => {
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const since1h  = new Date(Date.now() - 60 * 60 * 1000);

  const [byType24h, byType1h, totalRow] = await Promise.all([
    db.select({
      errorType: errorLogsTable.errorType,
      count:     sql<number>`COUNT(*)::int`,
    })
      .from(errorLogsTable)
      .where(gte(errorLogsTable.createdAt, since24h))
      .groupBy(errorLogsTable.errorType)
      .orderBy(desc(sql`COUNT(*)`)),

    db.select({
      errorType: errorLogsTable.errorType,
      count:     sql<number>`COUNT(*)::int`,
    })
      .from(errorLogsTable)
      .where(gte(errorLogsTable.createdAt, since1h))
      .groupBy(errorLogsTable.errorType)
      .orderBy(desc(sql`COUNT(*)`)),

    db.select({ count: sql<number>`COUNT(*)::int` })
      .from(errorLogsTable)
      .where(gte(errorLogsTable.createdAt, since24h)),
  ]);

  const loginFailures24h = byType24h.find(r => r.errorType === "login_failure")?.count ?? 0;
  const rateLimited24h   = byType24h.find(r => r.errorType === "rate_limited")?.count ?? 0;
  const serverErrors24h  = byType24h.filter(r => r.errorType === "server_error" || r.errorType === "proxy_error")
    .reduce((s, r) => s + r.count, 0);

  res.json({
    total24h:        totalRow[0]?.count ?? 0,
    loginFailures24h,
    rateLimited24h,
    serverErrors24h,
    byType24h,
    byType1h,
  });
});

// ── Login events ─────────────────────────────────────────────────────────────
router.get("/login-events", requireAdmin, async (req, res) => {
  const limit  = Math.min(Number(req.query["limit"]) || 100, 500);
  const filter = (req.query["filter"] as string | undefined) ?? "all";
  const since  = req.query["since"] ? new Date(req.query["since"] as string) : null;

  const conditions = [];
  if (filter === "success")   conditions.push(eq(loginEventsTable.success, true));
  if (filter === "failure")   conditions.push(eq(loginEventsTable.success, false));
  if (filter === "admin")     conditions.push(eq(loginEventsTable.is2fa, false));
  if (filter === "2fa")       conditions.push(eq(loginEventsTable.is2fa, true));
  if (since)                  conditions.push(gte(loginEventsTable.createdAt, since));

  const rows = await db
    .select({
      id:            loginEventsTable.id,
      userId:        loginEventsTable.userId,
      email:         loginEventsTable.email,
      ipAddress:     loginEventsTable.ipAddress,
      userAgent:     loginEventsTable.userAgent,
      success:       loginEventsTable.success,
      failureReason: loginEventsTable.failureReason,
      is2fa:         loginEventsTable.is2fa,
      createdAt:     loginEventsTable.createdAt,
      username:      usersTable.username,
    })
    .from(loginEventsTable)
    .leftJoin(usersTable, eq(loginEventsTable.userId, usersTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(loginEventsTable.createdAt))
    .limit(limit);

  res.json({ events: rows });
});

// ── System Monitor — health stats ────────────────────────────────────────────
router.get("/system-monitor", requireAdmin, async (_req, res) => {
  const now          = new Date();
  const startOfToday = startOfAppDay(now);
  const since5min    = new Date(Date.now() - 5 * 60 * 1000);

  const [
    activeUsersRow,
    activeSessionsRow,
    failedLoginsRow,
    successLoginsRow,
    apiErrorsRow,
    proxyFailuresRow,
    sessionExpirationsRow,
    sessionsStartedRow,
    sessionsEndedRow,
  ] = await Promise.all([
    db.select({ count: sql<number>`COUNT(DISTINCT ${sessionsTable.userId})::int` })
      .from(sessionsTable)
      .where(sql`(
        ${sessionsTable.endedAt} IS NULL
        OR ${sessionsTable.startedAt} >= ${since5min}
        OR ${sessionsTable.endedAt} >= ${since5min}
      ) AND (${effectiveSessionSecondsSql()}) > 0`),

    db.select({ count: sql<number>`COUNT(*)::int` })
      .from(sessionsTable)
      .innerJoin(usersTable, eq(sessionsTable.userId, usersTable.id))
      .where(isNull(sessionsTable.endedAt)),

    db.select({ count: sql<number>`COUNT(*)::int` }).from(loginEventsTable)
      .where(and(gte(loginEventsTable.createdAt, startOfToday), eq(loginEventsTable.success, false))),

    db.select({ count: sql<number>`COUNT(*)::int` }).from(loginEventsTable)
      .where(and(gte(loginEventsTable.createdAt, startOfToday), eq(loginEventsTable.success, true))),

    db.select({ count: sql<number>`COUNT(*)::int` }).from(errorLogsTable)
      .where(gte(errorLogsTable.createdAt, startOfToday)),

    db.select({ count: sql<number>`COUNT(*)::int` }).from(errorLogsTable)
      .where(and(gte(errorLogsTable.createdAt, startOfToday), eq(errorLogsTable.errorType, "proxy_error"))),

    db.select({ count: sql<number>`COUNT(*)::int` }).from(errorLogsTable)
      .where(and(gte(errorLogsTable.createdAt, startOfToday), eq(errorLogsTable.statusCode, 401))),

    db.select({ count: sql<number>`COUNT(*)::int` }).from(sessionsTable)
      .where(gte(sessionsTable.startedAt, startOfToday)),

    db.select({ count: sql<number>`COUNT(*)::int` }).from(sessionsTable)
      .where(and(gte(sessionsTable.endedAt!, startOfToday), sql`ended_at IS NOT NULL`)),
  ]);

  res.json({
    activeUsers:            activeUsersRow[0]?.count           ?? 0,
    /** Open sessions, including admins (matches admin Live Sessions list). */
    activeSessions:         activeSessionsRow[0]?.count ?? 0,
    failedLoginsToday:      failedLoginsRow[0]?.count          ?? 0,
    successfulLoginsToday:  successLoginsRow[0]?.count         ?? 0,
    apiErrorsToday:         apiErrorsRow[0]?.count             ?? 0,
    proxyFailuresToday:     proxyFailuresRow[0]?.count         ?? 0,
    sessionExpirationsToday: sessionExpirationsRow[0]?.count   ?? 0,
    sessionsStartedToday:   sessionsStartedRow[0]?.count       ?? 0,
    sessionsEndedToday:     sessionsEndedRow[0]?.count         ?? 0,
  });
});

// ── System Monitor — unified event feed ──────────────────────────────────────
router.get("/system-events", requireAdmin, async (req, res) => {
  const limit   = Math.min(Number(req.query["limit"]) || 60, 200);
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const [loginRows, sessionRows, errorRows, activityRows] = await Promise.all([
    db.select({
      id:            loginEventsTable.id,
      email:         loginEventsTable.email,
      success:       loginEventsTable.success,
      failureReason: loginEventsTable.failureReason,
      is2fa:         loginEventsTable.is2fa,
      ipAddress:     loginEventsTable.ipAddress,
      createdAt:     loginEventsTable.createdAt,
      username:      usersTable.username,
    })
      .from(loginEventsTable)
      .leftJoin(usersTable, eq(loginEventsTable.userId, usersTable.id))
      .where(gte(loginEventsTable.createdAt, since24h))
      .orderBy(desc(loginEventsTable.createdAt))
      .limit(limit),

    db.select({
      id:              sessionsTable.id,
      startedAt:       sessionsTable.startedAt,
      endedAt:         sessionsTable.endedAt,
      durationSeconds: sessionsTable.durationSeconds,
      langPair:        sessionsTable.langPair,
      username:        usersTable.username,
    })
      .from(sessionsTable)
      .innerJoin(usersTable, eq(sessionsTable.userId, usersTable.id))
      .where(gte(sessionsTable.startedAt, since24h))
      .orderBy(desc(sessionsTable.startedAt))
      .limit(limit),

    db.select({
      id:           errorLogsTable.id,
      endpoint:     errorLogsTable.endpoint,
      method:       errorLogsTable.method,
      statusCode:   errorLogsTable.statusCode,
      errorType:    errorLogsTable.errorType,
      errorMessage: errorLogsTable.errorMessage,
      ipAddress:    errorLogsTable.ipAddress,
      createdAt:    errorLogsTable.createdAt,
      username:     usersTable.username,
    })
      .from(errorLogsTable)
      .leftJoin(usersTable, eq(errorLogsTable.userId, usersTable.id))
      .where(gte(errorLogsTable.createdAt, since24h))
      .orderBy(desc(errorLogsTable.createdAt))
      .limit(limit),

    db
      .select({
        id: adminActivityEventsTable.id,
        eventType: adminActivityEventsTable.eventType,
        detail: adminActivityEventsTable.detail,
        createdAt: adminActivityEventsTable.createdAt,
        username: usersTable.username,
        email: usersTable.email,
      })
      .from(adminActivityEventsTable)
      .leftJoin(usersTable, eq(adminActivityEventsTable.userId, usersTable.id))
      .where(gte(adminActivityEventsTable.createdAt, since24h))
      .orderBy(desc(adminActivityEventsTable.createdAt))
      .limit(limit),
  ]);

  type SystemEvent = {
    id: string; type: string; title: string;
    description: string; timestamp: string;
    meta: Record<string, unknown>;
  };

  const events: SystemEvent[] = [];

  for (const a of activityRows) {
    const actor = a.username ?? a.email ?? "user";
    if (a.eventType === "email_reminder_unsubscribe") {
      events.push({
        id:          `activity-${a.id}`,
        type:        "email_reminder_unsubscribe",
        title:       "Trial reminders unsubscribed",
        description: `${actor}: ${a.detail ?? "disabled trial reminder emails"}`,
        timestamp:   a.createdAt.toISOString(),
        meta:        { username: a.username, email: a.email, detail: a.detail },
      });
    }
  }

  for (const e of loginRows) {
    const actor = e.username ?? e.email ?? "unknown";
    events.push({
      id:          `login-${e.id}`,
      type:        e.success ? "login_success" : "login_failure",
      title:       e.success ? "Login successful" : "Login failed",
      description: e.success
        ? `${actor} signed in${e.is2fa ? " with 2FA" : ""}${e.ipAddress ? ` from ${e.ipAddress}` : ""}`
        : `Failed login for ${actor}${e.failureReason ? ` (${e.failureReason.replace(/_/g, " ")})` : ""}${e.ipAddress ? ` from ${e.ipAddress}` : ""}`,
      timestamp: e.createdAt.toISOString(),
      meta: { username: e.username, email: e.email, ipAddress: e.ipAddress, is2fa: e.is2fa, failureReason: e.failureReason },
    });
  }

  for (const s of sessionRows) {
    events.push({
      id:          `session-start-${s.id}`,
      type:        "session_start",
      title:       "Session started",
      description: `${s.username} started a session${s.langPair ? ` (${s.langPair})` : ""}`,
      timestamp:   s.startedAt.toISOString(),
      meta: { username: s.username, langPair: s.langPair },
    });
    if (s.endedAt) {
      const mins = s.durationSeconds ? Math.round(s.durationSeconds / 60) : null;
      events.push({
        id:          `session-end-${s.id}`,
        type:        "session_end",
        title:       "Session ended",
        description: `${s.username} ended a session${mins != null ? ` after ${mins}m` : ""}`,
        timestamp:   s.endedAt.toISOString(),
        meta: { username: s.username, durationSeconds: s.durationSeconds },
      });
    }
  }

  for (const e of errorRows) {
    const isProxy = e.errorType === "proxy_error";
    events.push({
      id:          `error-${e.id}`,
      type:        isProxy ? "proxy_failure" : "api_error",
      title:       isProxy ? "Proxy failure" : `API error ${e.statusCode}`,
      description: `${e.method} ${e.endpoint} → ${e.statusCode}${e.errorMessage ? `: ${e.errorMessage.slice(0, 80)}` : ""}`,
      timestamp:   e.createdAt.toISOString(),
      meta: { endpoint: e.endpoint, method: e.method, statusCode: e.statusCode, errorType: e.errorType, username: e.username },
    });
  }

  events.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  res.json({ events: events.slice(0, limit) });
});

router.get("/invoices", requireAdmin, async (_req, res) => {
  try {
    const users = await db
      .select({
        id: usersTable.id,
        username: usersTable.username,
        email: usersTable.email,
        planType: usersTable.planType,
        paypalSubscriptionId: usersTable.paypalSubscriptionId,
      })
      .from(usersTable)
      .where(and(eq(usersTable.isAdmin, false), isNotNull(usersTable.paypalSubscriptionId)));

    const paidUsers = users.filter((u) => !isTrialLikePlanType((u.planType ?? "").toLowerCase()));
    const to = new Date();
    const from = new Date(to);
    from.setFullYear(from.getFullYear() - 1);

    type AdminInvoiceRow = {
      invoiceId: string;
      createdAt: string;
      currency: string;
      amount: string;
      status: string;
      subscriptionId: string;
      userId: number;
      username: string | null;
      email: string | null;
      planType: string | null;
    };

    const rows: AdminInvoiceRow[] = [];
    const failures: Array<{ userId: number; username: string | null; email: string | null; reason: string }> = [];

    await Promise.all(
      paidUsers.map(async (u) => {
        const subscriptionId = u.paypalSubscriptionId?.trim();
        if (!subscriptionId) return;
        try {
          const txJson = await fetchPayPalSubscriptionTransactions({
            subscriptionId,
            startTime: from,
            endTime: to,
          });
          const txs = Array.isArray((txJson as { transactions?: unknown[] }).transactions)
            ? ((txJson as { transactions?: unknown[] }).transactions as unknown[])
            : [];
          for (const raw of txs) {
            const t = (raw ?? {}) as Record<string, unknown>;
            const amountObj = (t.amount_with_breakdown ?? {}) as Record<string, unknown>;
            const gross = (amountObj.gross_amount ?? {}) as Record<string, unknown>;
            const amountValue = typeof gross.value === "string" ? gross.value : "";
            const currencyCode = typeof gross.currency_code === "string" ? gross.currency_code : "";
            const createdAt =
              typeof t.time === "string" && Number.isFinite(new Date(t.time).getTime())
                ? new Date(t.time).toISOString()
                : null;
            const invoiceId = typeof t.id === "string" ? t.id.trim() : "";
            const status = typeof t.status === "string" ? t.status : "UNKNOWN";
            if (!invoiceId || !createdAt) continue;
            rows.push({
              invoiceId,
              createdAt,
              currency: currencyCode || "USD",
              amount: amountValue || "0.00",
              status,
              subscriptionId,
              userId: u.id,
              username: u.username ?? null,
              email: u.email ?? null,
              planType: u.planType ?? null,
            });
          }
        } catch (err) {
          failures.push({
            userId: u.id,
            username: u.username ?? null,
            email: u.email ?? null,
            reason: err instanceof Error ? err.message : "unknown_error",
          });
        }
      }),
    );

    rows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({
      generatedAt: new Date().toISOString(),
      totals: {
        paidUsersScanned: paidUsers.length,
        invoiceCount: rows.length,
        subscriptionCount: new Set(rows.map((r) => r.subscriptionId)).size,
        failures: failures.length,
      },
      rows,
      failures,
    });
  } catch (err) {
    logger.error({ err }, "GET /api/admin/invoices failed");
    res.status(500).json({ error: "Failed to load invoices" });
  }
});

router.get("/login-events/summary", requireAdmin, async (req, res) => {
  const now  = new Date();
  const h24  = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const h1   = new Date(now.getTime() - 60 * 60 * 1000);

  const [total24h, failures24h, success24h, twoFa24h, lastHour] = await Promise.all([
    db.select({ c: sql<number>`count(*)::int` }).from(loginEventsTable).where(gte(loginEventsTable.createdAt, h24)),
    db.select({ c: sql<number>`count(*)::int` }).from(loginEventsTable).where(and(gte(loginEventsTable.createdAt, h24), eq(loginEventsTable.success, false))),
    db.select({ c: sql<number>`count(*)::int` }).from(loginEventsTable).where(and(gte(loginEventsTable.createdAt, h24), eq(loginEventsTable.success, true))),
    db.select({ c: sql<number>`count(*)::int` }).from(loginEventsTable).where(and(gte(loginEventsTable.createdAt, h24), eq(loginEventsTable.is2fa, true))),
    db.select({ c: sql<number>`count(*)::int` }).from(loginEventsTable).where(gte(loginEventsTable.createdAt, h1)),
  ]);

  const byReason = await db
    .select({ reason: loginEventsTable.failureReason, count: sql<number>`count(*)::int` })
    .from(loginEventsTable)
    .where(and(gte(loginEventsTable.createdAt, h24), eq(loginEventsTable.success, false)))
    .groupBy(loginEventsTable.failureReason)
    .orderBy(desc(sql`count(*)`));

  res.json({
    total24h:    total24h[0]?.c ?? 0,
    failures24h: failures24h[0]?.c ?? 0,
    success24h:  success24h[0]?.c ?? 0,
    twoFa24h:    twoFa24h[0]?.c ?? 0,
    lastHour:    lastHour[0]?.c ?? 0,
    byReason,
  });
});

/** Resend “subscription is active” email (e.g. after a missed webhook). Optional `force: true` sends even if already recorded. */
router.post("/resend-subscription-confirmation", requireAdmin, async (req, res) => {
  const { email, force } = req.body as { email?: string; force?: boolean };
  const em = email?.trim().toLowerCase();
  if (!em || !em.includes("@")) {
    res.status(400).json({ error: "email is required" });
    return;
  }

  const [u] = await db.select().from(usersTable).where(eq(usersTable.email, em)).limit(1);
  if (!u) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const key = billingProductKeyFromPlanType(u.planType ?? "");
  if (!key) {
    res.status(400).json({ error: "User plan does not map to a paid subscription tier" });
    return;
  }

  if (u.subscriptionConfirmationSentAt && !force) {
    res.status(409).json({ error: "Confirmation already recorded; pass force: true to resend" });
    return;
  }

  const ok = await sendSubscriptionConfirmationEmail(
    em,
    billingPlanTierDisplayName(key),
    "Your next billing date is available in your PayPal account",
    u.username,
    u.id,
  );
  if (!ok) {
    res.status(503).json({ error: "Email not sent (check RESEND_API_KEY and Resend logs)" });
    return;
  }

  await db
    .update(usersTable)
    .set({ subscriptionConfirmationSentAt: new Date() })
    .where(eq(usersTable.id, u.id));

  res.json({ ok: true });
});

/**
 * Admin emergency recovery for missed PayPal webhooks:
 * force-sync user subscription state by email (+ optional subscriptionId) and send proper email.
 */
router.post("/sync-paypal-subscription-by-email", requireAdmin, async (req, res) => {
  try {
    const { email, subscriptionId: rawSubscriptionId, forceWelcomeEmail } = req.body as {
      email?: string;
      subscriptionId?: string;
      forceWelcomeEmail?: boolean;
    };
    const em = email?.trim().toLowerCase();
    if (!em || !em.includes("@")) {
      res.status(400).json({ error: "email is required" });
      return;
    }

    const [u] = await db
      .select()
      .from(usersTable)
      .where(sql`lower(${usersTable.email}) = ${em}`)
      .limit(1);
    if (!u) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    const subscriptionId = rawSubscriptionId?.trim() || u.paypalSubscriptionId?.trim() || "";
    if (!subscriptionId) {
      res.status(400).json({
        error: "subscriptionId is required (user has no stored paypalSubscriptionId)",
      });
      return;
    }

    const subJson = await fetchPayPalSubscription(subscriptionId);
    const customId = extractPayPalCustomId(subJson);
    const customPlanSegment = customId.split(":")[1] ?? "";
    const planId = extractPayPalSubscriptionPlanId(subJson);
    const effectivePlan =
      billingPlanFromCustomIdSegment(customPlanSegment) ?? inferPlanTypeFromPayPalPlanId(planId);

    if (!effectivePlan) {
      res.status(422).json({
        error: "Could not determine plan from PayPal subscription (custom_id/plan_id unresolved)",
      });
      return;
    }

    const startAt = extractPayPalSubscriptionStartTime(subJson) ?? new Date();
    const periodEnd = extractPayPalSubscriptionNextBillingTime(subJson) ?? subscriptionPeriodEndFallback(startAt);
    const plan = paypalPlanConfig(effectivePlan);
    const resolvedPlanType = dbPlanTypeFromPayPalBilling(effectivePlan, u.planType);

    await db
      .update(usersTable)
      .set({
        paypalSubscriptionId: subscriptionId,
        subscriptionStatus: "active",
        subscriptionPlan: effectivePlan,
        planType: resolvedPlanType,
        dailyLimitMinutes: plan.dailyLimitMinutes,
        subscriptionStartedAt: startAt,
        subscriptionPeriodEndsAt: periodEnd,
        subscriptionCanceledEmailSentAt: null,
        // Reset if forced or never sent so the proper active email can be sent now.
        subscriptionConfirmationSentAt: forceWelcomeEmail || !u.subscriptionConfirmationSentAt ? null : u.subscriptionConfirmationSentAt,
      })
      .where(eq(usersTable.id, u.id));

    const [fresh] = await db.select().from(usersTable).where(eq(usersTable.id, u.id)).limit(1);
    const userEmail = fresh?.email?.trim().toLowerCase();
    if (!userEmail) {
      res.status(409).json({ error: "User has no email on file after sync" });
      return;
    }

    const nextBillingDate = formatEmailDate(periodEnd);
    const sendWelcome = Boolean(forceWelcomeEmail) || !fresh.subscriptionConfirmationSentAt;
    if (sendWelcome) {
      const planBenefitsLine = billingPlanBenefitsLine(effectivePlan);
      const ok = await sendSubscriptionConfirmationEmail(
        userEmail,
        billingPlanTierDisplayName(effectivePlan),
        nextBillingDate,
        fresh.username,
        fresh.id,
        { planBenefitsLine },
      );
      if (!ok) {
        res.status(503).json({ error: "Sync applied, but welcome email failed (check RESEND_API_KEY/logs)" });
        return;
      }
      await db
        .update(usersTable)
        .set({ subscriptionConfirmationSentAt: new Date() })
        .where(eq(usersTable.id, fresh.id));
      res.json({
        ok: true,
        mode: "welcome",
        userId: fresh.id,
        email: userEmail,
        planType: resolvedPlanType,
        subscriptionPlan: effectivePlan,
        subscriptionStartedAt: startAt.toISOString(),
        subscriptionPeriodEndsAt: periodEnd.toISOString(),
      });
      return;
    }

    await sendSubscriptionRenewalEmail(
      userEmail,
      billingPlanTierDisplayName(effectivePlan),
      nextBillingDate,
      fresh.username,
      fresh.id,
    );
    res.json({
      ok: true,
      mode: "renewal",
      userId: fresh.id,
      email: userEmail,
      planType: resolvedPlanType,
      subscriptionPlan: effectivePlan,
      subscriptionStartedAt: startAt.toISOString(),
      subscriptionPeriodEndsAt: periodEnd.toISOString(),
    });
  } catch (err) {
    logger.error({ err }, "POST /api/admin/sync-paypal-subscription-by-email failed");
    res.status(500).json({ error: "Failed to sync PayPal subscription by email" });
  }
});

export default router;

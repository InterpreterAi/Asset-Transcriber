import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { ApiError, getGetMeQueryKey, useGetMe } from "@workspace/api-client-react";
import { ArrowLeft, BarChart3, BookOpen, CalendarDays, CreditCard, Gift, LifeBuoy, Mic2, Zap } from "lucide-react";
import { cn, isTrialLikePlanType, workspacePlanDisplayName, workspaceUsageShowsSlashUnlimited } from "@/lib/utils";
import { goBackOr } from "@/lib/url-page-state";
import { loginUrlForReturnTo } from "@/lib/auth-redirect";
import { DeleteAccountSection } from "@/components/DeleteAccountSection";

type PortalTab = "usage" | "billing" | "account";
type Period = "day" | "yesterday" | "week" | "month" | "custom";
type PayUnit = "minute" | "hour";

type SessionRow = {
  id: number;
  startedAt: string;
  durationSeconds: number | null;
  billableSeconds?: number | null;
  langPair: string | null;
};

type UsageBucket = { seconds: number; sessions: number };

type PayRate = { currency: string; amount: number; unit: PayUnit };

type SessionsPayload = {
  sessions: SessionRow[];
  pay?: PayRate | null;
  buckets?: {
    day: UsageBucket;
    yesterday: UsageBucket;
    week: UsageBucket;
    month: UsageBucket;
    custom: UsageBucket | null;
  };
};

type BillingOverview = {
  user: {
    id: number;
    email: string | null;
    username: string;
    planType: string | null;
    subscriptionPlan: string | null;
    subscriptionStatus: string | null;
    subscriptionStartedAt: string | null;
    subscriptionPeriodEndsAt: string | null;
    paypalSubscriptionId: string | null;
    paddleCustomerId?: string | null;
    paddleSubscriptionId?: string | null;
    billingProvider?: "paddle" | "paypal" | "stripe" | null;
    paymentMethodLabel?: string;
    memberSince: string;
    trialStartedAt: string;
    trialEndsAt: string | null;
    trialDurationDays: number;
    trialLike: boolean;
    dailyLimitMinutes: number;
    minutesUsedToday: number;
  };
  capabilities?: {
    paddleCheckoutEnabled?: boolean;
    canOpenProviderPortal?: boolean;
    canUpdatePaymentMethod?: boolean;
    canViewInvoices?: boolean;
    canChangePlan?: boolean;
    canSwitchToCard?: boolean;
    manageHint?: string;
  };
  invoices: Array<{
    id: string;
    createdAt: string;
    currency: string;
    amount: string;
    status: string;
  }>;
};

function tabPath(tab: PortalTab): string {
  if (tab === "usage") return "/usage";
  if (tab === "billing") return "/billing";
  return "/account";
}

function formatDurationSeconds(seconds: number | null): string {
  if (seconds == null || seconds <= 0) return "0m";
  if (seconds < 60) return "<1m";
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function addIsoDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function mondayIso(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1)).getUTCDay();
  const delta = weekday === 0 ? -6 : 1 - weekday;
  return addIsoDays(iso, delta);
}

function prettyDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function prettyMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split("-").map(Number);
  return new Date(Date.UTC(y, (m ?? 1) - 1, 1)).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function weekRangeLabel(iso: string): string {
  const start = mondayIso(iso);
  return `${prettyDay(start)} – ${prettyDay(addIsoDays(start, 6))}`;
}

function formatInNewYork(iso: string, options: Intl.DateTimeFormatOptions): string {
  return new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", ...options });
}

function appTodayIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function sessionSeconds(row: SessionRow): number {
  const billable = Number(row.billableSeconds);
  if (Number.isFinite(billable) && billable >= 0) return billable;
  return Math.max(0, Number(row.durationSeconds) || 0);
}

function earningsForSeconds(seconds: number, rate: PayRate): number {
  const minutes = Math.max(0, seconds) / 60;
  return rate.unit === "minute" ? minutes * rate.amount : (minutes / 60) * rate.amount;
}

function formatUserMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export default function PortalDashboard({ initialTab }: { initialTab: PortalTab }) {
  const [, setLocation] = useLocation();
  const { data: me, isLoading: meLoading, isFetched: meFetched, error: meError } = useGetMe({
    query: { queryKey: getGetMeQueryKey(), retry: false, staleTime: 15_000 },
  });
  const [overview, setOverview] = useState<BillingOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [period, setPeriod] = useState<Period>("day");
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [usagePay, setUsagePay] = useState<PayRate | null>(null);
  const [usageBuckets, setUsageBuckets] = useState<SessionsPayload["buckets"] | null>(null);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [customFrom, setCustomFrom] = useState(appTodayIso);
  const [customTo, setCustomTo] = useState(appTodayIso);
  const [dayAnchor, setDayAnchor] = useState(appTodayIso);
  const [weekAnchor, setWeekAnchor] = useState(appTodayIso);
  const [monthAnchor, setMonthAnchor] = useState(() => appTodayIso().slice(0, 7));
  const [billingPortalLoading, setBillingPortalLoading] = useState(false);
  const [billingPortalError, setBillingPortalError] = useState<string | null>(null);

  useEffect(() => {
    if (!meFetched || meLoading) return;
    if (!me) {
      if (meError instanceof ApiError && meError.status === 401) {
        setLocation(loginUrlForReturnTo(), { replace: true });
        return;
      }
      if (!meError) setLocation(loginUrlForReturnTo(), { replace: true });
      return;
    }
    setOverviewLoading(true);
    void fetch("/api/payments/billing-overview", { credentials: "include" })
      .then(async (r) => {
        if (!r.ok) throw new Error("billing_overview_failed");
        return (await r.json()) as BillingOverview;
      })
      .then((d) => setOverview(d))
      .catch(() => setOverview(null))
      .finally(() => setOverviewLoading(false));
  }, [me, meLoading, meFetched, meError, setLocation]);

  useEffect(() => {
    if (!me) return;
    const mapPeriod =
      period === "day" ? "today" : period === "yesterday" ? "yesterday" : period === "week" ? "week" : period === "month" ? "month" : "custom";
    const params = new URLSearchParams();
    params.set("limit", "200");
    params.set("period", mapPeriod);
    if (period === "day") params.set("anchor", dayAnchor);
    if (period === "week") params.set("anchor", weekAnchor);
    if (period === "month") params.set("anchor", monthAnchor);
    if (customFrom) params.set("from", customFrom);
    if (customTo) params.set("to", customTo);
    setSessionsLoading(true);
    void fetch(`/api/transcription/sessions?${params.toString()}`, { credentials: "include" })
      .then(async (r) => {
        if (!r.ok) throw new Error("sessions_failed");
        return (await r.json()) as SessionsPayload;
      })
      .then((d) => {
        setSessions(d.sessions ?? []);
        setUsageBuckets(d.buckets ?? null);
        const pay = d.pay;
        setUsagePay(
          pay &&
            typeof pay.amount === "number" &&
            pay.amount > 0 &&
            /^[A-Z]{3}$/.test(pay.currency) &&
            (pay.unit === "minute" || pay.unit === "hour")
            ? pay
            : null,
        );
      })
      .catch(() => {
        setSessions([]);
        setUsageBuckets(null);
        setUsagePay(null);
      })
      .finally(() => setSessionsLoading(false));
  }, [period, customFrom, customTo, dayAnchor, weekAnchor, monthAnchor, me]);

  const openBillingPortal = async () => {
    setBillingPortalError(null);
    setBillingPortalLoading(true);
    try {
      const r = await fetch("/api/payments/manage-billing", { method: "POST", credentials: "include" });
      const d = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!r.ok || !d.url) throw new Error(d.error ?? "Billing portal unavailable");
      window.location.href = d.url;
    } catch (err) {
      setBillingPortalError(err instanceof Error ? err.message : "Billing portal unavailable");
    } finally {
      setBillingPortalLoading(false);
    }
  };

  if (meLoading || overviewLoading || !me) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-border border-t-primary animate-spin" />
      </div>
    );
  }

  const userPlanType = String(me.planType ?? "").toLowerCase();
  const trialLike = isTrialLikePlanType(userPlanType);
  const showUnlimitedCap =
    workspaceUsageShowsSlashUnlimited(userPlanType) || Number(me.dailyLimitMinutes ?? 0) >= 9000;
  const usedMinutes = Number(me.minutesUsedToday ?? 0);
  const limitMinutes = Number(me.dailyLimitMinutes ?? 0);
  const safePercent = limitMinutes > 0 ? Math.min(100, Math.max(0, (usedMinutes / limitMinutes) * 100)) : 0;
  const renewalRaw = overview?.user.subscriptionPeriodEndsAt ?? null;

  const historySessions = sessions ?? [];
  const selectedBucket = usageBuckets?.[period] ?? null;
  const selectedSeconds = selectedBucket?.seconds ?? historySessions.reduce((sum, row) => sum + sessionSeconds(row), 0);
  const selectedCount = selectedBucket?.sessions ?? historySessions.length;
  const selectedEarnings = usagePay ? earningsForSeconds(selectedSeconds, usagePay) : null;
  const todayIso = appTodayIso();
  const yesterdayIso = addIsoDays(todayIso, -1);

  function selectPeriod(next: Period) {
    if (next === "day") setDayAnchor(todayIso);
    if (next === "week") setWeekAnchor(todayIso);
    if (next === "month") setMonthAnchor(todayIso.slice(0, 7));
    setPeriod(next);
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="w-full border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/75">
        <div className="mx-auto max-w-6xl px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
          <button type="button" onClick={() => goBackOr("/workspace", setLocation)} className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground shrink-0">
            <ArrowLeft className="w-3.5 h-3.5" />
            Back
          </button>
          <button onClick={() => setLocation("/workspace")} className="flex items-center gap-2 text-foreground min-w-0">
            <span className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
              <Zap className="w-3.5 h-3.5" strokeWidth={2.2} />
            </span>
            <span className="font-semibold text-base">Interpreter<span className="text-primary">AI</span></span>
          </button>
          </div>
          <div className="text-xs text-muted-foreground">{me.email ?? me.username}</div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-7">
        <div className="flex flex-wrap items-center gap-2 mb-4">
          {([
            { key: "workspace", label: "Workspace", path: "/workspace", icon: <Zap className="w-3.5 h-3.5" /> },
            { key: "mic", label: "Mic", path: "/workspace?panel=mic", icon: <Mic2 className="w-3.5 h-3.5" /> },
            { key: "glossary", label: "Glossary", path: "/workspace?panel=glossary", icon: <BookOpen className="w-3.5 h-3.5" /> },
            { key: "usage", label: "Usage", path: "/usage", icon: <BarChart3 className="w-3.5 h-3.5" /> },
            { key: "billing", label: "Billing", path: "/billing", icon: <CreditCard className="w-3.5 h-3.5" /> },
            { key: "account", label: "Account", path: "/account", icon: <CalendarDays className="w-3.5 h-3.5" /> },
            { key: "referrals", label: "Referrals", path: "/referrals", icon: <Gift className="w-3.5 h-3.5" /> },
          ] as const).map((item) => {
            const active = item.path === tabPath(initialTab);
            return (
              <button
                key={item.key}
                onClick={() => setLocation(item.path)}
                className={cn(
                  "h-8 px-3 rounded-lg border text-xs flex items-center gap-1.5",
                  active ? "bg-primary text-primary-foreground border-primary" : "border-border text-muted-foreground hover:text-foreground hover:bg-muted/50",
                )}
              >
                {item.icon}
                {item.label}
              </button>
            );
          })}
        </div>
        <div className="flex items-center gap-2 border-b border-border mb-6">
          {([
            { key: "usage", label: "Usage" },
            { key: "billing", label: "Billing" },
            { key: "account", label: "Account" },
          ] as const).map((tab) => (
            <button
              key={tab.key}
              onClick={() => setLocation(tabPath(tab.key))}
              className={cn(
                "px-1.5 py-2 text-sm border-b-2 -mb-px",
                initialTab === tab.key
                  ? "text-foreground border-foreground font-medium"
                  : "text-muted-foreground border-transparent hover:text-foreground",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {initialTab === "usage" && (
          <section className="space-y-5">
            <h1 className="text-3xl font-semibold tracking-tight">Usage</h1>
            <div className="rounded-2xl border border-border p-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs uppercase tracking-wide text-muted-foreground">{workspacePlanDisplayName(userPlanType)}</p>
                  <p className="text-3xl font-semibold">
                    {formatDurationSeconds(usedMinutes * 60)}
                    {usagePay && (
                      <span className="text-blue-600 dark:text-blue-400">
                        {" "}· {formatUserMoney(earningsForSeconds(usedMinutes * 60, usagePay), usagePay.currency)}
                      </span>
                    )}
                    <span className="text-base text-muted-foreground font-normal ml-1">
                      {showUnlimitedCap ? "of unlimited used" : `of ${Math.max(1, Math.floor(limitMinutes / 60))}h used`}
                    </span>
                  </p>
                </div>
                {trialLike && (
                  <button onClick={() => setLocation("/pricing")} className="h-10 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-semibold">
                    Upgrade
                  </button>
                )}
              </div>
              {!showUnlimitedCap && (
                <div className="mt-4 h-2 rounded-full bg-muted overflow-hidden">
                  <div className="h-full bg-primary transition-all" style={{ width: `${safePercent}%` }} />
                </div>
              )}
              {!trialLike && overview?.user.subscriptionStartedAt && (
                <p className="mt-3 text-xs text-muted-foreground">
                  Trial duration before upgrade: {overview.user.trialDurationDays} day{overview.user.trialDurationDays === 1 ? "" : "s"}.
                </p>
              )}
            </div>

            <div className="rounded-2xl border border-border p-5">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="text-lg font-medium">History</h2>
                  <p className="text-xs text-muted-foreground mt-1">
                    Dates use New York time. Week starts Monday.
                    {usagePay
                      ? ` Your rate is ${formatUserMoney(usagePay.amount, usagePay.currency)}/${usagePay.unit === "hour" ? "hr" : "min"}.`
                      : " Set your rate with the $ in the workspace to see what that time is worth."}
                  </p>
                </div>
              </div>
              <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                {([
                  { k: "day", l: "Day", range: prettyDay(period === "day" ? dayAnchor : todayIso) },
                  { k: "yesterday", l: "Yesterday", range: prettyDay(yesterdayIso) },
                  { k: "week", l: "Week", range: weekRangeLabel(period === "week" ? weekAnchor : todayIso) },
                  { k: "month", l: "Month", range: prettyMonth(period === "month" ? monthAnchor : todayIso.slice(0, 7)) },
                  { k: "custom", l: "Custom", range: `${prettyDay(customFrom)} – ${prettyDay(customTo)}` },
                ] as const).map((p) => {
                  const bucket = usageBuckets?.[p.k] ?? null;
                  const earned = usagePay && bucket ? earningsForSeconds(bucket.seconds, usagePay) : null;
                  return (
                    <button
                      key={p.k}
                      type="button"
                      onClick={() => selectPeriod(p.k)}
                      className={cn(
                        "rounded-xl border p-3 text-left",
                        period === p.k ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40",
                      )}
                    >
                      <p className="text-xs text-muted-foreground">{p.l}</p>
                      <p className="text-[10px] text-muted-foreground/80 mt-0.5">{p.range}</p>
                      <p className="text-lg font-semibold tabular-nums mt-1">
                        {bucket ? formatDurationSeconds(bucket.seconds) : "—"}
                      </p>
                      {earned != null && (
                        <p className="text-sm font-semibold text-blue-600 dark:text-blue-400 tabular-nums">
                          {formatUserMoney(earned, usagePay!.currency)}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {period === "day" && (
                  <input type="date" value={dayAnchor} onChange={(e) => e.target.value && setDayAnchor(e.target.value)} className="h-9 px-3 rounded-lg border border-border text-sm bg-background" />
                )}
                {period === "week" && (
                  <>
                    <span className="text-xs text-muted-foreground">Week of</span>
                    <input type="date" value={weekAnchor} onChange={(e) => e.target.value && setWeekAnchor(e.target.value)} className="h-9 px-3 rounded-lg border border-border text-sm bg-background" />
                  </>
                )}
                {period === "month" && (
                  <input type="month" value={monthAnchor} onChange={(e) => e.target.value && setMonthAnchor(e.target.value)} className="h-9 px-3 rounded-lg border border-border text-sm bg-background" />
                )}
                {period === "custom" && (
                  <>
                    <input type="date" value={customFrom} onChange={(e) => e.target.value && setCustomFrom(e.target.value)} className="h-9 px-3 rounded-lg border border-border text-sm bg-background" />
                    <span className="text-muted-foreground text-sm">to</span>
                    <input type="date" value={customTo} onChange={(e) => e.target.value && setCustomTo(e.target.value)} className="h-9 px-3 rounded-lg border border-border text-sm bg-background" />
                  </>
                )}
              </div>
              {!sessionsLoading && selectedCount > 0 && (
                <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div className="rounded-xl border border-border p-3">
                    <p className="text-xs text-muted-foreground">Sessions</p>
                    <p className="text-lg font-semibold">{selectedCount}</p>
                  </div>
                  <div className="rounded-xl border border-border p-3">
                    <p className="text-xs text-muted-foreground">Total time</p>
                    <p className="text-lg font-semibold tabular-nums">
                      {formatDurationSeconds(selectedSeconds)}
                      {selectedEarnings != null && usagePay && (
                        <span className="text-blue-600 dark:text-blue-400">
                          {" "}· {formatUserMoney(selectedEarnings, usagePay.currency)}
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border p-3">
                    <p className="text-xs text-muted-foreground">Avg / session</p>
                    <p className="text-lg font-semibold">
                      {formatDurationSeconds(selectedCount > 0 ? Math.round(selectedSeconds / selectedCount) : 0)}
                    </p>
                  </div>
                </div>
              )}
              <div className="mt-4 border border-border rounded-xl overflow-x-auto">
                <div className={cn("grid text-xs font-medium bg-muted/40 px-4 py-2 min-w-[640px]", usagePay ? "grid-cols-5" : "grid-cols-4")}>
                  <span>Languages</span>
                  <span>Date</span>
                  <span>Time</span>
                  <span className="text-right">Duration</span>
                  {usagePay && <span className="text-right">Earned</span>}
                </div>
                {sessionsLoading ? (
                  <div className="px-4 py-6 text-sm text-muted-foreground">Loading history...</div>
                ) : historySessions.length === 0 ? (
                  <div className="px-4 py-6 text-sm text-muted-foreground">No session history for this range.</div>
                ) : (
                  historySessions.map((s) => {
                    const parts = s.langPair ? s.langPair.split("→") : [];
                    const langLabel =
                      parts.length === 2 ? `${parts[0]!.trim()} → ${parts[1]!.trim()}` : s.langPair ?? "—";
                    const seconds = sessionSeconds(s);
                    return (
                      <div key={s.id} className={cn("grid text-sm px-4 py-2.5 border-t border-border/60 min-w-[640px]", usagePay ? "grid-cols-5" : "grid-cols-4")}>
                        <span className="truncate pr-2 text-primary/90" title={langLabel}>{langLabel}</span>
                        <span>{formatInNewYork(s.startedAt, { month: "numeric", day: "numeric", year: "numeric" })}</span>
                        <span>{formatInNewYork(s.startedAt, { hour: "numeric", minute: "2-digit" })}</span>
                        <span className="text-right tabular-nums">{formatDurationSeconds(seconds)}</span>
                        {usagePay && (
                          <span className="text-right font-semibold text-blue-600 dark:text-blue-400 tabular-nums">
                            {formatUserMoney(earningsForSeconds(seconds, usagePay), usagePay.currency)}
                          </span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </section>
        )}

        {initialTab === "billing" && (
          <section className="space-y-5">
            <h1 className="text-3xl font-semibold tracking-tight">Billing</h1>
            <div className="rounded-2xl border border-border p-5">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                <div>
                  <p className="text-xl font-semibold">{trialLike ? "Free Trial" : workspacePlanDisplayName(userPlanType)}</p>
                  <p className="text-sm text-muted-foreground mt-1">
                    {overview?.capabilities?.manageHint ??
                      (trialLike
                        ? "Start a plan to unlock monthly billing controls."
                        : "Your current subscription billing status.")}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 shrink-0">
                  {trialLike ? (
                    <button
                      onClick={() => setLocation("/pricing")}
                      className="h-10 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-semibold"
                    >
                      Upgrade
                    </button>
                  ) : (
                    <>
                      {overview?.capabilities?.canOpenProviderPortal !== false && (
                        <button
                          onClick={() => void openBillingPortal()}
                          disabled={billingPortalLoading}
                          className="h-10 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-semibold disabled:opacity-60"
                        >
                          {billingPortalLoading
                            ? "Opening…"
                            : overview?.user.billingProvider === "paddle"
                              ? "Manage payment & plan"
                              : overview?.user.billingProvider === "paypal"
                                ? "Manage on PayPal"
                                : "Manage"}
                        </button>
                      )}
                      {overview?.capabilities?.canSwitchToCard && (
                        <button
                          type="button"
                          onClick={() => setLocation("/workspace?panel=profile")}
                          className="h-10 px-4 rounded-lg border border-border text-sm font-semibold hover:bg-muted"
                        >
                          Switch to card
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                <div>
                  <p className="text-muted-foreground text-xs">Hours used</p>
                  <p className="font-medium">
                    {Math.round(usedMinutes)}m / {showUnlimitedCap ? "Unlimited" : `${Math.max(1, Math.floor(limitMinutes / 60))}h`}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs">Payment method</p>
                  <p className="font-medium">
                    {overview?.user.paymentMethodLabel ??
                      (overview?.user.billingProvider === "paddle"
                        ? "Card (Paddle)"
                        : overview?.user.billingProvider === "paypal" || overview?.user.paypalSubscriptionId
                          ? "PayPal"
                          : overview?.user.billingProvider === "stripe"
                            ? "Card (Stripe)"
                            : "None")}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs">Renewal</p>
                  <p className="font-medium">{renewalRaw ? new Date(renewalRaw).toLocaleDateString() : "-"}</p>
                </div>
              </div>
              {!trialLike && (
                <ul className="mt-4 text-sm text-muted-foreground space-y-1.5 list-disc pl-5">
                  {overview?.user.billingProvider === "paddle" && (
                    <>
                      <li>Update card or payment method in the Paddle portal</li>
                      <li>Change plan or cancel anytime from the same portal</li>
                      <li>Invoices and receipts appear below and in Paddle</li>
                    </>
                  )}
                  {overview?.user.billingProvider === "paypal" && (
                    <>
                      <li>Manage or cancel PayPal Autopay from Manage on PayPal</li>
                      <li>Switch to card (Paddle) in your workspace profile for invoices and payment-method controls</li>
                    </>
                  )}
                </ul>
              )}
            </div>

            <div className="rounded-2xl border border-border p-5">
              <h2 className="text-lg font-medium">Invoices</h2>
              <p className="text-sm text-muted-foreground">
                {overview?.user.billingProvider === "paypal"
                  ? "Recent PayPal charges for this subscription. Switch to card for full Paddle invoice history."
                  : "View and download receipts. Click a row or open the billing portal."}
              </p>
              {billingPortalError && (
                <p className="mt-2 text-sm text-destructive">{billingPortalError}</p>
              )}
              <div className="mt-4 border border-border rounded-xl overflow-hidden">
                <div className="grid grid-cols-4 text-xs font-medium bg-muted/40 px-4 py-2">
                  <span>Invoice</span>
                  <span>Date</span>
                  <span>Status</span>
                  <span className="text-right">Amount</span>
                </div>
                {(overview?.invoices ?? []).length === 0 ? (
                  <div className="px-4 py-6 text-sm text-muted-foreground space-y-3">
                    <p>
                      No invoices yet
                      {trialLike
                        ? "."
                        : overview?.user.billingProvider === "paypal"
                          ? ". Open PayPal Autopay for payment history, or switch to card."
                          : ". Open the billing portal to view receipts."}
                    </p>
                    {!trialLike && overview?.capabilities?.canOpenProviderPortal !== false && (
                      <button
                        type="button"
                        onClick={() => void openBillingPortal()}
                        disabled={billingPortalLoading}
                        className="h-9 px-3 rounded-lg border border-border text-sm font-medium hover:bg-muted disabled:opacity-60"
                      >
                        {billingPortalLoading
                          ? "Opening…"
                          : overview?.user.billingProvider === "paypal"
                            ? "Open PayPal billing"
                            : "Open invoices portal"}
                      </button>
                    )}
                  </div>
                ) : (
                  (overview?.invoices ?? []).map((inv) => (
                    <button
                      key={inv.id}
                      type="button"
                      onClick={() => void openBillingPortal()}
                      disabled={billingPortalLoading}
                      className="grid grid-cols-4 text-sm px-4 py-2.5 border-t border-border/60 w-full text-left hover:bg-muted/40 disabled:opacity-60"
                    >
                      <span className="font-mono text-xs truncate pr-2">{inv.id}</span>
                      <span>{new Date(inv.createdAt).toLocaleDateString()}</span>
                      <span>{inv.status}</span>
                      <span className="text-right">{inv.amount} {inv.currency}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </section>
        )}

        {initialTab === "account" && (
          <section className="space-y-5">
            <h1 className="text-3xl font-semibold tracking-tight">Account</h1>
            <div className="rounded-2xl border border-border p-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-muted-foreground">Email</p>
                  <p className="font-medium">{me.email ?? "-"}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Member since</p>
                  <p className="font-medium">{new Date(overview?.user.memberSince ?? Date.now()).toLocaleDateString()}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">User ID</p>
                  <p className="font-mono text-xs">{me.id}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Plan</p>
                  <p className="font-medium">{workspacePlanDisplayName(userPlanType)}</p>
                </div>
              </div>
            </div>

            {!me.isAdmin && (
              <DeleteAccountSection
                email={me.email ?? me.username}
                hasPayPalSubscription={Boolean(
                  overview?.user.paypalSubscriptionId &&
                    (overview?.user.subscriptionStatus ?? "").toLowerCase() === "active",
                )}
                isGoogleAccount={Boolean(me.isGoogleAccount)}
                twoFactorEnabled={Boolean(me.twoFactorEnabled)}
              />
            )}

            <div>
              <h2 className="text-lg font-medium">Manage</h2>
              <p className="text-sm text-muted-foreground mb-3">Plans, payment methods, and account tools.</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button onClick={() => setLocation("/billing")} className="text-left rounded-xl border border-border p-4 hover:bg-muted/30 transition-colors">
                  <div className="flex items-center gap-2"><CreditCard className="w-4 h-4" /><span className="font-medium">Billing</span></div>
                  <p className="text-xs text-muted-foreground mt-1">Plan and invoices.</p>
                </button>
                <button onClick={() => setLocation("/usage")} className="text-left rounded-xl border border-border p-4 hover:bg-muted/30 transition-colors">
                  <div className="flex items-center gap-2"><BarChart3 className="w-4 h-4" /><span className="font-medium">Usage</span></div>
                  <p className="text-xs text-muted-foreground mt-1">Cycle usage and session history.</p>
                </button>
                <button onClick={() => setLocation("/referrals")} className="text-left rounded-xl border border-border p-4 hover:bg-muted/30 transition-colors">
                  <div className="flex items-center gap-2"><CalendarDays className="w-4 h-4" /><span className="font-medium">Referrals</span></div>
                  <p className="text-xs text-muted-foreground mt-1">Earn account credit by inviting colleagues.</p>
                </button>
                <button onClick={() => setLocation("/workspace?panel=support")} className="text-left rounded-xl border border-border p-4 hover:bg-muted/30 transition-colors">
                  <div className="flex items-center gap-2"><LifeBuoy className="w-4 h-4" /><span className="font-medium">Support</span></div>
                  <p className="text-xs text-muted-foreground mt-1">Questions, data requests, and tickets.</p>
                </button>
              </div>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

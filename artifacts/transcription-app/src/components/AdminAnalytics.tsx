import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AreaChart, Area, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from "recharts";
import { format, parseISO } from "date-fns";
import {
  Activity, TrendingUp, Clock, DollarSign, Users, Zap, RefreshCw,
  Mic, Monitor, Calendar, CreditCard,
} from "lucide-react";
import { Card } from "@/components/ui-components";
import { adminTranslationStack, isTrialLikePlanType, workspacePlanTierKey } from "@/lib/utils";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

// ── Types ─────────────────────────────────────────────────────────────────────
interface AnalyticsData {
  userGrowth: { day: string; users: number }[];
  dau: { day: string; users: number }[];
  usageStats: {
    minutesToday: number;
    minutesMonth: number;
    costToday: number;
    costMonth: number;
    sessionsToday: number;
  };
  businessMetrics?: {
    sonioxNativeHoursMtd?: number;
    hetznerMtHoursMtd?: number;
    openAiMtHoursMtd?: number;
    sonioxSttCostMtd?: number;
    sonioxTranslationEstMtd?: number;
    openaiTranslationCostMtd?: number;
    cogsMtd?: number;
    estimatedGrossMarginPct?: number | null;
    ltvEstimate: number | null;
    churnPercentMonthly: number;
    activeMrr: number;
  };
  conversion: {
    totalUsers: number;
    trialUsers: number;
    paidUsers: number;
    conversionRate: number;
  };
  topUsers: {
    username: string;
    minutesToday: number;
    totalMinutes: number;
    planType: string;
  }[];
}

type PaidSubMode = "month" | "since_subscribe" | "custom";

interface PaidSubscriberMonthRow {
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
}

interface PaidSubscriberReport {
  mode: PaidSubMode;
  label: string;
  month: string | null;
  includesWeekends: boolean;
  billingDaysPerMonth: number;
  basicHoursPerMonth: number;
  professionalHoursPerMonth: number;
  calendarDays: number;
  calendarWeekdays: number;
  calendarWeekendDays: number;
  costPerMinCombined: number;
  costPerHourCombined: number;
  totals: {
    paidUsers: number;
    sessions?: number;
    monthsPaid: number;
    hoursEntitled: number;
    hoursUsed: number;
    hoursUnused: number;
    hoursOverage: number;
    usedCostUsd: number;
    unusedCostUsd: number;
    entitledCostUsd: number;
    estSonioxCostUsd?: number;
  };
  users: {
    username: string;
    email: string | null;
    planType: string;
    subscribedAt: string;
    paidStartEstimated?: boolean;
    monthsPaid: number;
    sessions?: number;
    dailyCapHours: number;
    hoursEntitled: number;
    hoursUsed: number;
    hoursUnused: number;
    hoursOverage: number;
    usedCostUsd: number;
    unusedCostUsd: number;
    entitledCostUsd: number;
    months: PaidSubscriberMonthRow[];
  }[];
}

interface UsageLedgerSlice {
  days: number;
  dailyHours: number;
  hoursEntitled: number;
  hoursUsed: number;
  hoursLeft: number;
  usedCostUsd: number;
  leftCostUsd: number;
}

interface UsageLedger {
  thisMonth: string;
  previousMonth: string;
  yesterday: string;
  costPerHourCombined: number;
  totals: {
    users: number;
    thisMonth: { hoursUsed: number; hoursLeft: number; usedCostUsd: number; leftCostUsd: number };
    previousMonth: { hoursUsed: number; hoursLeft: number; usedCostUsd: number; leftCostUsd: number };
    yesterday: { hoursUsed: number; usedCostUsd: number };
    allTime: { hoursUsed: number; usedCostUsd: number };
  };
  users: {
    username: string;
    email: string | null;
    planType: string;
    subscribedAt: string | null;
    paidStartEstimated: boolean;
    dailyCapHours: number;
    thisMonth: UsageLedgerSlice;
    previousMonth: UsageLedgerSlice;
    yesterday: { hoursUsed: number; usedCostUsd: number };
    allTime: { hoursUsed: number; usedCostUsd: number };
  }[];
}

interface ExtendedData {
  range: { label: string; start: string };
  costBreakdown: {
    sonioxCost: number;
    sonioxTranslationEst?: number;
    openaiTranslateCost?: number;
    translateCost: number;
    totalCost: number;
    sessions: number;
    uniqueUsers: number;
    hoursUsed?: number;
  };
  efficiency: {
    costPerSession: number;
    costPerUser: number;
  };
  activeSessions: {
    count: number;
    minutesLive: number;
  };
  topTrialUsers: {
    username: string;
    minutesToday: number;
    dailyLimit: number;
    pctUsed: number;
  }[];
}

type RangeKey = "24h" | "7d" | "30d" | "custom";

// ── Fetchers ──────────────────────────────────────────────────────────────────
async function fetchAnalytics(): Promise<AnalyticsData> {
  const res = await fetch(`${BASE}/api/admin/analytics`, { credentials: "include" });
  if (!res.ok) throw new Error("Failed to load analytics");
  return res.json();
}

async function fetchExtended(range: RangeKey, from: string, to: string): Promise<ExtendedData> {
  const params = new URLSearchParams({ range });
  if (range === "custom") { params.set("from", from); params.set("to", to); }
  const res = await fetch(`${BASE}/api/admin/analytics/extended?${params}`, { credentials: "include" });
  if (!res.ok) throw new Error("Failed to load extended analytics");
  return res.json();
}

async function fetchUsageLedger(): Promise<UsageLedger> {
  const res = await fetch(`${BASE}/api/admin/analytics/usage-ledger`, { credentials: "include" });
  if (!res.ok) throw new Error("Failed to load usage ledger");
  return res.json();
}

async function fetchPaidSubscribers(
  mode: PaidSubMode,
  month: string,
  from: string,
  to: string,
): Promise<PaidSubscriberReport> {
  const params = new URLSearchParams({ mode });
  if (mode === "month") params.set("month", month);
  if (mode === "custom") {
    params.set("from", from);
    params.set("to", to);
  }
  const res = await fetch(`${BASE}/api/admin/analytics/paid-subscribers?${params}`, { credentials: "include" });
  if (!res.ok) throw new Error("Failed to load paid subscribers");
  return res.json();
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function fmtMin(m: number) {
  if (m < 1) return `${Math.round(m * 60)}s`;
  if (m < 60) return `${m.toFixed(1)}m`;
  const h   = Math.floor(m / 60);
  const min = Math.round(m % 60);
  return min > 0 ? `${h}h ${min}m` : `${h}h`;
}

function fmtDay(iso: string) {
  try { return format(parseISO(iso), "MMM d"); } catch { return iso; }
}

function fmtUsd(n: number) {
  if (n === 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function paidPlanLabel(planType: string): string {
  const t = workspacePlanTierKey(planType);
  if (t === "trial") return "Trial";
  if (t === "starter") return "Starter";
  if (t === "basic") return "Basic";
  if (t === "professional") return "Professional";
  if (t === "platinum") return "Platinum";
  return planType || "—";
}

// ── Design tokens ─────────────────────────────────────────────────────────────
const CHART_COLORS = {
  primary: "#6366f1",
  green:   "#22c55e",
  amber:   "#f59e0b",
  blue:    "#3b82f6",
  red:     "#ef4444",
  violet:  "#8b5cf6",
};
const PIE_COLORS = [CHART_COLORS.primary, CHART_COLORS.green];

const tooltipStyle = {
  contentStyle: {
    border: "1px solid hsl(var(--border))",
    background: "hsl(var(--card))",
    color: "hsl(var(--foreground))",
    borderRadius: 10,
    fontSize: 12,
    boxShadow: "0 4px 12px hsl(var(--foreground) / 0.08)",
  },
  labelStyle:   { fontWeight: 600, marginBottom: 4, color: "hsl(var(--foreground))" },
  itemStyle:    { color: "hsl(var(--foreground))" },
};

// ── Shared sub-components ─────────────────────────────────────────────────────
function StatCard({ icon, label, value, sub, color }: {
  icon: React.ReactNode; label: string; value: string | number; sub?: string; color: string;
}) {
  return (
    <div className="flex items-start gap-3 p-4 rounded-xl border border-border bg-card dark:bg-muted/35 dark:border-white/[0.08] shadow-sm dark:shadow-none">
      <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${color}`}>
        {icon}
      </div>
      <div className="min-w-0">
        <p className="text-[11px] text-muted-foreground font-medium uppercase tracking-wide">{label}</p>
        <p className="text-xl font-bold text-foreground leading-tight mt-0.5">{value}</p>
        {sub && <p className="text-[11px] text-muted-foreground mt-0.5">{sub}</p>}
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
      {children}
    </h3>
  );
}

// ── Time-range filter UI ──────────────────────────────────────────────────────
const RANGE_OPTIONS: { key: RangeKey; label: string }[] = [
  { key: "24h",    label: "Last 24 hours" },
  { key: "7d",     label: "Last 7 days"   },
  { key: "30d",    label: "Last 30 days"  },
  { key: "custom", label: "Custom range"  },
];

interface RangeState { key: RangeKey; from: string; to: string }

function RangeFilter({ value, onChange }: { value: RangeState; onChange: (r: RangeState) => void }) {
  const today = format(new Date(), "yyyy-MM-dd");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Calendar className="w-4 h-4 text-muted-foreground" />
      <div className="flex rounded-lg border border-border overflow-hidden">
        {RANGE_OPTIONS.map(opt => (
          <button
            key={opt.key}
            onClick={() => onChange({ ...value, key: opt.key })}
            className={`px-3 py-1.5 text-xs font-medium transition-colors
              ${value.key === opt.key
                ? "bg-primary text-white"
                : "bg-muted/60 dark:bg-muted/30 text-muted-foreground hover:bg-muted dark:hover:bg-muted/50"}`}
          >
            {opt.label}
          </button>
        ))}
      </div>
      {value.key === "custom" && (
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <input
            type="date"
            max={today}
            value={value.from}
            onChange={e => onChange({ ...value, from: e.target.value })}
            className="border border-border rounded-md px-2 py-1 text-xs bg-background dark:bg-muted/40 focus:outline-none focus:ring-1 focus:ring-primary"
          />
          <span>→</span>
          <input
            type="date"
            max={today}
            value={value.to}
            onChange={e => onChange({ ...value, to: e.target.value })}
            className="border border-border rounded-md px-2 py-1 text-xs bg-background dark:bg-muted/40 focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </div>
      )}
    </div>
  );
}

// ── Skeleton loader ───────────────────────────────────────────────────────────
function PanelSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="animate-pulse space-y-2">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="h-10 bg-gray-100 dark:bg-white/10 rounded-xl" />
      ))}
    </div>
  );
}

// ── Usage-bar for trial panel ─────────────────────────────────────────────────
function UsageBar({ pct }: { pct: number }) {
  const clamped = Math.min(pct, 100);
  const color = clamped >= 90 ? "bg-red-500" : clamped >= 70 ? "bg-amber-400" : "bg-indigo-500";
  return (
    <div className="flex items-center gap-2">
      <div className="flex-1 h-1.5 bg-gray-100 dark:bg-white/10 rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${clamped}%` }} />
      </div>
      <span className={`text-[10px] font-semibold tabular-nums w-8 text-right
        ${clamped >= 90 ? "text-red-600 dark:text-red-300" : clamped >= 70 ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}`}>
        {pct}%
      </span>
    </div>
  );
}

const PAID_MODE_OPTIONS: { key: PaidSubMode; label: string }[] = [
  { key: "month", label: "Specific month" },
  { key: "since_subscribe", label: "All time" },
  { key: "custom", label: "Custom dates" },
];

function monthTitle(ym: string): string {
  const [year, month] = ym.split("-");
  const date = new Date(Number(year), Number(month) - 1, 1);
  if (Number.isNaN(date.getTime())) return ym;
  return format(date, "MMMM yyyy");
}

function AllowanceCell({ slice }: { slice: UsageLedgerSlice }) {
  if (slice.hoursEntitled <= 0) {
    return (
      <div className="text-right">
        <div className="font-semibold tabular-nums">{slice.hoursUsed} h</div>
        <div className="text-[11px] text-muted-foreground tabular-nums">{fmtUsd(slice.usedCostUsd)}</div>
      </div>
    );
  }
  return (
    <div
      className="text-right"
      title={`${slice.days} days from the subscribe day × ${slice.dailyHours} h/day = ${slice.hoursEntitled} h`}
    >
      <div className="font-semibold tabular-nums">{slice.hoursUsed} h used</div>
      <div className="text-[11px] font-medium tabular-nums text-emerald-700 dark:text-emerald-300">{slice.hoursLeft} h left</div>
      <div className="text-[11px] text-muted-foreground tabular-nums">
        {fmtUsd(slice.usedCostUsd)} used · {fmtUsd(slice.leftCostUsd)} left
      </div>
    </div>
  );
}

function UsageLedgerPanel() {
  const [query, setQuery] = useState("");
  const { data, isLoading, isFetching, refetch } = useQuery<UsageLedger>({
    queryKey: ["admin-usage-ledger"],
    queryFn: fetchUsageLedger,
    refetchInterval: 5 * 60 * 1000,
    staleTime: 60_000,
  });
  const needle = query.trim().toLowerCase();
  const rows = (data?.users ?? []).filter((user) => {
    if (!needle) return true;
    return user.username.toLowerCase().includes(needle) || (user.email ?? "").toLowerCase().includes(needle);
  });

  return (
    <section className="rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-4 dark:border-emerald-500/25 dark:bg-emerald-500/10">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <SectionTitle>
          <CreditCard className="w-4 h-4 text-emerald-600 dark:text-emerald-300" />
          Hours used, hours left, and Soniox
        </SectionTitle>
        <button
          type="button"
          onClick={() => refetch()}
          disabled={isFetching}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground hover:bg-muted transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${isFetching ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground mt-1 mb-3">
        Hours used count every session. Hours left start on the subscribe day and run through the end of that month.
        This month, last month, yesterday, and all-time are on each person. Dates use America/New_York.
      </p>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find a user"
        className="mb-3 w-full max-w-xs border border-border rounded-md px-2 py-1.5 text-xs bg-background dark:bg-muted/40 focus:outline-none focus:ring-1 focus:ring-primary"
      />
      {isLoading ? (
        <PanelSkeleton rows={4} />
      ) : !data ? (
        <p className="text-sm text-muted-foreground">Could not load hours.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
            <StatCard
              icon={<Clock className="w-4.5 h-4.5" />}
              label={`${monthTitle(data.thisMonth)} used`}
              value={`${data.totals.thisMonth.hoursUsed} h`}
              sub={`${data.totals.thisMonth.hoursLeft} h left · ${fmtUsd(data.totals.thisMonth.usedCostUsd)} used · ${fmtUsd(data.totals.thisMonth.leftCostUsd)} left`}
              color="bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-200"
            />
            <StatCard
              icon={<Clock className="w-4.5 h-4.5" />}
              label={`${monthTitle(data.previousMonth)} used`}
              value={`${data.totals.previousMonth.hoursUsed} h`}
              sub={`${data.totals.previousMonth.hoursLeft} h left · ${fmtUsd(data.totals.previousMonth.usedCostUsd)} used · ${fmtUsd(data.totals.previousMonth.leftCostUsd)} left`}
              color="bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-200"
            />
            <StatCard
              icon={<Activity className="w-4.5 h-4.5" />}
              label="Yesterday used"
              value={`${data.totals.yesterday.hoursUsed} h`}
              sub={`${fmtUsd(data.totals.yesterday.usedCostUsd)} · everyone`}
              color="bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-200"
            />
            <StatCard
              icon={<DollarSign className="w-4.5 h-4.5" />}
              label="All-time used"
              value={`${data.totals.allTime.hoursUsed} h`}
              sub={`${fmtUsd(data.totals.allTime.usedCostUsd)} · ${data.totals.users} people`}
              color="bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-200"
            />
          </div>
          <Card className="border-border overflow-hidden">
            {rows.length === 0 ? (
              <div className="flex items-center justify-center py-10 text-muted-foreground text-sm">
                No matching users
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm min-w-[1100px]">
                  <thead className="bg-gray-50 dark:bg-muted text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border">
                    <tr>
                      <th className="px-3 py-2 font-semibold text-left">User</th>
                      <th className="px-3 py-2 font-semibold text-left">Subscribed</th>
                      <th className="px-3 py-2 font-semibold text-right">{monthTitle(data.thisMonth)}</th>
                      <th className="px-3 py-2 font-semibold text-right">{monthTitle(data.previousMonth)}</th>
                      <th className="px-3 py-2 font-semibold text-right">Yesterday</th>
                      <th className="px-3 py-2 font-semibold text-right">All time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((user) => (
                      <tr key={`${user.username}-${user.email ?? ""}`} className="bg-card hover:bg-muted/30">
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-sm">{user.username}</div>
                          <div className="text-[11px] text-muted-foreground">
                            {paidPlanLabel(user.planType)}
                            {user.dailyCapHours > 0 ? ` · ${user.dailyCapHours} h/day` : ""}
                          </div>
                          {user.email && (
                            <div className="text-[11px] text-muted-foreground truncate max-w-[200px]">{user.email}</div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-xs tabular-nums">
                          {user.subscribedAt ? format(parseISO(user.subscribedAt), "MMM d, yyyy") : "—"}
                          {user.paidStartEstimated ? <div className="text-[10px] text-muted-foreground">estimated</div> : null}
                        </td>
                        <td className="px-3 py-2.5"><AllowanceCell slice={user.thisMonth} /></td>
                        <td className="px-3 py-2.5"><AllowanceCell slice={user.previousMonth} /></td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="font-semibold tabular-nums">{user.yesterday.hoursUsed} h</div>
                          <div className="text-[11px] text-muted-foreground tabular-nums">{fmtUsd(user.yesterday.usedCostUsd)}</div>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div className="font-semibold tabular-nums">{user.allTime.hoursUsed} h</div>
                          <div className="text-[11px] text-muted-foreground tabular-nums">{fmtUsd(user.allTime.usedCostUsd)}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-emerald-50/80 dark:bg-emerald-500/10 border-t border-emerald-200 dark:border-emerald-500/25">
                    <tr>
                      <td className="px-3 py-2.5 text-xs font-semibold" colSpan={2}>
                        All {data.totals.users} together
                      </td>
                      <td className="px-3 py-2.5 text-right text-xs font-semibold tabular-nums">
                        {data.totals.thisMonth.hoursUsed} h used
                        <div>{data.totals.thisMonth.hoursLeft} h left</div>
                        <div>{fmtUsd(data.totals.thisMonth.usedCostUsd)} · {fmtUsd(data.totals.thisMonth.leftCostUsd)} left</div>
                      </td>
                      <td className="px-3 py-2.5 text-right text-xs font-semibold tabular-nums">
                        {data.totals.previousMonth.hoursUsed} h used
                        <div>{data.totals.previousMonth.hoursLeft} h left</div>
                        <div>{fmtUsd(data.totals.previousMonth.usedCostUsd)} · {fmtUsd(data.totals.previousMonth.leftCostUsd)} left</div>
                      </td>
                      <td className="px-3 py-2.5 text-right text-xs font-semibold tabular-nums">
                        {data.totals.yesterday.hoursUsed} h
                        <div>{fmtUsd(data.totals.yesterday.usedCostUsd)}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right text-xs font-semibold tabular-nums">
                        {data.totals.allTime.hoursUsed} h
                        <div>{fmtUsd(data.totals.allTime.usedCostUsd)}</div>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </section>
  );
}

function PaidSubscribersPanel() {
  const today = format(new Date(), "yyyy-MM-dd");
  const thisMonth = format(new Date(), "yyyy-MM");
  const [mode, setMode] = useState<PaidSubMode>("since_subscribe");
  const [month, setMonth] = useState(thisMonth);
  const [from, setFrom] = useState(thisMonth + "-01");
  const [to, setTo] = useState(today);

  const enabled = mode !== "custom" || (!!from && !!to && from <= to);

  const { data, isLoading, isFetching, refetch } = useQuery<PaidSubscriberReport>({
    queryKey: ["admin-paid-subscribers", mode, month, from, to],
    queryFn: () => fetchPaidSubscribers(mode, month, from, to),
    refetchInterval: 5 * 60 * 1000,
    staleTime: 60_000,
    enabled,
  });

  const title = mode === "since_subscribe"
    ? "Session hours — all time"
    : mode === "custom"
      ? "Session hours — custom dates"
      : `Session hours — ${month}`;

  return (
    <section className="rounded-2xl border border-emerald-200/80 bg-emerald-50/40 p-4 dark:border-emerald-500/25 dark:bg-emerald-500/10">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <SectionTitle>
          <CreditCard className="w-4 h-4 text-emerald-600 dark:text-emerald-300" />
          {title}
        </SectionTitle>
        <button
          type="button"
          onClick={() => refetch()}
          disabled={isFetching}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground hover:bg-muted transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${isFetching ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground mt-1 mb-3">
        Hours are the real time of every session in these dates, on trial or any paid plan.
        Nothing is cut off at a subscribe date. Dates use America/New_York.
        The user count is everyone who actually consumed time in that window.
      </p>

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="flex rounded-lg border border-border overflow-hidden">
          {PAID_MODE_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setMode(opt.key)}
              className={`px-3 py-1.5 text-xs font-medium transition-colors ${
                mode === opt.key
                  ? "bg-emerald-600 text-white"
                  : "bg-muted/60 dark:bg-muted/30 text-muted-foreground hover:bg-muted dark:hover:bg-muted/50"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        {mode === "month" && (
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="border border-border rounded-md px-2 py-1 text-xs bg-background dark:bg-muted/40 focus:outline-none focus:ring-1 focus:ring-primary"
          />
        )}
        {mode === "custom" && (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="date"
              max={today}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="border border-border rounded-md px-2 py-1 text-xs bg-background dark:bg-muted/40 focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <span>→</span>
            <input
              type="date"
              max={today}
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="border border-border rounded-md px-2 py-1 text-xs bg-background dark:bg-muted/40 focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>
        )}
      </div>

      {isLoading ? (
        <PanelSkeleton rows={3} />
      ) : !data ? (
        <p className="text-sm text-muted-foreground">Could not load session hours.</p>
      ) : (
        <>
          <div className="rounded-xl border border-emerald-300/70 bg-card/80 px-4 py-3 mb-3 dark:border-emerald-500/30">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800 dark:text-emerald-200">
              Everyone who took a session
            </p>
            <p className="text-sm text-foreground mt-1 leading-snug">
              <span className="font-semibold tabular-nums">{data.totals.paidUsers}</span> users
              {" · "}
              <span className="font-semibold tabular-nums">{data.totals.sessions ?? 0}</span> sessions
              {" · "}
              {data.totals.hoursUsed} h used ({fmtUsd(data.totals.usedCostUsd)})
            </p>
            <p className="text-[11px] text-muted-foreground mt-1">
              {data.label}
              {data.mode !== "since_subscribe"
                ? ` · ${data.calendarDays} days`
                : " · every session on record"}
              {" · "}Soniox estimate ${(data.costPerHourCombined ?? 0.21).toFixed(2)}/h
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <StatCard
              icon={<Users className="w-4.5 h-4.5" />}
              label="Users with sessions"
              value={data.totals.paidUsers}
              sub={data.label}
              color="bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-200"
            />
            <StatCard
              icon={<Activity className="w-4.5 h-4.5" />}
              label="Sessions"
              value={data.totals.sessions ?? 0}
              sub="with real time"
              color="bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-200"
            />
            <StatCard
              icon={<Clock className="w-4.5 h-4.5" />}
              label="Hours used"
              value={`${data.totals.hoursUsed} h`}
              sub="every plan, including trial"
              color="bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-200"
            />
            <StatCard
              icon={<DollarSign className="w-4.5 h-4.5" />}
              label="Soniox estimate"
              value={fmtUsd(data.totals.usedCostUsd)}
              sub={`${data.totals.hoursUsed} h × $${(data.costPerHourCombined ?? 0.21).toFixed(2)}`}
              color="bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-200"
            />
          </div>

          <Card className="border-border mt-4 overflow-hidden">
            {data.users.length === 0 ? (
              <div className="flex items-center justify-center py-10 text-muted-foreground text-sm">
                No sessions in this range
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm min-w-[720px]">
                  <thead className="bg-gray-50 dark:bg-muted text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border">
                    <tr>
                      <th className="px-4 py-2 font-semibold text-left">#</th>
                      <th className="px-4 py-2 font-semibold text-left">User</th>
                      <th className="px-4 py-2 font-semibold text-left">Plan</th>
                      <th className="px-4 py-2 font-semibold text-right">Sessions</th>
                      <th className="px-4 py-2 font-semibold text-right">Hours</th>
                      <th className="px-4 py-2 font-semibold text-right">Soniox est.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {data.users.map((u, i) => (
                      <tr key={`${u.username}-${u.email ?? i}`} className="bg-card hover:bg-muted/30">
                        <td className="px-4 py-2.5 text-muted-foreground text-xs font-mono">{i + 1}</td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-sm">{u.username}</div>
                          {u.email && (
                            <div className="text-[11px] text-muted-foreground truncate max-w-[220px]">{u.email}</div>
                          )}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-200">
                            {paidPlanLabel(u.planType)}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right text-xs tabular-nums">{u.sessions ?? 0}</td>
                        <td className="px-4 py-2.5 text-right font-semibold text-sm text-primary tabular-nums">
                          {u.hoursUsed} h
                        </td>
                        <td className="px-4 py-2.5 text-right font-semibold text-sm tabular-nums">
                          {fmtUsd(u.usedCostUsd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-emerald-50/80 dark:bg-emerald-500/10 border-t border-emerald-200 dark:border-emerald-500/25">
                    <tr>
                      <td className="px-4 py-2.5 text-xs font-semibold" colSpan={3}>
                        All users together
                      </td>
                      <td className="px-4 py-2.5 text-right text-xs font-semibold tabular-nums">
                        {data.totals.sessions ?? 0}
                      </td>
                      <td className="px-4 py-2.5 text-right text-sm font-bold tabular-nums">
                        {data.totals.hoursUsed} h
                      </td>
                      <td className="px-4 py-2.5 text-right text-sm font-bold tabular-nums">
                        {fmtUsd(data.totals.usedCostUsd)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </section>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export default function AdminAnalytics() {
  const today = format(new Date(), "yyyy-MM-dd");
  const [range, setRange] = useState<RangeState>({ key: "30d", from: today, to: today });

  // Existing analytics data (unchanged)
  const { data, isLoading, dataUpdatedAt, refetch, isFetching } = useQuery<AnalyticsData>({
    queryKey:        ["admin-analytics"],
    queryFn:         fetchAnalytics,
    refetchInterval: 5 * 60 * 1000,
    staleTime:       60_000,
  });

  // New extended analytics (time-filtered)
  const { data: ext, isLoading: extLoading } = useQuery<ExtendedData>({
    queryKey:        ["admin-analytics-extended", range.key, range.from, range.to],
    queryFn:         () => fetchExtended(range.key, range.from, range.to),
    refetchInterval: 60_000,
    staleTime:       30_000,
    enabled:         range.key !== "custom" || (!!range.from && !!range.to && range.from <= range.to),
  });

  const lastUpdate = dataUpdatedAt ? format(new Date(dataUpdatedAt), "HH:mm:ss") : null;

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-3 text-muted-foreground">
        <RefreshCw className="w-6 h-6 animate-spin" />
        <p className="text-sm">Loading analytics…</p>
      </div>
    );
  }

  if (!data) return null;

  const { userGrowth, dau, usageStats, conversion, topUsers } = data;
  const business = data.businessMetrics;

  const conversionPie = [
    { name: "Paid",  value: conversion.paidUsers  },
    { name: "Trial", value: conversion.trialUsers },
  ];

  const growthWithLabel = userGrowth.map(d => ({ ...d, label: fmtDay(d.day) }));
  const dauWithLabel    = dau.map(d => ({ ...d, label: fmtDay(d.day) }));

  const rangeLabel = RANGE_OPTIONS.find(o => o.key === range.key)?.label ?? "Last 30 days";

  return (
    <div className="space-y-8">

      {/* Header + refresh */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <p className="text-xs text-muted-foreground">
            Auto-refreshes every 5 minutes{lastUpdate && ` · Last updated ${lastUpdate}`}
          </p>
        </div>
        <button
          onClick={() => refetch()}
          disabled={isFetching}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border text-xs text-muted-foreground hover:bg-muted transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-3 h-3 ${isFetching ? "animate-spin" : ""}`} />
          Refresh now
        </button>
      </div>

      <UsageLedgerPanel />
      <PaidSubscribersPanel />

      {/* ── Global time filter ───────────────────────────────────────────── */}
      <section>
        <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
          <SectionTitle><Calendar className="w-4 h-4 text-slate-400" />Time Range for Extended Metrics</SectionTitle>
        </div>
        <p className="text-[11px] text-muted-foreground mb-3">
          Applies to API COGS, cost efficiency, and top trial usage. Default product is Soniox STT + native translation.
        </p>
        <RangeFilter value={range} onChange={setRange} />
      </section>

      {/* ── AI Cost Breakdown ────────────────────────────────────────────── */}
      <section>
        <SectionTitle><DollarSign className="w-4 h-4 text-amber-500" />API Cost Breakdown — {rangeLabel}</SectionTitle>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mt-3">
          {extLoading ? <PanelSkeleton rows={1} /> : ext ? (
            <>
              <StatCard
                icon={<Mic className="w-4.5 h-4.5" />}
                label="Soniox STT"
                value={fmtUsd(ext.costBreakdown.sonioxCost)}
                sub="$0.0025/min · all sessions"
                color="bg-violet-50 text-violet-600 dark:bg-violet-500/15 dark:text-violet-200"
              />
              <StatCard
                icon={<Zap className="w-4.5 h-4.5" />}
                label="Soniox Translation"
                value={fmtUsd(ext.costBreakdown.sonioxTranslationEst ?? 0)}
                sub="Native Chunk v2 · ~$0.06/hr"
                color="bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-200"
              />
              {(ext.costBreakdown.openaiTranslateCost ?? 0) > 0 && (
                <StatCard
                  icon={<DollarSign className="w-4.5 h-4.5" />}
                  label="Leftover OpenAI MT"
                  value={fmtUsd(ext.costBreakdown.openaiTranslateCost ?? 0)}
                  sub="Stored /translate only"
                  color="bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-200"
                />
              )}
              <StatCard
                icon={<Clock className="w-4.5 h-4.5" />}
                label="Hours used"
                value={`${(ext.costBreakdown.hoursUsed ?? 0).toFixed(1)} h`}
                sub={`${ext.costBreakdown.uniqueUsers} users · every plan`}
                color="bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-200"
              />
              <StatCard
                icon={<DollarSign className="w-4.5 h-4.5" />}
                label="Total API COGS"
                value={fmtUsd(ext.costBreakdown.totalCost)}
                sub="Soniox STT + native translation"
                color="bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-200"
              />
              <StatCard
                icon={<Activity className="w-4.5 h-4.5" />}
                label="Sessions"
                value={ext.costBreakdown.sessions}
                sub="≥30s"
                color="bg-green-50 text-green-600 dark:bg-green-500/15 dark:text-green-300"
              />
              <StatCard
                icon={<Users className="w-4.5 h-4.5" />}
                label="Unique Users"
                value={ext.costBreakdown.uniqueUsers}
                sub="with sessions"
                color="bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-200"
              />
            </>
          ) : null}
        </div>
      </section>

      {/* ── Engine mix & margin (MTD) ───────────────────────────────────── */}
      <section>
        <SectionTitle><DollarSign className="w-4 h-4 text-emerald-500" />Engine mix & margin (MTD)</SectionTitle>
        <p className="text-[11px] text-muted-foreground mt-1 mb-3">
          Default traffic is Soniox STT + native translation. OpenAI and Hetzner hours are leftover SKUs only.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <StatCard
            icon={<Zap className="w-4.5 h-4.5" />}
            label="Soniox native hours"
            value={`${(business?.sonioxNativeHoursMtd ?? 0).toFixed(2)} h`}
            sub={`STT ${fmtUsd(business?.sonioxSttCostMtd ?? 0)} · MT ${fmtUsd(business?.sonioxTranslationEstMtd ?? 0)}`}
            color="bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-200"
          />
          <StatCard
            icon={<DollarSign className="w-4.5 h-4.5" />}
            label="COGS this month"
            value={fmtUsd(business?.cogsMtd ?? 0)}
            sub={
              (business?.openaiTranslationCostMtd ?? 0) > 0
                ? `incl. leftover OpenAI ${fmtUsd(business?.openaiTranslationCostMtd ?? 0)}`
                : "Soniox STT + native translation"
            }
            color="bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200"
          />
          <StatCard
            icon={<TrendingUp className="w-4.5 h-4.5" />}
            label="Est. gross margin"
            value={business?.estimatedGrossMarginPct != null ? `${business.estimatedGrossMarginPct}%` : "N/A"}
            sub={`MRR ${fmtUsd(business?.activeMrr ?? 0)} vs month COGS`}
            color="bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-200"
          />
          <StatCard
            icon={<Users className="w-4.5 h-4.5" />}
            label="User LTV"
            value={business?.ltvEstimate != null ? fmtUsd(business.ltvEstimate) : "N/A"}
            sub={`Churn ${(business?.churnPercentMonthly ?? 0).toFixed(2)}%`}
            color="bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-200"
          />
        </div>
        {((business?.openAiMtHoursMtd ?? 0) > 0 || (business?.hetznerMtHoursMtd ?? 0) > 0) && (
          <p className="text-[11px] text-muted-foreground mt-3">
            Leftover hours this month: OpenAI {(business?.openAiMtHoursMtd ?? 0).toFixed(2)}h
            {(business?.openaiTranslationCostMtd ?? 0) > 0 ? ` (${fmtUsd(business?.openaiTranslationCostMtd ?? 0)})` : ""}
            {" · "}
            Hetzner {(business?.hetznerMtHoursMtd ?? 0).toFixed(2)}h (~$0 /translate)
          </p>
        )}
      </section>

      {/* ── Cost Efficiency & Active Sessions (side-by-side) ─────────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

        {/* Cost Efficiency */}
        <section>
          <SectionTitle><TrendingUp className="w-4 h-4 text-blue-500" />Cost Efficiency — {rangeLabel}</SectionTitle>
          <div className="grid grid-cols-2 gap-3 mt-3">
            {extLoading ? <PanelSkeleton rows={1} /> : ext ? (
              <>
                <StatCard
                  icon={<DollarSign className="w-4.5 h-4.5" />}
                  label="Avg Cost / Session"
                  value={fmtUsd(ext.efficiency.costPerSession)}
                  sub="API COGS per session"
                  color="bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-200"
                />
                <StatCard
                  icon={<DollarSign className="w-4.5 h-4.5" />}
                  label="Avg Cost / User"
                  value={fmtUsd(ext.efficiency.costPerUser)}
                  sub="API COGS per active user"
                  color="bg-pink-50 text-pink-600 dark:bg-pink-500/15 dark:text-pink-200"
                />
              </>
            ) : null}
          </div>
        </section>

        {/* Active Sessions Monitor */}
        <section>
          <SectionTitle><Activity className="w-4 h-4 text-red-500" />Active Sessions — Live</SectionTitle>
          <div className="grid grid-cols-2 gap-3 mt-3">
            {extLoading ? <PanelSkeleton rows={1} /> : ext ? (
              <>
                <StatCard
                  icon={<Monitor className="w-4.5 h-4.5" />}
                  label="Sessions Now"
                  value={ext.activeSessions.count}
                  sub={ext.activeSessions.count === 1 ? "user recording" : "users recording"}
                  color={ext.activeSessions.count > 0 ? "bg-red-50 text-red-600 dark:bg-red-500/15 dark:text-red-300" : "bg-gray-100 text-gray-500 dark:bg-white/10 dark:text-slate-400"}
                />
                <StatCard
                  icon={<Clock className="w-4.5 h-4.5" />}
                  label="Audio Processing"
                  value={fmtMin(ext.activeSessions.minutesLive)}
                  sub="total minutes live"
                  color={ext.activeSessions.minutesLive > 0 ? "bg-orange-50 text-orange-600 dark:bg-orange-500/15 dark:text-orange-200" : "bg-gray-100 text-gray-500 dark:bg-white/10 dark:text-slate-400"}
                />
              </>
            ) : null}
          </div>
          {ext && ext.activeSessions.count === 0 && (
            <p className="text-[11px] text-muted-foreground mt-2">No sessions currently recording.</p>
          )}
        </section>
      </div>

      {/* ── Top Trial Usage Today ─────────────────────────────────────────── */}
      <section>
        <SectionTitle><Zap className="w-4 h-4 text-violet-500" />Top Trial Users by Usage Today</SectionTitle>
        <Card className="border-border mt-3 overflow-hidden">
          {extLoading ? (
            <div className="p-4"><PanelSkeleton rows={4} /></div>
          ) : !ext || ext.topTrialUsers.length === 0 ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground text-sm">
              No trial usage recorded today
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-muted text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border">
                <tr>
                  <th className="px-4 py-2 font-semibold text-left">#</th>
                  <th className="px-4 py-2 font-semibold text-left">User</th>
                  <th className="px-4 py-2 font-semibold text-right">Used Today</th>
                  <th className="px-4 py-2 font-semibold text-right">Limit</th>
                  <th className="px-4 py-2 font-semibold text-left w-40">Usage</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {ext.topTrialUsers.map((u, i) => (
                  <tr key={u.username} className="hover:bg-muted/30">
                    <td className="px-4 py-2.5 text-muted-foreground text-xs font-mono">{i + 1}</td>
                    <td className="px-4 py-2.5 font-medium text-sm">{u.username}</td>
                    <td className="px-4 py-2.5 text-right font-semibold text-sm text-primary">{fmtMin(u.minutesToday)}</td>
                    <td className="px-4 py-2.5 text-right text-xs text-muted-foreground">{fmtMin(u.dailyLimit)}</td>
                    <td className="px-4 py-2.5 w-40"><UsageBar pct={u.pctUsed} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════ */}
      {/* EXISTING PANELS — unmodified below this line                      */}
      {/* ═══════════════════════════════════════════════════════════════════ */}

      {/* ── AI Usage Stats ─────────────────────────────────────────────── */}
      <section>
        <SectionTitle><Zap className="w-4 h-4 text-amber-500" />Usage & API spend</SectionTitle>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 mt-3">
          <StatCard
            icon={<Clock className="w-4.5 h-4.5" />}
            label="Transcribed Today"
            value={fmtMin(usageStats.minutesToday)}
            sub={`${usageStats.sessionsToday} session${usageStats.sessionsToday !== 1 ? "s" : ""}`}
            color="bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-200"
          />
          <StatCard
            icon={<Clock className="w-4.5 h-4.5" />}
            label="Transcribed This Month"
            value={fmtMin(usageStats.minutesMonth)}
            color="bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-200"
          />
          <StatCard
            icon={<DollarSign className="w-4.5 h-4.5" />}
            label="API Cost Today"
            value={`$${usageStats.costToday.toFixed(2)}`}
            sub="STT + native translation"
            color="bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-200"
          />
          <StatCard
            icon={<DollarSign className="w-4.5 h-4.5" />}
            label="API Cost This Month"
            value={`$${usageStats.costMonth.toFixed(2)}`}
            sub="STT + native translation"
            color="bg-orange-50 text-orange-600 dark:bg-orange-500/15 dark:text-orange-200"
          />
          <StatCard
            icon={<Activity className="w-4.5 h-4.5" />}
            label="Sessions Today"
            value={usageStats.sessionsToday}
            sub="≥30s only"
            color="bg-green-50 text-green-600 dark:bg-green-500/15 dark:text-green-300"
          />
        </div>
      </section>

      {/* ── Conversion Metrics ─────────────────────────────────────────── */}
      <section>
        <SectionTitle><TrendingUp className="w-4 h-4 text-green-500" />Conversion Metrics</SectionTitle>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-3">
          <div className="grid grid-cols-2 gap-3 content-start">
            <StatCard
              icon={<Users className="w-4.5 h-4.5" />}
              label="Total Users"
              value={conversion.totalUsers}
              color="bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-200"
            />
            <StatCard
              icon={<Users className="w-4.5 h-4.5" />}
              label="Trial Users"
              value={conversion.trialUsers}
              color="bg-violet-50 text-violet-600 dark:bg-violet-500/15 dark:text-violet-200"
            />
            <StatCard
              icon={<Users className="w-4.5 h-4.5" />}
              label="Paid Users"
              value={conversion.paidUsers}
              color="bg-green-50 text-green-600 dark:bg-green-500/15 dark:text-green-300"
            />
            <StatCard
              icon={<TrendingUp className="w-4.5 h-4.5" />}
              label="Conversion Rate"
              value={`${conversion.conversionRate}%`}
              sub="trial → paid"
              color="bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-200"
            />
          </div>
          <Card className="p-4 border-border">
            <p className="text-xs font-semibold text-muted-foreground mb-3">Plan Distribution</p>
            {conversion.totalUsers === 0 ? (
              <div className="flex items-center justify-center h-[180px] text-muted-foreground text-sm">No users yet</div>
            ) : (
              <ResponsiveContainer width="100%" height={180}>
                <PieChart>
                  <Pie
                    data={conversionPie}
                    cx="50%"
                    cy="50%"
                    innerRadius={50}
                    outerRadius={80}
                    paddingAngle={3}
                    dataKey="value"
                    label={({ name, value }) => value > 0 ? `${name}: ${value}` : ""}
                    labelLine={false}
                  >
                    {conversionPie.map((_, i) => (
                      <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip {...tooltipStyle} />
                  <Legend iconType="circle" iconSize={10} wrapperStyle={{ fontSize: 12 }} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </Card>
        </div>
      </section>

      {/* ── User Growth ────────────────────────────────────────────────── */}
      <section>
        <SectionTitle><Users className="w-4 h-4 text-indigo-500" />User Growth — Last 30 Days</SectionTitle>
        <Card className="p-4 border-border mt-3">
          {userGrowth.every(d => d.users === 0) ? (
            <div className="flex items-center justify-center h-[200px] text-muted-foreground text-sm">No signups in the last 30 days</div>
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <AreaChart data={growthWithLabel} margin={{ top: 4, right: 8, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="gradGrowth" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%"  stopColor={CHART_COLORS.primary} stopOpacity={0.25} />
                    <stop offset="95%" stopColor={CHART_COLORS.primary} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} interval="preserveStartEnd" />
                <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                <Tooltip {...tooltipStyle} formatter={(v: number) => [v, "New Users"]} labelFormatter={l => `Date: ${l}`} />
                <Area type="monotone" dataKey="users" stroke={CHART_COLORS.primary} strokeWidth={2} fill="url(#gradGrowth)" dot={false} activeDot={{ r: 4 }} />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </Card>
      </section>

      {/* ── Daily Active Users ─────────────────────────────────────────── */}
      <section>
        <SectionTitle><Activity className="w-4 h-4 text-green-500" />Daily Active Users — Last 14 Days</SectionTitle>
        <Card className="p-4 border-border mt-3">
          {dau.every(d => d.users === 0) ? (
            <div className="flex items-center justify-center h-[200px] text-muted-foreground text-sm">No sessions in the last 14 days</div>
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <BarChart data={dauWithLabel} margin={{ top: 4, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                <Tooltip {...tooltipStyle} formatter={(v: number) => [v, "Active Users"]} labelFormatter={l => `Date: ${l}`} />
                <Bar dataKey="users" fill={CHART_COLORS.green} radius={[4, 4, 0, 0]} maxBarSize={36} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </Card>
      </section>

      {/* ── Top Active Users ───────────────────────────────────────────── */}
      <section>
        <SectionTitle><Zap className="w-4 h-4 text-amber-500" />Top 10 Users by Usage Today</SectionTitle>
        <Card className="border-border mt-3 overflow-hidden">
          {topUsers.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground text-sm">No usage recorded today</div>
          ) : (
            <>
              <div className="p-4 border-b border-border">
                <ResponsiveContainer width="100%" height={Math.max(160, topUsers.length * 36)}>
                  <BarChart
                    data={topUsers}
                    layout="vertical"
                    margin={{ top: 0, right: 60, left: 4, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                    <XAxis type="number" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickFormatter={v => `${v}m`} />
                    <YAxis type="category" dataKey="username" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} width={90} />
                    <Tooltip
                      {...tooltipStyle}
                      formatter={(v: number) => [fmtMin(v), "Today"]}
                    />
                    <Bar dataKey="minutesToday" fill={CHART_COLORS.primary} radius={[0, 4, 4, 0]} maxBarSize={22} label={{ position: "right", fontSize: 10, fill: "hsl(var(--foreground))", formatter: (v: number) => fmtMin(v) }} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <table className="w-full text-sm">
                <thead className="bg-gray-50 dark:bg-muted text-[10px] uppercase tracking-wider text-muted-foreground border-b border-border">
                  <tr>
                    <th className="px-4 py-2 font-semibold text-left">#</th>
                    <th className="px-4 py-2 font-semibold text-left">User</th>
                    <th className="px-4 py-2 font-semibold text-left">Plan</th>
                    <th className="px-4 py-2 font-semibold text-right">Today</th>
                    <th className="px-4 py-2 font-semibold text-right">All Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {topUsers.map((u, i) => (
                    <tr key={u.username} className="hover:bg-muted/30">
                      <td className="px-4 py-2.5 text-muted-foreground text-xs font-mono">{i + 1}</td>
                      <td className="px-4 py-2.5 font-medium text-sm">{u.username}</td>
                      <td className="px-4 py-2.5">
                        <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${isTrialLikePlanType(u.planType) ? "bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-200" : "bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-200"}`}>
                          {adminTranslationStack(u.planType) === "soniox"
                            ? "Soniox"
                            : adminTranslationStack(u.planType) === "hetzner"
                              ? "Hetzner leftover"
                              : "OpenAI leftover"}
                          <span className="font-mono font-normal opacity-70 ml-1">{u.planType}</span>
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold text-sm text-primary">{fmtMin(u.minutesToday)}</td>
                      <td className="px-4 py-2.5 text-right text-xs text-muted-foreground">{fmtMin(u.totalMinutes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </Card>
      </section>

    </div>
  );
}

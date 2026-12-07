import { useEffect, useMemo, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** Old shared browser copy. Removed so one account cannot paint its rate onto the next. */
const LEGACY_SHARED_RATE_KEY = "interpreterai-session-pay-rate";
const SEEN_KEY = "interpreterai-session-pay-seen";

type PayUnit = "hour" | "minute";

type PayRate = {
  currency: string;
  /** Empty until they choose what they are paid. */
  amount: number | null;
  unit: PayUnit;
};

const DEFAULT_RATE: PayRate = { currency: "USD", amount: null, unit: "minute" };

const PINNED_CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "NZD", "CHF", "JPY", "CNY", "INR", "AED", "SAR", "MXN", "BRL"];

function currencyCodes(): string[] {
  let all: string[] = PINNED_CURRENCIES;
  try {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    if (typeof intl.supportedValuesOf === "function") {
      all = intl.supportedValuesOf("currency");
    }
  } catch {
    all = PINNED_CURRENCIES;
  }
  const rest = all.filter((code) => !PINNED_CURRENCIES.includes(code)).sort();
  const pinned = PINNED_CURRENCIES.filter((code) => all.includes(code));
  return [...pinned, ...rest];
}

function rateFromServer(body: unknown): PayRate {
  const row = body && typeof body === "object" ? body as { currency?: unknown; amount?: unknown; unit?: unknown } : {};
  const currency = typeof row.currency === "string" && /^[A-Z]{3}$/.test(row.currency) ? row.currency : "USD";
  const amount = typeof row.amount === "number" && Number.isFinite(row.amount) && row.amount > 0 ? row.amount : null;
  const unit: PayUnit = row.unit === "hour" ? "hour" : "minute";
  return { currency, amount, unit };
}

function currencySymbol(code: string): string {
  try {
    const part = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
      currencyDisplay: "narrowSymbol",
    }).formatToParts(0).find((p) => p.type === "currency");
    return part?.value || code;
  } catch {
    return code;
  }
}

function formatMoney(amount: number, currency: string): string {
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

async function saveRate(next: PayRate): Promise<boolean> {
  try {
    const res = await fetch("/api/auth/session-pay", {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        currency: next.currency,
        amount: next.amount,
        unit: next.unit,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function earningsForMinutes(minutes: number, rate: number, unit: PayUnit): number {
  const used = Math.max(0, Number(minutes) || 0);
  if (unit === "minute") return used * rate;
  return (used / 60) * rate;
}

export function SessionPayBadge({
  userId,
  minutes,
  wsDark,
}: {
  userId: number;
  minutes: number;
  wsDark: boolean;
}) {
  const [rate, setRate] = useState<PayRate>(DEFAULT_RATE);
  const [open, setOpen] = useState(false);
  const [draftAmount, setDraftAmount] = useState("");
  const [draftCurrency, setDraftCurrency] = useState("USD");
  const [draftUnit, setDraftUnit] = useState<PayUnit>("minute");
  const [query, setQuery] = useState("");
  const [seen, setSeen] = useState(() => {
    try {
      return localStorage.getItem(SEEN_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.removeItem(LEGACY_SHARED_RATE_KEY);
    } catch {
      /* private mode */
    }
    let cancelled = false;
    setRate(DEFAULT_RATE);
    setDraftAmount("");
    setDraftCurrency("USD");
    setDraftUnit("minute");
    void fetch("/api/auth/session-pay", { credentials: "include" })
      .then(async (res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (cancelled || !body) return;
        const saved = rateFromServer(body);
        setRate(saved);
        setDraftCurrency(saved.currency);
        setDraftUnit(saved.amount == null ? "minute" : saved.unit);
        setDraftAmount(saved.amount == null ? "" : String(saved.amount));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const currencies = useMemo(() => currencyCodes(), []);
  const shownCurrencies = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return currencies;
    return currencies.filter((code) => code.toLowerCase().includes(q) || currencySymbol(code).toLowerCase().includes(q));
  }, [currencies, query]);

  const configured = rate.amount != null && rate.amount > 0;
  const label = configured
    ? formatMoney(earningsForMinutes(minutes, rate.amount!, rate.unit), rate.currency)
    : currencySymbol(rate.currency);

  const draftNumber = Number(draftAmount);
  const draftReady = Number.isFinite(draftNumber) && draftNumber > 0;
  const draftPreview = draftReady
    ? formatMoney(earningsForMinutes(minutes, draftNumber, draftUnit), draftCurrency)
    : null;

  function openEditor(next: boolean) {
    if (next) {
      setDraftCurrency(rate.currency);
      setDraftUnit(rate.unit);
      setDraftAmount(rate.amount == null ? "" : String(rate.amount));
      setQuery("");
      if (!seen) {
        localStorage.setItem(SEEN_KEY, "1");
        setSeen(true);
      }
    }
    setOpen(next);
  }

  function save() {
    const next: PayRate = {
      currency: draftCurrency,
      unit: draftUnit,
      amount: draftReady ? draftNumber : null,
    };
    void saveRate(next).then((ok) => {
      if (!ok) return;
      setRate(next);
      setOpen(false);
    });
  }

  return (
    <Popover open={open} onOpenChange={openEditor}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "shrink-0 inline-flex items-center gap-1 font-semibold tabular-nums border-l pl-1.5 ml-0.5",
            wsDark ? "border-white/15 text-blue-400 hover:text-blue-300" : "border-border text-blue-600 hover:text-blue-700",
          )}
          title={configured ? "Your pay for today's hours. Click to change the rate." : "Set what you get paid"}
          aria-label={configured ? `Pay so far ${label}` : "Set your pay rate"}
        >
          <span>{label}</span>
          {!seen && (
            <span className="rounded-full bg-blue-600 px-1 py-px text-[8px] font-bold uppercase leading-none tracking-wide text-white">
              New
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        sideOffset={8}
        collisionPadding={12}
        className={cn(
          "w-[280px] p-3",
          wsDark && "border-white/10 bg-zinc-900 text-zinc-100",
        )}
      >
        <p className="text-xs font-semibold">What you get paid</p>
        <p className="text-[11px] text-muted-foreground mt-0.5 mb-2">
          Dollars stay on until you pick another currency. This is your rate, not a charge.
        </p>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search currency"
          className={cn(
            "w-full mb-1.5 rounded-md border px-2 py-1 text-xs bg-transparent",
            wsDark ? "border-white/15" : "border-border",
          )}
        />
        <div className={cn(
          "max-h-28 overflow-y-auto rounded-md border mb-2",
          wsDark ? "border-white/15" : "border-border",
        )}>
          {shownCurrencies.map((code) => (
            <button
              key={code}
              type="button"
              onClick={() => setDraftCurrency(code)}
              className={cn(
                "w-full text-left px-2 py-1 text-xs flex items-center justify-between",
                code === draftCurrency
                  ? wsDark ? "bg-white/10" : "bg-muted"
                  : wsDark ? "hover:bg-white/5" : "hover:bg-muted/60",
              )}
            >
              <span>{code}</span>
              <span className="text-muted-foreground">{currencySymbol(code)}</span>
            </button>
          ))}
        </div>
        <label className="block text-[11px] font-medium text-muted-foreground mb-1">Amount</label>
        <div className="flex items-center gap-1.5">
          <span className="text-sm font-semibold w-6 shrink-0 text-center text-blue-500">{currencySymbol(draftCurrency)}</span>
          <input
            inputMode="decimal"
            value={draftAmount}
            onChange={(e) => setDraftAmount(e.target.value.replace(/[^0-9.]/g, ""))}
            placeholder="0"
            className={cn(
              "min-w-0 flex-1 rounded-md border px-2 py-1.5 text-sm tabular-nums bg-transparent",
              wsDark ? "border-white/15" : "border-border",
            )}
          />
        </div>
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          {(["minute", "hour"] as const).map((unit) => (
            <button
              key={unit}
              type="button"
              onClick={() => setDraftUnit(unit)}
              className={cn(
                "rounded-md border px-2 py-1.5 text-xs font-medium",
                draftUnit === unit
                  ? "border-blue-600 bg-blue-600 text-white"
                  : wsDark
                    ? "border-white/15 text-zinc-200"
                    : "border-border text-foreground",
              )}
            >
              {unit === "minute" ? "Per min" : "Per hour"}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground mt-2">
          {draftPreview
            ? `Today so far: ${draftPreview}`
            : "Enter a rate to turn today's hours into pay."}
        </p>
        <button
          type="button"
          onClick={save}
          className="mt-2 w-full rounded-md bg-emerald-600 text-white text-xs font-semibold py-1.5 hover:bg-emerald-700"
        >
          Save
        </button>
      </PopoverContent>
    </Popover>
  );
}

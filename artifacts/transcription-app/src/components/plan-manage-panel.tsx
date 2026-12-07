import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetMeQueryKey } from "@workspace/api-client-react";
import { CreditCard, ExternalLink } from "lucide-react";
import { UpgradePlanModal } from "@/components/UpgradePlanModal";
import { fetchPaddleConfig, openPaddleCheckout } from "@/lib/paddle-checkout";
import { PRICING_PLANS, type PricingPlanKey } from "@/lib/pricing-copy";
import { cn, workspacePlanDisplayName, workspacePlanTierKey } from "@/lib/utils";

type BillingProvider = "paddle" | "paypal" | "stripe" | null;

type OverviewSlice = {
  user: {
    billingProvider?: BillingProvider;
    paymentMethodLabel?: string;
    paypalSubscriptionId: string | null;
    paddleSubscriptionId?: string | null;
  };
  capabilities?: {
    paddleCheckoutEnabled?: boolean;
    canOpenProviderPortal?: boolean;
    canSwitchToCard?: boolean;
  };
};

type Move = { key: PricingPlanKey; kind: "upgrade" | "downgrade" | "choose" };

const PLAN_BY_KEY = Object.fromEntries(PRICING_PLANS.map((plan) => [plan.key, plan])) as Record<
  PricingPlanKey,
  (typeof PRICING_PLANS)[number]
>;

function movesForTier(tier: ReturnType<typeof workspacePlanTierKey>): Move[] {
  if (tier === "starter") {
    return [
      { key: "basic", kind: "upgrade" },
      { key: "professional", kind: "upgrade" },
    ];
  }
  if (tier === "basic") {
    return [
      { key: "professional", kind: "upgrade" },
      { key: "starter", kind: "downgrade" },
    ];
  }
  if (tier === "professional" || tier === "platinum") {
    return [
      { key: "basic", kind: "downgrade" },
      { key: "starter", kind: "downgrade" },
    ];
  }
  return [
    { key: "starter", kind: "choose" },
    { key: "basic", kind: "choose" },
    { key: "professional", kind: "choose" },
  ];
}

export function customerBillingPlanName(planType: string | null | undefined): string {
  const tier = workspacePlanTierKey(planType);
  if (tier === "starter") return "Starter";
  if (tier === "basic") return "Basic";
  if (tier === "professional") return "Professional";
  return workspacePlanDisplayName(planType);
}

function catalogKey(tier: ReturnType<typeof workspacePlanTierKey>): PricingPlanKey | null {
  if (tier === "starter" || tier === "basic" || tier === "professional") return tier;
  return null;
}

function providerLabel(provider: BillingProvider, fallback?: string): string {
  if (provider === "paddle") return "Card (Paddle)";
  if (provider === "paypal") return "PayPal";
  if (provider === "stripe") return "Card (Stripe)";
  return fallback && fallback !== "None" ? fallback : "No payment method";
}

export function PlanManagePanel(props: {
  userId: number;
  email: string | null;
  planType: string;
  isAdmin?: boolean;
  overview: OverviewSlice | null;
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  const tier = workspacePlanTierKey(props.planType);
  const currentKey = catalogKey(tier);
  const currentPlan = currentKey ? PLAN_BY_KEY[currentKey] : null;
  const moves = movesForTier(tier);
  const provider = props.overview?.user.billingProvider ?? null;
  const hasPortal = Boolean(props.overview?.capabilities?.canOpenProviderPortal);
  const canSwitchToCard = Boolean(props.overview?.capabilities?.canSwitchToCard);
  const paddleOn = Boolean(props.overview?.capabilities?.paddleCheckoutEnabled);

  const [showUpgrade, setShowUpgrade] = useState(false);
  const [selectedPlan, setSelectedPlan] = useState<PricingPlanKey | null>(null);
  const [upgradeLoading, setUpgradeLoading] = useState<string | null>(null);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const [portalLoading, setPortalLoading] = useState(false);
  const [cancelLoading, setCancelLoading] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);
  const [paypalSwitchNote, setPaypalSwitchNote] = useState(false);
  const [paddleProcessing, setPaddleProcessing] = useState(false);

  const paidChange = tier === "starter" || tier === "basic" || tier === "professional" || tier === "platinum";
  const downgradeOpen = Boolean(selectedPlan && moves.some((move) => move.key === selectedPlan && move.kind === "downgrade"));

  async function refreshAfterChange() {
    await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
    props.onChanged?.();
  }

  function openPlan(key: PricingPlanKey) {
    setSelectedPlan(key);
    setUpgradeError(null);
    setShowUpgrade(true);
  }

  async function openPortal() {
    setPortalError(null);
    setPortalLoading(true);
    try {
      const res = await fetch("/api/payments/manage-billing", { method: "POST", credentials: "include" });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? "Billing portal unavailable");
      window.location.href = data.url;
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : "Billing portal unavailable");
    } finally {
      setPortalLoading(false);
    }
  }

  async function openCancel() {
    setPortalError(null);
    setCancelLoading(true);
    try {
      const res = await fetch("/api/payments/manage-billing", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent: "cancel" }),
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? "Cancel page unavailable");
      window.location.href = data.url;
    } catch (err) {
      setPortalError(err instanceof Error ? err.message : "Cancel page unavailable");
    } finally {
      setCancelLoading(false);
    }
  }

  async function handlePaddleCheckout(planType: PricingPlanKey) {
    setUpgradeLoading(planType);
    setUpgradeError(null);
    try {
      const config = await fetchPaddleConfig();
      if (!config.enabled) throw new Error("Card checkout is not available right now.");
      await openPaddleCheckout({
        config,
        planType,
        userId: props.userId,
        email: props.email,
        onError: (message) => setUpgradeError(message),
        onCompleted: (transactionId) => {
          if (!transactionId) {
            void refreshAfterChange();
            setShowUpgrade(false);
            return;
          }
          setPaddleProcessing(true);
          void fetch("/api/payments/sync-paddle-checkout", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ transactionId }),
          }).then(async (r) => {
            const data = (await r.json().catch(() => ({}))) as { ok?: boolean };
            if (r.ok && data.ok) {
              await refreshAfterChange();
              setPaddleProcessing(false);
              setShowUpgrade(false);
            }
          });
        },
      });
    } catch (err) {
      setUpgradeError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setUpgradeLoading(null);
    }
  }

  async function handlePayPalCheckout(planType: PricingPlanKey) {
    setUpgradeLoading(`paypal-${planType}`);
    setUpgradeError(null);
    try {
      const res = await fetch("/api/payments/create-subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ userId: props.userId, planType }),
      });
      const data = (await res.json()) as { approvalUrl?: string; error?: string };
      if (!res.ok || !data.approvalUrl) {
        throw new Error(data.error ?? "PayPal checkout is not available right now.");
      }
      window.location.href = data.approvalUrl;
    } catch (err) {
      setUpgradeError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setUpgradeLoading(null);
    }
  }

  const portalName =
    provider === "paypal" ? "Manage on PayPal" : provider === "paddle" || provider === "stripe" ? "Update card" : "Manage billing";
  const canCancel = paidChange && (provider === "paddle" || provider === "paypal" || provider === "stripe");
  const cancelMethod =
    provider === "paypal" ? "PayPal" : provider === "paddle" ? "Card (Paddle)" : provider === "stripe" ? "Card (Stripe)" : "";
  const planColumns = moves.length + (canCancel ? 1 : 0);

  return (
    <div className="rounded-2xl border border-border p-5">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Your plan</p>
          <p className="text-xl font-semibold mt-1">{customerBillingPlanName(props.planType)}</p>
          <p className="text-sm text-muted-foreground mt-1">
            {currentPlan
              ? `${currentPlan.priceLabel}/month · ${currentPlan.dailyHoursLabel} · ${currentPlan.monthlyHoursLabel}`
              : tier === "trial"
                ? "Choose Starter, Basic, or Professional when you are ready."
                : "Unlimited interpreting hours."}
          </p>
        </div>
        <div className="text-sm sm:text-right">
          <p className="text-xs text-muted-foreground">Billed through</p>
          <p className="font-medium mt-1">{providerLabel(provider, props.overview?.user.paymentMethodLabel)}</p>
        </div>
      </div>

      {props.isAdmin && (
        <p className="mt-3 text-xs text-muted-foreground">
          Checkout stays off on the admin account. Customers on a paid plan use the choices below.
        </p>
      )}

      <div className={cn("mt-4 grid gap-3", planColumns >= 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
        {moves.map((move) => {
          const plan = PLAN_BY_KEY[move.key];
          const label = move.kind === "upgrade" ? "Upgrade" : move.kind === "downgrade" ? "Downgrade" : "Choose";
          return (
            <button
              key={move.key}
              type="button"
              onClick={() => openPlan(move.key)}
              className="rounded-xl border border-border p-4 text-left hover:bg-muted/40 transition-colors"
            >
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
              <p className="mt-1 font-semibold">{plan.name}</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {plan.priceLabel}/month · {plan.dailyHoursLabel}
              </p>
            </button>
          );
        })}
        {canCancel && (
          <button
            type="button"
            onClick={() => void openCancel()}
            disabled={cancelLoading}
            className="rounded-xl border border-destructive/40 p-4 text-left hover:bg-destructive/5 transition-colors disabled:opacity-60"
          >
            <p className="text-[10px] font-semibold uppercase tracking-wide text-destructive">Cancel</p>
            <p className="mt-1 font-semibold">Stop renewal</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {cancelLoading ? "Opening…" : cancelMethod}
            </p>
          </button>
        )}
      </div>

      <div className="mt-4 pt-4 border-t border-border space-y-3">
        <div className="flex flex-wrap gap-2">
          {hasPortal && (
            <button
              type="button"
              onClick={() => void openPortal()}
              disabled={portalLoading}
              className="h-10 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-60"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              {portalLoading ? "Opening…" : portalName}
            </button>
          )}
          {provider === "paypal" && canSwitchToCard && paddleOn && currentKey && (
            <button
              type="button"
              onClick={() => openPlan(currentKey)}
              className="h-10 px-4 rounded-lg border border-border text-sm font-semibold hover:bg-muted inline-flex items-center gap-2"
            >
              <CreditCard className="w-3.5 h-3.5" />
              Switch to card
            </button>
          )}
          {provider === "paddle" && (
            <button
              type="button"
              onClick={() => setPaypalSwitchNote(true)}
              className="h-10 px-4 rounded-lg border border-border text-sm font-semibold hover:bg-muted"
            >
              Switch to PayPal
            </button>
          )}
        </div>

        {!provider && (
          <p className="text-sm text-muted-foreground">
            No card or PayPal subscription is linked to this account. You can still change plans above. Card and PayPal are offered when you confirm, and only one subscription stays active.
          </p>
        )}
        {provider === "paypal" && (
          <p className="text-sm text-muted-foreground">
            Plan changes stay on this PayPal subscription. Cancel opens PayPal so you can stop that subscription. Switch to card moves billing to Paddle after the card payment confirms.
          </p>
        )}
        {provider === "paddle" && (
          <p className="text-sm text-muted-foreground">
            Update card and Cancel open Paddle. Sign in with the email on this account. Paddle emails a link, then you can change the card or stop renewal. Choosing another plan updates this subscription. It does not add a second one.
          </p>
        )}
        {provider === "stripe" && (
          <p className="text-sm text-muted-foreground">Manage opens the Stripe customer portal for this card.</p>
        )}

        {paypalSwitchNote && provider === "paddle" && (
          <div className="rounded-xl border border-border bg-muted/30 p-3 text-sm space-y-2">
            <p>
              Cancel the card subscription in Paddle first, then come back and choose PayPal. That order keeps a single subscription, so you are not charged twice.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void openPortal()}
                disabled={portalLoading}
                className="h-9 px-3 rounded-lg bg-primary text-primary-foreground text-sm font-semibold disabled:opacity-60"
              >
                {portalLoading ? "Opening…" : "Open Paddle"}
              </button>
              <button
                type="button"
                onClick={() => setPaypalSwitchNote(false)}
                className="h-9 px-3 rounded-lg border border-border text-sm font-medium hover:bg-muted"
              >
                Close
              </button>
            </div>
          </div>
        )}

        {(portalError || upgradeError) && !showUpgrade && (
          <p className="text-sm text-destructive">{portalError || upgradeError}</p>
        )}
        {paddleProcessing && (
          <p className="text-sm text-muted-foreground">Payment processing. The plan updates when the card payment is confirmed.</p>
        )}
      </div>

      {showUpgrade && (
        <UpgradePlanModal
          title={paidChange ? "Change your plan" : "Choose a plan"}
          subtitle={
            paidChange
              ? "The plan you pick replaces the one you have. Only one subscription stays active."
              : "Starter, Basic, or Professional. You can change it later."
          }
          error={upgradeError}
          planKeys={moves.map((move) => move.key)}
          selectedPlan={selectedPlan}
          paddleEnabled={paddleOn}
          upgradeLoading={upgradeLoading}
          isDowngradeFlow={downgradeOpen}
          billingProvider={provider}
          canSwitchToCard={canSwitchToCard}
          onClose={() => setShowUpgrade(false)}
          onSelectPlan={setSelectedPlan}
          onPaddleCheckout={(plan) => void handlePaddleCheckout(plan)}
          onPayPalCheckout={(plan) => void handlePayPalCheckout(plan)}
          onOpenManageBilling={() => void openPortal()}
          onViewBilling={() => setShowUpgrade(false)}
          onSwitchToCard={(plan) => void handlePaddleCheckout(plan)}
        />
      )}
    </div>
  );
}

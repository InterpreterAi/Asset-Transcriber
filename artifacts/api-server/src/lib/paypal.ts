import { logger } from "./logger.js";

export type BillingPlanType = "starter" | "basic" | "professional" | "platinum";

export class PayPalApiError extends Error {
  statusCode: number;
  details?: unknown;

  constructor(message: string, statusCode: number, details?: unknown) {
    super(message);
    this.name = "PayPalApiError";
    this.statusCode = statusCode;
    this.details = details;
  }
}

type PlanConfig = {
  paypalPlanId: string;
  dailyLimitMinutes: number;
};

function envTrim(key: string): string | undefined {
  const v = process.env[key]?.trim();
  return v ? v : undefined;
}

function paypalBaseUrl(): string {
  const mode = (envTrim("PAYPAL_ENV") ?? "sandbox").toLowerCase();
  return mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
}

export { paypalBaseUrl };

/**
 * Public Professional ($99 → `professional-libre`) daily cap.
 * Real enforcement is 12h/day (720). Customer UI still shows “Unlimited”
 * via `workspaceUsageShowsSlashUnlimited` — admin is the source of truth for the cap.
 * Do not use 0, null, Infinity, or values above the admin UI max (9999).
 */
export const PUBLIC_PROFESSIONAL_DAILY_LIMIT_MINUTES = 720;

export const PUBLIC_BASIC_DAILY_LIMIT_MINUTES = 300;

/** Public Starter ($35 → `starter-soniox-x`): 3 hours/day, 90 hours over 30 days. */
export const PUBLIC_STARTER_DAILY_LIMIT_MINUTES = 180;

export function paypalPlanConfig(planType: BillingPlanType): PlanConfig {
  const starterPlanId = envTrim("PAYPAL_PLAN_ID_STARTER");
  const basicPlanId = envTrim("PAYPAL_PLAN_ID_BASIC");
  const professionalPlanId = envTrim("PAYPAL_PLAN_ID_PROFESSIONAL");
  const platinumPlanId =
    envTrim("PAYPAL_PLAN_ID_PLATINUM") ?? envTrim("PAYPAL_PLAN_ID_UNLIMITED");
  const table: Record<BillingPlanType, PlanConfig> = {
    starter: {
      paypalPlanId: starterPlanId ?? "",
      dailyLimitMinutes: PUBLIC_STARTER_DAILY_LIMIT_MINUTES,
    },
    basic: {
      paypalPlanId: basicPlanId ?? "",
      dailyLimitMinutes: PUBLIC_BASIC_DAILY_LIMIT_MINUTES,
    },
    professional: {
      paypalPlanId: professionalPlanId ?? "",
      dailyLimitMinutes: PUBLIC_PROFESSIONAL_DAILY_LIMIT_MINUTES,
    },
    platinum: {
      paypalPlanId: platinumPlanId ?? "",
      dailyLimitMinutes: 720,
    },
  };
  return table[planType];
}

export function paypalPlanEnvDiagnostics(): {
  PAYPAL_PLAN_ID_BASIC: boolean;
  PAYPAL_PLAN_ID_PROFESSIONAL: boolean;
  PAYPAL_PLAN_ID_PLATINUM_OR_UNLIMITED: boolean;
} {
  const platinumOrLegacy =
    Boolean(envTrim("PAYPAL_PLAN_ID_PLATINUM")) || Boolean(envTrim("PAYPAL_PLAN_ID_UNLIMITED"));
  return {
    PAYPAL_PLAN_ID_BASIC: Boolean(envTrim("PAYPAL_PLAN_ID_BASIC")),
    PAYPAL_PLAN_ID_PROFESSIONAL: Boolean(envTrim("PAYPAL_PLAN_ID_PROFESSIONAL")),
    PAYPAL_PLAN_ID_PLATINUM_OR_UNLIMITED: platinumOrLegacy,
  };
}

function missingPayPalPlanEnvVars(): string[] {
  const diag = paypalPlanEnvDiagnostics();
  return Object.entries(diag)
    .filter(([, ok]) => !ok)
    .map(([k]) => k);
}

export function inferPlanTypeFromPayPalPlanId(planId: string): BillingPlanType | null {
  const normalized = planId.trim();
  if (!normalized) return null;
  const lower = normalized.toLowerCase();
  const rows: Array<[string | undefined, BillingPlanType]> = [
    [envTrim("PAYPAL_PLAN_ID_STARTER"), "starter"],
    [envTrim("PAYPAL_PLAN_ID_BASIC"), "basic"],
    [envTrim("PAYPAL_PLAN_ID_PROFESSIONAL"), "professional"],
    [envTrim("PAYPAL_PLAN_ID_PLATINUM"), "platinum"],
    [envTrim("PAYPAL_PLAN_ID_UNLIMITED"), "platinum"],
  ];
  for (const [envId, tier] of rows) {
    const e = envId?.trim();
    if (e && e.toLowerCase() === lower) return tier;
  }
  return null;
}

/** Display name for PayPal billing tier keys (Starter / Basic / Professional / Platinum). */
export function billingPlanTierDisplayName(plan: BillingPlanType): string {
  if (plan === "starter") return "Starter";
  if (plan === "basic") return "Basic";
  if (plan === "professional") return "Professional";
  return "Platinum";
}

/** Confirmation-email line for a paid public plan. Starter is the same Soniox X stack as Basic, at 3 hours/day. */
export function billingPlanBenefitsLine(plan: BillingPlanType): string | undefined {
  if (plan === "starter") {
    return "Your Starter plan includes 3 hours of interpretation per day, 90 hours per month.";
  }
  if (plan === "basic") {
    return "Your Basic plan includes 5 hours of interpretation per day, 150 hours per month.";
  }
  if (plan === "professional") {
    return "Your Professional plan includes unlimited interpretation.";
  }
  return undefined;
}

/** Subscription or webhook `resource` object — resolves `plan_id` including nested `plan.id`. */
export function extractPayPalSubscriptionPlanId(resource: unknown): string {
  if (!resource || typeof resource !== "object") return "";
  const o = resource as Record<string, unknown>;
  const top = o.plan_id ?? o.planId;
  if (typeof top === "string" && top.trim()) return top.trim();
  const plan = o.plan;
  if (plan && typeof plan === "object") {
    const id = (plan as Record<string, unknown>).id;
    if (typeof id === "string" && id.trim()) return id.trim();
  }
  return "";
}

/** Subscriptions API echoes the `custom_id` set at creation back as `custom` on PAYMENT.SALE.COMPLETED / PAYMENT.CAPTURE.COMPLETED resources. */
export function extractPayPalCustomId(resource: unknown): string {
  if (!resource || typeof resource !== "object") return "";
  const o = resource as Record<string, unknown>;
  const c = o.custom_id ?? o.customId ?? o.custom;
  return typeof c === "string" ? c.trim() : "";
}

/**
 * Resolves the *subscription* id (format `I-XXXXXXXXXXXX`) from any webhook resource shape.
 * For `BILLING.SUBSCRIPTION.*` events, `resource.id` IS the subscription id.
 * For `PAYMENT.SALE.COMPLETED` / `PAYMENT.CAPTURE.COMPLETED` (renewal payments), `resource.id` is the
 * *payment's own* id — the subscription id lives in `billing_agreement_id` or `supplementary_data.related_ids`.
 * Billing-agreement / supplementary data is checked first so a Sale/Capture payment id never gets
 * mistaken for the subscription id; the direct `id` fallback is restricted to the `I-` subscription format.
 */
export function extractPayPalSubscriptionId(resource: unknown): string {
  if (!resource || typeof resource !== "object") return "";
  const o = resource as Record<string, unknown>;
  const billingAgreementId = o.billing_agreement_id ?? o.billingAgreementId;
  if (typeof billingAgreementId === "string" && billingAgreementId.trim()) return billingAgreementId.trim();
  const supplementaryData = o.supplementary_data ?? o.supplementaryData;
  if (supplementaryData && typeof supplementaryData === "object") {
    const related = (supplementaryData as Record<string, unknown>).related_ids;
    if (related && typeof related === "object") {
      const subId =
        (related as Record<string, unknown>).subscription_id ??
        (related as Record<string, unknown>).subscriptionId;
      if (typeof subId === "string" && subId.trim()) return subId.trim();
      const billingId =
        (related as Record<string, unknown>).billing_agreement_id ??
        (related as Record<string, unknown>).billingAgreementId;
      if (typeof billingId === "string" && billingId.trim()) return billingId.trim();
    }
  }
  const directId = o.id;
  if (typeof directId === "string" && directId.trim().startsWith("I-")) return directId.trim();
  return "";
}

/** Raw `resource.id` — the payment/sale/capture's own id (unique per renewal charge, used for webhook idempotency). */
export function extractPayPalResourceId(resource: unknown): string {
  if (!resource || typeof resource !== "object") return "";
  const o = resource as Record<string, unknown>;
  const id = o.id;
  return typeof id === "string" ? id.trim() : "";
}

export function extractPayPalSubscriberEmail(resource: unknown): string | undefined {
  if (!resource || typeof resource !== "object") return undefined;
  const root = resource as Record<string, unknown>;
  const candidates = [root.subscriber, root.payer];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const email =
      (candidate as Record<string, unknown>).email_address ??
      (candidate as Record<string, unknown>).email;
    if (typeof email === "string" && email.includes("@")) {
      return email.trim().toLowerCase();
    }
  }
  return undefined;
}

export function extractPayPalSubscriptionStartTime(resource: unknown): Date | null {
  if (!resource || typeof resource !== "object") return null;
  const o = resource as Record<string, unknown>;
  const st = o.start_time ?? o.startTime;
  if (typeof st !== "string") return null;
  const d = new Date(st);
  return Number.isFinite(d.getTime()) ? d : null;
}

export function extractPayPalSubscriptionNextBillingTime(resource: unknown): Date | null {
  if (!resource || typeof resource !== "object") return null;
  const o = resource as Record<string, unknown>;
  const bi = o.billing_info ?? o.billingInfo;
  if (!bi || typeof bi !== "object") return null;
  const nbt =
    (bi as Record<string, unknown>).next_billing_time ??
    (bi as Record<string, unknown>).nextBillingTime;
  if (typeof nbt !== "string") return null;
  const d = new Date(nbt);
  return Number.isFinite(d.getTime()) ? d : null;
}

export async function fetchPayPalSubscription(subscriptionId: string): Promise<unknown> {
  const token = await getPayPalAccessToken();
  const id = subscriptionId.trim();
  if (!id) {
    throw new PayPalApiError("Missing PayPal subscription id", 400);
  }
  const res = await fetch(`${paypalBaseUrl()}/v1/billing/subscriptions/${encodeURIComponent(id)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
  });
  const json = (await res.json()) as { message?: string; name?: string };
  if (!res.ok) {
    throw new PayPalApiError(
      json.message ?? json.name ?? "Failed to fetch PayPal subscription",
      res.status || 500,
      json,
    );
  }
  return json;
}

export async function fetchPayPalSubscriptionTransactions(input: {
  subscriptionId: string;
  startTime: Date;
  endTime: Date;
}): Promise<unknown> {
  const token = await getPayPalAccessToken();
  const id = input.subscriptionId.trim();
  if (!id) {
    throw new PayPalApiError("Missing PayPal subscription id", 400);
  }
  const startIso = input.startTime.toISOString();
  const endIso = input.endTime.toISOString();
  const url =
    `${paypalBaseUrl()}/v1/billing/subscriptions/${encodeURIComponent(id)}/transactions` +
    `?start_time=${encodeURIComponent(startIso)}&end_time=${encodeURIComponent(endIso)}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  });
  const json = (await res.json()) as { message?: string; name?: string };
  if (!res.ok) {
    throw new PayPalApiError(
      json.message ?? json.name ?? "Failed to fetch PayPal subscription transactions",
      res.status || 500,
      json,
    );
  }
  return json;
}

/**
 * PayPal (and Paddle) billing tier → DB `plan_type` for a normal public subscriber.
 * Public default stack is Soniox X (`trial-soniox-x` / `basic-soniox-x` / `professional-soniox-x`).
 * Legacy Chuck / Chunk v2 (`trial-openai` / `basic-hetzner` / `professional-libre`) is preserved
 * on renewal so active Chuck subscribers are not migrated mid-cycle.
 * `basic-libre` is leftover Hetzner `/translate`, not the $59 public Basic.
 */
/** Map billing SKU → DB plan_type. Default = Soniox X; Chuck v2 users stay on Chuck after upgrade/renewal. */
export function dbPlanTypeFromPayPalBilling(
  plan: BillingPlanType,
  currentPlanType?: string | null,
): string {
  const cur = (currentPlanType ?? "").trim().toLowerCase();
  const onChuckV2 =
    cur === "trial-openai" ||
    cur === "basic-hetzner" ||
    cur === "professional-libre";
  if (plan === "starter") return "starter-soniox-x";
  if (plan === "basic") return onChuckV2 ? "basic-hetzner" : "basic-soniox-x";
  if (plan === "professional") return onChuckV2 ? "professional-libre" : "professional-soniox-x";
  return "platinum-openai";
}

/** Maps app `plan_type` (incl. basic-openai) to PayPal billing product key. Trials → null. */
export function billingProductKeyFromPlanType(planType: string): BillingPlanType | null {
  const p = planType.trim().toLowerCase();
  if (p === "trial" || p === "trial-openai" || p === "trial-libre" || p === "trial-hetzner" || p === "trial-soniox-x") return null;
  if (p === "starter" || p === "starter-soniox-x") return "starter";
  if (
    p === "basic" ||
    p === "basic-openai" ||
    p === "basic-libre" ||
    p === "basic-hetzner" ||
    p === "basic-soniox-x" ||
    p === "morsy-basic" ||
    p === "morsy-urgent" ||
    p === "legacy2"
  ) {
    return "basic";
  }
  if (p === "professional" || p === "professional-openai" || p === "professional-libre" || p === "professional-soniox-x") return "professional";
  if (p === "platinum" || p === "platinum-openai" || p === "platinum-libre" || p === "unlimited") return "platinum";
  return null;
}

/** Default paid period length when PayPal does not send next_billing_time (product: 30-day window). */
export const SUBSCRIPTION_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

export function subscriptionPeriodEndFallback(start: Date): Date {
  return new Date(start.getTime() + SUBSCRIPTION_PERIOD_MS);
}

/**
 * Renewal payment resources (`PAYMENT.SALE.COMPLETED` / `PAYMENT.CAPTURE.COMPLETED`) don't carry
 * `start_time` / `billing_info.next_billing_time` the way a subscription resource does, so the
 * webhook's own dates are usually missing here. Falls back to fetching the subscription from the
 * PayPal API (the same lookup the admin "sync by email" recovery tool uses) so the extended period
 * reflects PayPal's real billing cycle rather than a blind +30-day guess.
 */
export async function resolvePayPalSubscriptionDatesWithApiFallback(
  resource: unknown,
  paypalSubId: string,
): Promise<{ startAt: Date; periodEnd: Date }> {
  let startAt = extractPayPalSubscriptionStartTime(resource);
  let periodEnd = extractPayPalSubscriptionNextBillingTime(resource);
  if ((!startAt || !periodEnd) && paypalSubId) {
    try {
      const subJson = await fetchPayPalSubscription(paypalSubId);
      startAt = startAt ?? extractPayPalSubscriptionStartTime(subJson);
      periodEnd = periodEnd ?? extractPayPalSubscriptionNextBillingTime(subJson);
    } catch (err) {
      logger.warn({ err, paypalSubId }, "PayPal: could not fetch subscription to resolve billing dates");
    }
  }
  const resolvedStart = startAt ?? new Date();
  const resolvedEnd = periodEnd ?? subscriptionPeriodEndFallback(resolvedStart);
  return { startAt: resolvedStart, periodEnd: resolvedEnd };
}

export async function getPayPalAccessToken(): Promise<string> {
  const clientId = envTrim("PAYPAL_CLIENT_ID");
  // Accept both names to match existing Railway variable conventions.
  const secret = envTrim("PAYPAL_CLIENT_SECRET") ?? envTrim("PAYPAL_SECRET");
  if (!clientId || !secret) {
    throw new Error("PayPal not configured: missing PAYPAL_CLIENT_ID or PAYPAL_CLIENT_SECRET/PAYPAL_SECRET");
  }

  const auth = Buffer.from(`${clientId}:${secret}`).toString("base64");
  const res = await fetch(`${paypalBaseUrl()}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const json = (await res.json()) as {
    access_token?: string;
    error_description?: string;
    error?: string;
  };
  logger.info(
    {
      paypalBaseUrl: paypalBaseUrl(),
      statusCode: res.status,
      hasAccessToken: Boolean(json.access_token),
      error: json.error,
      errorDescription: json.error_description,
    },
    "PayPal OAuth token response",
  );
  console.log("PayPal OAuth token response", {
    paypalBaseUrl: paypalBaseUrl(),
    statusCode: res.status,
    hasAccessToken: Boolean(json.access_token),
    error: json.error,
    errorDescription: json.error_description,
  });
  if (!res.ok || !json.access_token) {
    throw new PayPalApiError(
      json.error_description ?? json.error ?? "Failed to get PayPal access token",
      res.status || 500,
      json,
    );
  }
  return json.access_token;
}

export async function createPayPalSubscription(input: {
  planId: string;
  userId: number;
  planType: BillingPlanType;
  email?: string | null;
}): Promise<string> {
  const missingPlanEnv = missingPayPalPlanEnvVars();
  if (missingPlanEnv.length > 0) {
    throw new PayPalApiError(
      `Missing PayPal plan env vars: ${missingPlanEnv.join(", ")}`,
      503,
      { missingPlanEnv },
    );
  }

  const token = await getPayPalAccessToken();
  const body: Record<string, unknown> = {
    plan_id: input.planId,
    custom_id: `${input.userId}:${input.planType}`,
    application_context: {
      brand_name: "InterpreterAI",
      user_action: "SUBSCRIBE_NOW",
      shipping_preference: "NO_SHIPPING",
      payment_method: {
        payer_selected: "PAYPAL",
        payee_preferred: "IMMEDIATE_PAYMENT_REQUIRED",
      },
    },
  };
  if (input.email?.trim()) {
    body.subscriber = { email_address: input.email.trim() };
  }

  logger.info(
    {
      userId: input.userId,
      planType: input.planType,
      planId: input.planId,
      payload: body,
    },
    "PayPal create subscription request payload",
  );
  console.log("PayPal create subscription request payload", {
    userId: input.userId,
    planType: input.planType,
    planId: input.planId,
    payload: body,
  });

  const res = await fetch(`${paypalBaseUrl()}/v1/billing/subscriptions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(body),
  });

  const json = (await res.json()) as {
    id?: string;
    links?: Array<{ rel?: string; href?: string }>;
    message?: string;
    details?: Array<{ issue?: string; description?: string }>;
    name?: string;
    debug_id?: string;
  };
  logger.info(
    {
      userId: input.userId,
      planType: input.planType,
      planId: input.planId,
      statusCode: res.status,
      response: json,
    },
    "PayPal create subscription response",
  );
  console.log("PayPal create subscription response", {
    userId: input.userId,
    planType: input.planType,
    planId: input.planId,
    statusCode: res.status,
    response: json,
  });
  if (!res.ok) {
    const detail = json.details?.[0]?.description ?? json.message ?? json.name ?? "PayPal subscription creation failed";
    console.error("PayPal create subscription API error", {
      userId: input.userId,
      planType: input.planType,
      planId: input.planId,
      statusCode: res.status,
      response: json,
    });
    throw new PayPalApiError(detail, res.status || 500, json);
  }
  const approve = json.links?.find((l) => l.rel === "approve")?.href;
  if (!approve) {
    console.error("PayPal create subscription missing approval URL", {
      userId: input.userId,
      planType: input.planType,
      planId: input.planId,
      statusCode: res.status,
      response: json,
    });
    throw new PayPalApiError("PayPal did not return an approval URL", 502, json);
  }
  return approve;
}

/**
 * Change the plan on an existing PayPal subscription.
 * Returns the buyer approval URL when PayPal requires it. The subscription id stays the same,
 * so the account never holds two PayPal plans.
 */
export async function revisePayPalSubscription(input: {
  subscriptionId: string;
  planId: string;
  userId: number;
  planType: BillingPlanType;
}): Promise<string> {
  const token = await getPayPalAccessToken();
  const res = await fetch(
    `${paypalBaseUrl()}/v1/billing/subscriptions/${encodeURIComponent(input.subscriptionId)}/revise`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        plan_id: input.planId,
        application_context: {
          brand_name: "InterpreterAI",
          user_action: "SUBSCRIBE_NOW",
          shipping_preference: "NO_SHIPPING",
        },
      }),
    },
  );
  const json = (await res.json().catch(() => ({}))) as {
    links?: Array<{ rel?: string; href?: string }>;
    message?: string;
    details?: Array<{ description?: string }>;
    name?: string;
  };
  if (!res.ok) {
    const detail = json.details?.[0]?.description ?? json.message ?? json.name ?? "PayPal plan change failed";
    throw new PayPalApiError(detail, res.status || 500, json);
  }
  const approve = json.links?.find((l) => l.rel === "approve")?.href;
  if (!approve) {
    throw new PayPalApiError("PayPal did not return an approval URL for the plan change", 502, json);
  }
  logger.info(
    { userId: input.userId, planType: input.planType, subscriptionId: input.subscriptionId },
    "PayPal subscription revise started",
  );
  return approve;
}

export async function verifyPayPalWebhookSignature(input: {
  transmissionId: string;
  transmissionTime: string;
  certUrl: string;
  authAlgo: string;
  transmissionSig: string;
  webhookEvent: unknown;
}): Promise<boolean> {
  const webhookId = envTrim("PAYPAL_WEBHOOK_ID");
  if (!webhookId) {
    logger.warn("PAYPAL_WEBHOOK_ID missing — skipping PayPal webhook signature verification");
    return true;
  }
  const token = await getPayPalAccessToken();
  const res = await fetch(`${paypalBaseUrl()}/v1/notifications/verify-webhook-signature`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      auth_algo: input.authAlgo,
      cert_url: input.certUrl,
      transmission_id: input.transmissionId,
      transmission_sig: input.transmissionSig,
      transmission_time: input.transmissionTime,
      webhook_id: webhookId,
      webhook_event: input.webhookEvent,
    }),
  });
  const json = (await res.json()) as { verification_status?: string };
  return res.ok && json.verification_status === "SUCCESS";
}

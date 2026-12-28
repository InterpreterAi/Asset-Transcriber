import rateLimit, { ipKeyGenerator, type Options } from "express-rate-limit";
import type { NextFunction, Request, Response } from "express";
import { fullRequestPath } from "./globalErrorHandler.js";
import { logger } from "../lib/logger.js";

/** Full pathname including `/api` (uses originalUrl). */
export function apiRequestPath(req: Request): string {
  return fullRequestPath(req);
}

export function isSessionHeartbeatPost(req: Request): boolean {
  if (req.method !== "POST") return false;
  const p = apiRequestPath(req);
  return p.includes("/transcription/session/heartbeat");
}

export function isTranscriptionSessionStartPost(req: Request): boolean {
  if (req.method !== "POST") return false;
  const p = apiRequestPath(req);
  return p.includes("/transcription/session/start");
}

export function isTranscriptionTokenPost(req: Request): boolean {
  if (req.method !== "POST") return false;
  return apiRequestPath(req) === "/api/transcription/token";
}

/** Mandatory trial / paid session-end feedback — must not contend with the shared IPv4 `/api` bucket (NAT hotspots). */
export function isFeedbackApiPath(req: Request): boolean {
  if (req.method === "OPTIONS") return false;
  const p = apiRequestPath(req);
  return p === "/api/feedback" || p === "/api/feedback/status" || p.startsWith("/api/feedback/");
}

/**
 * Routes that bill or proxy AI / transcription (counted separately from general API limit).
 */
export function isTranslationPath(req: Request): boolean {
  if (req.method !== "POST") return false;
  const p = apiRequestPath(req);
  return p.includes("/transcription/translate");
}

export function isAiCostPath(req: Request): boolean {
  if (req.method !== "POST" && req.method !== "PUT") return false;
  const p = apiRequestPath(req);
  if (p.includes("/transcription/token")) return true;
  if (p.includes("/transcription/translate")) return true;
  if (p.includes("/terminology/search")) return true;
  if (p.includes("/soniox-x/polish")) return true;
  if (p === "/api/translate" || p.startsWith("/api/translate/")) return true;
  if (p.includes("/transcription/session/stop")) return true;
  if (p.includes("/transcription/session/snapshot")) return true;
  return false;
}

/** AI-cost routes plus transcription session start (Soniox); used for early 401 + monitoring. */
export function requiresAiSession(req: Request): boolean {
  if (req.method === "OPTIONS") return false;
  return isAiCostPath(req) || isTranscriptionSessionStartPost(req);
}

function clientIp(req: Request): string {
  return req.ip ?? "unknown";
}

/** Authenticated user id, else IP-based key (IPv6-safe). */
export function rateLimitUserOrIpKey(req: Request): string {
  const uid = (req as Request & { session?: { userId?: number } }).session?.userId;
  if (uid != null && Number.isFinite(uid)) return `u:${uid}`;
  return `ip:${ipKeyGenerator(clientIp(req))}`;
}

/** Google OAuth browser navigations — back/retry must not dump raw JSON 429s. */
export function isGoogleOAuthBrowserPath(req: Request): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const p = apiRequestPath(req);
  return (
    p === "/api/auth/google" ||
    p === "/api/auth/google/callback" ||
    p === "/api/auth/callback/google"
  );
}

export function isAuthHeartbeatPost(req: Request): boolean {
  if (req.method !== "POST") return false;
  return apiRequestPath(req) === "/api/auth/heartbeat";
}

/** True when the client is navigating for a document (not XHR/fetch). */
function isBrowserDocumentNavigation(req: Request): boolean {
  const mode = (req.get("sec-fetch-mode") ?? "").toLowerCase();
  if (mode === "navigate" || mode === "nested-navigate") return true;
  const accept = (req.get("accept") ?? "").toLowerCase();
  return accept.includes("text/html");
}

function rateLimitExceededHandler(limiterId: string) {
  return (req: Request, res: Response, _next: NextFunction, options: Options): void => {
    const lim = typeof options.limit === "number" ? options.limit : -1;
    logger.warn(
      {
        limiter: limiterId,
        ip: clientIp(req),
        path: apiRequestPath(req),
        method: req.method,
        limit: lim,
        windowMs: options.windowMs,
        userId: (req as Request & { session?: { userId?: number } }).session?.userId ?? null,
      },
      "API rate limit exceeded",
    );

    // Never strand a paid (or any) user on a bare JSON page after Back/retry on OAuth.
    if (
      (req.method === "GET" || req.method === "HEAD") &&
      isBrowserDocumentNavigation(req) &&
      !res.headersSent
    ) {
      res.redirect(303, "/login?error=rate_limited");
      return;
    }

    const status = options.statusCode ?? 429;
    const base =
      typeof options.message === "object" && options.message !== null && !Array.isArray(options.message)
        ? (options.message as Record<string, unknown>)
        : { error: typeof options.message === "string" ? options.message : "Too many requests." };
    res.status(status).json({ ...base, code: "rate_limited", limiter: limiterId });
  };
}

/** Failed login / 2FA verify: max 10 failures per IP per hour. */
export const loginLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: "Too many login attempts. Please wait before trying again." },
  handler: rateLimitExceededHandler("login"),
});

/** Email/password signup: max 5 per IP per hour. */
export const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(clientIp(req)),
  message: { error: "Too many signup attempts. Please try again later." },
  handler: rateLimitExceededHandler("signup"),
});

/** Resend email verification: 5 per hour per IP. */
export const resendVerificationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(clientIp(req)),
  message: { error: "Too many verification emails requested. Please try again later." },
  handler: rateLimitExceededHandler("resend_verification"),
});

/** Password reset requests: 5 per hour per IP. */
export const forgotPasswordLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(clientIp(req)),
  message: { error: "Too many reset requests. Please try again later." },
  handler: rateLimitExceededHandler("forgot_password"),
});

/** Other /api/auth/* traffic. Google OAuth + session heartbeat are exempt (see skip). */
export const authLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  // Prefer user id when signed in so office/NAT IPs do not share one bucket across accounts.
  keyGenerator: rateLimitUserOrIpKey,
  message: { error: "Too many requests. Please wait a moment." },
  handler: rateLimitExceededHandler("auth"),
  skip: (req) => {
    if (process.env.NODE_ENV !== "production") return true;
    if (req.method === "OPTIONS") return true;
    // GET /me is polled by the SPA; never block session bootstrap.
    if (req.method === "GET") {
      const p = apiRequestPath(req);
      if (p === "/api/auth/me" || p.startsWith("/api/auth/me/")) return true;
      if (p === "/api/auth/2fa/status") return true;
      // OAuth start/callback are full-page redirects — Back/retry is normal and must not 429 JSON.
      if (isGoogleOAuthBrowserPath(req)) return true;
    }
    if (isAuthHeartbeatPost(req)) return true;
    return false;
  },
});

/**
 * POST /api/transcription/token — Soniox short-lived browser keys.
 * Tighter than the generic AI bucket to slow scripted key harvesting / replay attempts.
 */
export const transcriptionTokenLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 80,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitUserOrIpKey,
  message: {
    error: "Too many transcription token requests. Please wait a moment before reconnecting.",
  },
  handler: rateLimitExceededHandler("transcription_token"),
  skip: (req) => req.method === "OPTIONS" || !isTranscriptionTokenPost(req),
});

/** Session heartbeats only — generous cap so 30s intervals never hit the wall. */
export const sessionHeartbeatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 12,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitUserOrIpKey,
  message: { error: "Too many session heartbeats. Please wait a moment." },
  handler: rateLimitExceededHandler("session_heartbeat"),
  skip: (req) => req.method === "OPTIONS" || !isSessionHeartbeatPost(req),
});

/** POST /api/transcription/translate — dedicated cap in addition to the broader AI bucket. */
export const translationLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitUserOrIpKey,
  message: { error: "Too many translation requests. Please slow down." },
  handler: rateLimitExceededHandler("translation"),
  skip: (req) => req.method === "OPTIONS" || !isTranslationPath(req),
});

/**
 * Transcription token, translate, terminology (OpenAI), external translate, session lifecycle.
 * Per-user when logged in; per-IP otherwise.
 */
export const aiCostLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 90,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitUserOrIpKey,
  message: { error: "Too many AI or transcription requests. Please slow down." },
  handler: rateLimitExceededHandler("ai_transcription"),
  skip: (req) => req.method === "OPTIONS" || !isAiCostPath(req),
});

/**
 * Feedback POST/GET — per logged-in user (fallback IP); generous so gated trial users never
 * deadlock behind the IPv4-shared {@link generalApiLimiter} bucket.
 */
export const feedbackApiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 45,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitUserOrIpKey,
  message: {
    error:
      "Too many feedback requests in a short time. Please wait a moment and tap Submit again.",
  },
  handler: rateLimitExceededHandler("feedback_api"),
  skip: (req) => req.method === "OPTIONS" || !isFeedbackApiPath(req),
});

/**
 * Default API cap: 60 req/min per IP for routes not covered by AI or heartbeat buckets.
 * Skips health check, heartbeats, and AI-cost paths (those use dedicated limiters).
 */
export const generalApiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(clientIp(req)),
  message: { error: "Too many requests. Please slow down." },
  handler: rateLimitExceededHandler("general_api"),
  skip: (req) => {
    if (process.env.NODE_ENV !== "production") return true;
    if (req.method === "OPTIONS") return true;
    const p = apiRequestPath(req);
    if (p === "/api/healthz") return true;
    if (p === "/api/usage/language-defaults") return true;
    if (p === "/api/payments/billing-overview" || p === "/api/payments/paddle-config") return true;
    if (p.startsWith("/api/auth")) return true;
    // Admin dashboards poll aggressively; do not let the default 60/IP/min cap blank the UI with 429s.
    if (p.startsWith("/api/admin")) return true;
    if (isSessionHeartbeatPost(req)) return true;
    if (isAiCostPath(req)) return true;
    if (isTranscriptionSessionStartPost(req)) return true;
    if (isFeedbackApiPath(req)) return true;
    return false;
  },
});

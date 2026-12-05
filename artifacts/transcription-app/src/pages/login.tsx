import { useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { ApiError, useLogin } from "@workspace/api-client-react";
import { getGetMeQueryKey, useGetMe } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { motion, AnimatePresence } from "framer-motion";
import { Mic2, Lock, Mail, ShieldCheck, ArrowLeft, Zap } from "lucide-react";
import { Button, Input, Card } from "@/components/ui-components";
import { MarketingAuthLayout } from "@/components/marketing/MarketingAuthLayout";
import { postLoginDestination } from "@/lib/auth-redirect";
import { isInAppBrowser } from "@/lib/browser-detect";

const GOOGLE_ERROR_MESSAGES: Record<string, string> = {
  google_cancelled: "Google sign-in was cancelled.",
  invalid_state:    "Authentication failed — please try again.",
  token_failed:     "Could not verify your Google account. Try again.",
  profile_failed:   "Could not retrieve your Google profile. Try again.",
  auth_failed:      "Google sign-in failed. Please try again.",
  not_configured:   "Google login is not yet enabled.",
  disposable_email: "Temporary email addresses are not allowed.",
  account_closed: "This account is disabled. If you closed it, sign up again with Google to start a new account.",
  trial_email_used: "This email has already used a free trial.",
  rate_limited: "Too many sign-in attempts from this network. Wait a few seconds, then try again.",
  session_failed:
    "Could not save your session (database). Check Postgres and the user_sessions table, then try again.",
};

type Step = "credentials" | "2fa";

export default function Login() {
  const [, setLocation] = useLocation();
  const search = useSearch();
  const queryClient = useQueryClient();
  const loginMut = useLogin();
  const { data: me, isLoading: meLoading } = useGetMe({ query: { queryKey: getGetMeQueryKey(), retry: false } });
  useEffect(() => {
    if (meLoading) return;
    if (me) setLocation(postLoginDestination(search), { replace: true });
  }, [me, meLoading, setLocation, search]);

  const oauthError = new URLSearchParams(search).get("error");
  const accountDeleted = new URLSearchParams(search).get("deleted") === "1";

  const [step, setStep]           = useState<Step>("credentials");
  const [username, setUsername]   = useState("");
  const [password, setPassword]   = useState("");
  const [otpValue, setOtpValue]   = useState("");
  const [verifying, setVerifying] = useState(false);
  const [error, setError]         = useState(oauthError ? (GOOGLE_ERROR_MESSAGES[oauthError] ?? "Sign-in failed.") : "");
  const [verifyBanner, setVerifyBanner] = useState<string | null>(null);
  const webViewBlocked = typeof window !== "undefined" && isInAppBrowser();
  const searchParams = new URLSearchParams(search);
  const refFromUrl = searchParams.get("ref");
  const slugFromUrl = searchParams.get("u");
  const refFromStorage = typeof window !== "undefined" ? sessionStorage.getItem("referralCode") : null;
  const slugFromStorage = typeof window !== "undefined" ? sessionStorage.getItem("referralUserSlug") : null;
  const referralRef = refFromUrl && /^\d+$/.test(refFromUrl) ? refFromUrl : refFromStorage;
  const referralSlug = (slugFromUrl || slugFromStorage || "").trim();
  const referralQuery =
    referralRef && /^\d+$/.test(referralRef)
      ? `?ref=${encodeURIComponent(referralRef)}${referralSlug ? `&u=${encodeURIComponent(referralSlug)}` : ""}`
      : "";

  const otpRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (referralRef && /^\d+$/.test(referralRef)) {
      sessionStorage.setItem("referralCode", referralRef);
      // Keep cookie fallback fresh in case user starts from /login with referral params.
      void fetch("/api/referrals/click", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ refCode: referralRef }),
      }).catch(() => {});
    }
    if (referralSlug) sessionStorage.setItem("referralUserSlug", referralSlug);
  }, [referralRef, referralSlug]);

  useEffect(() => {
    const p = new URLSearchParams(search);
    const v = p.get("verify");
    if (v === "ok") {
      setVerifyBanner("Your email is verified. You can sign in now.");
      setError("");
    } else if (v === "required") {
      setVerifyBanner(null);
      setError("Please contact support if you need help signing in to InterpreterAI.");
    } else if (v === "invalid" || v === "missing" || v === "error") {
      setVerifyBanner(null);
      setError(
        v === "missing"
          ? "That link was incomplete. Try signing in with your email and password."
          : "That verification link is invalid or has expired. Try signing in with your email and password.",
      );
    }
  }, [search]);

  if (webViewBlocked) {
    const openTarget =
      referralRef && /^\d+$/.test(referralRef)
        ? `/invite?ref=${encodeURIComponent(referralRef)}${referralSlug ? `&u=${encodeURIComponent(referralSlug)}` : ""}`
        : window.location.href;
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <div className="w-full max-w-lg rounded-2xl border border-border bg-card text-card-foreground p-8 text-center shadow-xl">
          <div className="w-14 h-14 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mx-auto mb-4">
            <Zap className="w-7 h-7" strokeWidth={2.2} />
          </div>
          <p className="text-lg font-semibold">InterpreterAI</p>
          <h1 className="mt-4 text-2xl font-bold tracking-tight">Open in your browser to sign in</h1>
          <p className="mt-3 text-sm text-muted-foreground leading-relaxed">
            Google sign-in doesn&apos;t work inside LinkedIn or social apps. Tap the button below or copy the link and open it in Safari or Chrome.
          </p>
          <button
            type="button"
            onClick={() => window.open(openTarget, "_blank")}
            className="mt-6 h-11 px-5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold hover:bg-primary/90 transition-colors"
          >
            Open in Safari / Chrome
          </button>
        </div>
      </div>
    );
  }

  // ── Step 1: email + password ────────────────────────────────────────────────
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // OAuth failures put ?error= in the URL; that is unrelated to email/password — drop it so the banner matches this attempt.
    if (oauthError) {
      const p = new URLSearchParams(search);
      p.delete("error");
      const q = p.toString();
      setLocation(q ? `/login?${q}` : "/login");
    }
    setError("");
    try {
      const data = await loginMut.mutateAsync({ data: { username, password } }) as any;
      if (data?.requires2fa) {
        setStep("2fa");
        setTimeout(() => otpRef.current?.focus(), 120);
        return;
      }
      if (data?.user) queryClient.setQueryData(getGetMeQueryKey(), data.user);
      void queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      setLocation(postLoginDestination(search));
    } catch (err: unknown) {
      // customFetch throws ApiError with JSON on `.data` (not axios `.response.data`).
      let status: number | undefined;
      let payload:
        | { error?: unknown; code?: string; hint?: unknown; message?: unknown }
        | undefined;
      if (err instanceof ApiError) {
        status = err.status;
        const d = err.data;
        payload =
          d && typeof d === "object"
            ? (d as { error?: unknown; code?: string; hint?: unknown; message?: unknown })
            : undefined;
      } else {
        const ax = err as {
          response?: {
            status?: number;
            data?: { error?: unknown; code?: string; hint?: unknown; message?: unknown };
          };
        };
        status = ax.response?.status;
        payload = ax.response?.data;
      }
      const apiMsg =
        typeof payload?.error === "string" && payload.error.length <= 800 ? payload.error.trim() : "";
      const apiMessageField =
        typeof payload?.message === "string" && payload.message.length <= 800
          ? payload.message.trim()
          : "";
      const apiHint =
        typeof payload?.hint === "string" && payload.hint.length <= 600 ? payload.hint.trim() : "";
      // Never show err.message: ApiError.message can embed long server text; only API `error` / `hint`.
      const uncaughtTip =
        payload?.code === "login_uncaught_exception"
          ? " Check your API host logs for POST /api/auth/login failed (often database URL, migrations, or session store)."
          : "";
      const combined = [apiMsg, apiMessageField, apiHint, uncaughtTip].filter(Boolean).join(" ").trim();
      if (!combined && err instanceof Error && !(err instanceof ApiError)) {
        const m = err.message.trim();
        setError(
          m && (m.includes("fetch") || m.includes("network") || m.includes("Failed to load"))
            ? "Cannot reach the API. Start the API server (e.g. port 8787) and ensure DATABASE_URL is set — check the terminal running dev:watch."
            : m.slice(0, 400) || "Something went wrong. Please try again.",
        );
        return;
      }
      setError(
        combined ||
          (status === 401 || status === 400 ? "Invalid credentials" : "Something went wrong. Please try again."),
      );
    }
  };

  // ── Step 2: TOTP code ───────────────────────────────────────────────────────
  const handleOtpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setVerifying(true);
    try {
      const res = await fetch("/api/auth/2fa/verify", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: otpValue.replace(/\s/g, "") }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Invalid code — please try again");
        setOtpValue("");
        otpRef.current?.focus();
        return;
      }
      if (data?.user) queryClient.setQueryData(getGetMeQueryKey(), data.user);
      void queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
      setLocation(postLoginDestination(search));
    } catch {
      setError("Connection error — please try again");
    } finally {
      setVerifying(false);
    }
  };

  const handleOtpInput = (v: string) => {
    const digits = v.replace(/\D/g, "").slice(0, 6);
    setOtpValue(digits);
  };

  return (
    <MarketingAuthLayout
      title="Professional Transcription & Translation"
      subtitle="Sign in to your interpreter workspace — real-time captions and multilingual assistance for OPI and VRI sessions."
    >
      <div className="lg:hidden text-center mb-8">
        <div className="w-14 h-14 bg-sky-500/15 rounded-2xl flex items-center justify-center mx-auto mb-4 border border-sky-500/20">
          {step === "2fa" ? <ShieldCheck className="w-7 h-7 text-sky-300" /> : <Mic2 className="w-7 h-7 text-sky-300" />}
        </div>
        <h1 className="text-2xl font-semibold text-white tracking-tight">InterpreterAI</h1>
      </div>

      <AnimatePresence mode="wait">
          {step === "credentials" && (
            <motion.div key="credentials" initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.25 }}>
              <Card className="p-8 bg-white/95 backdrop-blur border border-white/20 shadow-2xl rounded-2xl">
                <a
                  href={referralRef && /^\d+$/.test(referralRef) ? `/api/auth/google?ref=${encodeURIComponent(referralRef)}` : "/api/auth/google"}
                  className="flex items-center justify-center gap-2.5 w-full h-12 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 transition-colors text-sm font-medium text-slate-700 shadow-sm mb-5"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                    <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
                    <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
                    <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05"/>
                    <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
                  </svg>
                  Continue with Google
                </a>

                <div className="relative mb-5">
                  <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-slate-200" /></div>
                  <div className="relative flex justify-center text-[11px] text-slate-500 uppercase tracking-wider"><span className="bg-white px-2">or sign in with email</span></div>
                </div>

                <form onSubmit={handleSubmit} className="space-y-5">
                  {accountDeleted && (
                    <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
                      Your account has been closed. You cannot sign in again with that email, and a new free trial is not available for that address.
                    </div>
                  )}
                  {verifyBanner && (
                    <div className="bg-emerald-50 text-emerald-900 text-sm p-3 rounded-xl border border-emerald-200 text-center font-medium">
                      {verifyBanner}
                    </div>
                  )}
                  {error && (
                    <div className="bg-destructive/10 text-destructive text-sm p-3 rounded-xl border border-destructive/20 text-center font-medium">
                      {error}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider ml-1">Email or Username</label>
                    <div className="relative">
                      <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-slate-400" />
                      <Input
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="you@example.com"
                        className="pl-10 h-12 bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400 focus-visible:ring-primary/20 focus-visible:border-primary"
                        required
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between ml-1">
                      <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Password</label>
                      <button type="button" onClick={() => setLocation("/forgot-password")} className="text-xs text-primary hover:underline">
                        Forgot password?
                      </button>
                    </div>
                    <div className="relative">
                      <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-slate-400" />
                      <Input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••••"
                        className="pl-10 h-12 bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400 focus-visible:ring-primary/20 focus-visible:border-primary"
                        required
                      />
                    </div>
                  </div>

                  <Button
                    type="submit"
                    className="w-full h-12 mt-4 shadow-sm"
                    size="lg"
                    isLoading={loginMut.isPending}
                  >
                    Sign In
                  </Button>
                </form>
              </Card>

              <p className="text-center text-sm text-slate-600 mt-5">
                Don't have an account?{" "}
                <button onClick={() => setLocation(`/signup${referralQuery}`)} className="font-semibold text-primary hover:underline">
                  Start free trial
                </button>
              </p>
              <div className="flex items-center justify-center gap-5 mt-4">
                <button onClick={() => setLocation("/terms")} className="text-xs text-slate-500 hover:text-slate-800 transition-colors">Terms</button>
                <button onClick={() => setLocation("/privacy")} className="text-xs text-slate-500 hover:text-slate-800 transition-colors">Privacy</button>
                <button onClick={() => setLocation("/refund")} className="text-xs text-slate-500 hover:text-slate-800 transition-colors">Refunds</button>
              </div>
            </motion.div>
          )}

          {step === "2fa" && (
            <motion.div key="2fa" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }} transition={{ duration: 0.25 }}>
              <Card className="p-8 bg-white/95 backdrop-blur border border-white/20 shadow-2xl rounded-2xl">
                <div className="mb-5">
                  <h2 className="text-lg font-semibold text-slate-900 mb-1">Verification required</h2>
                  <p className="text-sm text-slate-600">
                    Open your authenticator app and enter the 6-digit code for <span className="font-medium text-slate-900">InterpreterAI</span>.
                  </p>
                </div>

                <form onSubmit={handleOtpSubmit} className="space-y-5">
                  {error && (
                    <div className="bg-destructive/10 text-destructive text-sm p-3 rounded-xl border border-destructive/20 text-center font-medium">
                      {error}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-slate-500 uppercase tracking-wider ml-1">
                      6-Digit Code
                    </label>
                    <Input
                      ref={otpRef}
                      value={otpValue}
                      onChange={(e) => handleOtpInput(e.target.value)}
                      placeholder="000000"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      className="h-14 text-center text-2xl font-mono tracking-[0.5em] bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400 focus-visible:ring-primary/20 focus-visible:border-primary"
                      maxLength={6}
                      required
                    />
                  </div>

                  <Button
                    type="submit"
                    className="w-full h-12 shadow-sm"
                    size="lg"
                    isLoading={verifying}
                    disabled={otpValue.length < 6}
                  >
                    <ShieldCheck className="w-4 h-4 mr-2" />
                    Verify & Sign In
                  </Button>
                </form>

                <button
                  onClick={() => { setStep("credentials"); setError(""); setOtpValue(""); }}
                  className="mt-5 flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800 transition-colors mx-auto"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back to sign in
                </button>
              </Card>

              <p className="text-center text-xs text-slate-600 mt-5">
                Lost access to your authenticator?{" "}
                <a href="mailto:support@interpreterai.org" className="text-primary hover:underline">Contact support</a>
              </p>
            </motion.div>
          )}
        </AnimatePresence>
    </MarketingAuthLayout>
  );
}

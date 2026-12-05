import { Switch, Route, Router as WouterRouter, useLocation } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense, useEffect } from "react";
import { useGetMe, getGetMeQueryKey } from "@workspace/api-client-react";
import Landing from "./pages/landing";
import Login from "./pages/login";
import Signup from "./pages/signup";
import ForgotPassword from "./pages/forgot-password";
import ResetPassword from "./pages/reset-password";
import Workspace from "./pages/workspace";
import Admin from "./pages/admin";
import Terms from "./pages/terms";
import Privacy from "./pages/privacy";
import Refund from "./pages/refund";
import Security from "./pages/security";
import PricingPage from "./pages/pricing";
import CheckoutPage from "./pages/checkout";
import InvitePage from "./pages/invite";
import GlossaryEditor from "./glossary/GlossaryEditor";
import UsagePage from "./pages/usage";
import BillingPage from "./pages/billing";
import AccountPage from "./pages/account";
import ReferralsPage from "./pages/referrals";

/** Admin marketing demo + brand kit — separate chunk; production workspace users never download it. */
const AdminMarketingDemo = lazy(() => import("./pages/admin-marketing-demo"));

function AdminMarketingDemoRoute() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#03060d] flex items-center justify-center">
          <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-cyan-400" />
        </div>
      }
    >
      <AdminMarketingDemo />
    </Suspense>
  );
}

// ─── System banner toggle ─────────────────────────────────────────────────────
// Set to true  → banner is shown across every page.
// Set to false → banner disappears with no other changes required.
const MAINTENANCE_MODE = false;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

const BANNER_HEIGHT = 34;

function MaintenanceBanner() {
  if (!MAINTENANCE_MODE) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      style={{ position: "fixed", top: 0, left: 0, right: 0, height: BANNER_HEIGHT, zIndex: 9999 }}
      className="bg-green-50 border-b border-green-200 flex items-center px-4"
    >
      <p className="text-xs text-green-900 whitespace-nowrap overflow-hidden text-ellipsis w-full text-center leading-none">
        ✓ InterpreterAI is working normally again.&nbsp;&nbsp;Tip: If your call runs in a browser, use <strong>Tab Audio</strong> to capture the caller's voice.
      </p>
    </div>
  );
}

function RootRedirect() {
  const [, setLocation] = useLocation();
  const { data: user, isLoading } = useGetMe({ query: { queryKey: getGetMeQueryKey(), retry: false } });

  useEffect(() => {
    if (isLoading) return;
    if (user) {
      setLocation("/workspace", { replace: true });
    }
  }, [user, isLoading, setLocation]);

  return <Landing />;
}

function NotFound() {
  return (
    <div className="min-h-screen bg-background flex flex-col items-center justify-center text-center p-4">
      <h1 className="text-6xl font-display font-bold text-foreground mb-4">404</h1>
      <p className="text-xl text-muted-foreground mb-8">This page doesn't exist.</p>
      <a href="/" className="px-6 py-3 bg-primary text-primary-foreground rounded-xl font-medium hover:bg-primary/90 transition-colors">
        Return Home
      </a>
    </div>
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={RootRedirect} />
      <Route path="/login" component={Login} />
      <Route path="/signup" component={Signup} />
      <Route path="/forgot-password" component={ForgotPassword} />
      <Route path="/reset-password" component={ResetPassword} />
      <Route path="/workspace" component={Workspace} />
      <Route path="/admin" component={Admin} />
      <Route path="/admin/demo-marketing" component={AdminMarketingDemoRoute} />
      <Route path="/terms" component={Terms} />
      <Route path="/privacy" component={Privacy} />
      <Route path="/refund" component={Refund} />
      <Route path="/refund-policy" component={Refund} />
      <Route path="/security" component={Security} />
      <Route path="/pricing" component={PricingPage} />
      <Route path="/checkout" component={CheckoutPage} />
      <Route path="/invite" component={InvitePage} />
      <Route path="/glossary" component={GlossaryEditor} />
      <Route path="/usage" component={UsagePage} />
      <Route path="/billing" component={BillingPage} />
      <Route path="/account" component={AccountPage} />
      <Route path="/referrals" component={ReferralsPage} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  const bannerOffset = MAINTENANCE_MODE ? BANNER_HEIGHT : 0;
  return (
    <QueryClientProvider client={queryClient}>
      {/* Fixed banner sits above everything — does not affect document flow */}
      <MaintenanceBanner />
      {/* Main shell — padded down by banner height so nothing is hidden underneath */}
      <div
        className="flex flex-col overflow-hidden isolate"
        style={{ height: `calc(100dvh - ${bannerOffset}px)`, marginTop: bannerOffset }}
      >
        <div id="app-scroll" className="flex-1 min-h-0 overflow-y-auto">
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <Router />
          </WouterRouter>
        </div>
      </div>
    </QueryClientProvider>
  );
}

export default App;

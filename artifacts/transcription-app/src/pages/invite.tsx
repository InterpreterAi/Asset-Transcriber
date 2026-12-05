import { useEffect } from "react";
import { useLocation, useSearch } from "wouter";
import { Mic2 } from "lucide-react";

export default function InvitePage() {
  const [, setLocation] = useLocation();
  const search = useSearch();

  useEffect(() => {
    const params = new URLSearchParams(search);
    const ref = params.get("ref");
    const u = params.get("u");

    if (ref && /^\d+$/.test(ref)) {
      sessionStorage.setItem("referralCode", ref);
      if (u) sessionStorage.setItem("referralUserSlug", u);

      fetch("/api/referrals/click", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ refCode: ref }),
      })
        .then(r => r.json())
        .then((d: { referrerUserId?: number }) => {
          if (d.referrerUserId) sessionStorage.setItem("referralCode", String(d.referrerUserId));
        })
        .catch(() => {});
    }

    const redirectParams = new URLSearchParams();
    if (ref && /^\d+$/.test(ref)) redirectParams.set("ref", ref);
    if (u) redirectParams.set("u", u);
    const next = redirectParams.toString() ? `/signup?${redirectParams.toString()}` : "/signup";
    const timer = setTimeout(() => setLocation(next, { replace: true }), 800);
    return () => clearTimeout(timer);
  }, [search, setLocation]);

  return (
    <div className="public-marketing-surface min-h-screen flex flex-col items-center justify-center bg-[#f5f5f7] text-slate-900 gap-4">
      <div className="w-14 h-14 bg-white rounded-2xl flex items-center justify-center shadow-sm border border-slate-200/80">
        <Mic2 className="w-7 h-7 text-primary" />
      </div>
      <p className="text-sm text-slate-600">Opening your invitation…</p>
    </div>
  );
}

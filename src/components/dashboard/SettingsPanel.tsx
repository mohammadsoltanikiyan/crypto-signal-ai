import { FlaskConical, Home, LogOut, ShieldCheck, User } from "lucide-react";
import { Button } from "@/components/ui/button";

interface SettingsPanelProps {
  variant: "demo" | "live";
  email?: string | null;
  isGuest?: boolean;
  watchlistCount?: number;
  onHome: () => void;
  onSignOut?: () => void;
  onOpenDemo?: () => void;
}

export function SettingsPanel({
  variant,
  email,
  isGuest,
  watchlistCount,
  onHome,
  onSignOut,
  onOpenDemo,
}: SettingsPanelProps) {
  const identity =
    variant === "demo"
      ? "Demo session — no account"
      : isGuest
        ? "Guest session (anonymous, tied to this browser)"
        : email ?? "Signed-in account";

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="sd-panel p-4 sm:p-5" aria-label="Account and session">
        <div className="flex items-center gap-2">
          <User className="size-4 text-primary" />
          <h2 className="text-sm font-semibold tracking-tight">Account &amp; session</h2>
        </div>
        <dl className="mt-4 space-y-3 text-xs">
          <div className="rounded-md border border-border bg-background/40 px-3 py-2.5">
            <dt className="sd-label">Identity</dt>
            <dd className="mt-1 break-all text-[13px] text-foreground">{identity}</dd>
          </div>
          <div className="rounded-md border border-border bg-background/40 px-3 py-2.5">
            <dt className="sd-label">Environment</dt>
            <dd className="mt-1 flex items-center gap-2 text-[13px] text-foreground">
              <span
                aria-hidden
                className={`size-1.5 rounded-full ${variant === "live" ? "bg-gate-pass" : "bg-gate-warn"}`}
              />
              {variant === "live" ? "Live · Convex backend" : "Demo · browser-side engine"}
            </dd>
          </div>
          {watchlistCount != null && (
            <div className="rounded-md border border-border bg-background/40 px-3 py-2.5">
              <dt className="sd-label">Tracked instruments</dt>
              <dd className="sd-num mt-1 text-[13px] text-foreground">{watchlistCount}</dd>
            </div>
          )}
        </dl>

        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={onHome}
            className="h-8 gap-1.5 border-border bg-background text-xs"
          >
            <Home className="size-3.5" /> Home page
          </Button>
          {variant === "live" && onOpenDemo && (
            <Button
              variant="outline"
              size="sm"
              onClick={onOpenDemo}
              className="h-8 gap-1.5 border-border bg-background text-xs"
            >
              <FlaskConical className="size-3.5" /> Open demo terminal
            </Button>
          )}
          {variant === "live" && onSignOut && (
            <Button
              variant="destructive"
              size="sm"
              onClick={onSignOut}
              className="h-8 gap-1.5 text-xs"
            >
              <LogOut className="size-3.5" /> Sign out
            </Button>
          )}
        </div>
        {variant === "demo" && (
          <p className="mt-3 text-[11px] leading-5 text-muted-foreground">
            Demo mode has no login. The live terminal uses email one-time codes or a guest session,
            and every scan, paper fill and ledger row is scoped to your account.
          </p>
        )}
      </section>

      <section className="sd-panel p-4 sm:p-5" aria-label="Data and honesty">
        <div className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-primary" />
          <h2 className="text-sm font-semibold tracking-tight">Data &amp; honesty</h2>
        </div>
        <ul className="mt-4 space-y-2.5 text-xs leading-5 text-muted-foreground">
          <li className="flex gap-2">
            <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-primary" />
            SignalDesk uses public market data only. It never asks for exchange API keys.
          </li>
          <li className="flex gap-2">
            <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-primary" />
            Paper trading is simulated. No real orders are placed, routed or executed.
          </li>
          <li className="flex gap-2">
            <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-primary" />
            The gate probability marked P(win)* is a heuristic estimate unless a validated model is
            behind it. It is never shown as a validated ML probability by default.
          </li>
          <li className="flex gap-2">
            <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-primary" />
            {variant === "demo"
              ? "Demo candles are deterministic synthetic series. Numbers here are not live exchange prices."
              : "Scans fetch live exchange candles through rate-limited, cached public endpoints."}
          </li>
          <li className="flex gap-2">
            <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-primary" />
            Output is analytical information, not financial advice.
          </li>
        </ul>
      </section>
    </div>
  );
}

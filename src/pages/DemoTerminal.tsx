// SignalDesk demo terminal — the full product frontend running fully in the
// browser. Market inputs are synthetic and seeded; every score, gate, risk
// plan and paper position is computed by the project's real pure engine.
//
// This route is used when the build has no VITE_CONVEX_URL (no backend), so
// the whole UI is still explorable. With a Convex deployment the live
// Dashboard is used instead.
//
// Producer: Mohammad Mahdi Soltani Kiyan

import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import {
  Activity,
  BrainCircuit,
  CheckCircle2,
  ChevronDown,
  Cpu,
  FlaskConical,
  Gauge,
  Layers,
  Loader2,
  Radar,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Wallet,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AppShell } from "@/components/layout/AppShell";
import { PageIntro } from "@/components/dashboard/PageIntro";
import {
  OverviewPanel,
  type OverviewEvent,
  type OverviewPaper,
  type OverviewSignal,
} from "@/components/dashboard/OverviewPanel";
import { RiskPanel, type RiskRow } from "@/components/dashboard/RiskPanel";
import { ResearchPanel } from "@/components/dashboard/ResearchPanel";
import { SettingsPanel } from "@/components/dashboard/SettingsPanel";
import { MarketChart } from "@/components/market/MarketChart";
import { MarketWorkspace } from "@/components/market/MarketWorkspace";
import { fmtPrice, fmtQuote } from "@/components/market/format";
import { useDeskSection } from "@/hooks/use-desk-section";
import { signalAuditLines, signalWhy, type SignalSortKey } from "@/engine/terminal";
import {
  DEMO_EVENTS,
  DEMO_SPECS,
  DEMO_STARTING_EQUITY,
  aggregateEvents,
  buildAdaptiveRows,
  buildDemoData,
  buildPaperPositions,
  type DemoSignalRow,
} from "@/demo/market";

const dqChipStyles: Record<string, string> = {
  PASS: "border-gate-pass/25 bg-gate-pass/10 text-gate-pass",
  WARN: "border-gate-warn/25 bg-gate-warn/10 text-gate-warn",
  BLOCK: "border-gate-block/25 bg-gate-block/10 text-gate-block",
};

const sideStyles: Record<string, string> = {
  LONG: "border-gate-pass/25 bg-gate-pass/10 text-gate-pass",
  SHORT: "border-gate-block/25 bg-gate-block/10 text-gate-block",
  EXIT: "border-gate-warn/25 bg-gate-warn/10 text-gate-warn",
  HOLD: "border-border bg-secondary/60 text-muted-foreground",
  NEUTRAL: "border-border bg-secondary/60 text-muted-foreground",
};

const chip = "inline-flex items-center rounded-md border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide";
const tabCls =
  "h-8 flex-none rounded-lg border-transparent px-3.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-primary dark:data-[state=active]:text-primary-foreground dark:text-muted-foreground dark:hover:text-foreground";

function timeAgo(sec: number): string {
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  return `${Math.floor(sec / 3600)}h ago`;
}

function regimeStyle(name: string): string {
  if (name.includes("BULL")) return "border-gate-pass/25 bg-gate-pass/10 text-gate-pass";
  if (name.includes("BEAR")) return "border-gate-block/25 bg-gate-block/10 text-gate-block";
  if (name === "RANGING") return "border-gate-warn/25 bg-gate-warn/10 text-gate-warn";
  return "border-border bg-secondary/60 text-muted-foreground";
}

// ---------------------------------------------------------------------------
// Sparkline + candle chart (pure SVG, deterministic from props)
// ---------------------------------------------------------------------------

function ScoreSpark({ points }: { points: { score: number }[] }) {
  if (points.length < 2) return null;
  const w = 96;
  const h = 28;
  const step = w / (points.length - 1);
  const y = (s: number) => h / 2 - (Math.max(-100, Math.min(100, s)) / 100) * (h / 2 - 2);
  const d = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(2)},${y(p.score).toFixed(2)}`)
    .join(" ");
  const last = points[points.length - 1].score;
  const color = last > 0 ? "text-gate-pass" : last < 0 ? "text-gate-block" : "text-muted-foreground";
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={`h-7 w-24 ${color}`} aria-hidden>
      <line x1="0" y1={h / 2} x2={w} y2={h / 2} stroke="currentColor" strokeOpacity="0.25" strokeDasharray="2 3" />
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Signal card
// ---------------------------------------------------------------------------

function SignalCard({ row }: { row: DemoSignalRow }) {
  const [open, setOpen] = useState(false);
  const why = useMemo(
    () =>
      signalWhy({
        side: row.side,
        gate: row.gate,
        score: row.score,
        probability: row.probability,
        categoryScores: row.categories,
        emaStack: row.emaStack,
        rsi: row.rsi,
        atrPct: row.atrPct,
        regime: row.regime,
        riskVerdict: row.risk.verdict,
        riskRejects: row.risk.rejects,
        riskRewardNet: row.risk.plan?.riskRewardNet ?? null,
        riskBand: row.risk.riskScore?.band ?? null,
      }),
    [row],
  );
  const audit = signalAuditLines({
    strategyVersion: row.version,
    regime: row.regime,
    riskVerdict: row.risk.verdict,
    riskRejects: row.risk.rejects,
    liquidationDistancePct: row.risk.liquidationDistancePct,
    unavailable: row.unavailable,
    riskScore: row.risk.riskScore?.score ?? null,
    riskBand: row.risk.riskScore?.band ?? null,
    riskRewardNet: row.risk.plan?.riskRewardNet ?? null,
    stopBasis: row.risk.plan?.stopBasis ?? null,
  });
  const plan = row.risk.plan;
  const sideTone =
    row.side === "LONG"
      ? "bg-gate-pass"
      : row.side === "SHORT"
        ? "bg-gate-block"
        : row.side === "EXIT"
          ? "bg-gate-warn"
          : "bg-muted-foreground/30";

  return (
    <Card className="relative gap-0 overflow-hidden border-border/70 bg-card/75 py-0 transition-colors hover:border-border">
      <span className={`absolute inset-y-0 left-0 w-[3px] ${sideTone}`} aria-hidden />
      <CardHeader className="px-5 pb-3 pt-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <CardTitle className="text-[15px] font-semibold tracking-tight">{row.symbol}</CardTitle>
              <span className="text-[11px] text-muted-foreground">
                {row.exchange} · {row.timeframe}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className={`${chip} ${sideStyles[row.side]}`}>{row.side}</span>
              <span className={`${chip} ${dqChipStyles[row.gate]}`}>Gate {row.gate}</span>
              <span className={`${chip} ${row.marketType === "FUTURES" ? "border-gate-warn/25 bg-gate-warn/10 text-gate-warn" : "border-primary/25 bg-primary/10 text-primary"}`}>
                {row.marketType}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {row.history.length >= 2 && <ScoreSpark points={row.history} />}
            <div className="text-right">
              <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Score</p>
              <p className={`text-xl font-semibold leading-tight tabular-nums ${row.score > 0 ? "text-gate-pass" : row.score < 0 ? "text-gate-block" : ""}`}>
                {row.score > 0 ? "+" : ""}
                {row.score.toFixed(1)}
              </p>
            </div>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 px-5 pb-5">
        <div className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-border/60 bg-border/50 sm:grid-cols-6">
          {[
            { label: "Price", value: `$${fmtPrice(row.price)}` },
            {
              label: "24h",
              value: `${row.changePct24h >= 0 ? "+" : ""}${row.changePct24h.toFixed(2)}%`,
              cls: row.changePct24h >= 0 ? "text-gate-pass" : "text-gate-block",
            },
            { label: "P(win)*", value: `${row.probability.toFixed(0)}%` },
            { label: "RSI", value: row.rsi.toFixed(1) },
            { label: "ATR", value: `${row.atrPct.toFixed(2)}%` },
            {
              label: row.risk.riskScore?.band ? `RQS · ${row.risk.riskScore.band}` : "RQS",
              value: row.risk.riskScore?.score != null ? row.risk.riskScore.score.toFixed(0) : "—",
            },
          ].map((m) => (
            <div key={m.label} className="bg-background/50 px-3 py-2">
              <p className="text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">{m.label}</p>
              <p className={`mt-0.5 text-[13px] font-semibold tabular-nums ${m.cls ?? ""}`}>{m.value}</p>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {row.categories.map((c) => (
            <span
              key={c.category}
              className={`rounded-md border px-2 py-0.5 text-[10px] font-medium tabular-nums ${
                c.score > 0
                  ? "border-gate-pass/20 bg-gate-pass/[0.07] text-gate-pass"
                  : c.score < 0
                    ? "border-gate-block/20 bg-gate-block/[0.07] text-gate-block"
                    : "border-border bg-secondary/40 text-muted-foreground"
              }`}
            >
              {c.category} {c.score > 0 ? "+" : ""}
              {c.score.toFixed(0)}
            </span>
          ))}
          <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] text-muted-foreground">EMA {row.emaStack}</span>
          <span className={`rounded-md border px-2 py-0.5 text-[10px] font-medium ${regimeStyle(row.regime)}`}>
            {row.regime.replace(/_/g, " ")}
          </span>
          {row.basisPct != null && (
            <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
              Basis {row.basisPct >= 0 ? "+" : ""}
              {row.basisPct.toFixed(2)}%
            </span>
          )}
          {plan && (
            <>
              <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium ${row.risk.verdict === "APPROVED" ? "border-gate-pass/25 bg-gate-pass/10 text-gate-pass" : "border-gate-block/25 bg-gate-block/10 text-gate-block"}`}>
                {row.risk.verdict === "APPROVED" ? <ShieldCheck className="size-3" /> : <ShieldAlert className="size-3" />}
                Risk {row.risk.verdict}
              </span>
              <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                R:R {plan.riskRewardNet.toFixed(2)} net
              </span>
              <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                SL {fmtPrice(plan.stopLoss)} · TP {row.risk.takeProfit != null ? fmtPrice(row.risk.takeProfit) : "—"}
              </span>
            </>
          )}
          {row.unavailable.length > 0 && (
            <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] text-muted-foreground">
              {row.unavailable.length} metric{row.unavailable.length === 1 ? "" : "s"} unavailable
            </span>
          )}
        </div>

        <details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground [&::-webkit-details-marker]:hidden">
            <span className="flex items-center gap-2">
              <BrainCircuit className="size-3.5 text-primary" />
              Signal detail
              <span className="hidden font-normal text-muted-foreground/80 sm:inline">— why this signal, why not otherwise</span>
            </span>
            <ChevronDown className="size-3.5 shrink-0 transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-3 space-y-3">
            <div className="rounded-lg border border-border/60 bg-background/40 p-4">
              <p className="text-[13px] font-medium leading-5">{why.headline}</p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{why.gateReason}</p>
              <div className="mt-3 grid gap-4 sm:grid-cols-2">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-gate-pass">Supports the signal</p>
                  <ul className="mt-1.5 space-y-1 text-xs leading-5 text-muted-foreground">
                    {why.supports.length === 0 && <li>—</li>}
                    {why.supports.map((line, i) => (
                      <li key={i} className="flex gap-1.5">
                        <span className="text-gate-pass">✓</span>
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-gate-block">Contradicts / watch</p>
                  <ul className="mt-1.5 space-y-1 text-xs leading-5 text-muted-foreground">
                    {why.contradicts.length === 0 && <li>—</li>}
                    {why.contradicts.map((line, i) => (
                      <li key={i} className="flex gap-1.5">
                        <span className="text-gate-block">✗</span>
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Audit chain</p>
              <ul className="mt-2 space-y-1.5">
                {audit.map((line, i) => (
                  <li key={i} className="border-l-2 border-border/70 pl-3 font-mono text-[11px] leading-5 text-muted-foreground">
                    {line}
                  </li>
                ))}
                <li className="border-l-2 border-primary/50 pl-3 font-mono text-[11px] leading-5 text-muted-foreground">
                  {row.regimeDescription}
                </li>
              </ul>
            </div>

            {row.position && (
              <div className="grid gap-x-6 gap-y-1.5 rounded-lg border border-border/60 bg-background/40 p-4 font-mono text-[11px] text-muted-foreground sm:grid-cols-2">
                <p>Size {row.position.qty.toPrecision(4)} · Notional ${fmtQuote(row.position.notional)}</p>
                <p>
                  Risk ${fmtQuote(row.position.riskAmount)} · {row.position.riskPctOfEquity.toFixed(2)}% equity
                  {row.position.capped ? " · capped" : ""}
                </p>
                <p>
                  Stop {row.position.stopDistancePct.toFixed(2)}% · {plan?.stopBasis} anchor
                </p>
                <p>
                  {row.marketType === "FUTURES"
                    ? `Leverage ${row.position.leverage}× · Liq est ${row.risk.liquidationDistancePct?.toFixed(1) ?? "—"}%`
                    : "Spot · no liquidation"}
                </p>
              </div>
            )}

            <MarketChart candles={row.candles.slice(-120)} timeframe={row.timeframe} marketType={row.marketType} stopLoss={row.risk.plan?.stopLoss} takeProfit={row.risk.takeProfit} />
          </div>
        </details>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------

const SORT_OPTIONS: { key: SignalSortKey; label: string }[] = [
  { key: "SCORE", label: "Score magnitude" },
  { key: "RQS", label: "Risk quality" },
  { key: "NEWEST", label: "Watchlist order" },
];

function TerminalList({ rows }: { rows: DemoSignalRow[] }) {
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<SignalSortKey>("SCORE");
  const visible = useMemo(() => {
    const q = query.trim().toUpperCase();
    const filtered = q ? rows.filter((r) => r.symbol.toUpperCase().includes(q)) : [...rows];
    return filtered.sort((a, b) => {
      if (sortBy === "RQS") return (b.risk.riskScore?.score ?? -1) - (a.risk.riskScore?.score ?? -1);
      if (sortBy === "SCORE") return Math.abs(b.score) - Math.abs(a.score);
      return 0;
    });
  }, [rows, query, sortBy]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search symbol…"
            className="h-9 w-52 rounded-lg border-border/70 bg-card/60 pl-8 text-xs"
          />
        </div>
        <div className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-card/60 p-0.5">
          {SORT_OPTIONS.map((o) => (
            <Button
              key={o.key}
              size="sm"
              variant="ghost"
              onClick={() => setSortBy(o.key)}
              className={`h-8 rounded-md px-2.5 text-[11px] font-medium hover:bg-secondary/60 hover:text-foreground ${
                sortBy === o.key ? "bg-secondary text-foreground" : "text-muted-foreground"
              }`}
            >
              {o.label}
            </Button>
          ))}
        </div>
        <span className="ml-auto text-[11px] text-muted-foreground">
          {visible.length} of {rows.length} pairs
        </span>
      </div>
      {visible.length === 0 ? (
        <Card className="border-dashed border-border/70 bg-card/40 py-0">
          <CardContent className="py-10 text-center text-sm text-muted-foreground">No pair matches “{query}”.</CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {visible.map((row) => (
            <SignalCard key={row.key} row={row} />
          ))}
        </div>
      )}
    </div>
  );
}

function PaperPanel({ rows }: { rows: DemoSignalRow[] }) {
  const positions = useMemo(() => buildPaperPositions(rows), [rows]);
  const realized = 0;
  const unrealized = positions.reduce((s, p) => s + p.pnlQuote, 0);
  const margin = positions.reduce((s, p) => s + p.margin, 0);
  const equity = DEMO_STARTING_EQUITY + unrealized;
  const winners = positions.filter((p) => p.pnlQuote > 0).length;
  const openRisk = rows.reduce((s, r) => s + (r.position?.ok ? r.position.riskPctOfEquity : 0), 0);

  return (
    <div className="space-y-4">
      <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
        <CardContent className="p-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                <Wallet className="size-3.5 text-primary" /> Paper account · simulated
              </p>
              <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">${fmtQuote(equity)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Equity marked to market · starting balance ${fmtQuote(DEMO_STARTING_EQUITY)} · risk-sized simulated fills
              </p>
            </div>
            <span
              className={`rounded-lg border px-3 py-1.5 text-sm font-semibold tabular-nums ${
                unrealized >= 0
                  ? "border-gate-pass/25 bg-gate-pass/10 text-gate-pass"
                  : "border-gate-block/25 bg-gate-block/10 text-gate-block"
              }`}
            >
              {unrealized >= 0 ? "+" : ""}
              {fmtQuote(unrealized)} unrealized
            </span>
          </div>
          <div className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border/60 bg-border/50 sm:grid-cols-5">
            {[
              { label: "Realized", value: `$${fmtQuote(realized)}` },
              { label: "Open margin", value: `$${fmtQuote(margin)}` },
              { label: "Open risk", value: `${openRisk.toFixed(1)}% equity` },
              { label: "Winners", value: `${winners}/${positions.length}` },
              { label: "Open positions", value: String(positions.length) },
            ].map((m) => (
              <div key={m.label} className="bg-background/50 px-3 py-2.5">
                <p className="text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">{m.label}</p>
                <p className="mt-0.5 text-[13px] font-semibold tabular-nums">{m.value}</p>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
        <CardHeader className="flex flex-row items-center justify-between px-5 pb-4 pt-5">
          <CardTitle className="text-sm font-semibold tracking-tight">Open paper positions</CardTitle>
          <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            {positions.length} open
          </span>
        </CardHeader>
        <CardContent className="px-0 pb-2">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead className="border-y border-border/60 bg-background/40 text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Pair</th>
                  <th className="px-3 py-2.5 font-medium">Side</th>
                  <th className="px-3 py-2.5 text-right font-medium">Fill</th>
                  <th className="px-3 py-2.5 text-right font-medium">Mark</th>
                  <th className="px-3 py-2.5 text-right font-medium">Size</th>
                  <th className="px-3 py-2.5 text-right font-medium">Margin</th>
                  <th className="px-3 py-2.5 text-right font-medium">SL / TP</th>
                  <th className="px-5 py-2.5 text-right font-medium">PnL</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {positions.map((p) => (
                  <tr key={p.id} className="border-b border-border/40 transition-colors last:border-0 hover:bg-secondary/25">
                    <td className="px-5 py-2.5">
                      <span className="font-medium">{p.symbol}</span>{" "}
                      <span className="text-[10px] text-muted-foreground">{p.marketType}</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${p.side === "LONG" ? "bg-gate-pass/15 text-gate-pass" : "bg-gate-block/15 text-gate-block"}`}>
                        {p.side}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right">{fmtPrice(p.fill)}</td>
                    <td className="px-3 py-2.5 text-right">{fmtPrice(p.mark)}</td>
                    <td className="px-3 py-2.5 text-right">{p.qty.toPrecision(4)}</td>
                    <td className="px-3 py-2.5 text-right">${fmtQuote(p.margin)}</td>
                    <td className="px-3 py-2.5 text-right text-muted-foreground">
                      {fmtPrice(p.sl)} / {fmtPrice(p.tp)}
                    </td>
                    <td className={`px-5 py-2.5 text-right font-medium ${p.pnlQuote >= 0 ? "text-gate-pass" : "text-gate-block"}`}>
                      {p.pnlQuote >= 0 ? "+" : ""}
                      {fmtQuote(p.pnlQuote)} <span className="text-[10px] opacity-80">({p.pnlPct.toFixed(2)}%)</span>
                    </td>
                  </tr>
                ))}
                {positions.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-5 py-8 text-center text-muted-foreground">
                      No directional signal is tradeable in this scan.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="px-5 pb-3 pt-4 text-[11px] leading-5 text-muted-foreground">
            Slippage {positions[0]?.slippagePct != null ? `${(positions[0].slippagePct * 100).toFixed(3)}% (base, ADV fallback)` : "—"} · funding accrual and the fill ledger live in the full terminal. Paper trading is simulated — no orders, no keys.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function AdaptivePanel({ rows }: { rows: ReturnType<typeof buildAdaptiveRows> }) {
  return (
    <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
      <CardHeader className="px-5 pb-4 pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <Activity className="size-4 text-primary" /> Adaptive weights
          </CardTitle>
          <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
            adaptive-3.0.0 · 14d half-life · bounded 0.5–1.5×
          </span>
        </div>
        <p className="mt-2 max-w-3xl text-xs leading-5 text-muted-foreground">
          Grade a signal as win or loss; categories that predicted your outcomes gain weight, unreliable ones lose it.
          Evidence is decayed by age, shrunk toward the neutral prior, ramped by sample count, and gated by a continuous
          significance test — so thin evidence nudges, proven edge moves.
        </p>
      </CardHeader>
      <CardContent className="px-0 pb-2">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead className="border-y border-border/60 bg-background/40 text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
              <tr>
                <th className="px-5 py-2.5 font-medium">Scope</th>
                <th className="px-3 py-2.5 font-medium">Category</th>
                <th className="px-3 py-2.5 font-medium">Record</th>
                <th className="px-3 py-2.5 font-medium">Shrunk rate</th>
                <th className="px-3 py-2.5 font-medium">z</th>
                <th className="px-3 py-2.5 font-medium">Multiplier</th>
                <th className="px-5 py-2.5 text-right font-medium">Effect</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {rows.map((r) => (
                <tr key={r.key} className="border-b border-border/40 transition-colors last:border-0 hover:bg-secondary/25">
                  <td className="px-5 py-2.5 font-medium">
                    {r.symbol}
                    {r.stale && <span className="ml-1 text-gate-warn">(stale)</span>}
                  </td>
                  <td className="px-3 py-2.5 text-primary">{r.category}</td>
                  <td className="px-3 py-2.5 text-muted-foreground">
                    {r.wins}W/{r.losses}L
                  </td>
                  <td className={`px-3 py-2.5 font-medium ${r.rate >= 0.5 ? "text-gate-pass" : "text-gate-block"}`}>
                    {(r.rate * 100).toFixed(0)}%
                  </td>
                  <td className="px-3 py-2.5 text-muted-foreground">{r.z.toFixed(2)}</td>
                  <td className="px-3 py-2.5">
                    <span
                      className={`rounded-md border px-1.5 py-0.5 font-medium ${
                        r.multiplier > 1.02
                          ? "border-gate-pass/25 bg-gate-pass/10 text-gate-pass"
                          : r.multiplier < 0.98
                            ? "border-gate-block/25 bg-gate-block/10 text-gate-block"
                            : "border-border bg-secondary/40 text-muted-foreground"
                      }`}
                    >
                      ×{r.multiplier.toFixed(2)}
                    </span>
                  </td>
                  <td className="px-5 py-2.5 text-right text-[11px] text-muted-foreground">
                    {r.significant ? "Significant — full effect" : "Below gate — scaled effect"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

function SystemPanel() {
  const agg = useMemo(() => aggregateEvents(DEMO_EVENTS), []);
  const total = DEMO_EVENTS.length;
  const errors = DEMO_EVENTS.filter((e) => e.outcome === "ERROR").length;
  const p95 = [...DEMO_EVENTS].sort((a, b) => a.latencyMs - b.latencyMs)[Math.ceil(total * 0.95) - 1]?.latencyMs ?? 0;
  const cost = DEMO_EVENTS.reduce((s, e) => s + e.cost, 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Actions (24h)", value: String(total), icon: Layers },
          { label: "Error rate", value: `${((errors / total) * 100).toFixed(0)}%`, icon: ShieldAlert },
          { label: "P95 latency", value: `${(p95 / 1000).toFixed(2)}s`, icon: Gauge },
          { label: "Reserves used", value: String(cost), icon: Cpu },
        ].map((m) => (
          <div key={m.label} className="rounded-xl border border-border/70 bg-card/75 p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">{m.label}</p>
                <p className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">{m.value}</p>
              </div>
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-primary/15 bg-primary/10 text-primary">
                <m.icon className="size-4" />
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
          <CardHeader className="px-5 pb-3 pt-5">
            <CardTitle className="text-sm font-semibold tracking-tight">Per-kind ledger</CardTitle>
          </CardHeader>
          <CardContent className="px-0 pb-2">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[500px] text-left text-xs">
                <thead className="border-y border-border/60 bg-background/40 text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">Kind</th>
                    <th className="px-3 py-2.5 text-right font-medium">Runs</th>
                    <th className="px-3 py-2.5 text-right font-medium">Errors</th>
                    <th className="px-3 py-2.5 text-right font-medium">Avg</th>
                    <th className="px-3 py-2.5 text-right font-medium">P95</th>
                    <th className="px-5 py-2.5 text-right font-medium">Cost</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {agg.map((a) => (
                    <tr key={a.kind} className="border-b border-border/40 transition-colors last:border-0 hover:bg-secondary/25">
                      <td className="px-5 py-2.5 font-medium">{a.kind}</td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground">{a.runs}</td>
                      <td className={`px-3 py-2.5 text-right ${a.errors > 0 ? "text-gate-block" : "text-muted-foreground"}`}>{a.errors}</td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground">{(a.avgMs / 1000).toFixed(2)}s</td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground">{(a.p95Ms / 1000).toFixed(2)}s</td>
                      <td className="px-5 py-2.5 text-right text-primary">{a.cost}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
          <CardHeader className="px-5 pb-3 pt-5">
            <CardTitle className="text-sm font-semibold tracking-tight">Recent events</CardTitle>
          </CardHeader>
          <CardContent className="px-5 pb-4">
            <ul className="divide-y divide-border/50">
              {DEMO_EVENTS.slice(0, 8).map((e, i) => (
                <li key={i} className="flex items-start gap-2.5 py-2 text-[11px] first:pt-0 last:pb-0">
                  {e.outcome === "OK" ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-gate-pass" />
                  ) : (
                    <XCircle className="mt-0.5 size-3.5 shrink-0 text-gate-block" />
                  )}
                  <span className="w-16 shrink-0 pt-0.5 text-muted-foreground">{timeAgo(e.agoSec)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="mr-2 font-mono text-[10px] font-medium text-primary">{e.kind}</span>
                    <span className="text-muted-foreground">{e.detail}</span>
                  </span>
                  <span className="shrink-0 pt-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                    {(e.latencyMs / 1000).toFixed(2)}s
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function DemoTerminal() {
  const [seed, setSeed] = useState(0);
  const [scanning, setScanning] = useState(false);
  const [section, setSection] = useDeskSection();
  const navigate = useNavigate();
  const data = useMemo(() => buildDemoData(seed), [seed]);
  const spot = data.rows.filter((r) => r.marketType === "SPOT");
  const futures = data.rows.filter((r) => r.marketType === "FUTURES");
  const adaptive = useMemo(() => buildAdaptiveRows(data.feedback, data.now), [data]);

  const passed = data.rows.filter((r) => r.gate === "PASS").length;
  const directional = data.rows.filter((r) => r.side === "LONG" || r.side === "SHORT").length;
  const avgScore = data.rows.reduce((s, r) => s + Math.abs(r.score), 0) / data.rows.length;
  const scored = data.rows.filter((r) => r.risk.riskScore?.score != null);
  const avgRqs =
    scored.length > 0
      ? scored.reduce((s, r) => s + (r.risk.riskScore?.score ?? 0), 0) / scored.length
      : 0;

  const rescan = () => {
    setScanning(true);
    window.setTimeout(() => {
      setSeed((s) => s + 1);
      setScanning(false);
    }, 500);
  };

  const overviewSignals: OverviewSignal[] = useMemo(
    () =>
      data.rows.map((r) => ({
        key: r.key,
        symbol: r.symbol,
        exchange: r.exchange,
        timeframe: r.timeframe,
        marketType: r.marketType,
        side: r.side,
        score: r.score,
        gate: r.gate,
        probability: r.probability,
        riskVerdict: r.risk.verdict,
        riskRewardNet: r.risk.plan?.riskRewardNet ?? null,
        riskScore: r.risk.riskScore?.score ?? null,
      })),
    [data.rows],
  );

  const riskRows: RiskRow[] = useMemo(
    () =>
      data.rows.map((r) => ({
        key: r.key,
        symbol: r.symbol,
        exchange: r.exchange,
        timeframe: r.timeframe,
        marketType: r.marketType,
        side: r.side,
        gate: r.gate,
        riskVerdict: r.risk.verdict,
        riskRejects: r.risk.rejects,
        stopLoss: r.risk.plan?.stopLoss ?? null,
        takeProfit: r.risk.takeProfit ?? null,
        riskScore: r.risk.riskScore?.score ?? null,
        riskBand: r.risk.riskScore?.band ?? null,
        riskRewardNet: r.risk.plan?.riskRewardNet ?? null,
        stopBasis: r.risk.plan?.stopBasis ?? null,
        liquidationDistancePct: r.risk.liquidationDistancePct ?? null,
        price: r.price,
        atrPct: r.atrPct,
        unavailable: r.unavailable,
      })),
    [data.rows],
  );

  const journal: OverviewEvent[] = useMemo(
    () =>
      DEMO_EVENTS.slice(0, 6).map((e, i) => ({
        key: String(i),
        time: timeAgo(e.agoSec),
        kind: e.kind,
        detail: e.detail,
        ok: e.outcome === "OK",
        latency: `${(e.latencyMs / 1000).toFixed(2)}s`,
      })),
    [],
  );

  const paper = useMemo<OverviewPaper>(() => {
    const positions = buildPaperPositions(data.rows);
    const unrealized = positions.reduce((s, p) => s + p.pnlQuote, 0);
    const equity = DEMO_STARTING_EQUITY + unrealized;
    return {
      equity: `$${fmtQuote(equity)}`,
      unrealized: `${unrealized >= 0 ? "+" : ""}${fmtQuote(unrealized)}`,
      unrealizedTone: unrealized >= 0 ? "positive" : "negative",
      openPositions: positions.length,
      note: `Simulated · ${positions.length} open position${positions.length === 1 ? "" : "s"} · no real orders`,
    };
  }, [data.rows]);

  const stats = [
    {
      label: "Pairs scanned",
      value: String(data.rows.length),
      sub: `${spot.length} spot · ${futures.length} futures`,
      icon: Radar,
      tone: "gold" as const,
    },
    {
      label: "Gate pass",
      value: String(passed),
      sub: `${directional} directional signals`,
      icon: ShieldCheck,
      tone: "positive" as const,
    },
    {
      label: "Avg |score|",
      value: avgScore.toFixed(1),
      sub: "adaptive-weighted",
      icon: TrendingUp,
      tone: "info" as const,
    },
    {
      label: "Avg risk quality",
      value: avgRqs.toFixed(0),
      sub: `out of 100 · ${scored.length} scored plans`,
      icon: ShieldAlert,
      tone: "default" as const,
    },
  ];

  return (
    <AppShell
      active={section}
      onSelect={setSection}
      variant="demo"
      onHome={() => navigate("/")}
      context={
        <span className="inline-flex items-center gap-1.5 rounded-md border border-gate-warn/25 bg-gate-warn/10 px-2 py-1 text-[11px] text-gate-warn">
          <span aria-hidden className="size-1.5 rounded-full bg-gate-warn" />
          Demo · Seed {seed} · synthetic candles
        </span>
      }
      actions={
        <Button onClick={rescan} disabled={scanning} size="sm" className="h-8 gap-1.5 text-xs">
          {scanning ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          Scan all
        </Button>
      }
    >
      <div className="space-y-6">
        {section === "overview" && (
          <OverviewPanel
            variant="demo"
            stats={stats}
            signals={overviewSignals}
            paper={paper}
            journal={journal}
            onOpenSection={setSection}
          />
        )}

        {section === "terminal" && (
          <div className="space-y-5">
            <PageIntro
              kicker="Market terminal"
              title="Instruments, chart and signal detail"
              description={`${DEMO_SPECS.length} synthetic pairs across spot and futures. Filter by market type, exchange and timeframe, then read the chart, gate decision and risk plan for the selected instrument.`}
            />
            <MarketWorkspace rows={data.rows} />
          </div>
        )}

        {section === "signals" && (
          <div className="space-y-5">
            <PageIntro
              kicker="Signals"
              title="Signal ledger"
              description="Every scanned pair with direction, score, gate status and risk verdict. Expand a card for supporting factors, contradicting factors, audit chain and chart."
            />
            <Tabs defaultValue="spot" className="space-y-5">
              <TabsList className="h-auto w-full flex-wrap justify-start gap-1 rounded-lg border border-border bg-card p-1 sm:w-fit">
                <TabsTrigger value="spot" className={tabCls}>
                  Spot
                  <span className="ml-1 rounded bg-secondary px-1.5 text-[10px] tabular-nums">{spot.length}</span>
                </TabsTrigger>
                <TabsTrigger value="futures" className={tabCls}>
                  Futures
                  <span className="ml-1 rounded bg-secondary px-1.5 text-[10px] tabular-nums">{futures.length}</span>
                </TabsTrigger>
              </TabsList>
              <TabsContent value="spot" className="space-y-4">
                <TerminalList rows={spot} />
              </TabsContent>
              <TabsContent value="futures" className="space-y-4">
                <p className="max-w-3xl text-xs leading-5 text-muted-foreground">
                  Futures adds funding, open interest and positioning where the venue exposes them.
                  Missing metrics render unavailable and are excluded from scoring, never scored as 0.
                </p>
                <TerminalList rows={futures} />
              </TabsContent>
            </Tabs>
          </div>
        )}

        {section === "research" && (
          <div className="space-y-5">
            <PageIntro
              kicker="Research & intelligence"
              title="Adaptive weights and model validation"
              description="How past graded outcomes change category weights, and the validation status of trained models. Evidence is decayed by age and shrunk toward the neutral prior."
            />
            <ResearchPanel
              models={[]}
              note="Demo mode has no trained models. The gate uses a heuristic win-probability estimate, marked P(win)* in the terminal — it is not a validated machine-learning probability."
            />
            <AdaptivePanel rows={adaptive} />
          </div>
        )}

        {section === "portfolio" && (
          <div className="space-y-5">
            <PageIntro
              kicker="Portfolio · paper trading"
              title="Paper portfolio"
              description="Simulated risk-sized fills derived from the current scan. No orders are sent and no exchange keys are used."
            />
            <PaperPanel rows={data.rows} />
          </div>
        )}

        {section === "risk" && (
          <div className="space-y-5">
            <PageIntro
              kicker="Risk & performance"
              title="Risk plans and quality"
              description="Position risk, stop-loss and take-profit levels, net risk/reward and risk quality from the engine's risk assessment."
            />
            <RiskPanel rows={riskRows} />
          </div>
        )}

        {section === "system" && (
          <div className="space-y-5">
            <PageIntro
              kicker="System health"
              title="Action ledger"
              description="Sample observability ledger: every scan, analysis, model training and paper action records outcome, duration and cost. Demo rows mirror the live ledger shape."
            />
            <SystemPanel />
          </div>
        )}

        {section === "settings" && (
          <div className="space-y-5">
            <PageIntro
              kicker="Settings"
              title="Session and data notes"
              description="Account, environment and data-handling notes for this SignalDesk session."
            />
            <SettingsPanel variant="demo" watchlistCount={data.rows.length} onHome={() => navigate("/")} />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card/50 px-4 py-3">
          <p className="max-w-4xl text-[11px] leading-5 text-muted-foreground">
            <span className="font-medium text-gate-warn">Demo mode — honest by design.</span> Candles
            are deterministic synthetic series, not live exchange data. P(win)* is a heuristic gate
            estimate, not a validated ML probability. With a Convex deployment this same interface
            reads live scans, paper fills, the model registry and the observability ledger.
          </p>
          <span className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-faint">
            <FlaskConical className="size-3.5" /> Synthetic data
          </span>
        </div>
      </div>
    </AppShell>
  );
}

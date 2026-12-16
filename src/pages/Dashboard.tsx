// SignalDesk live terminal — produced by Mohammad Mahdi Soltani Kiyan
// Reads and writes live data through Convex (watchlist, signals, adaptive
// weights, paper trading, ML registry, observability ledger).
import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useAction } from "convex/react";
import { toast } from "sonner";
import { useNavigate } from "react-router";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { EXCHANGES, TIMEFRAMES, supportsFutures, type ExchangeName } from "@/convex/exchanges";
import {
  adaptiveMultiplierInfo,
  shrunkWinRate,
  type AdaptiveWeights,
} from "@/engine/adaptive";
import type { Category } from "@/engine/weightConfig";
import { ema, vwapSeries } from "@/engine/indicators";
import {
  SIGNAL_SORT_OPTIONS,
  chartScale,
  signalAuditLines,
  signalWhy,
  sortWatchlistBySignals,
  type SignalSortKey,
} from "@/engine/terminal";
import { useNowMs } from "@/hooks/use-now";
import { useAuth } from "@/hooks/use-auth";
import { AppShell } from "@/components/layout/AppShell";
import { PageIntro } from "@/components/dashboard/PageIntro";
import { OverviewPanel } from "@/components/dashboard/OverviewPanel";
import { RiskPanel, type RiskRow } from "@/components/dashboard/RiskPanel";
import { ResearchPanel, type ModelRow } from "@/components/dashboard/ResearchPanel";
import { SettingsPanel } from "@/components/dashboard/SettingsPanel";
import type { StatCardProps } from "@/components/dashboard/StatCard";
import { SignalLedger, type LedgerSignal } from "@/components/signals/SignalLedger";
import { useDeskSection } from "@/hooks/use-desk-section";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
  LogOut,
  Plus,
  Radar,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  TrendingUp,
  Wallet,
  XCircle,
} from "lucide-react";
import type { Doc } from "@/convex/_generated/dataModel";
import { fetchMarketCandles, fetchMarketQuote, getMarketApiBaseUrl } from "@/lib/market-api";

type WatchlistItem = Doc<"watchlist">;
type Signal = Doc<"signals">;
type AdaptiveRow = Doc<"adaptiveWeights">;
type Analysis = Doc<"aiAnalyses">;
type MlModel = Doc<"mlModels">;

type LiveQuoteView = { key: string; symbol: string; exchange: string; sourceExchange?: string; marketType: "SPOT" | "FUTURES"; available: boolean; price?: number; changePct24h?: number; observedAt?: number; };

// Walk-forward outcome persisted as v.any() — read defensively (Phase 7).
interface WalkForwardView {
  status?: "APPLIED" | "NOT_JUSTIFIED";
  reason?: string | null;
  result?: {
    pooledAuc?: number | null;
    pooledPrAuc?: number | null;
    pooledBrier?: number | null;
    folds?: { fold: number; testAuc: number | null }[];
  };
}
interface MetricsView {
  rocAuc?: number | null;
  prAuc?: number | null;
  brier?: number | null;
  precisionRecallF1?: { precision?: number | null; recall?: number | null; f1?: number | null } | null;
}
interface CalibrationView {
  status?: "APPLIED" | "NOT_JUSTIFIED";
  reason?: string | null;
  oofRows?: number;
  oofBrierBefore?: number | null;
  oofBrierAfter?: number | null;
}
// Phase 3 data-quality report is persisted as a JSON string — read defensively.
function dataQualityView(raw: string | undefined): { quality: string } | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as { quality?: unknown };
    return typeof r?.quality === "string" ? { quality: r.quality } : null;
  } catch {
    return null;
  }
}

const dqChipStyles: Record<string, string> = {
  GOOD: "border-gate-pass/25 bg-gate-pass/10 text-gate-pass",
  DEGRADED: "border-gate-warn/25 bg-gate-warn/10 text-gate-warn",
  BAD: "border-gate-block/25 bg-gate-block/10 text-gate-block",
};

const gateStyles: Record<string, string> = {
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

const chip =
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide";

const tabCls =
  "h-8 flex-none rounded-lg border-transparent px-3.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-primary dark:data-[state=active]:text-primary-foreground dark:text-muted-foreground dark:hover:text-foreground";

function fmtPrice(p: number): string {
  if (p >= 1000) return p.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (p >= 1) return p.toFixed(2);
  return p.toPrecision(4);
}

function fmtQuote(q: number | null | undefined): string {
  if (q == null || !Number.isFinite(q)) return "—";
  const sign = q < 0 ? "−" : "";
  const abs = Math.abs(q);
  if (abs >= 1000) return `${sign}${abs.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (abs >= 1) return `${sign}${abs.toFixed(2)}`;
  return `${sign}${abs.toPrecision(4)}`;
}

function timeAgo(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const regimeStyle = (name: string): string => {
  if (name.includes("BULL")) return "border-gate-pass/25 bg-gate-pass/10 text-gate-pass";
  if (name.includes("BEAR")) return "border-gate-block/25 bg-gate-block/10 text-gate-block";
  if (name === "RANGING") return "border-gate-warn/25 bg-gate-warn/10 text-gate-warn";
  return "border-border bg-secondary/60 text-muted-foreground";
};

const riskBandStyle = (band: string): string => {
  if (band === "STRONG") return "border-gate-pass/25 bg-gate-pass/10 text-gate-pass";
  if (band === "UNACCEPTABLE") return "border-gate-block/25 bg-gate-block/10 text-gate-block";
  if (band === "WEAK") return "border-gate-warn/25 bg-gate-warn/10 text-gate-warn";
  return "border-border bg-secondary/60 text-muted-foreground";
};

// ---------- Add-form ----------
function AddSymbolForm({ disabled }: { disabled?: boolean }) {
  const add = useMutation(api.signals.addWatchlist);
  const [symbol, setSymbol] = useState("BTC/USDT");
  const [marketType, setMarketType] = useState<"SPOT" | "FUTURES">("SPOT");
  const [exchange, setExchange] = useState<string>("binance");
  const [timeframe, setTimeframe] = useState<string>("1h");
  const [busy, setBusy] = useState(false);

  const exchangeOptions = EXCHANGES.filter(
    (x) => marketType === "SPOT" || supportsFutures(x),
  );
  const effectiveExchange = exchangeOptions.includes(exchange as (typeof EXCHANGES)[number])
    ? exchange
    : exchangeOptions[0];

  const submit = async () => {
    setBusy(true);
    try {
      await add({
        symbol,
        exchange: effectiveExchange as (typeof EXCHANGES)[number],
        timeframe: timeframe as (typeof TIMEFRAMES)[number],
        marketType,
      });
      toast.success(`${symbol.toUpperCase()} added to ${marketType.toLowerCase()} watchlist`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to add symbol");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      <div className="relative sm:w-48">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={symbol}
          onChange={(e) => setSymbol(e.target.value.toUpperCase())}
          placeholder="BTC/USDT"
          className="h-9 rounded-lg border-border/70 bg-background/40 pl-8 text-xs"
        />
      </div>
      <Select value={marketType} onValueChange={(v) => setMarketType(v as "SPOT" | "FUTURES")}>
        <SelectTrigger className="h-9 rounded-lg border-border/70 bg-background/40 text-xs sm:w-32">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="SPOT" className="text-xs">
            Spot
          </SelectItem>
          <SelectItem value="FUTURES" className="text-xs">
            Futures
          </SelectItem>
        </SelectContent>
      </Select>
      <Select value={effectiveExchange} onValueChange={setExchange}>
        <SelectTrigger className="h-9 rounded-lg border-border/70 bg-background/40 text-xs sm:w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {exchangeOptions.map((x) => (
            <SelectItem key={x} value={x} className="text-xs">
              {x}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={timeframe} onValueChange={setTimeframe}>
        <SelectTrigger className="h-9 rounded-lg border-border/70 bg-background/40 text-xs sm:w-24">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {TIMEFRAMES.map((t) => (
            <SelectItem key={t} value={t} className="text-xs">
              {t}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        onClick={submit}
        disabled={busy || disabled}
        className="h-9 gap-1.5 rounded-lg text-xs shadow-lg shadow-primary/15"
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
        Add pair
      </Button>
    </div>
  );
}

// ---------- Score sparkline ----------
function ScoreSpark({ points }: { points: { score: number }[] }) {
  if (points.length < 2) return null;
  const w = 96;
  const h = 28;
  const step = w / (points.length - 1);
  const y = (score: number) =>
    h / 2 - (Math.max(-100, Math.min(100, score)) / 100) * (h / 2 - 2);
  const d = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(2)},${y(p.score).toFixed(2)}`)
    .join(" ");
  const last = points[points.length - 1].score;
  const color = last > 0 ? "text-gate-pass" : last < 0 ? "text-gate-block" : "text-muted-foreground";
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={`h-7 w-24 ${color}`} aria-hidden>
      <line
        x1="0"
        y1={h / 2}
        x2={w}
        y2={h / 2}
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeDasharray="2 3"
        strokeWidth="1"
      />
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

// ---------- Signal card ----------
function SignalCard({
  item,
  signal,
  analysis,
  model,
  history,
  scanning,
  analyzing,
  training,
  paperBusy,
  hasModel,
  onScan,
  onAnalyze,
  onTrain,
  onPaper,
  onRemove,
  onFeedback,
}: {
  item: WatchlistItem;
  signal?: Signal;
  analysis?: Analysis;
  model?: MlModel;
  history?: { score: number; probability: number }[];
  scanning: boolean;
  analyzing: boolean;
  training: boolean;
  paperBusy: boolean;
  hasModel: boolean;
  onScan: () => void;
  onAnalyze: () => void;
  onTrain: () => void;
  onPaper: () => void;
  onRemove: () => void;
  onFeedback: (outcome: "win" | "loss") => void;
}) {
  const canFeedback = signal && signal.side !== "NEUTRAL" && !signal.feedback;
  const canPaper = signal && (signal.side === "LONG" || signal.side === "SHORT");
  const dq = signal ? dataQualityView(signal.dataQuality) : null;

  // Model artifact views (persisted as v.any() — read defensively, Phase 6/7).
  const mv: MetricsView = (model?.metrics as MetricsView) ?? {};
  const wfv: WalkForwardView | undefined = model?.walkForward as WalkForwardView | undefined;
  const cal = model?.calibration as CalibrationView | undefined;

  const sideTone =
    signal?.side === "LONG"
      ? "bg-gate-pass"
      : signal?.side === "SHORT"
        ? "bg-gate-block"
        : signal?.side === "EXIT"
          ? "bg-gate-warn"
          : "bg-muted-foreground/30";

  const why = signal ? signalWhy(signal) : null;

  return (
    <Card className="relative gap-0 overflow-hidden border-border/70 bg-card/75 py-0 transition-colors hover:border-border">
      <span className={`absolute inset-y-0 left-0 w-[3px] ${sideTone}`} aria-hidden />
      <CardHeader className="px-5 pb-3 pt-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <CardTitle className="text-[15px] font-semibold tracking-tight">
                {item.symbol}
              </CardTitle>
              <span className="text-[11px] text-muted-foreground">
                {item.exchange} · {item.timeframe}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span
                className={`${chip} ${
                  (item.marketType ?? "SPOT") === "FUTURES"
                    ? "border-gate-warn/25 bg-gate-warn/10 text-gate-warn"
                    : "border-primary/25 bg-primary/10 text-primary"
                }`}
              >
                {item.marketType ?? "SPOT"}
              </span>
              {signal && (
                <>
                  <span className={`${chip} ${sideStyles[signal.side]}`}>{signal.side}</span>
                  <span className={`${chip} ${gateStyles[signal.gate]}`}>Gate {signal.gate}</span>
                  {signal.feedback && (
                    <span
                      className={`${chip} ${
                        signal.feedback === "win"
                          ? "border-gate-pass/25 bg-gate-pass/10 text-gate-pass"
                          : "border-gate-block/25 bg-gate-block/10 text-gate-block"
                      }`}
                    >
                      {signal.feedback === "win" ? "Win" : "Loss"}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">
            {(history?.length ?? 0) >= 2 && <ScoreSpark points={history!} />}
            {signal && (
              <div className="text-right">
                <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                  Score
                </p>
                <p
                  className={`text-xl font-semibold leading-tight tabular-nums ${
                    signal.score > 0
                      ? "text-gate-pass"
                      : signal.score < 0
                        ? "text-gate-block"
                        : ""
                  }`}
                >
                  {signal.score > 0 ? "+" : ""}
                  {signal.score.toFixed(1)}
                </p>
              </div>
            )}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={onScan}
            disabled={scanning}
            className="h-8 gap-1.5 rounded-lg border-border/70 bg-background/40 text-[11px]"
          >
            {scanning ? <Loader2 className="size-3.5 animate-spin" /> : <Radar className="size-3.5" />}
            Scan
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={onAnalyze}
            disabled={analyzing || !signal}
            className="h-8 gap-1.5 rounded-lg border-border/70 bg-background/40 text-[11px]"
          >
            {analyzing ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <BrainCircuit className="size-3.5" />
            )}
            AI note
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={onTrain}
            disabled={training}
            className="h-8 gap-1.5 rounded-lg border-border/70 bg-background/40 text-[11px]"
          >
            {training ? <Loader2 className="size-3.5 animate-spin" /> : <Cpu className="size-3.5" />}
            {hasModel ? "Retrain" : "Train"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={onPaper}
            disabled={paperBusy || !canPaper}
            title={
              canPaper
                ? "Open a paper position from this signal"
                : "Only LONG/SHORT signals can be paper-traded"
            }
            className="h-8 gap-1.5 rounded-lg border-border/70 bg-background/40 text-[11px]"
          >
            {paperBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Wallet className="size-3.5" />}
            Paper
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={onRemove}
            title="Remove from watchlist"
            className="h-8 rounded-lg px-2 text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-3 px-5 pb-5">
        {!signal ? (
          <p className="rounded-lg border border-dashed border-border/70 bg-background/30 px-4 py-5 text-center text-xs text-muted-foreground">
            No scan yet. Hit Scan to pull live data and score this pair.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-border/60 bg-border/50 sm:grid-cols-6">
              {[
                { label: "Price", value: `$${fmtPrice(signal.price)}` },
                {
                  label: "24h",
                  value: `${signal.priceChangePct24h >= 0 ? "+" : ""}${signal.priceChangePct24h.toFixed(2)}%`,
                  cls: signal.priceChangePct24h >= 0 ? "text-gate-pass" : "text-gate-block",
                },
                // Never imply a proven probability: the asterisk marks the
                // heuristic blend or an unvalidated model output. The exact
                // status is stated in Signal detail (gate line).
                { label: "P(win)*", value: `${signal.probability.toFixed(0)}%` },
                { label: "RSI", value: signal.rsi.toFixed(1) },
                { label: "ATR", value: `${signal.atrPct.toFixed(2)}%` },
                {
                  label: signal.riskBand ? `RQS · ${signal.riskBand}` : "RQS",
                  value: signal.riskScore != null ? signal.riskScore.toFixed(0) : "—",
                },
              ].map((m) => (
                <div key={m.label} className="bg-background/50 px-3 py-2">
                  <p className="text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
                    {m.label}
                  </p>
                  <p className={`mt-0.5 text-[13px] font-semibold tabular-nums ${m.cls ?? ""}`}>
                    {m.value}
                  </p>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {signal.categoryScores.map((c) => (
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
              <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] text-muted-foreground">
                EMA {signal.emaStack}
              </span>
              {signal.regime && (
                <span
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-medium ${regimeStyle(signal.regime)}`}
                >
                  {signal.regime.replace(/_/g, " ")}
                </span>
              )}
              {dq && (
                <span
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-medium ${
                    dqChipStyles[dq.quality] ?? "border-border bg-secondary/40 text-muted-foreground"
                  }`}
                >
                  DQ {dq.quality}
                </span>
              )}
              {signal.basisPct != null && (
                <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                  Basis {signal.basisPct >= 0 ? "+" : ""}
                  {signal.basisPct.toFixed(2)}%
                </span>
              )}
              {signal.riskVerdict && (
                <span
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium ${
                    signal.riskVerdict === "APPROVED"
                      ? "border-gate-pass/25 bg-gate-pass/10 text-gate-pass"
                      : "border-gate-block/25 bg-gate-block/10 text-gate-block"
                  }`}
                >
                  {signal.riskVerdict === "APPROVED" ? (
                    <ShieldCheck className="size-3" />
                  ) : (
                    <ShieldAlert className="size-3" />
                  )}
                  Risk {signal.riskVerdict}
                </span>
              )}
              {signal.riskBand && (
                <span
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-medium ${riskBandStyle(signal.riskBand)}`}
                >
                  RQS {signal.riskScore != null ? signal.riskScore.toFixed(0) : "—"} ·{" "}
                  {signal.riskBand}
                </span>
              )}
              {signal.riskRewardNet != null && (
                <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                  R:R {signal.riskRewardNet.toFixed(2)} net
                </span>
              )}
              {(signal.stopLoss != null || signal.takeProfit != null) && (
                <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                  SL {signal.stopLoss != null ? fmtPrice(signal.stopLoss) : "—"} · TP{" "}
                  {signal.takeProfit != null ? fmtPrice(signal.takeProfit) : "—"}
                </span>
              )}
              {signal.liquidationDistancePct != null && (
                <span
                  className="rounded-md border border-gate-warn/25 bg-gate-warn/10 px-2 py-0.5 text-[10px] tabular-nums text-gate-warn"
                  title="LIQUIDATION_ESTIMATE — linear isolated-margin approximation (~1/leverage), not a venue liquidation price; true distance is shorter (maintenance margin > 0)"
                >
                  Liq est {signal.liquidationDistancePct.toFixed(1)}%
                </span>
              )}
              {signal.unavailable && signal.unavailable.length > 0 && (
                <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] text-muted-foreground">
                  {signal.unavailable.length} metric{signal.unavailable.length === 1 ? "" : "s"}{" "}
                  unavailable
                </span>
              )}
            </div>

            <details className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:border-border hover:text-foreground [&::-webkit-details-marker]:hidden">
                <span className="flex items-center gap-2">
                  <BrainCircuit className="size-3.5 text-primary" />
                  Signal detail
                  <span className="hidden font-normal text-muted-foreground/80 sm:inline">
                    — why this signal, why not otherwise
                  </span>
                </span>
                <ChevronDown className="size-3.5 shrink-0 transition-transform group-open:rotate-180" />
              </summary>
              <div className="mt-3 space-y-3">
                {why && (
                  <div className="rounded-lg border border-border/60 bg-background/40 p-4">
                    <p className="text-[13px] font-medium leading-5">{why.headline}</p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      {why.gateReason}
                    </p>
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-gate-pass">
                          Supports the signal
                        </p>
                        <ul className="mt-1.5 space-y-1 text-xs leading-5 text-muted-foreground">
                          {why.supports.length === 0 && <li>—</li>}
                          {why.supports.map((line, i) => (
                            <li key={`sup-${i}`} className="flex gap-1.5">
                              <span className="text-gate-pass">✓</span>
                              <span>{line}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-gate-block">
                          Contradicts / watch
                        </p>
                        <ul className="mt-1.5 space-y-1 text-xs leading-5 text-muted-foreground">
                          {why.contradicts.length === 0 && <li>—</li>}
                          {why.contradicts.map((line, i) => (
                            <li key={`con-${i}`} className="flex gap-1.5">
                              <span className="text-gate-block">✗</span>
                              <span>{line}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </div>
                )}

                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    Audit chain
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {signalAuditLines(signal).map((line, i) => (
                      <li
                        key={`audit-${i}`}
                        className="border-l-2 border-border/70 pl-3 font-mono text-[11px] leading-5 text-muted-foreground"
                      >
                        {line}
                      </li>
                    ))}
                    {signal.reasons.map((r, i) => (
                      <li
                        key={`reason-${i}`}
                        className="border-l-2 border-primary/50 pl-3 font-mono text-[11px] leading-5 text-muted-foreground"
                      >
                        {r}
                      </li>
                    ))}
                    <li className="border-l-2 border-border/50 pl-3 text-[11px] leading-5 text-muted-foreground">
                      Scanned {timeAgo(signal.createdAt)}
                    </li>
                  </ul>
                </div>

                {item._id && (
                  <TerminalChartSection
                    symbol={item.symbol}
                    exchange={item.exchange}
                    timeframe={item.timeframe}
                    marketType={item.marketType ?? "SPOT"}
                    stopLoss={signal.stopLoss}
                    takeProfit={signal.takeProfit}
                  />
                )}

                {model && (
                  <div className="rounded-lg border border-border/60 bg-background/40 p-4">
                    <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-primary">
                      <FlaskConical className="size-3.5" />
                      Model · {model.modelVersion} · {model.algorithm} · trained{" "}
                      {timeAgo(model.trainedAt)}
                    </p>
                    <p className="font-mono text-[11px] leading-5 text-muted-foreground">
                      Split AUC {mv.rocAuc != null ? mv.rocAuc.toFixed(3) : "—"} · PR{" "}
                      {mv.prAuc != null ? mv.prAuc.toFixed(3) : "—"} · Brier{" "}
                      {mv.brier != null ? mv.brier.toFixed(3) : "—"} · τ {model.threshold.toFixed(2)}
                    </p>
                    <p className="font-mono text-[11px] leading-5 text-muted-foreground">
                      {wfv?.status === "APPLIED"
                        ? `Walk-forward OOF AUC ${
                            wfv.result?.pooledAuc != null
                              ? wfv.result.pooledAuc.toFixed(3)
                              : "—"
                          } · ${wfv.result?.folds?.length ?? 0} folds`
                        : `Walk-forward: ${wfv?.reason ?? "not justified"}`}
                    </p>
                    {cal?.status === "APPLIED" && (
                      <p className="font-mono text-[11px] leading-5 text-muted-foreground">
                        Calibrated OOF Brier{" "}
                        {cal.oofBrierBefore != null ? cal.oofBrierBefore.toFixed(3) : "—"} →{" "}
                        {cal.oofBrierAfter != null ? cal.oofBrierAfter.toFixed(3) : "—"} (
                        {cal.oofRows ?? 0} rows)
                      </p>
                    )}
                  </div>
                )}

                {analysis && (
                  <div className="rounded-lg border border-primary/20 bg-primary/[0.05] p-4">
                    <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-primary">
                      <BrainCircuit className="size-3.5" />
                      AI note · {analysis.model} · {timeAgo(analysis.createdAt)}
                    </p>
                    <pre className="whitespace-pre-wrap font-sans text-xs leading-5 text-foreground/90">
                      {analysis.summary}
                    </pre>
                  </div>
                )}

                {canFeedback && (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5">
                    <span className="text-xs text-muted-foreground">Grade this signal:</span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onFeedback("win")}
                      className="h-7 gap-1.5 rounded-lg border-gate-pass/40 text-[11px] text-gate-pass hover:bg-gate-pass/10"
                    >
                      <ThumbsUp className="size-3" /> Win
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onFeedback("loss")}
                      className="h-7 gap-1.5 rounded-lg border-gate-block/40 text-[11px] text-gate-block hover:bg-gate-block/10"
                    >
                      <ThumbsDown className="size-3" /> Loss
                    </Button>
                  </div>
                )}
              </div>
            </details>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// ---------- Terminal list ----------
function TerminalList({
  marketType,
  items,
  signals,
  analyses,
  models,
  history,
  scanningIds,
  analyzingIds,
  trainingIds,
  paperIds,
  onScan,
  onAnalyze,
  onTrain,
  onPaper,
  onFeedback,
  onRemove,
}: {
  marketType: "SPOT" | "FUTURES";
  items: WatchlistItem[];
  signals: Map<string, Signal>;
  analyses: Map<string, Analysis>;
  models: Map<string, MlModel>;
  history: Map<string, { score: number; probability: number }[]>;
  scanningIds: Set<string>;
  analyzingIds: Set<string>;
  trainingIds: Set<string>;
  paperIds: Set<string>;
  onScan: (id: Id<"watchlist">) => void;
  onAnalyze: (symbol: string, exchange: string, timeframe: string, marketType: string, id: string) => void;
  onTrain: (symbol: string, exchange: string, timeframe: string, marketType: string, id: string) => void;
  onPaper: (
    signal: Signal,
    item: { symbol: string; exchange: string; timeframe: string; marketType?: "SPOT" | "FUTURES" },
  ) => void;
  onFeedback: (signalId: Id<"signals">, outcome: "win" | "loss") => void;
  onRemove: (id: Id<"watchlist">) => void;
}) {
  const scoped = items.filter((i) => (i.marketType ?? "SPOT") === marketType);
  const [sortBy, setSortBy] = useState<SignalSortKey>("NEWEST");
  const [query, setQuery] = useState("");
  const signalOf = useCallback(
    (item: WatchlistItem) =>
      signals.get(
        `${item.symbol}|${item.exchange}|${item.timeframe}|${item.marketType ?? "SPOT"}`,
      ),
    [signals],
  );
  const visible = useMemo(() => {
    const q = query.trim().toUpperCase();
    const filtered = q ? scoped.filter((i) => i.symbol.toUpperCase().includes(q)) : scoped;
    return sortWatchlistBySignals(filtered, signalOf, sortBy);
  }, [scoped, query, signalOf, sortBy]);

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
        <Select value={sortBy} onValueChange={(v) => setSortBy(v as SignalSortKey)}>
          <SelectTrigger className="h-9 w-48 rounded-lg border-border/70 bg-card/60 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SIGNAL_SORT_OPTIONS.map((o) => (
              <SelectItem key={o.key} value={o.key} className="text-xs">
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="ml-auto text-[11px] text-muted-foreground">
          {visible.length} of {scoped.length} pair{scoped.length === 1 ? "" : "s"}
        </span>
      </div>

      {marketType === "FUTURES" && (
        <p className="max-w-3xl text-xs leading-5 text-muted-foreground">
          Futures adds funding, open interest and positioning where the venue exposes them. Missing
          metrics render unavailable and are excluded from scoring, never scored as 0. MEXC/KuCoin
          futures show that fallback.
        </p>
      )}

      {scoped.length === 0 ? (
        <Card className="border-dashed border-border/70 bg-card/40 py-0">
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No {marketType.toLowerCase()} pairs on the watchlist yet. Add one above and scan it.
          </CardContent>
        </Card>
      ) : visible.length === 0 ? (
        <Card className="border-dashed border-border/70 bg-card/40 py-0">
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No pair matches “{query}”.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4">
          {visible.map((item) => {
            const key = `${item.symbol}|${item.exchange}|${item.timeframe}|${item.marketType ?? "SPOT"}`;
            const signal = signals.get(key);
            return (
              <SignalCard
                key={item._id}
                item={item}
                signal={signal}
                analysis={analyses.get(key)}
                model={models.get(key)}
                history={history.get(key)}
                scanning={scanningIds.has(item._id)}
                analyzing={analyzingIds.has(item._id)}
                training={trainingIds.has(item._id)}
                paperBusy={paperIds.has(item._id)}
                hasModel={models.has(key)}
                onScan={() => onScan(item._id)}
                onAnalyze={() =>
                  onAnalyze(
                    item.symbol,
                    item.exchange,
                    item.timeframe,
                    item.marketType ?? "SPOT",
                    item._id,
                  )
                }
                onTrain={() =>
                  onTrain(
                    item.symbol,
                    item.exchange,
                    item.timeframe,
                    item.marketType ?? "SPOT",
                    item._id,
                  )
                }
                onPaper={() => {
                  if (signal) onPaper(signal, item);
                }}
                onRemove={() => onRemove(item._id)}
                onFeedback={(outcome) => {
                  if (signal) onFeedback(signal._id, outcome);
                }}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- Adaptive weights panel ----------
function AdaptivePanel({ rows }: { rows: AdaptiveRow[] }) {
  // Render-safe wall-clock (purity rule) — also re-renders staleness markers.
  const nowMs = useNowMs();
  const view = useMemo(() => {
    const weights: AdaptiveWeights = {};
    for (const r of rows) {
      weights[`${r.symbol}|${r.category}`] = {
        win: r.wins,
        loss: r.losses,
        lastUpdatedAtMs: r.lastUpdatedAt,
      };
    }
    return rows
      .filter((r) => r.wins + r.losses > 0)
      .map((r) => {
        const stat = { win: r.wins, loss: r.losses, lastUpdatedAtMs: r.lastUpdatedAt };
        const info = adaptiveMultiplierInfo(
          weights,
          r.symbol,
          r.category as Category,
          nowMs,
        );
        return {
          id: r._id,
          symbol: r.symbol,
          exchange: r.exchange,
          timeframe: "",
          marketType: r.marketType ?? "SPOT",
          category: r.category,
          wins: r.wins,
          losses: r.losses,
          rate: shrunkWinRate(stat, nowMs),
          multiplier: info.multiplier,
          z: info.z,
          significant: info.significant,
          stale:
            r.lastUpdatedAt !== undefined && nowMs - r.lastUpdatedAt > 14 * 24 * 3_600_000,
        };
      })
      .sort((a, b) => Math.abs(b.multiplier - 1) - Math.abs(a.multiplier - 1));
  }, [rows, nowMs]);

  const learned = view;
  return (
    <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
      <CardHeader className="px-5 pb-4 pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm font-semibold tracking-tight">
            <Activity className="size-4 text-primary" /> Adaptive weights
          </CardTitle>
          <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
            adaptive-2.0.0 · 14d half-life · bounded 0.5–1.5×
          </span>
        </div>
        <p className="mt-2 max-w-3xl text-xs leading-5 text-muted-foreground">
          Grade a signal as win or loss; categories that predicted your outcomes gain weight,
          unreliable ones lose it. Evidence is decayed by age, shrunk toward the neutral prior,
          ramped by sample count, and gated by a continuous significance test — so thin evidence
          nudges, proven edge moves.
        </p>
      </CardHeader>
      <CardContent className="px-0 pb-2">
        {learned.length === 0 ? (
          <p className="px-5 pb-4 text-xs leading-5 text-muted-foreground">
            No feedback recorded yet. Grade signals as win/loss and categories that predict your
            outcomes get boosted toward 1.5x while unreliable ones get damped toward 0.5x.
            Evidence shrinks continuously toward the neutral prior and decays with a 14-day
            half-life, so stale feedback fades instead of counting like yesterday's.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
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
                {learned.map((r) => (
                  <tr
                    key={r.id}
                    className="border-b border-border/40 transition-colors last:border-0 hover:bg-secondary/25"
                  >
                    <td className="px-5 py-2.5">
                      <span className="font-medium">{r.symbol}</span>{" "}
                      <span className="text-[10px] text-muted-foreground">
                        {r.exchange} · {r.marketType.toLowerCase()}
                      </span>
                      {r.stale && <span className="ml-1 text-gate-warn">(stale)</span>}
                    </td>
                    <td className="px-3 py-2.5 text-primary">{r.category}</td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      {r.wins}W/{r.losses}L
                    </td>
                    <td
                      className={`px-3 py-2.5 font-medium ${
                        r.rate >= 0.5 ? "text-gate-pass" : "text-gate-block"
                      }`}
                    >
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
        )}
      </CardContent>
    </Card>
  );
}

// ---------- Chart section (live candles via Convex action) ----------
const CHART_W = 720;
const CHART_H = 200;
const VOLUME_H = 32;

function TerminalChartSection({
  symbol,
  exchange,
  timeframe,
  marketType,
  stopLoss,
  takeProfit,
}: {
  symbol: string;
  exchange: string;
  timeframe: string;
  marketType: "SPOT" | "FUTURES";
  stopLoss?: number | null;
  takeProfit?: number | null;
}) {
  const getCandles = useAction(api.signals.getCandlesAction);
  const marketApiBaseUrl = getMarketApiBaseUrl();
  const [data, setData] = useState<
    { time: number; open: number; high: number; low: number; close: number; volume: number }[] | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const rows = marketApiBaseUrl
        ? await fetchMarketCandles(marketApiBaseUrl, { symbol, exchange, marketType }, timeframe)
        : await getCandles({ symbol, exchange, timeframe, marketType });
      setData(rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Chart data failed");
    } finally {
      setBusy(false);
    }
  }, [getCandles, marketApiBaseUrl, symbol, exchange, timeframe, marketType]);

  const overlays = useMemo(() => {
    if (!data || data.length === 0) {
      return { emaVals: [] as (number | null)[], vwapVals: [] as (number | null)[] };
    }
    return {
      emaVals: ema(
        data.map((c) => c.close),
        21,
      ).map((v) => (Number.isFinite(v) ? v : null)),
      vwapVals: vwapSeries(data),
    };
  }, [data]);

  return (
    <div className="rounded-lg border border-border/60 bg-background/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Market chart · {symbol} {timeframe} {marketType}
        </p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void load()}
          disabled={busy}
          className="h-7 gap-1.5 rounded-lg border-border/70 bg-background/40 text-[10px]"
        >
          {busy ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
          {data ? "Refresh" : "Load chart"}
        </Button>
      </div>
      {error && <p className="mt-2 text-[11px] text-gate-block">{error}</p>}
      {data && data.length > 0 && (
        <div className="mt-3">
          <CandleChart
            candles={data}
            emaSeries={overlays.emaVals}
            vwapSeries={overlays.vwapVals}
            stopLoss={stopLoss}
            takeProfit={takeProfit}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Interactive-lite candle chart: candles + EMA21 overlay + session VWAP +
 * volume bars, with the risk plan's SL/TP marked when they sit near the
 * action. Deterministic SVG from props (render-safe), hover reveals the
 * per-bar readout. Colors come from the gate token system.
 */
function CandleChart({
  candles,
  emaSeries,
  vwapSeries: vwapVals,
  stopLoss,
  takeProfit,
}: {
  candles: { time: number; open: number; high: number; low: number; close: number; volume: number }[];
  emaSeries: (number | null)[];
  vwapSeries: (number | null)[];
  stopLoss?: number | null;
  takeProfit?: number | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = candles.length;
  const scale = chartScale(
    candles,
    [...emaSeries, ...vwapVals],
    [stopLoss ?? NaN, takeProfit ?? NaN],
    CHART_W,
    CHART_H,
  );
  if (!scale || n === 0) {
    return <p className="py-6 text-center text-xs text-muted-foreground">No chart data.</p>;
  }
  const maxVol = Math.max(...candles.map((c) => c.volume), 1e-9);
  const bodyW = Math.max(1, scale.band * 0.6);
  const last = candles[n - 1]!;
  const hb = hover != null ? candles[hover] : null;
  const fmtT = (t: number) =>
    new Date(t).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  return (
    <div>
      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H + VOLUME_H + 18}`}
        className="w-full select-none"
        role="img"
        aria-label="Candlestick chart with EMA and VWAP overlays"
        onMouseLeave={() => setHover(null)}
      >
        {[0, 1, 2, 3].map((i) => {
          const price = scale.max - ((scale.max - scale.min) * i) / 3;
          const yy = scale.y(price);
          return (
            <g key={i}>
              <line
                x1={0}
                x2={CHART_W}
                y1={yy}
                y2={yy}
                className="stroke-border/50"
                strokeWidth={1}
              />
              <text
                x={CHART_W - 4}
                y={yy - 4}
                textAnchor="end"
                className="fill-muted-foreground font-mono"
                fontSize={10}
              >
                {fmtPrice(price)}
              </text>
            </g>
          );
        })}
        {candles.map((c, i) => {
          const vh = (c.volume / maxVol) * VOLUME_H;
          return (
            <rect
              key={`v${i}`}
              x={scale.x(i) - bodyW / 2}
              y={CHART_H + VOLUME_H - vh}
              width={bodyW}
              height={vh}
              className={c.close >= c.open ? "fill-gate-pass/20" : "fill-gate-block/20"}
            />
          );
        })}
        {candles.map((c, i) => {
          const up = c.close >= c.open;
          const yO = scale.y(c.open);
          const yC = scale.y(c.close);
          return (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <line
                x1={scale.x(i)}
                x2={scale.x(i)}
                y1={scale.y(c.high)}
                y2={scale.y(c.low)}
                className={up ? "stroke-gate-pass/70" : "stroke-gate-block/70"}
                strokeWidth={1}
              />
              <rect
                x={scale.x(i) - bodyW / 2}
                y={Math.min(yO, yC)}
                width={bodyW}
                height={Math.max(1, Math.abs(yC - yO))}
                className={up ? "fill-gate-pass/60" : "fill-gate-block/60"}
              />
            </g>
          );
        })}
        {[
          { vals: emaSeries, cls: "stroke-primary", dash: undefined as string | undefined },
          { vals: vwapVals, cls: "stroke-gate-warn", dash: "4 3" },
        ].map((ov, oi) => {
          const pts = ov.vals
            .map((v, i) =>
              v != null ? `${scale.x(i).toFixed(1)},${scale.y(v).toFixed(1)}` : null,
            )
            .filter((p): p is string => p != null)
            .join(" ");
          return pts ? (
            <polyline
              key={oi}
              points={pts}
              fill="none"
              className={ov.cls}
              strokeWidth={1.5}
              strokeOpacity={0.85}
              strokeDasharray={ov.dash}
            />
          ) : null;
        })}
        {stopLoss != null &&
          scale.y(stopLoss) >= -4 &&
          scale.y(stopLoss) <= CHART_H + 4 && (
            <line
              x1={0}
              x2={CHART_W}
              y1={scale.y(stopLoss)}
              y2={scale.y(stopLoss)}
              className="stroke-gate-block"
              strokeWidth={1}
              strokeDasharray="6 4"
            />
          )}
        {takeProfit != null &&
          scale.y(takeProfit) >= -4 &&
          scale.y(takeProfit) <= CHART_H + 4 && (
            <line
              x1={0}
              x2={CHART_W}
              y1={scale.y(takeProfit)}
              y2={scale.y(takeProfit)}
              className="stroke-gate-pass"
              strokeWidth={1}
              strokeDasharray="6 4"
            />
          )}
        {hover != null && hb && (
          <line
            x1={scale.x(hover)}
            x2={scale.x(hover)}
            y1={0}
            y2={CHART_H + VOLUME_H}
            className="stroke-foreground/30"
            strokeWidth={1}
            strokeDasharray="3 3"
          />
        )}
        <text
          x={2}
          y={CHART_H + VOLUME_H + 12}
          className="fill-muted-foreground font-mono"
          fontSize={9}
        >
          {fmtT(candles[0]!.time)} → {fmtT(last.time)} · {n} bars
        </text>
      </svg>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded bg-primary" /> EMA21
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded border-t border-dashed border-gate-warn" /> VWAP
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded border-t border-dashed border-gate-block" /> Stop
            loss
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded border-t border-dashed border-gate-pass" /> Target
          </span>
        </span>
        <span className="min-h-[1em] font-mono">
          {hb
            ? `O ${fmtPrice(hb.open)} H ${fmtPrice(hb.high)} L ${fmtPrice(hb.low)} C ${fmtPrice(hb.close)} · vol ${hb.volume.toFixed(0)} · ${fmtT(hb.time)}`
            : "hover the chart for per-bar detail"}
        </span>
      </div>
    </div>
  );
}

// ---------- Paper trading ----------
function PaperPanel() {
  const [marketType, setMarketType] = useState<"SPOT" | "FUTURES">("SPOT");
  const account = useQuery(api.paper.getPaperAccount, { marketType });
  const stats = useQuery(api.paper.getPaperStats, { marketType });
  const positions = useQuery(api.paper.listPaperPositions, { marketType });
  const portfolio = useQuery(api.paper.getPortfolioSummary, { marketType });
  const resetAcct = useAction(api.paper.resetPaperAccount);
  const settle = useAction(api.paper.settlePaperPositions);
  const closePos = useAction(api.paper.closePaperPosition);

  const [equityInput, setEquityInput] = useState("10000");
  const [busy, setBusy] = useState<string | null>(null);

  const reset = async () => {
    const eq = Number(equityInput);
    if (!Number.isFinite(eq) || eq < 100) {
      toast.error("Starting equity must be at least 100");
      return;
    }
    setBusy("reset");
    try {
      await resetAcct({ marketType, startingEquity: eq });
      toast.success(
        `Paper ${marketType.toLowerCase()} account ${account ? "reset" : "created"} — ${fmtQuote(eq)} quote`,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Reset failed");
    } finally {
      setBusy(null);
    }
  };

  const runSettle = async () => {
    setBusy("settle");
    try {
      const res = await settle({ marketType });
      const closed = res.filter((r) => r.outcome !== "OPEN" && r.outcome !== "NO_DATA");
      if (closed.length === 0) {
        toast.success(
          res.length
            ? `No exits triggered — ${res.length} position(s) marked to market`
            : "No open paper positions",
        );
      } else {
        for (const c of closed) {
          const pnl = c.pnlQuote ?? 0;
          (pnl >= 0 ? toast.success : toast.error)(
            `${c.symbol} ${c.outcome} — ${pnl >= 0 ? "+" : ""}${fmtQuote(pnl)} quote`,
          );
        }
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Settle failed");
    } finally {
      setBusy(null);
    }
  };

  const manualClose = async (id: Id<"paperPositions">, symbol: string) => {
    setBusy(id);
    try {
      const res = await closePos({ positionId: id });
      (res.pnlQuote >= 0 ? toast.success : toast.error)(
        `${symbol} closed manually — ${res.pnlQuote >= 0 ? "+" : ""}${fmtQuote(res.pnlQuote)} quote`,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Close failed");
    } finally {
      setBusy(null);
    }
  };

  const equity = (account?.cashQuote ?? 0) + (stats?.openUnrealizedQuote ?? 0);
  const unrealized = stats?.openUnrealizedQuote ?? 0;
  const open = positions?.open ?? [];
  const closed = positions?.closed ?? [];

  return (
    <div className="space-y-4">
      <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
        <CardContent className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                <Wallet className="size-3.5 text-primary" /> Paper account · simulated
              </p>
              <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">
                ${fmtQuote(equity)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Equity marked to market · {account ? "live Convex ledger" : "create an account to start"} · no
                real orders, no keys
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-0.5 rounded-lg border border-border/70 bg-background/40 p-0.5">
                {(["SPOT", "FUTURES"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMarketType(m)}
                    className={`h-7 rounded-md px-2.5 text-[11px] font-medium transition-colors ${
                      marketType === m
                        ? "bg-secondary text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {m === "SPOT" ? "Spot" : "Futures"}
                  </button>
                ))}
              </div>
              <Input
                value={equityInput}
                onChange={(e) => setEquityInput(e.target.value)}
                inputMode="decimal"
                className="h-8 w-28 rounded-lg border-border/70 bg-background/40 text-xs tabular-nums"
                placeholder="10000"
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => void reset()}
                disabled={busy === "reset"}
                className="h-8 gap-1.5 rounded-lg border-border/70 bg-background/40 text-[11px]"
              >
                {busy === "reset" ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Plus className="size-3.5" />
                )}
                {account ? "Reset" : "Create"}
              </Button>
            </div>
          </div>

          {account ? (
            <>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-lg border px-3 py-1 text-xs font-semibold tabular-nums ${
                    unrealized >= 0
                      ? "border-gate-pass/25 bg-gate-pass/10 text-gate-pass"
                      : "border-gate-block/25 bg-gate-block/10 text-gate-block"
                  }`}
                >
                  {unrealized >= 0 ? "+" : ""}
                  {fmtQuote(unrealized)} unrealized
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void runSettle()}
                  disabled={busy === "settle"}
                  className="h-8 gap-1.5 rounded-lg border-border/70 bg-background/40 text-[11px]"
                >
                  {busy === "settle" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="size-3.5" />
                  )}
                  Settle / mark to market
                </Button>
              </div>
              <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border/60 bg-border/50 sm:grid-cols-3 lg:grid-cols-6">
                {[
                  { label: "Cash (free)", value: fmtQuote(account.cashQuote) },
                  { label: "Equity (M2M)", value: fmtQuote(equity) },
                  { label: "Unrealized", value: `${unrealized >= 0 ? "+" : ""}${fmtQuote(unrealized)}` },
                  { label: "Open margin", value: fmtQuote(stats?.openMargin ?? 0) },
                  {
                    label: "Realized PnL",
                    value: `${(stats?.realizedPnlQuote ?? 0) >= 0 ? "+" : ""}${fmtQuote(stats?.realizedPnlQuote ?? 0)}`,
                  },
                  {
                    label: "Win rate",
                    value:
                      stats?.winRate != null
                        ? `${Math.round(stats.winRate * 100)}% (${stats.winCount}/${stats.closedCount})`
                        : "—",
                  },
                ].map((m) => (
                  <div key={m.label} className="bg-background/50 px-3 py-2.5">
                    <p className="text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
                      {m.label}
                    </p>
                    <p className="mt-0.5 text-[13px] font-semibold tabular-nums">{m.value}</p>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="mt-4 rounded-lg border border-dashed border-border/70 bg-background/30 px-4 py-5 text-center text-xs leading-5 text-muted-foreground">
              No paper {marketType.toLowerCase()} account yet. Enter a starting equity and create
              one. Simulated fills only — no real orders, no keys, no withdrawals.
            </p>
          )}
        </CardContent>
      </Card>

      {account && portfolio && (
        <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
          <CardHeader className="px-5 pb-3 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold tracking-tight">
                Portfolio risk — correlation-weighted
              </CardTitle>
              <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                {portfolio.corrVersion}
              </span>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 px-5 pb-5">
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border/60 bg-border/50 sm:grid-cols-3 lg:grid-cols-6">
              {[
                {
                  label: "Open risk (gross)",
                  value: `${portfolio.grossOpenRiskPct.toFixed(1)}% equity`,
                  warn: portfolio.grossOpenRiskPct > portfolio.caps.maxEffectivePct,
                },
                {
                  label: "Open risk (effective)",
                  value: `${portfolio.effectiveOpenRiskPct.toFixed(1)}% equity`,
                  warn: portfolio.effectiveOpenRiskPct > portfolio.caps.maxEffectivePct,
                },
                { label: "Margin free", value: fmtQuote(portfolio.marginAvailable) },
                {
                  label: "Avg leverage",
                  value: portfolio.leverageInUse > 0 ? `${portfolio.leverageInUse.toFixed(1)}×` : "—",
                },
                {
                  label: "Concentration (HHI)",
                  value: portfolio.hhiBase > 0 ? portfolio.hhiBase.toFixed(2) : "—",
                },
                {
                  label: "Diversification",
                  value:
                    portfolio.grossOpenRiskQuote > 0
                      ? `${((1 - portfolio.effectiveOpenRiskQuote / portfolio.grossOpenRiskQuote) * 100).toFixed(0)}% discount`
                      : "—",
                },
              ].map((m) => (
                <div key={m.label} className="bg-background/50 px-3 py-2.5">
                  <p className="text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">
                    {m.label}
                  </p>
                  <p
                    className={`mt-0.5 text-[13px] font-semibold tabular-nums ${m.warn ? "text-gate-block" : ""}`}
                  >
                    {m.value}
                  </p>
                </div>
              ))}
            </div>

            {(portfolio.perTheme.length > 0 || portfolio.perBase.length > 0) && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    Sector / theme exposure
                  </p>
                  <div className="mt-2 space-y-1.5">
                    {portfolio.perTheme.map((t) => (
                      <div key={t.key} className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-muted-foreground">{t.key}</span>
                        <span
                          className={`tabular-nums ${
                            t.sharePct > portfolio.caps.maxGroupPct
                              ? "text-gate-block"
                              : t.sharePct >= 0.8 * portfolio.caps.maxGroupPct
                                ? "text-gate-warn"
                                : ""
                          }`}
                        >
                          {t.sharePct.toFixed(1)}%
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    Top asset exposure
                  </p>
                  <div className="mt-2 space-y-1.5">
                    {portfolio.perBase.slice(0, 5).map((b) => (
                      <div key={b.key} className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-muted-foreground">{b.key}</span>
                        <span
                          className={`tabular-nums ${
                            b.sharePct > portfolio.caps.maxBasePct
                              ? "text-gate-block"
                              : b.sharePct >= 0.8 * portfolio.caps.maxBasePct
                                ? "text-gate-warn"
                                : ""
                          }`}
                        >
                          {b.sharePct.toFixed(1)}%
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
            <p className="text-[11px] leading-5 text-muted-foreground">
              Correlations are declared priors ({portfolio.corrVersion}), not estimates: same asset
              0.95 · same sector 0.75 · shared quote leg 0.55 · market factor 0.35 · disjoint
              universes 0.15. Entries are blocked above the caps — ten "good" signals can still be
              one large bet.
            </p>
          </CardContent>
        </Card>
      )}

      {account && (
        <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
          <CardHeader className="flex flex-row items-center justify-between px-5 pb-4 pt-5">
            <CardTitle className="text-sm font-semibold tracking-tight">
              Open paper positions
            </CardTitle>
            <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              {open.length} open
            </span>
          </CardHeader>
          <CardContent className="px-0 pb-2">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-xs">
                <thead className="border-y border-border/60 bg-background/40 text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">Pair</th>
                    <th className="px-3 py-2.5 font-medium">Side</th>
                    <th className="px-3 py-2.5 text-right font-medium">Fill</th>
                    <th className="px-3 py-2.5 text-right font-medium">Mark</th>
                    <th className="px-3 py-2.5 text-right font-medium">Size</th>
                    <th className="px-3 py-2.5 text-right font-medium">Margin</th>
                    <th className="px-3 py-2.5 text-right font-medium">SL / TP</th>
                    <th className="px-3 py-2.5 text-right font-medium">PnL</th>
                    <th className="px-5 py-2.5 text-right font-medium" />
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {open.map((p) => (
                    <tr
                      key={p._id}
                      className="border-b border-border/40 transition-colors last:border-0 hover:bg-secondary/25"
                    >
                      <td className="px-5 py-2.5">
                        <span className="font-medium">{p.symbol}</span>{" "}
                        <span className="text-[10px] text-muted-foreground">
                          {p.exchange} · {p.timeframe}
                          {p.leverage > 1 ? ` · ${p.leverage}×` : ""}
                        </span>
                        {(p.slippageNote || p.fundingPctPer8h != null) && (
                          <p className="mt-0.5 text-[10px] text-gate-warn/80">
                            {p.fundingPctPer8h != null
                              ? `funding ${(p.fundingPctPer8h * 100).toFixed(4)}%/8h`
                              : p.slippageNote}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            p.side === "LONG"
                              ? "bg-gate-pass/15 text-gate-pass"
                              : "bg-gate-block/15 text-gate-block"
                          }`}
                        >
                          {p.side}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right">{fmtPrice(p.entryPrice)}</td>
                      <td className="px-3 py-2.5 text-right">
                        {p.markPrice != null ? fmtPrice(p.markPrice) : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right">{p.qty.toPrecision(4)}</td>
                      <td className="px-3 py-2.5 text-right">${fmtQuote(p.marginReq)}</td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground">
                        {fmtPrice(p.stopLoss)} / {fmtPrice(p.takeProfit)}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-medium ${
                          (p.unrealizedPnlQuote ?? 0) >= 0 ? "text-gate-pass" : "text-gate-block"
                        }`}
                      >
                        {(p.unrealizedPnlQuote ?? 0) >= 0 ? "+" : ""}
                        {fmtQuote(p.unrealizedPnlQuote ?? 0)}
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void manualClose(p._id, p.symbol)}
                          disabled={busy === p._id}
                          className="h-7 rounded-lg px-2 text-[10px] text-muted-foreground hover:text-destructive"
                        >
                          {busy === p._id ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            "Close"
                          )}
                        </Button>
                      </td>
                    </tr>
                  ))}
                  {open.length === 0 && (
                    <tr>
                      <td colSpan={9} className="px-5 py-8 text-center text-muted-foreground">
                        No open paper positions. Open one from a LONG or SHORT signal card.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="px-5 pb-3 pt-4 text-[11px] leading-5 text-muted-foreground">
              Funding accrues per position at the venue rate captured at entry (side-aware: longs
              pay positive rates); slippage is size-aware against 24h ADV. Positions without a rate
              disclose it above.
            </p>
          </CardContent>
        </Card>
      )}

      {account && (
        <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
          <CardHeader className="flex flex-row items-center justify-between px-5 pb-4 pt-5">
            <CardTitle className="text-sm font-semibold tracking-tight">
              Closed trades (last 50)
            </CardTitle>
            <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              {closed.length} closed
            </span>
          </CardHeader>
          <CardContent className="px-0 pb-2">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-xs">
                <thead className="border-y border-border/60 bg-background/40 text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">Pair</th>
                    <th className="px-3 py-2.5 font-medium">Side</th>
                    <th className="px-3 py-2.5 font-medium">Outcome</th>
                    <th className="px-3 py-2.5 text-right font-medium">Bars</th>
                    <th className="px-3 py-2.5 text-right font-medium">Entry → Exit</th>
                    <th className="px-3 py-2.5 text-right font-medium">PnL</th>
                    <th className="px-5 py-2.5 text-right font-medium">Costs</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {closed.map((p) => (
                    <tr
                      key={p._id}
                      className="border-b border-border/40 transition-colors last:border-0 hover:bg-secondary/25"
                    >
                      <td className="px-5 py-2.5 font-medium">{p.symbol}</td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            p.side === "LONG"
                              ? "bg-gate-pass/15 text-gate-pass"
                              : "bg-gate-block/15 text-gate-block"
                          }`}
                        >
                          {p.side}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${
                            p.outcome === "TP"
                              ? "border-gate-pass/25 bg-gate-pass/10 text-gate-pass"
                              : p.outcome === "SL"
                                ? "border-gate-block/25 bg-gate-block/10 text-gate-block"
                                : "border-border bg-secondary/40 text-muted-foreground"
                          }`}
                        >
                          {p.outcome ?? "—"}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground">
                        {p.barsHeld ?? 0}
                      </td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground">
                        {fmtPrice(p.entryPrice ?? 0)} →{" "}
                        {p.exitPrice != null ? fmtPrice(p.exitPrice) : "—"}
                      </td>
                      <td
                        className={`px-3 py-2.5 text-right font-medium ${
                          (p.pnlQuote ?? 0) >= 0 ? "text-gate-pass" : "text-gate-block"
                        }`}
                      >
                        {(p.pnlQuote ?? 0) >= 0 ? "+" : ""}
                        {fmtQuote(p.pnlQuote ?? 0)}
                      </td>
                      <td className="px-5 py-2.5 text-right text-[10px] text-muted-foreground">
                        fees {fmtQuote(p.feesQuote ?? 0)}
                        {(p.fundingPaid ?? 0) !== 0 && ` · funding ${fmtQuote(p.fundingPaid ?? 0)}`}
                      </td>
                    </tr>
                  ))}
                  {closed.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-5 py-8 text-center text-muted-foreground">
                        No closed paper trades yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ---------- System observability ----------
interface KindSummaryView {
  kind: string;
  count: number;
  errorCount: number;
  errorRate: number;
  avgMs: number | null;
  p95Ms: number | null;
  lastAt: number | null;
  lastOk: boolean | null;
}
interface EventView {
  _id: string;
  kind: string;
  ok: boolean;
  durationMs?: number;
  scope?: string;
  detail?: string;
  createdAt: number;
}

function fmtAgo(atMs: number, nowMs: number): string {
  const s = Math.max(0, Math.round((nowMs - atMs) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function SystemPanel() {
  const summary = useQuery(api.observability.getEventSummary, {});
  const recent = useQuery(api.observability.listRecentEvents, { limit: 40 });
  const nowMs = useNowMs();
  const kinds: KindSummaryView[] = summary?.summary ?? [];
  const events: EventView[] = recent?.events ?? [];

  const totalRuns = kinds.reduce((s, k) => s + k.count, 0);
  const totalErrors = kinds.reduce((s, k) => s + k.errorCount, 0);
  const errRate = totalRuns > 0 ? (totalErrors / totalRuns) * 100 : 0;
  const timed = kinds.filter((k) => k.avgMs !== null);
  const avgLatency =
    timed.length > 0
      ? timed.reduce((s, k) => s + (k.avgMs ?? 0) * k.count, 0) /
        Math.max(1, timed.reduce((s, k) => s + k.count, 0))
      : null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { label: "Actions (24h)", value: String(totalRuns), icon: Layers },
          { label: "Error rate", value: `${errRate.toFixed(0)}%`, icon: ShieldAlert },
          { label: "Kinds tracked", value: String(kinds.length), icon: Activity },
          {
            label: "Avg latency",
            value: avgLatency != null ? `${(avgLatency / 1000).toFixed(2)}s` : "—",
            icon: Gauge,
          },
        ].map((m) => (
          <div key={m.label} className="rounded-xl border border-border/70 bg-card/75 p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground">
                  {m.label}
                </p>
                <p className="mt-1.5 text-2xl font-semibold tracking-tight tabular-nums">
                  {m.value}
                </p>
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-sm font-semibold tracking-tight">
                Per-kind ledger
              </CardTitle>
              <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                {summary?.version ?? "obs"} · 24h window
              </span>
            </div>
          </CardHeader>
          <CardContent className="px-0 pb-2">
            {kinds.length === 0 ? (
              <p className="px-5 pb-4 text-xs leading-5 text-muted-foreground">
                No action outcomes recorded yet. Every scan, AI analysis, model training, and paper
                action appends one row here — ok/failed, duration, and scope — with 500-event
                retention per user. Events are per-account; a ledger failure never affects the
                action itself.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[500px] text-left text-xs">
                  <thead className="border-y border-border/60 bg-background/40 text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Kind</th>
                      <th className="px-3 py-2.5 text-right font-medium">Runs</th>
                      <th className="px-3 py-2.5 text-right font-medium">Errors</th>
                      <th className="px-3 py-2.5 text-right font-medium">Avg</th>
                      <th className="px-3 py-2.5 text-right font-medium">P95</th>
                      <th className="px-5 py-2.5 text-right font-medium">Last</th>
                    </tr>
                  </thead>
                  <tbody className="tabular-nums">
                    {kinds.map((k) => (
                      <tr
                        key={k.kind}
                        className="border-b border-border/40 transition-colors last:border-0 hover:bg-secondary/25"
                      >
                        <td className="px-5 py-2.5 font-medium">{k.kind}</td>
                        <td className="px-3 py-2.5 text-right text-muted-foreground">{k.count}</td>
                        <td
                          className={`px-3 py-2.5 text-right ${
                            k.errorRate === 0
                              ? "text-muted-foreground"
                              : k.errorRate > 0.2
                                ? "text-gate-block"
                                : "text-gate-warn"
                          }`}
                        >
                          {k.errorCount} ({(k.errorRate * 100).toFixed(0)}%)
                        </td>
                        <td className="px-3 py-2.5 text-right text-muted-foreground">
                          {k.avgMs !== null ? `${Math.round(k.avgMs)}ms` : "—"}
                        </td>
                        <td className="px-3 py-2.5 text-right text-muted-foreground">
                          {k.p95Ms !== null ? `${Math.round(k.p95Ms)}ms` : "—"}
                        </td>
                        <td
                          className={`px-5 py-2.5 text-right ${
                            k.lastAt === null
                              ? "text-muted-foreground"
                              : k.lastOk
                                ? "text-gate-pass"
                                : "text-gate-block"
                          }`}
                        >
                          {k.lastAt !== null ? fmtAgo(k.lastAt, nowMs) : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="min-w-0 gap-0 border-border/70 bg-card/75 py-0">
          <CardHeader className="flex flex-row items-center justify-between px-5 pb-3 pt-5">
            <CardTitle className="text-sm font-semibold tracking-tight">Recent events</CardTitle>
            <span className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              {summary?.sampled ?? events.length} retained
            </span>
          </CardHeader>
          <CardContent className="px-5 pb-4">
            {events.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border/70 bg-background/30 px-4 py-5 text-center text-xs text-muted-foreground">
                Nothing in the ledger yet. Outcomes appear here as actions run.
              </p>
            ) : (
              <ul className="divide-y divide-border/50">
                {events.slice(0, 12).map((e) => (
                  <li key={e._id} className="flex items-start gap-2.5 py-2 text-[11px] first:pt-0 last:pb-0">
                    {e.ok ? (
                      <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-gate-pass" />
                    ) : (
                      <XCircle className="mt-0.5 size-3.5 shrink-0 text-gate-block" />
                    )}
                    <span className="w-16 shrink-0 pt-0.5 text-muted-foreground">
                      {fmtAgo(e.createdAt, nowMs)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="mr-2 font-mono text-[10px] font-medium text-primary">
                        {e.kind}
                      </span>
                      <span className="text-muted-foreground">
                        {e.scope ?? e.detail ?? ""}
                      </span>
                      {!e.ok && e.detail && e.scope && (
                        <span className="block truncate text-gate-block">{e.detail}</span>
                      )}
                    </span>
                    <span className="shrink-0 pt-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                      {e.durationMs !== undefined ? `${e.durationMs}ms` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

// ---------- Page ----------
export default function Dashboard() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const [section, setSection] = useDeskSection();
  const watchlist = useQuery(api.signals.listWatchlist, {});
  const signals = useQuery(api.signals.listSignals, { limit: 60 });
  const analyses = useQuery(api.signals.listAnalyses, {});
  // Slim per-scope scan history for the terminal sparklines.
  const history = useQuery(api.signals.listSignalHistory, {});
  const adaptive = useQuery(api.signals.getAdaptiveStats, {});
  const runScan = useAction(api.signals.runScanAction);
  const scanAll = useAction(api.signals.scanAllAction);
  const fetchLiveQuotes = useAction(api.signals.getLiveQuotesAction);
  const marketApiBaseUrl = getMarketApiBaseUrl();
  const analyze = useAction(api.signals.analyzeWithAI);
  const trainModel = useAction(api.ml.trainMetaModel);
  const feedback = useMutation(api.signals.giveFeedback);
  const removeItem = useMutation(api.signals.removeWatchlist);
  const openPaper = useAction(api.paper.openPaperPosition);

  // Newest trained model per scope (registry is append-only; first hit wins
  // since listModels is newest-first) — used for the Train/Retrain card state.
  // The query is auth-scoped server-side; no userId arg.
  const models = useQuery(api.ml.listModels, user ? {} : "skip");
  const [scanningIds, setScanningIds] = useState<Set<string>>(new Set());
  const [analyzingIds, setAnalyzingIds] = useState<Set<string>>(new Set());
  const [trainingIds, setTrainingIds] = useState<Set<string>>(new Set());
  const [paperIds, setPaperIds] = useState<Set<string>>(new Set());
  const [bulkScanning, setBulkScanning] = useState(false);
  const [liveQuotes, setLiveQuotes] = useState<LiveQuoteView[]>([]);

  const signalByKey = useMemo(() => {
    const map = new Map<string, Signal>();
    for (const s of signals ?? []) {
      const key = `${s.symbol}|${s.exchange}|${s.timeframe}|${s.marketType ?? "SPOT"}`;
      if (!map.has(key)) map.set(key, s); // list is newest-first
    }
    return map;
  }, [signals]);

  const analysisByKey = useMemo(() => {
    const map = new Map<string, Analysis>();
    for (const a of analyses ?? []) {
      const key = `${a.symbol}|${a.exchange}|${a.timeframe}|${a.marketType ?? "SPOT"}`;
      if (!map.has(key)) map.set(key, a);
    }
    return map;
  }, [analyses]);

  const modelByKey = useMemo(() => {
    const map = new Map<string, MlModel>();
    for (const m of models ?? []) {
      const key = `${m.symbol}|${m.exchange}|${m.timeframe}|${m.marketType ?? "SPOT"}`;
      if (!map.has(key)) map.set(key, m); // newest-first → first hit is the active model
    }
    return map;
  }, [models]);

  // Chronological score/probability series per scope (query is newest-first).
  const historyByKey = useMemo(() => {
    const map = new Map<string, { score: number; probability: number }[]>();
    for (const h of history ?? []) {
      const key = `${h.symbol}|${h.exchange}|${h.timeframe}|${h.marketType ?? "SPOT"}`;
      const arr = map.get(key);
      if (arr) arr.push({ score: h.score, probability: h.probability });
      else map.set(key, [{ score: h.score, probability: h.probability }]);
    }
    for (const arr of map.values()) arr.reverse();
    return map;
  }, [history]);

  const items = watchlist ?? [];
  const quoteSubscriptions = useMemo(
    () => items.map((item) => ({
      symbol: item.symbol,
      exchange: item.exchange as ExchangeName,
      marketType: (item.marketType ?? "SPOT") as "SPOT" | "FUTURES",
    })),
    [items],
  );

  // Quotes refresh independently of scans. Failed refreshes clear the prior
  // snapshot so stale values are never presented as live.
  useEffect(() => {
    if (!user || quoteSubscriptions.length === 0) {
      setLiveQuotes([]);
      return;
    }
    let cancelled = false;
    let inFlight = false;
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = marketApiBaseUrl
          ? await Promise.all(
              quoteSubscriptions.map(async (item) => {
                try {
                  return await fetchMarketQuote(marketApiBaseUrl, item);
                } catch {
                  return {
                    key: `${item.symbol}|${item.exchange}|${item.marketType}`,
                    ...item,
                    available: false,
                  };
                }
              }),
            )
          : await fetchLiveQuotes({ items: quoteSubscriptions });
        if (!cancelled) setLiveQuotes(result as LiveQuoteView[]);
      } catch {
        if (!cancelled) setLiveQuotes([]);
      } finally {
        inFlight = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [user, quoteSubscriptions, fetchLiveQuotes, marketApiBaseUrl]);

  const spotCount = items.filter((i) => (i.marketType ?? "SPOT") === "SPOT").length;
  const futuresCount = items.filter((i) => (i.marketType ?? "SPOT") === "FUTURES").length;
  const liveSignals = useMemo(
    () =>
      items
        .map((i) =>
          signalByKey.get(
            `${i.symbol}|${i.exchange}|${i.timeframe}|${i.marketType ?? "SPOT"}`,
          ),
        )
        .filter((s): s is Signal => s !== undefined),
    [items, signalByKey],
  );
  const passedCount = liveSignals.filter((s) => s.gate === "PASS").length;
  const directionalCount = liveSignals.filter((s) => s.side === "LONG" || s.side === "SHORT").length;
  const avgScore =
    liveSignals.length > 0
      ? liveSignals.reduce((s, x) => s + Math.abs(x.score), 0) / liveSignals.length
      : 0;
  const rqsScored = liveSignals.filter((s) => s.riskScore != null);
  const avgRqs =
    rqsScored.length > 0
      ? rqsScored.reduce((s, x) => s + (x.riskScore ?? 0), 0) / rqsScored.length
      : 0;

  const handleSignOut = async () => {
    await signOut();
    navigate("/");
  };

  const paperOpen = useCallback(
    async (
      signal: Signal,
      item: { symbol: string; exchange: string; timeframe: string; marketType?: "SPOT" | "FUTURES" },
    ) => {
      const id = signal._id;
      setPaperIds((prev) => new Set(prev).add(id));
      try {
        const res = await openPaper({
          symbol: item.symbol,
          exchange: item.exchange,
          timeframe: item.timeframe,
          marketType: item.marketType ?? "SPOT",
          signalId: signal._id,
          side: signal.side as "LONG" | "SHORT",
          price: signal.price,
          stopLoss: signal.stopLoss ?? undefined,
          takeProfit: signal.takeProfit ?? undefined,
        });
        toast.success(
          `Paper ${signal.side} ${item.symbol} filled @ ${fmtPrice(res.fill)}${res.note ? ` — ${res.note}` : ""}`,
        );
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Paper entry failed");
      } finally {
        setPaperIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [openPaper],
  );

  const scan = useCallback(
    async (id: Id<"watchlist">) => {
      setScanningIds((prev) => new Set(prev).add(id));
      try {
        await runScan({ watchlistId: id });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Scan failed");
      } finally {
        setScanningIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [runScan],
  );

  const scanEverything = async () => {
    setBulkScanning(true);
    try {
      const results = await scanAll({});
      const failed = results.filter((r: { ok: boolean }) => !r.ok);
      if (failed.length === 0) {
        toast.success(`Scanned ${results.length} pair${results.length === 1 ? "" : "s"}`);
      } else {
        toast.warning(
          `${results.length - failed.length} ok · ${failed.length} failed — first: ${failed[0].error ?? "unknown"}`,
          { duration: 6000 },
        );
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Scan all failed");
    } finally {
      setBulkScanning(false);
    }
  };

  const analyzePair = useCallback(
    async (
      symbol: string,
      exchange: string,
      timeframe: string,
      marketType: string,
      id: string,
    ) => {
      setAnalyzingIds((prev) => new Set(prev).add(id));
      try {
        await analyze({
          symbol,
          exchange: exchange as (typeof EXCHANGES)[number],
          timeframe: timeframe as (typeof TIMEFRAMES)[number],
          marketType: marketType as "SPOT" | "FUTURES",
        });
        toast.success(`AI note generated for ${symbol}`);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "AI analysis failed");
      } finally {
        setAnalyzingIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [analyze],
  );

  const grade = async (signalId: Id<"signals">, outcome: "win" | "loss") => {
    try {
      await feedback({ signalId, outcome });
      toast.success(`Recorded ${outcome} — adaptive weights updated`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Feedback failed");
    }
  };

  const remove = async (id: Id<"watchlist">) => {
    try {
      await removeItem({ id });
      toast.success("Removed from watchlist");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Remove failed");
    }
  };

  const train = useCallback(
    async (
      symbol: string,
      exchange: string,
      timeframe: string,
      marketType: string,
      id: string,
    ) => {
      setTrainingIds((prev) => new Set(prev).add(id));
      try {
        const res = await trainModel({
          symbol,
          exchange: exchange as (typeof EXCHANGES)[number],
          timeframe: timeframe as (typeof TIMEFRAMES)[number],
          marketType: marketType as "SPOT" | "FUTURES",
        });
        const auc =
          res.walkForward.status === "APPLIED" ? res.walkForward.result?.pooledAuc : null;
        const wfNote =
          auc != null
            ? ` · OOF AUC ${auc.toFixed(3)}`
            : ` · ${res.walkForward.status === "APPLIED" ? "no OOF AUC" : (res.walkForward.reason ?? "walk-forward not run")}`;
        toast.success(`Model trained for ${symbol} (train ${res.split.train} rows)${wfNote}`, {
          duration: 8000,
        });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Training failed", { duration: 8000 });
      } finally {
        setTrainingIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [trainModel],
  );

  const overviewStats: StatCardProps[] = [
    {
      label: "Pairs tracked",
      value: String(items.length),
      sub: `${spotCount} spot · ${futuresCount} futures`,
      icon: Radar,
      tone: "gold",
    },
    {
      label: "Gate pass",
      value: String(passedCount),
      sub: `${directionalCount} directional signals · ${liveSignals.length} scanned`,
      icon: ShieldCheck,
      tone: "positive",
    },
    {
      label: "Avg |score|",
      value: liveSignals.length > 0 ? avgScore.toFixed(1) : "—",
      sub: "adaptive-weighted",
      icon: TrendingUp,
      tone: "info",
    },
    {
      label: "Avg risk quality",
      value: rqsScored.length > 0 ? avgRqs.toFixed(0) : "—",
      sub: `out of 100 · ${rqsScored.length} scored plan${rqsScored.length === 1 ? "" : "s"}`,
      icon: ShieldAlert,
      tone: "default",
    },
  ];

  const ledgerRows: LedgerSignal[] = liveSignals.map((s) => ({
    key: s._id,
    symbol: s.symbol,
    exchange: s.exchange,
    timeframe: s.timeframe,
    marketType: (s.marketType ?? "SPOT") as "SPOT" | "FUTURES",
    side: s.side,
    score: s.score,
    gate: s.gate,
    probability: s.probability,
    riskVerdict: s.riskVerdict ?? null,
    riskRewardNet: s.riskRewardNet ?? null,
    riskScore: s.riskScore ?? null,
    riskBand: s.riskBand ?? null,
    dataQuality: dataQualityView(s.dataQuality)?.quality ?? null,
    updatedLabel: timeAgo(s.createdAt),
  }));

  const riskRows: RiskRow[] = liveSignals.map((s) => ({
    key: s._id,
    symbol: s.symbol,
    exchange: s.exchange,
    timeframe: s.timeframe,
    marketType: (s.marketType ?? "SPOT") as "SPOT" | "FUTURES",
    side: s.side,
    gate: s.gate,
    riskVerdict: s.riskVerdict ?? null,
    riskRejects: s.riskRejects ?? null,
    stopLoss: s.stopLoss ?? null,
    takeProfit: s.takeProfit ?? null,
    riskScore: s.riskScore ?? null,
    riskBand: s.riskBand ?? null,
    riskRewardNet: s.riskRewardNet ?? null,
    stopBasis: s.stopBasis ?? null,
    liquidationDistancePct: s.liquidationDistancePct ?? null,
    price: s.price,
    atrPct: s.atrPct,
    unavailable: s.unavailable ?? null,
  }));

  const modelRows: ModelRow[] = (models ?? []).map((m) => {
    const mv = (m.metrics as MetricsView) ?? {};
    const cal = m.calibration as CalibrationView | null | undefined;
    return {
      key: m._id,
      symbol: m.symbol,
      exchange: m.exchange,
      timeframe: m.timeframe,
      marketType: m.marketType,
      modelVersion: m.modelVersion,
      algorithm: m.algorithm,
      validationStatus: m.validationStatus ?? "NOT_VALIDATED",
      rocAuc: mv.rocAuc ?? null,
      brier: mv.brier ?? null,
      calibrated: cal?.status === "APPLIED",
      trainedAt: m.trainedAt,
    };
  });

  const needsWatchlist = section !== "system" && section !== "settings";
  const waiting = needsWatchlist && watchlist === undefined;

  return (
    <AppShell
      active={section}
      onSelect={setSection}
      variant="live"
      onHome={() => navigate("/")}
      context={
        <span className="inline-flex items-center gap-1.5 rounded-md border border-gate-pass/25 bg-gate-pass/10 px-2 py-1 text-[11px] text-gate-pass">
          <span aria-hidden className="size-1.5 rounded-full bg-gate-pass" />
          Convex live · {items.length} pair{items.length === 1 ? "" : "s"}
        </span>
      }
      actions={
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => navigate("/demo")}
            className="hidden h-8 gap-1.5 rounded-md text-xs text-muted-foreground hover:text-foreground sm:inline-flex"
          >
            <FlaskConical className="size-3.5" /> Demo
          </Button>
          <Button
            onClick={scanEverything}
            disabled={bulkScanning || !watchlist || watchlist.length === 0}
            size="sm"
            className="h-8 gap-1.5 rounded-md text-xs"
          >
            {bulkScanning ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            Scan all
          </Button>
        </>
      }
      sidebarFooter={
        <div className="space-y-1">
          <p className="truncate px-2.5 text-[11px] text-muted-foreground">
            {user?.email ?? (user?.isAnonymous ? "Guest session" : "Signed in")}
          </p>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleSignOut}
            className="h-8 w-full justify-start gap-2 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-white/[0.04] hover:text-foreground"
          >
            <LogOut className="size-3.5" /> Sign out
          </Button>
        </div>
      }
    >
      <div className="space-y-6">
        {waiting ? (
          <div className="sd-panel flex items-center justify-center gap-2 py-24 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Loading live data from Convex…
          </div>
        ) : (
          <>
            {section === "overview" && (
              <OverviewPanel
                variant="live"
                stats={overviewStats}
                signals={ledgerRows}
                onOpenSection={setSection}
              />
            )}

            {section === "terminal" && (
              <div className="space-y-5">
                <PageIntro
                  kicker="Market terminal · live"
                  title="Watchlist, scans and signal detail"
                  description="Add pairs, run scans and read the gate, risk plan and chart for each watchlist instrument. Scans run server-side and save to your account."
                />
                <Card className="gap-0 border-border bg-card py-0">
                  <CardHeader className="px-4 pb-3 pt-4 sm:px-5">
                    <CardTitle className="text-sm font-semibold tracking-tight">
                      Watchlist control
                    </CardTitle>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Public market data only. Scans run server-side and save to your account.
                    </p>
                  </CardHeader>
                  <CardContent className="px-4 pb-4 sm:px-5">
                    <AddSymbolForm disabled={!watchlist} />
                  </CardContent>
                </Card>

                <Card className="gap-0 border-border bg-card py-0">
                  <CardHeader className="flex flex-row items-center justify-between gap-3 px-4 pb-3 pt-4 sm:px-5">
                    <div>
                      <CardTitle className="text-sm font-semibold tracking-tight">Live market prices</CardTitle>
                      <p className="mt-1 text-xs text-muted-foreground">Independent 15-second quotes · scan snapshots remain unchanged.</p>
                    </div>
                    <span className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 text-[10px] font-medium text-emerald-500">LIVE POLL</span>
                  </CardHeader>
                  <CardContent className="grid gap-2 px-4 pb-4 sm:grid-cols-2 sm:px-5 xl:grid-cols-3">
                    {items.map((item) => {
                      const quoteKey = `${item.symbol}|${item.exchange}|${item.marketType ?? "SPOT"}`;
                      const quote = liveQuotes.find((entry) => entry.key === quoteKey);
                      const scanKey = `${item.symbol}|${item.exchange}|${item.timeframe}|${item.marketType ?? "SPOT"}`;
                      const scan = signalByKey.get(scanKey);
                      return (
                        <div key={item._id} className="rounded-lg border border-border/70 bg-background/30 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs font-semibold">{item.symbol}</span>
                            <span className="text-[10px] text-muted-foreground">{item.marketType ?? "SPOT"} · {item.exchange}</span>
                          </div>
                          <div className="mt-3 grid grid-cols-2 gap-3">
                            <div>
                              <div className="text-[10px] uppercase tracking-wide text-emerald-500">Live price</div>
                              <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                                {quote?.available && quote.price != null ? fmtPrice(quote.price) : "Unavailable"}
                              </div>
                              <div className="mt-1 text-[10px] text-muted-foreground">
                                {quote?.available ? `Source: ${quote.sourceExchange ?? item.exchange}` : "No fresh quote"}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Scan price</div>
                              <div className="mt-1 font-mono text-sm tabular-nums">{scan ? fmtPrice(scan.price) : "—"}</div>
                              <div className="mt-1 text-[10px] text-muted-foreground">Last scan snapshot</div>
                            </div>
                          </div>
                          {quote?.available && quote.changePct24h != null && (
                            <div className={`mt-2 text-[10px] tabular-nums ${quote.changePct24h >= 0 ? "text-gate-pass" : "text-gate-block"}`}>
                              24h {quote.changePct24h >= 0 ? "+" : ""}{quote.changePct24h.toFixed(2)}%
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {items.length === 0 && <p className="py-4 text-xs text-muted-foreground">Add a pair to start receiving live quotes.</p>}
                  </CardContent>
                </Card>

                <Tabs defaultValue="spot" className="space-y-5">
                  <TabsList className="h-auto w-full flex-wrap justify-start gap-1 rounded-lg border border-border bg-card p-1 sm:w-fit">
                    <TabsTrigger value="spot" className={tabCls}>
                      Spot
                      <span className="ml-1 rounded bg-secondary px-1.5 text-[10px] tabular-nums">
                        {spotCount}
                      </span>
                    </TabsTrigger>
                    <TabsTrigger value="futures" className={tabCls}>
                      Futures
                      <span className="ml-1 rounded bg-secondary px-1.5 text-[10px] tabular-nums">
                        {futuresCount}
                      </span>
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="spot" className="space-y-4">
                    <TerminalList
                      marketType="SPOT"
                      items={items}
                      signals={signalByKey}
                      analyses={analysisByKey}
                      models={modelByKey}
                      history={historyByKey}
                      scanningIds={scanningIds}
                      analyzingIds={analyzingIds}
                      trainingIds={trainingIds}
                      paperIds={paperIds}
                      onScan={scan}
                      onAnalyze={analyzePair}
                      onTrain={train}
                      onPaper={paperOpen}
                      onFeedback={grade}
                      onRemove={remove}
                    />
                  </TabsContent>
                  <TabsContent value="futures" className="space-y-4">
                    <TerminalList
                      marketType="FUTURES"
                      items={items}
                      signals={signalByKey}
                      analyses={analysisByKey}
                      models={modelByKey}
                      history={historyByKey}
                      scanningIds={scanningIds}
                      analyzingIds={analyzingIds}
                      trainingIds={trainingIds}
                      paperIds={paperIds}
                      onScan={scan}
                      onAnalyze={analyzePair}
                      onTrain={train}
                      onPaper={paperOpen}
                      onFeedback={grade}
                      onRemove={remove}
                    />
                  </TabsContent>
                </Tabs>
              </div>
            )}

            {section === "signals" && (
              <div className="space-y-5">
                <PageIntro
                  kicker="Signals"
                  title="Signal ledger"
                  description="Latest scan per watchlist pair with direction, score, gate status, risk verdict and data quality. Open the Market Terminal for actions and charts."
                />
                <SignalLedger
                  rows={ledgerRows}
                  emptyNote="No signals yet. Add a pair in the Market Terminal and run a scan."
                />
              </div>
            )}

            {section === "research" && (
              <div className="space-y-5">
                <PageIntro
                  kicker="Research & intelligence"
                  title="Adaptive weights and model validation"
                  description="How graded outcomes change category weights, and the validation status of your trained models from the registry."
                />
                <ResearchPanel models={modelRows} />
                <AdaptivePanel rows={adaptive ?? []} />
              </div>
            )}

            {section === "portfolio" && (
              <div className="space-y-5">
                <PageIntro
                  kicker="Portfolio · paper trading"
                  title="Paper portfolio"
                  description="Simulated fills, margins, fees and funding. Paper trading is simulated — no real orders are placed."
                />
                <PaperPanel />
              </div>
            )}

            {section === "risk" && (
              <div className="space-y-5">
                <PageIntro
                  kicker="Risk & performance"
                  title="Risk plans and quality"
                  description="Stop-loss and take-profit levels, net risk/reward, risk quality and portfolio exposure from your latest scans."
                />
                <RiskPanel rows={riskRows} />
              </div>
            )}

            {section === "system" && (
              <div className="space-y-5">
                <PageIntro
                  kicker="System health"
                  title="Action ledger"
                  description="Recorded outcomes for scans, analyses, model training and paper actions: status, latency, errors and the per-kind 24-hour summary."
                />
                <SystemPanel />
              </div>
            )}
          </>
        )}

        {section === "settings" && (
          <div className="space-y-5">
            <PageIntro
              kicker="Settings"
              title="Account and data notes"
              description="Session identity, environment and data-handling notes for your SignalDesk account."
            />
            <SettingsPanel
              variant="live"
              email={user?.email ?? null}
              isGuest={Boolean(user?.isAnonymous)}
              watchlistCount={watchlist?.length}
              onHome={() => navigate("/")}
              onOpenDemo={() => navigate("/demo")}
              onSignOut={handleSignOut}
            />
          </div>
        )}
      </div>
    </AppShell>
  );
}

// SignalDesk terminal — produced by Mohammad Mahdi Soltani Kiyan
import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useAction } from "convex/react";
import { toast } from "sonner";
import { useNavigate } from "react-router";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { EXCHANGES, TIMEFRAMES, supportsFutures } from "@/convex/exchanges";
import { shrunkWinRate } from "@/engine/adaptive";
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
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
  Cpu,
  FlaskConical,
  Loader2,
  LogOut,
  Plus,
  Radar,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Wallet,
} from "lucide-react";
import type { Doc } from "@/convex/_generated/dataModel";

type WatchlistItem = Doc<"watchlist">;
type Signal = Doc<"signals">;
type AdaptiveRow = Doc<"adaptiveWeights">;
type Analysis = Doc<"aiAnalyses">;
type MlModel = Doc<"mlModels">;
type LiveQuoteView = {
  price: number;
  changePct24h: number;
  quoteVolume24h: number;
  observedAt: number;
};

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
  GOOD: "border-gate-pass/30 bg-gate-pass/5 text-gate-pass",
  DEGRADED: "border-gate-warn/30 bg-gate-warn/5 text-gate-warn",
  BAD: "border-gate-block/30 bg-gate-block/5 text-gate-block",
};

const gateStyles: Record<string, string> = {
  PASS: "border-gate-pass/40 bg-gate-pass/10 text-gate-pass",
  WARN: "border-gate-warn/40 bg-gate-warn/10 text-gate-warn",
  BLOCK: "border-gate-block/40 bg-gate-block/10 text-gate-block",
};

const sideStyles: Record<string, string> = {
  LONG: "border-gate-pass/40 bg-gate-pass/10 text-gate-pass",
  SHORT: "border-gate-block/40 bg-gate-block/10 text-gate-block",
  EXIT: "border-gate-warn/40 bg-gate-warn/10 text-gate-warn",
  HOLD: "border-border bg-secondary text-muted-foreground",
  NEUTRAL: "border-border bg-secondary text-muted-foreground",
};

const marketTypeStyles: Record<string, string> = {
  SPOT: "border-primary/40 bg-primary/10 text-primary",
  FUTURES: "border-gate-warn/40 bg-gate-warn/10 text-gate-warn",
};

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
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const regimeStyle = (name: string): string => {
  if (name.includes("BULL")) return "border-gate-pass/40 bg-gate-pass/10 text-gate-pass";
  if (name.includes("BEAR")) return "border-gate-block/40 bg-gate-block/10 text-gate-block";
  if (name === "RANGING") return "border-gate-warn/40 bg-gate-warn/10 text-gate-warn";
  return "border-border bg-secondary text-muted-foreground";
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
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <Input
        value={symbol}
        onChange={(e) => setSymbol(e.target.value.toUpperCase())}
        placeholder="BTC/USDT"
        className="font-mono sm:max-w-44"
      />
      <Select value={marketType} onValueChange={(v) => setMarketType(v as "SPOT" | "FUTURES")}>
        <SelectTrigger className="font-mono sm:w-32">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="SPOT" className="font-mono">SPOT</SelectItem>
          <SelectItem value="FUTURES" className="font-mono">FUTURES</SelectItem>
        </SelectContent>
      </Select>
      <Select value={effectiveExchange} onValueChange={setExchange}>
        <SelectTrigger className="font-mono sm:w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {exchangeOptions.map((x) => (
            <SelectItem key={x} value={x} className="font-mono">
              {x}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={timeframe} onValueChange={setTimeframe}>
        <SelectTrigger className="font-mono sm:w-24">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {TIMEFRAMES.map((t) => (
            <SelectItem key={t} value={t} className="font-mono">
              {t}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button onClick={submit} disabled={busy || disabled} className="gap-2 font-mono">
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
        Add
      </Button>
    </div>
  );
}

// ---------- Watchlist row / signal card ----------
function SignalCard({
  item,
  signal,
  analysis,
  model,
  history,
  liveQuote,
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
  liveQuote?: LiveQuoteView;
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
  const canFeedback =
    signal && signal.side !== "NEUTRAL" && !signal.feedback;
  const canPaper = signal && (signal.side === "LONG" || signal.side === "SHORT");

  const dq = signal ? dataQualityView(signal.dataQuality) : null;

  // Model artifact views (persisted as v.any() — read defensively, Phase 6/7).
  const mv: MetricsView = (model?.metrics as MetricsView) ?? {};
  const wfv: WalkForwardView | undefined = model?.walkForward as WalkForwardView | undefined;
  const cal = model?.calibration as CalibrationView | undefined;

  return (
    <Card className="border-border/70 bg-card/60">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="font-mono text-base tracking-tight">
              {item.symbol}
            </CardTitle>
            {liveQuote && (
              <Badge variant="outline" className="font-mono text-[10px] text-gate-pass">
                LIVE · ${fmtPrice(liveQuote.price)}
              </Badge>
            )}
            <Badge variant="secondary" className="font-mono text-xs">
              {item.exchange}
            </Badge>
            <Badge variant="secondary" className="font-mono text-xs">
              {item.timeframe}
            </Badge>
            <Badge
              variant="outline"
              className={`font-mono text-xs ${marketTypeStyles[item.marketType ?? "SPOT"]}`}
            >
              {item.marketType ?? "SPOT"}
            </Badge>
            {signal && (
              <>
                <Badge className={`font-mono text-xs ${sideStyles[signal.side]}`}>
                  {signal.side}
                </Badge>
                <Badge className={`font-mono text-xs ${gateStyles[signal.gate]}`}>
                  GATE:{signal.gate}
                </Badge>
                {signal.feedback && (
                  <Badge
                    variant="outline"
                    className={`font-mono text-xs ${
                      signal.feedback === "win"
                        ? "border-gate-pass/40 text-gate-pass"
                        : "border-gate-block/40 text-gate-block"
                    }`}
                  >
                    {signal.feedback === "win" ? "WIN" : "LOSS"}
                  </Badge>
                )}
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={onScan}
              disabled={scanning}
              className="gap-1.5 font-mono text-xs"
            >
              {scanning ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Radar className="size-3.5" />
              )}
              Scan
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={onAnalyze}
              disabled={analyzing || !signal}
              className="gap-1.5 font-mono text-xs"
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
              className="gap-1.5 font-mono text-xs"
            >
              {training ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Cpu className="size-3.5" />
              )}
              {hasModel ? "Retrain" : "Train"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={onPaper}
              disabled={paperBusy || !canPaper}
              title={canPaper ? "Open a paper position from this signal" : "Only LONG/SHORT signals can be paper-traded"}
              className="gap-1.5 font-mono text-xs"
            >
              {paperBusy ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Wallet className="size-3.5" />
              )}
              Paper
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={onRemove}
              className="gap-1.5 font-mono text-xs text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!signal && (
          <p className="font-mono text-sm text-muted-foreground">
            No scan yet — hit Scan to pull live data and score this pair.
          </p>
        )}
        {signal && (
          <>
            {(history?.length ?? 0) >= 2 && (
              <div className="flex items-center justify-end gap-2">
                <span className="font-mono text-[10px] tracking-wider text-muted-foreground">
                  SCORE HISTORY ({history!.length})
                </span>
                <ScoreSpark points={history!} />
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
              {[
                {
                  label: liveQuote ? "LIVE PRICE" : "SCAN PRICE",
                  value: `${fmtPrice(liveQuote?.price ?? signal.price)}`,
                },
                {
                  label: "24H",
                  value: `${(liveQuote?.changePct24h ?? signal.priceChangePct24h) >= 0 ? "+" : ""}${(liveQuote?.changePct24h ?? signal.priceChangePct24h).toFixed(2)}%`,
                  cls:
                    (liveQuote?.changePct24h ?? signal.priceChangePct24h) >= 0 ? "text-gate-pass" : "text-gate-block",
                },
                { label: "SCORE", value: signal.score.toFixed(1) },
                {
                  // Pre-Phase-20 T (mandate §28): never imply a proven
                  // probability. The asterisk marks it as either the heuristic
                  // blend or an unvalidated/validated model output — the exact
                  // status is stated in SIGNAL DETAIL (gate line).
                  label: "P(WIN)*",
                  value: `${signal.probability.toFixed(0)}%`,
                },
                { label: "RSI", value: signal.rsi.toFixed(1) },
                { label: "ATR", value: `${signal.atrPct.toFixed(2)}%` },
              ].map((m) => (
                <div
                  key={m.label}
                  className="rounded-lg border border-border/60 bg-secondary/30 px-3 py-2"
                >
                  <p className="font-mono text-[10px] tracking-wider text-muted-foreground">
                    {m.label}
                  </p>
                  <p className={`font-mono text-sm font-semibold ${m.cls ?? ""}`}>
                    {m.value}
                  </p>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-1.5">
              {signal.categoryScores.map((c) => (
                <span
                  key={c.category}
                  className={`rounded border px-2 py-0.5 font-mono text-xs ${
                    c.score > 0
                      ? "border-gate-pass/30 bg-gate-pass/5 text-gate-pass"
                      : c.score < 0
                        ? "border-gate-block/30 bg-gate-block/5 text-gate-block"
                        : "border-border text-muted-foreground"
                  }`}
                >
                  {c.category} {c.score > 0 ? "+" : ""}
                  {c.score.toFixed(0)}
                </span>
              ))}
              <span className="rounded border border-border px-2 py-0.5 font-mono text-xs text-muted-foreground">
                EMA {signal.emaStack}
              </span>
              {signal.regime && (
                <span className={`rounded border px-2 py-0.5 font-mono text-xs ${regimeStyle(signal.regime)}`}>
                  {signal.regime.replace(/_/g, " ")}
                </span>
              )}
              {dq && (
                <span className={`rounded border px-2 py-0.5 font-mono text-xs ${dqChipStyles[dq.quality] ?? "border-border text-muted-foreground"}`}>
                  DQ {dq.quality}
                </span>
              )}
              {signal.basisPct != null && (
                <span className="rounded border border-border/60 bg-secondary/30 px-2 py-0.5 font-mono text-xs text-muted-foreground">
                  BASIS {signal.basisPct >= 0 ? "+" : ""}{signal.basisPct.toFixed(2)}%
                </span>
              )}
              {signal.riskVerdict && (
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-xs ${
                    signal.riskVerdict === "APPROVED"
                      ? "border-gate-pass/40 bg-gate-pass/5 text-gate-pass"
                      : "border-gate-block/40 bg-gate-block/5 text-gate-block"
                  }`}
                >
                  {signal.riskVerdict === "APPROVED" ? (
                    <ShieldCheck className="mr-1 inline size-3" />
                  ) : (
                    <ShieldAlert className="mr-1 inline size-3" />
                  )}
                  RISK:{signal.riskVerdict}
                </span>
              )}
              {signal.riskBand && (
                <span
                  className={`rounded border px-2 py-0.5 font-mono text-xs ${
                    signal.riskBand === "STRONG"
                      ? "border-gate-pass/40 bg-gate-pass/5 text-gate-pass"
                      : signal.riskBand === "UNACCEPTABLE"
                        ? "border-gate-block/40 bg-gate-block/5 text-gate-block"
                        : signal.riskBand === "WEAK"
                          ? "border-gate-warn/40 bg-gate-warn/5 text-gate-warn"
                          : "border-border/60 bg-secondary/30 text-muted-foreground"
                  }`}
                >
                  RQS {signal.riskScore != null ? signal.riskScore.toFixed(0) : "—"} · {signal.riskBand}
                </span>
              )}
              {signal.riskRewardNet != null && (
                <span className="rounded border border-border/60 bg-secondary/30 px-2 py-0.5 font-mono text-xs text-muted-foreground">
                  R:R {signal.riskRewardNet.toFixed(2)} net
                </span>
              )}
            </div>

            {(signal.stopLoss != null || signal.takeProfit != null) && (
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground">
                <span className="rounded border border-border/60 bg-secondary/30 px-2 py-0.5">
                  SL {signal.stopLoss != null ? fmtPrice(signal.stopLoss) : "—"}
                </span>
                <span className="rounded border border-border/60 bg-secondary/30 px-2 py-0.5">
                  TP {signal.takeProfit != null ? fmtPrice(signal.takeProfit) : "—"}
                </span>
                {signal.liquidationDistancePct != null && (
                  <span
                    className="rounded border border-gate-warn/30 bg-gate-warn/5 px-2 py-0.5 text-gate-warn"
                    title="LIQUIDATION_ESTIMATE — linear isolated-margin approximation (~1/leverage), not a venue liquidation price; true distance is shorter (maintenance margin > 0)"
                  >
                    LIQ EST {signal.liquidationDistancePct.toFixed(1)}%
                  </span>
                )}
                {signal.unavailable && signal.unavailable.length > 0 && (
                  <span className="rounded border border-border/60 px-2 py-0.5">
                    {signal.unavailable.length} metric{signal.unavailable.length === 1 ? "" : "s"} UNAVAILABLE
                  </span>
                )}
              </div>
            )}

            <details className="group">
              <summary className="cursor-pointer font-mono text-xs text-muted-foreground hover:text-foreground">
                ▸ SIGNAL DETAIL — why this, why not otherwise
              </summary>
              <div className="mt-3 space-y-3">
                {(() => {
                  const why = signalWhy(signal);
                  return (
                    <div className="rounded-lg border border-border/60 bg-secondary/20 p-3">
                      <p className="font-mono text-xs font-semibold">{why.headline}</p>
                      <p className="mt-1 font-mono text-[11px] leading-5 text-muted-foreground">{why.gateReason}</p>
                      <div className="mt-2 grid gap-3 sm:grid-cols-2">
                        <div>
                          <p className="font-mono text-[10px] tracking-wider text-gate-pass">SUPPORTS THE SIGNAL</p>
                          <ul className="mt-1 space-y-0.5 font-mono text-[11px] leading-5 text-muted-foreground">
                            {why.supports.length === 0 && <li>—</li>}
                            {why.supports.map((line, i) => (
                              <li key={`sup-${i}`}>✓ {line}</li>
                            ))}
                          </ul>
                        </div>
                        <div>
                          <p className="font-mono text-[10px] tracking-wider text-gate-block">CONTRADICTS / WATCH</p>
                          <ul className="mt-1 space-y-0.5 font-mono text-[11px] leading-5 text-muted-foreground">
                            {why.contradicts.length === 0 && <li>—</li>}
                            {why.contradicts.map((line, i) => (
                              <li key={`con-${i}`}>✗ {line}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>
                  );
                })()}
                <div>
                  <p className="font-mono text-[10px] tracking-wider text-muted-foreground">REASONS ({signal.reasons.length})</p>
                  <ul className="mt-1 space-y-1 font-mono text-xs leading-5 text-muted-foreground">
                    {signalAuditLines(signal).map((line, i) => (
                      <li key={`audit-${i}`}>│ {line}</li>
                    ))}
                    {signal.reasons.map((r, i) => (
                      <li key={i}>├ {r}</li>
                    ))}
                    <li>└ scanned {timeAgo(signal.createdAt)}</li>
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
              </div>
            </details>

            {canFeedback && (
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-muted-foreground">
                  Grade this signal:
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onFeedback("win")}
                  className="h-7 gap-1.5 border-gate-pass/40 font-mono text-xs text-gate-pass hover:bg-gate-pass/10"
                >
                  <ThumbsUp className="size-3" /> Win
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onFeedback("loss")}
                  className="h-7 gap-1.5 border-gate-block/40 font-mono text-xs text-gate-block hover:bg-gate-block/10"
                >
                  <ThumbsDown className="size-3" /> Loss
                </Button>
              </div>
            )}
          </>
        )}
        {analysis && (
          <div className="rounded-lg border border-primary/25 bg-primary/5 p-3">
            <p className="mb-1.5 flex items-center gap-1.5 font-mono text-xs text-primary">
              <BrainCircuit className="size-3.5" />
              AI NOTE · {analysis.model} · {timeAgo(analysis.createdAt)}
            </p>
            <pre className="whitespace-pre-wrap font-mono text-xs leading-5 text-foreground/90">
              {analysis.summary}
            </pre>
          </div>
        )}
        {model && (
          <div className="rounded-lg border border-border/60 bg-secondary/20 p-3">
            <p className="mb-1.5 flex items-center gap-1.5 font-mono text-xs text-primary">
              <FlaskConical className="size-3.5" />
              MODEL · {model.modelVersion} · {model.algorithm} · trained {timeAgo(model.trainedAt)}
            </p>
            <p className="font-mono text-xs leading-5 text-muted-foreground">
              SPLIT AUC {mv.rocAuc != null ? mv.rocAuc.toFixed(3) : "—"} · PR{" "}
              {mv.prAuc != null ? mv.prAuc.toFixed(3) : "—"} · Brier{" "}
              {mv.brier != null ? mv.brier.toFixed(3) : "—"} · τ {model.threshold.toFixed(2)}
            </p>
            <p className="font-mono text-xs leading-5 text-muted-foreground">
              {wfv?.status === "APPLIED"
                ? `WALK-FORWARD OOF AUC ${
                    wfv.result?.pooledAuc != null ? wfv.result.pooledAuc.toFixed(3) : "—"
                  } · ${wfv.result?.folds?.length ?? 0} folds`
                : `WALK-FORWARD: ${wfv?.reason ?? "not justified"}`}
            </p>
            {cal?.status === "APPLIED" && (
              <p className="font-mono text-xs leading-5 text-muted-foreground">
                CALIBRATED OOF BRIER{" "}
                {cal.oofBrierBefore != null ? cal.oofBrierBefore.toFixed(3) : "—"} →{" "}
                {cal.oofBrierAfter != null ? cal.oofBrierAfter.toFixed(3) : "—"} ({cal.oofRows ?? 0} rows)
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// Score sparkline over this scope's recent scans (chronological left→right).
// Pure SVG from props — deterministic, no hooks, no time reads.
function ScoreSpark({ points }: { points: { score: number }[] }) {
  if (points.length < 2) return null;
  const w = 96;
  const h = 28;
  const step = w / (points.length - 1);
  const y = (score: number) => h / 2 - (Math.max(-100, Math.min(100, score)) / 100) * (h / 2 - 2);
  const d = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(2)},${y(p.score).toFixed(2)}`)
    .join(" ");
  const last = points[points.length - 1].score;
  const color = last > 0 ? "text-gate-pass" : last < 0 ? "text-gate-block" : "text-muted-foreground";
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={`h-7 w-24 ${color}`} aria-hidden>
      <line x1="0" y1={h / 2} x2={w} y2={h / 2} stroke="currentColor" strokeOpacity="0.25" strokeDasharray="2 3" strokeWidth="1" />
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

// ---------- Terminal list (Phase 10) ----------
// Market-type-scoped view: one terminal per SPOT / FUTURES with its own empty
// state and futures capability note (T7 — differentiated terminals). All data
// flows in from the Dashboard; the component stays presentational.
function TerminalList({
  marketType,
  items,
  signals,
  analyses,
  models,
  history,
  liveQuotes,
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
  liveQuotes: Map<string, LiveQuoteView>;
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
  // Master Phase 17: signal ranking + symbol search over the terminal.
  const [sortBy, setSortBy] = useState<SignalSortKey>("NEWEST");
  const [query, setQuery] = useState("");
  const signalOf = useCallback(
    (item: WatchlistItem) =>
      signals.get(`${item.symbol}|${item.exchange}|${item.timeframe}|${item.marketType ?? "SPOT"}`),
    [signals],
  );
  const visible = useMemo(() => {
    const q = query.trim().toUpperCase();
    const filtered = q ? scoped.filter((i) => i.symbol.toUpperCase().includes(q)) : scoped;
    return sortWatchlistBySignals(filtered, signalOf, sortBy);
  }, [scoped, query, signalOf, sortBy]);
  return (
    <div className="space-y-4">
      {scoped.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search symbol…"
            className="h-8 w-40 font-mono text-xs"
          />
          <Select value={sortBy} onValueChange={(v) => setSortBy(v as SignalSortKey)}>
            <SelectTrigger className="h-8 w-44 font-mono text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SIGNAL_SORT_OPTIONS.map((o) => (
                <SelectItem key={o.key} value={o.key} className="font-mono text-xs">
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="font-mono text-[10px] text-muted-foreground">
            {visible.length} of {scoped.length} pair{scoped.length === 1 ? "" : "s"}
          </span>
        </div>
      )}
      {marketType === "FUTURES" && (
        <p className="font-mono text-xs leading-5 text-muted-foreground">
          Derivatives categories (FUNDING / OPEN_INTEREST / POSITIONING) are scored where
          the venue exposes them — binance, bybit, okx. MEXC/KuCoin futures scans return
          UNSUPPORTED_EXCHANGE by design; missing metrics render UNAVAILABLE, never 0.
        </p>
      )}
      {scoped.length === 0 ? (
        <Card className="border-dashed border-border/60 bg-card/40">
          <CardContent className="py-8 text-center font-mono text-sm text-muted-foreground">
            No {marketType.toLowerCase()} pairs on the watchlist yet — add one above and scan it.
          </CardContent>
        </Card>
      ) : visible.length === 0 ? (
        <Card className="border-dashed border-border/60 bg-card/40">
          <CardContent className="py-6 text-center font-mono text-sm text-muted-foreground">
            No pair matches “{query}”.
          </CardContent>
        </Card>
      ) : (
        visible.map((item) => {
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
              liveQuote={liveQuotes.get(`${item.symbol}|${item.exchange}|${item.marketType ?? "SPOT"}`)}
              scanning={scanningIds.has(item._id)}
              analyzing={analyzingIds.has(item._id)}
              training={trainingIds.has(item._id)}
              paperBusy={paperIds.has(item._id)}
              hasModel={models.has(key)}
              onScan={() => onScan(item._id)}
              onAnalyze={() =>
                onAnalyze(item.symbol, item.exchange, item.timeframe, item.marketType ?? "SPOT", item._id)
              }
              onTrain={() =>
                onTrain(item.symbol, item.exchange, item.timeframe, item.marketType ?? "SPOT", item._id)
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
        })
      )}
    </div>
  );
}

// ---------- Adaptive weights panel ----------
function AdaptivePanel({ rows }: { rows: AdaptiveRow[] }) {
  // Render-safe wall-clock (purity rule) — also re-renders staleness markers.
  const nowMs = useNowMs();
  const learned = rows.filter((r) => r.wins + r.losses > 0);
  return (
    <Card className="border-border/70 bg-card/60">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 font-mono text-sm">
          <Activity className="size-4 text-primary" />
          ADAPTIVE WEIGHTS
          <Badge variant="outline" className="ml-1 font-mono text-[10px] text-muted-foreground">
            adaptive-2.0.0 · 14d decay
          </Badge>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {learned.length === 0 ? (
          <p className="font-mono text-xs leading-5 text-muted-foreground">
            No feedback recorded yet. Grade signals as win/loss and categories
            that predict your outcomes get boosted toward 1.5x while unreliable
            ones get damped toward 0.5x. Evidence shrinks continuously toward
            the neutral prior and decays with a 14-day half-life, so stale
            feedback fades instead of counting like yesterday's.
          </p>
        ) : (
          <div className="space-y-2">
            {learned.map((r) => {
              const n = r.wins + r.losses;
              const rate = Math.round((r.wins / n) * 100);
              const mult = shrunkWinRate(
                { win: r.wins, loss: r.losses, lastUpdatedAtMs: r.lastUpdatedAt },
                nowMs,
              );
              const multiplier = 0.5 + mult; // same mapping as adaptiveMultiplier
              const stale = r.lastUpdatedAt !== undefined && nowMs - r.lastUpdatedAt > 14 * 24 * 3_600_000;
              return (
                <div
                  key={r._id}
                  className="flex items-center justify-between gap-3 font-mono text-xs"
                >
                  <span className="truncate">
                    {r.symbol} · {r.exchange} · {(r.marketType ?? "SPOT").toLowerCase()} ·{" "}
                    <span className="text-primary">{r.category}</span>
                    {stale && <span className="ml-1 text-gate-warn">(stale)</span>}
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
                    <span>
                      {r.wins}W/{r.losses}L
                    </span>
                    <span className={rate >= 50 ? "text-gate-pass" : "text-gate-block"}>
                      {rate}%
                    </span>
                    <span
                      className={
                        multiplier > 1.05
                          ? "text-gate-pass"
                          : multiplier < 0.95
                            ? "text-gate-block"
                            : "text-muted-foreground"
                      }
                    >
                      ×{multiplier.toFixed(2)}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ---------- Master Phase 17: terminal candle chart (pure SVG, no deps) ----------
const CHART_W = 720;
const CHART_H = 220;
const VOLUME_H = 36;

/**
 * Chart section inside SIGNAL DETAIL: lazily pulls 180 cached candles via the
 * rate-limited action on first expand (or manual refresh), overlays EMA21 +
 * session VWAP, and marks the risk plan's SL/TP.
 */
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
  const [data, setData] = useState<
    { time: number; open: number; high: number; low: number; close: number; volume: number }[] | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const rows = await getCandles({ symbol, exchange, timeframe, marketType });
      setData(rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Chart data failed");
    } finally {
      setBusy(false);
    }
  }, [getCandles, symbol, exchange, timeframe, marketType]);

  const overlays = useMemo(() => {
    if (!data || data.length === 0) return { emaVals: [] as (number | null)[], vwapVals: [] as (number | null)[] };
    return {
      emaVals: ema(
        data.map((c) => c.close),
        21,
      ).map((v) => (Number.isFinite(v) ? v : null)),
      vwapVals: vwapSeries(data),
    };
  }, [data]);

  return (
    <div className="rounded-lg border border-border/60 bg-secondary/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="font-mono text-[10px] tracking-wider text-muted-foreground">
          MARKET CHART · {symbol} {timeframe} {marketType}
        </p>
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={busy} className="h-7 gap-1.5 font-mono text-[10px]">
          {busy ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />}
          {data ? "Refresh" : "Load chart"}
        </Button>
      </div>
      {error && <p className="mt-2 font-mono text-[11px] text-gate-block">{error}</p>}
      {data && data.length > 0 && (
        <div className="mt-2">
          <CandleChart candles={data} emaSeries={overlays.emaVals} vwapSeries={overlays.vwapVals} stopLoss={stopLoss} takeProfit={takeProfit} />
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
  const scale = chartScale(candles, [...emaSeries, ...vwapVals], [stopLoss ?? NaN, takeProfit ?? NaN], CHART_W, CHART_H);
  if (!scale || n === 0) {
    return (
      <p className="py-6 text-center font-mono text-xs text-muted-foreground">No chart data.</p>
    );
  }
  const maxVol = Math.max(...candles.map((c) => c.volume), 1e-9);
  const bodyW = Math.max(1, scale.band * 0.6);
  const last = candles[n - 1]!;
  const hb = hover != null ? candles[hover] : null;
  const fmtT = (t: number) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <div>
      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H + VOLUME_H + 18}`}
        className="w-full select-none"
        role="img"
        aria-label="Candlestick chart with EMA and VWAP overlays"
        onMouseLeave={() => setHover(null)}
      >
        {/* gridlines: 4 horizontal levels with price labels */}
        {[0, 1, 2, 3].map((i) => {
          const price = scale.max - ((scale.max - scale.min) * i) / 3;
          const yy = scale.y(price);
          return (
            <g key={i}>
              <line x1={0} x2={CHART_W} y1={yy} y2={yy} className="stroke-border/40" strokeWidth={1} />
              <text x={CHART_W - 2} y={yy - 3} textAnchor="end" className="fill-muted-foreground" fontSize={9} fontFamily="monospace">
                {fmtPrice(price)}
              </text>
            </g>
          );
        })}
        {/* volume bars (bottom strip) */}
        {candles.map((c, i) => {
          const vh = (c.volume / maxVol) * VOLUME_H;
          return (
            <rect
              key={`v${i}`}
              x={scale.x(i) - bodyW / 2}
              y={CHART_H + VOLUME_H - vh}
              width={bodyW}
              height={vh}
              className={c.close >= c.open ? "fill-gate-pass/30" : "fill-gate-block/30"}
            />
          );
        })}
        {/* candles */}
        {candles.map((c, i) => {
          const up = c.close >= c.open;
          const yO = scale.y(c.open);
          const yC = scale.y(c.close);
          const top = Math.min(yO, yC);
          const hgt = Math.max(1, Math.abs(yC - yO));
          return (
            <g key={i} onMouseEnter={() => setHover(i)}>
              <line x1={scale.x(i)} x2={scale.x(i)} y1={scale.y(c.high)} y2={scale.y(c.low)} className={up ? "stroke-gate-pass/70" : "stroke-gate-block/70"} strokeWidth={1} />
              <rect x={scale.x(i) - bodyW / 2} y={top} width={bodyW} height={hgt} className={up ? "fill-gate-pass/60" : "fill-gate-block/60"} />
            </g>
          );
        })}
        {/* EMA + VWAP polylines */}
        {[
          { vals: emaSeries, cls: "stroke-primary/80", dash: undefined as string | undefined },
          { vals: vwapVals, cls: "stroke-gate-warn/80", dash: "4 3" },
        ].map((ov, oi) => {
          const pts = ov.vals
            .map((v, i) => (v != null ? `${scale.x(i).toFixed(1)},${scale.y(v).toFixed(1)}` : null))
            .filter((p): p is string => p != null)
            .join(" ");
          return pts ? <polyline key={oi} points={pts} fill="none" className={ov.cls} strokeWidth={1.5} strokeDasharray={ov.dash} /> : null;
        })}
        {/* risk plan levels */}
        {stopLoss != null && scale.y(stopLoss) >= -4 && scale.y(stopLoss) <= CHART_H + 4 && (
          <line x1={0} x2={CHART_W} y1={scale.y(stopLoss)} y2={scale.y(stopLoss)} className="stroke-gate-block" strokeWidth={1} strokeDasharray="6 4" />
        )}
        {takeProfit != null && scale.y(takeProfit) >= -4 && scale.y(takeProfit) <= CHART_H + 4 && (
          <line x1={0} x2={CHART_W} y1={scale.y(takeProfit)} y2={scale.y(takeProfit)} className="stroke-gate-pass" strokeWidth={1} strokeDasharray="6 4" />
        )}
        {/* hover crosshair */}
        {hover != null && hb && (
          <line x1={scale.x(hover)} x2={scale.x(hover)} y1={0} y2={CHART_H + VOLUME_H} className="stroke-foreground/30" strokeWidth={1} strokeDasharray="3 3" />
        )}
        <text x={2} y={CHART_H + VOLUME_H + 12} className="fill-muted-foreground" fontSize={9} fontFamily="monospace">
          {fmtT(candles[0]!.time)} → {fmtT(last.time)} · {n} bars
        </text>
      </svg>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-muted-foreground">
        <span>
          <span className="text-primary">— EMA21</span> · <span className="text-gate-warn">-- VWAP</span> · SL dashed red · TP dashed green
        </span>
        <span className="min-h-[1em]">
          {hb
            ? `O ${fmtPrice(hb.open)} H ${fmtPrice(hb.high)} L ${fmtPrice(hb.low)} C ${fmtPrice(hb.close)} · vol ${hb.volume.toFixed(0)} · ${fmtT(hb.time)}`
            : "hover the chart for per-bar detail"}
        </span>
      </div>
    </div>
  );
}

// ---------- Paper trading (Phase 9) ----------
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
      toast.success(`Paper ${marketType.toLowerCase()} account ${account ? "reset" : "created"} — ${fmtQuote(eq)} quote`);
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
        toast.success(res.length ? `No exits triggered — ${res.length} position(s) marked to market` : "No open paper positions");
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
  return (
    <div className="space-y-4">
      <Card className="border-border/70 bg-card/60">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 font-mono text-sm tracking-wider">
              <Wallet className="size-4" /> PAPER ACCOUNT
            </CardTitle>
            <div className="flex items-center gap-2">
              <Select value={marketType} onValueChange={(v) => setMarketType(v as "SPOT" | "FUTURES")}>
                <SelectTrigger className="h-8 w-24 font-mono text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="SPOT">SPOT</SelectItem>
                  <SelectItem value="FUTURES">FUTURES</SelectItem>
                </SelectContent>
              </Select>
              <Input
                value={equityInput}
                onChange={(e) => setEquityInput(e.target.value)}
                inputMode="decimal"
                className="h-8 w-28 font-mono text-xs"
                placeholder="10000"
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => void reset()}
                disabled={busy === "reset"}
                className="gap-1.5 font-mono text-xs"
              >
                {busy === "reset" ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
                {account ? "Reset" : "Create"}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {!account ? (
            <p className="font-mono text-sm text-muted-foreground">
              No paper {marketType.toLowerCase()} account yet. Enter a starting equity and create one.
              Simulated fills only — no real orders, no keys, no withdrawals.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3 font-mono text-xs sm:grid-cols-3 lg:grid-cols-6">
              {[
                { label: "CASH (REALIZED)", value: fmtQuote(account.cashQuote) },
                { label: "UNREALIZED", value: `${stats && stats.openUnrealizedQuote >= 0 ? "+" : ""}${fmtQuote(stats?.openUnrealizedQuote ?? 0)}` },
                { label: "EQUITY (M2M)", value: fmtQuote(equity) },
                { label: "OPEN MARGIN", value: fmtQuote(stats?.openMargin ?? 0) },
                { label: "REALIZED PNL", value: `${(stats?.realizedPnlQuote ?? 0) >= 0 ? "+" : ""}${fmtQuote(stats?.realizedPnlQuote ?? 0)}` },
                {
                  label: "WIN RATE",
                  value: stats?.winRate != null ? `${Math.round(stats.winRate * 100)}% (${stats.winCount}/${stats.closedCount})` : "—",
                },
              ].map((m) => (
                <div key={m.label}>
                  <p className="text-[10px] tracking-wider text-muted-foreground">{m.label}</p>
                  <p className="text-sm">{m.value}</p>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {account && (
        <>
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void runSettle()}
              disabled={busy === "settle"}
              className="gap-1.5 font-mono text-xs"
            >
              {busy === "settle" ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
              Settle / mark to market
            </Button>
          </div>

          {portfolio && (
            <Card className="border-border/70 bg-card/60">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center justify-between font-mono text-xs tracking-wider text-muted-foreground">
                  <span>PORTFOLIO RISK — CORRELATION-WEIGHTED</span>
                  <span className="text-[10px] normal-case opacity-60">{portfolio.corrVersion}</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-2 gap-3 font-mono text-xs sm:grid-cols-3 lg:grid-cols-6">
                  {[
                    { label: "OPEN RISK (GROSS)", value: `${portfolio.grossOpenRiskPct.toFixed(1)}% equity`, warn: portfolio.grossOpenRiskPct > portfolio.caps.maxEffectivePct },
                    {
                      label: "OPEN RISK (EFFECTIVE)",
                      value: `${portfolio.effectiveOpenRiskPct.toFixed(1)}% equity`,
                      warn: portfolio.effectiveOpenRiskPct > portfolio.caps.maxEffectivePct,
                    },
                    { label: "MARGIN FREE", value: fmtQuote(portfolio.marginAvailable) },
                    { label: "AVG LEVERAGE", value: portfolio.leverageInUse > 0 ? `${portfolio.leverageInUse.toFixed(1)}×` : "—" },
                    { label: "CONCENTRATION (HHI)", value: portfolio.hhiBase > 0 ? portfolio.hhiBase.toFixed(2) : "—" },
                    { label: "DIVERSIFICATION", value: portfolio.grossOpenRiskQuote > 0 ? `${((1 - portfolio.effectiveOpenRiskQuote / portfolio.grossOpenRiskQuote) * 100).toFixed(0)}% discount` : "—" },
                  ].map((m) => (
                    <div key={m.label}>
                      <p className="text-[10px] tracking-wider text-muted-foreground">{m.label}</p>
                      <p className={m.warn ? "text-gate-block" : ""}>{m.value}</p>
                    </div>
                  ))}
                </div>
                {(portfolio.perTheme.length > 0 || portfolio.perBase.length > 0) && (
                  <div className="grid gap-3 text-[10px] font-mono text-muted-foreground sm:grid-cols-2">
                    <div>
                      <p className="tracking-wider">SECTOR / THEME EXPOSURE (risk share of equity)</p>
                      <div className="mt-1 space-y-1">
                        {portfolio.perTheme.map((t) => (
                          <div key={t.key} className="flex items-center justify-between gap-2">
                            <span>{t.key}</span>
                            <span className={t.sharePct > portfolio.caps.maxGroupPct ? "text-gate-block" : t.sharePct >= 0.8 * portfolio.caps.maxGroupPct ? "text-gate-warn" : ""}>
                              {t.sharePct.toFixed(1)}%
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div>
                      <p className="tracking-wider">TOP ASSET EXPOSURE (risk share of equity)</p>
                      <div className="mt-1 space-y-1">
                        {portfolio.perBase.slice(0, 5).map((b) => (
                          <div key={b.key} className="flex items-center justify-between gap-2">
                            <span>{b.key}</span>
                            <span className={b.sharePct > portfolio.caps.maxBasePct ? "text-gate-block" : b.sharePct >= 0.8 * portfolio.caps.maxBasePct ? "text-gate-warn" : ""}>
                              {b.sharePct.toFixed(1)}%
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                <p className="font-mono text-[10px] text-muted-foreground">
                  Correlations are declared priors ({portfolio.corrVersion}), not estimates: same asset 0.95 · same sector 0.75 · shared quote leg 0.55 · market factor 0.35 · disjoint universes 0.15. Entries are blocked above the caps — ten "good" signals can still be one large bet.
                </p>
              </CardContent>
            </Card>
          )}

          {(positions?.open.length ?? 0) > 0 && (
            <Card className="border-border/70 bg-card/60">
              <CardHeader className="pb-2">
                <CardTitle className="font-mono text-xs tracking-wider text-muted-foreground">OPEN POSITIONS</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {positions!.open.map((p) => (
                  <div key={p._id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2 font-mono text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={p.side === "LONG" ? "default" : "secondary"} className="font-mono">{p.side}</Badge>
                      <span>{p.symbol}</span>
                      <span className="text-muted-foreground">{p.exchange} {p.timeframe}</span>
                      {p.leverage > 1 && <Badge variant="outline" className="font-mono">{p.leverage}×</Badge>}
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-muted-foreground">
                        fill {fmtPrice(p.entryPrice)} · mark {p.markPrice != null ? fmtPrice(p.markPrice) : "—"}
                        {p.entryVolumeRefPct != null && ` · ${(p.entryVolumeRefPct * 100).toFixed(2)}% ADV`}
                      </span>
                      {(p.slippageNote || p.fundingPctPer8h != null) && (
                        <span className="text-[10px] text-amber-500/80">
                          {p.fundingPctPer8h != null
                            ? `funding ${(p.fundingPctPer8h * 100).toFixed(4)}%/8h`
                            : p.slippageNote}
                        </span>
                      )}
                      <span className={(p.unrealizedPnlQuote ?? 0) >= 0 ? "text-gate-pass" : "text-gate-block"}>
                        {(p.unrealizedPnlQuote ?? 0) >= 0 ? "+" : ""}{fmtQuote(p.unrealizedPnlQuote ?? 0)}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void manualClose(p._id, p.symbol)}
                        disabled={busy === p._id}
                        className="h-7 font-mono text-[10px]"
                      >
                        {busy === p._id ? <Loader2 className="size-3 animate-spin" /> : "Close"}
                      </Button>
                    </div>
                  </div>
                ))}
                <p className="font-mono text-[10px] text-muted-foreground">
                  Funding accrues per position at the venue rate captured at entry (side-aware: longs pay positive rates); slippage is size-aware against 24h ADV. Positions without a rate disclose it above.
                </p>
              </CardContent>
            </Card>
          )}

          {(positions?.closed.length ?? 0) > 0 && (
            <Card className="border-border/70 bg-card/60">
              <CardHeader className="pb-2">
                <CardTitle className="font-mono text-xs tracking-wider text-muted-foreground">CLOSED TRADES (LAST 50)</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {positions!.closed.map((p) => (
                  <div key={p._id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2 font-mono text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={p.outcome === "TP" ? "default" : p.outcome === "SL" ? "destructive" : "secondary"} className="font-mono">{p.outcome}</Badge>
                      <span>{p.symbol}</span>
                      <Badge variant="outline" className="font-mono">{p.side}</Badge>
                      <span className="text-muted-foreground">{p.barsHeld ?? 0} bars</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="text-muted-foreground">{fmtPrice(p.entryPrice ?? 0)} → {p.exitPrice != null ? fmtPrice(p.exitPrice) : "—"}</span>
                      <span className={(p.pnlQuote ?? 0) >= 0 ? "text-gate-pass" : "text-gate-block"}>
                        {(p.pnlQuote ?? 0) >= 0 ? "+" : ""}{fmtQuote(p.pnlQuote ?? 0)}
                      </span>
                      <span className="text-muted-foreground">fees {fmtQuote(p.feesQuote ?? 0)}</span>
                      {(p.fundingPaid ?? 0) !== 0 && (
                        <span className="text-muted-foreground">funding {fmtQuote(p.fundingPaid ?? 0)}</span>
                      )}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

// ---------- System observability (Phase 11, T9) ----------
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
  return (
    <div className="space-y-4">
      <Card className="border-border/70 bg-card/60">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 font-mono text-sm">
            <Cpu className="size-4 text-primary" />
            ACTION LEDGER
            <Badge variant="outline" className="ml-1 font-mono text-[10px] text-muted-foreground">
              {summary?.version ?? "obs"} · 24h window
            </Badge>
            {summary && (
              <span className="ml-auto font-mono text-[10px] font-normal text-muted-foreground">
                {summary.sampled} retained event{summary.sampled === 1 ? "" : "s"}
              </span>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {kinds.length === 0 ? (
            <p className="font-mono text-xs leading-5 text-muted-foreground">
              No action outcomes recorded yet. Every scan, AI analysis, model
              training, and paper action appends one row here — ok/failed,
              duration, and scope — with 500-event retention per user. Events
              are per-account; a ledger failure never affects the action itself.
            </p>
          ) : (
            <div className="space-y-2">
              {kinds.map((k) => (
                <div
                  key={k.kind}
                  className="flex items-center justify-between gap-3 font-mono text-xs"
                >
                  <span className="truncate font-semibold">{k.kind}</span>
                  <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
                    <span>
                      {k.count} run{k.count === 1 ? "" : "s"}
                    </span>
                    <span
                      className={
                        k.errorRate === 0
                          ? "text-gate-pass"
                          : k.errorRate > 0.2
                            ? "text-gate-block"
                            : "text-gate-warn"
                      }
                    >
                      {(k.errorRate * 100).toFixed(0)}% err
                    </span>
                    {k.avgMs !== null && <span>avg {Math.round(k.avgMs)}ms</span>}
                    {k.p95Ms !== null && <span>p95 {Math.round(k.p95Ms)}ms</span>}
                    {k.lastAt !== null && (
                      <span className={k.lastOk ? "text-gate-pass" : "text-gate-block"}>
                        {fmtAgo(k.lastAt, nowMs)}
                      </span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      <Card className="border-border/70 bg-card/60">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 font-mono text-sm">
            <Activity className="size-4 text-primary" />
            RECENT EVENTS
          </CardTitle>
        </CardHeader>
        <CardContent>
          {events.length === 0 ? (
            <p className="font-mono text-xs leading-5 text-muted-foreground">
              Nothing in the ledger yet — outcomes appear here as actions run.
            </p>
          ) : (
            <div className="space-y-2.5">
              {events.map((e) => (
                <div key={e._id} className="flex items-start gap-2 font-mono text-xs">
                  <span
                    className={`mt-1 inline-block size-1.5 shrink-0 rounded-full ${
                      e.ok ? "bg-gate-pass" : "bg-gate-block"
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate">
                        <span className="font-semibold">{e.kind}</span>
                        {e.scope && (
                          <span className="text-muted-foreground"> · {e.scope}</span>
                        )}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {e.durationMs !== undefined ? `${e.durationMs}ms · ` : ""}
                        {fmtAgo(e.createdAt, nowMs)}
                      </span>
                    </div>
                    {!e.ok && e.detail && (
                      <p className="truncate text-gate-block">{e.detail}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ---------- Page ----------
export default function Dashboard() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const watchlist = useQuery(api.signals.listWatchlist, {});
  const signals = useQuery(api.signals.listSignals, { limit: 60 });
  const analyses = useQuery(api.signals.listAnalyses, {});
  // Phase 10: slim per-scope scan history for the terminal sparklines.
  const history = useQuery(api.signals.listSignalHistory, {});
  const adaptive = useQuery(api.signals.getAdaptiveStats, {});
  const getLiveQuotes = useAction(api.signals.getLiveQuotesAction);
  const [liveQuotes, setLiveQuotes] = useState<Map<string, LiveQuoteView>>(new Map());

  // Poll public exchange tickers independently from signal scans. A single
  // batched action covers the watchlist every 15 seconds; overlapping polls
  // are suppressed and unmounts discard late responses.
  useEffect(() => {
    if (!watchlist || watchlist.length === 0) {
      setLiveQuotes(new Map());
      return;
    }
    let disposed = false;
    let inFlight = false;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const rows = await getLiveQuotes({
          items: watchlist.map((item) => ({
            symbol: item.symbol,
            exchange: item.exchange as (typeof EXCHANGES)[number],
            marketType: item.marketType ?? "SPOT",
          })),
        });
        if (!disposed) {
          const next = new Map<string, LiveQuoteView>();
          for (const row of rows) {
            if (row.available) {
              next.set(row.key, {
                price: row.price,
                changePct24h: row.changePct24h,
                quoteVolume24h: row.quoteVolume24h,
                observedAt: row.observedAt,
              });
            }
          }
          setLiveQuotes(next);
        }
      } catch {
        // Never keep a quote marked live after a failed refresh.
        if (!disposed) setLiveQuotes(new Map());
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 15_000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [watchlist, getLiveQuotes]);
  const runScan = useAction(api.signals.runScanAction);
  const scanAll = useAction(api.signals.scanAllAction);
  const analyze = useAction(api.signals.analyzeWithAI);
  const trainModel = useAction(api.ml.trainMetaModel);
  const feedback = useMutation(api.signals.giveFeedback);
  const removeItem = useMutation(api.signals.removeWatchlist);
  const openPaper = useAction(api.paper.openPaperPosition);

  // Newest trained model per scope (registry is append-only; first hit wins
  // since listModels is newest-first) — used for the Train/Retrain card state.
  // Phase 12 audit P12-1: the query is auth-scoped server-side; no userId arg.
  const models = useQuery(api.ml.listModels, user ? {} : "skip");
  const [scanningIds, setScanningIds] = useState<Set<string>>(new Set());
  const [analyzingIds, setAnalyzingIds] = useState<Set<string>>(new Set());
  const [trainingIds, setTrainingIds] = useState<Set<string>>(new Set());
  const [paperIds, setPaperIds] = useState<Set<string>>(new Set());
  const [bulkScanning, setBulkScanning] = useState(false);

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
        const auc = res.walkForward.status === "APPLIED" ? res.walkForward.result?.pooledAuc : null;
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

  return (
    <main className="min-h-screen bg-background text-foreground">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/85 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-md bg-primary font-mono text-sm font-bold text-primary-foreground">
              &gt;_
            </span>
            <span className="font-mono text-sm font-bold tracking-[0.2em]">SIGNALDESK</span>
            <Badge variant="outline" className="ml-2 hidden font-mono text-xs sm:inline-flex">
              TERMINAL
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="hidden font-mono text-[10px] text-muted-foreground lg:inline-flex">
              PROD. MOHAMMAD MAHDI SOLTANI KIYAN
            </Badge>
            {user?.email && (
              <span className="hidden font-mono text-xs text-muted-foreground md:inline">
                {user.email}
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={handleSignOut}
              className="gap-1.5 font-mono text-xs"
            >
              <LogOut className="size-3.5" />
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6">
        {/* Controls */}
        <Card className="border-border/70 bg-card/60">
          <CardHeader className="pb-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CardTitle className="font-mono text-sm">WATCHLIST CONTROL</CardTitle>
              <Button
                size="sm"
                onClick={scanEverything}
                disabled={bulkScanning || !watchlist || watchlist.length === 0}
                className="gap-1.5 font-mono text-xs"
              >
                {bulkScanning ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
                Scan all
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <AddSymbolForm disabled={!watchlist} />
          </CardContent>
        </Card>

        {/* Signals list — Phase 10: differentiated SPOT / FUTURES terminals (T7) */}
        <Tabs defaultValue="spot" className="space-y-4">
          <TabsList className="font-mono">
            <TabsTrigger value="spot" className="text-xs">
              SPOT TERMINAL
            </TabsTrigger>
            <TabsTrigger value="futures" className="text-xs">
              FUTURES TERMINAL
            </TabsTrigger>
            <TabsTrigger value="adaptive" className="text-xs">
              ADAPTIVE
            </TabsTrigger>
            <TabsTrigger value="paper" className="text-xs">
              PAPER
            </TabsTrigger>
            <TabsTrigger value="system" className="text-xs">
              SYSTEM
            </TabsTrigger>
          </TabsList>
          <TabsContent value="spot" className="space-y-4">
            <TerminalList
              marketType="SPOT"
              items={watchlist ?? []}
              signals={signalByKey}
              analyses={analysisByKey}
              models={modelByKey}
              history={historyByKey}
              liveQuotes={liveQuotes}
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
              items={watchlist ?? []}
              signals={signalByKey}
              analyses={analysisByKey}
              models={modelByKey}
              history={historyByKey}
              liveQuotes={liveQuotes}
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
          <TabsContent value="adaptive">
            <AdaptivePanel rows={adaptive ?? []} />
          </TabsContent>
          <TabsContent value="paper" className="space-y-4">
            <PaperPanel />
          </TabsContent>
          <TabsContent value="system">
            <SystemPanel />
          </TabsContent>
        </Tabs>

        <footer className="border-t border-border/60 pt-4 text-center font-mono text-[10px] tracking-wider text-muted-foreground">
          SIGNALDESK · PUBLIC MARKET DATA ONLY · NOT FINANCIAL ADVICE · PRODUCED BY MOHAMMAD MAHDI SOLTANI KIYAN
        </footer>
      </div>
    </main>
  );
}

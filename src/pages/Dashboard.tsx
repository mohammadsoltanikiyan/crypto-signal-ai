// SignalDesk terminal — produced by Mohammad Mahdi Soltani Kiyan
import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery, useAction } from "convex/react";
import { toast } from "sonner";
import { useNavigate } from "react-router";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { EXCHANGES, TIMEFRAMES, supportsFutures } from "@/convex/exchanges";
import { shrunkWinRate } from "@/engine/adaptive";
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
type PaperAccount = Doc<"paperAccounts">;
type PaperPosition = Doc<"paperPositions">;

// getPaperStats return shape (read defensively — computed server-side object).
interface PaperStatsView {
  startingEquity: number;
  cashQuote: number;
  openCount: number;
  openUnrealizedQuote: number;
  openMargin: number;
  closedCount: number;
  winCount: number;
  lossCount: number;
  winRate: number | null;
  profitFactor: number | null;
  totalFeesQuote: number;
  totalFundingQuote: number;
  realizedPnlQuote: number;
}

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
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
              {[
                { label: "PRICE", value: `$${fmtPrice(signal.price)}` },
                {
                  label: "24H",
                  value: `${signal.priceChangePct24h >= 0 ? "+" : ""}${signal.priceChangePct24h.toFixed(2)}%`,
                  cls:
                    signal.priceChangePct24h >= 0 ? "text-gate-pass" : "text-gate-block",
                },
                { label: "SCORE", value: signal.score.toFixed(1) },
                { label: "P(WIN)", value: `${signal.probability.toFixed(0)}%` },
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
                  <span className="rounded border border-gate-warn/30 bg-gate-warn/5 px-2 py-0.5 text-gate-warn">
                    LIQ DIST {signal.liquidationDistancePct.toFixed(1)}%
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
                ▸ Reasons ({signal.reasons.length})
              </summary>
              <ul className="mt-2 space-y-1 font-mono text-xs leading-5 text-muted-foreground">
                {signal.reasons.map((r, i) => (
                  <li key={i}>├ {r}</li>
                ))}
                <li>└ scanned {timeAgo(signal.createdAt)}</li>
              </ul>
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

// ---------- Paper trading (Phase 9) ----------
function PaperPanel() {
  const [marketType, setMarketType] = useState<"SPOT" | "FUTURES">("SPOT");
  const account = useQuery(api.paper.getPaperAccount, { marketType });
  const stats = useQuery(api.paper.getPaperStats, { marketType });
  const positions = useQuery(api.paper.listPaperPositions, { marketType });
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
                      </span>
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
                  Funding is not modeled per position (no per-instrument funding fetch) — PnL is fees-inclusive only.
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

// ---------- Page ----------
export default function Dashboard() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const watchlist = useQuery(api.signals.listWatchlist, {});
  const signals = useQuery(api.signals.listSignals, { limit: 60 });
  const analyses = useQuery(api.signals.listAnalyses, {});
  const adaptive = useQuery(api.signals.getAdaptiveStats, {});
  const runScan = useAction(api.signals.runScanAction);
  const scanAll = useAction(api.signals.scanAllAction);
  const analyze = useAction(api.signals.analyzeWithAI);
  const trainModel = useAction(api.ml.trainMetaModel);
  const feedback = useMutation(api.signals.giveFeedback);
  const removeItem = useMutation(api.signals.removeWatchlist);
  const openPaper = useAction(api.paper.openPaperPosition);

  // Newest trained model per scope (registry is append-only; first hit wins
  // since listModels is newest-first) — used for the Train/Retrain card state.
  const models = useQuery(
    api.ml.listModels,
    user ? { userId: user._id } : "skip",
  );
  const modelScopeKeys = useMemo(() => {
    const set = new Set<string>();
    for (const m of models ?? []) {
      set.add(`${m.symbol}|${m.exchange}|${m.timeframe}|${m.marketType ?? "SPOT"}`);
    }
    return set;
  }, [models]);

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

        {/* Signals list */}
        <Tabs defaultValue="active" className="space-y-4">
          <TabsList className="font-mono">
            <TabsTrigger value="active" className="text-xs">
              TERMINAL
            </TabsTrigger>
            <TabsTrigger value="adaptive" className="text-xs">
              ADAPTIVE STATS
            </TabsTrigger>
            <TabsTrigger value="paper" className="text-xs">
              PAPER
            </TabsTrigger>
          </TabsList>
          <TabsContent value="active" className="space-y-4">
            {watchlist === undefined && (
              <p className="font-mono text-sm text-muted-foreground">Loading watchlist…</p>
            )}
            {watchlist?.length === 0 && (
              <Card className="border-dashed border-border/70 bg-card/40">
                <CardContent className="py-12 text-center">
                  <Radar className="mx-auto mb-3 size-8 text-muted-foreground" />
                  <p className="font-mono text-sm text-muted-foreground">
                    Watchlist empty. Add a pair above — e.g. BTC/USDT on binance 1h —
                    then hit Scan.
                  </p>
                </CardContent>
              </Card>
            )}
            {watchlist?.map((item) => {
              const itemMarket = item.marketType ?? "SPOT";
              const key = `${item.symbol}|${item.exchange}|${item.timeframe}|${itemMarket}`;
              return (
                <SignalCard
                  key={item._id}
                  item={item}
                  signal={signalByKey.get(key)}
                  analysis={analysisByKey.get(key)}
                  model={modelByKey.get(key)}
                  scanning={scanningIds.has(item._id)}
                  analyzing={analyzingIds.has(item._id)}
                  onScan={() => void scan(item._id)}
                  onAnalyze={() =>
                    void analyzePair(item.symbol, item.exchange, item.timeframe, itemMarket, item._id)
                  }
                  onRemove={() => void remove(item._id)}
                  onFeedback={(o) => signalByKey.get(key) && void grade(signalByKey.get(key)!._id, o)}
                  training={trainingIds.has(item._id)}
                  paperBusy={paperIds.has(item._id)}
                  hasModel={modelScopeKeys.has(key)}
                  onTrain={() =>
                    void train(item.symbol, item.exchange, item.timeframe, itemMarket, item._id)
                  }
                  onPaper={() => {
                    const sig = signalByKey.get(key);
                    if (sig) void paperOpen(sig, item);
                  }}
                />
              );
            })}
          </TabsContent>
          <TabsContent value="adaptive">
            <AdaptivePanel rows={adaptive ?? []} />
          </TabsContent>
          <TabsContent value="paper" className="space-y-4">
            <PaperPanel />
          </TabsContent>
        </Tabs>

        <footer className="border-t border-border/60 pt-4 text-center font-mono text-[10px] tracking-wider text-muted-foreground">
          SIGNALDESK · PUBLIC MARKET DATA ONLY · NOT FINANCIAL ADVICE · PRODUCED BY MOHAMMAD MAHDI SOLTANI KIYAN
        </footer>
      </div>
    </main>
  );
}

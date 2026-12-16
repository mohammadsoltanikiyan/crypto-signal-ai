import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Activity, ArrowUpFromLine, BrainCircuit, CircleAlert, Loader2, LogOut, Plus, Radar, RefreshCw, ShieldCheck, Trash2, Wallet, X } from "lucide-react";
import { Brand } from "@/components/Brand";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { AuthUser } from "@/lib/auth-api";
import type { MarketType } from "@/lib/market-api";
import {
  addWatchlistItem, analyzeSignal, closePaperPosition, createPaperAccount, getPaperAccount,
  getEventSummary, getModels, getPaperFills, getPaperPositions, getPaperStats, getPaperSummary,
  getSignals, getWatchlist, openPaperPosition, removeWatchlistItem,
  scanAll, scanOne, settlePaperPositions, submitSignalFeedback, trainModel,
  type EventKindSummary, type MLModelRecord, type PaperAccount, type PaperPosition, type PaperStats, type PaperSummary,
  type SignalRecord, type WatchlistItem,
} from "@/lib/user-api";

interface Props {
  user: AuthUser;
  onSignOut: () => Promise<void>;
}

const exchanges = ["binance", "mexc", "bybit", "kucoin", "okx"];
const timeframes = ["15m", "1h", "4h", "1d"];

function money(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}
function price(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—";
  return value >= 1000 ? value.toLocaleString("en-US", { maximumFractionDigits: 2 }) : value.toPrecision(6);
}
function date(value: number | null | undefined) {
  return value ? new Date(value).toLocaleString() : "—";
}
function ErrorText({ children }: { children: string }) {
  return <p role="alert" className="text-sm text-destructive">{children}</p>;
}
function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="rounded-xl border border-border/70 bg-background/60 p-4"><p className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</p><p className="mt-2 text-xl font-semibold tabular-nums">{value}</p>{detail && <p className="mt-1 text-[11px] text-muted-foreground">{detail}</p>}</div>;
}

export function StandaloneWorkspace({ user, onSignOut }: Props) {
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [signals, setSignals] = useState<SignalRecord[]>([]);
  const [models, setModels] = useState<MLModelRecord[]>([]);
  const [eventSummaries, setEventSummaries] = useState<EventKindSummary[]>([]);
  const [marketType, setMarketType] = useState<MarketType>("SPOT");
  const [account, setAccount] = useState<PaperAccount | null>(null);
  const [positions, setPositions] = useState<{ open: PaperPosition[]; closed: PaperPosition[] }>({ open: [], closed: [] });
  const [stats, setStats] = useState<PaperStats | null>(null);
  const [summary, setSummary] = useState<PaperSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState("watchlist");
  const [symbol, setSymbol] = useState("BTC/USDT");
  const [exchange, setExchange] = useState("mexc");
  const [timeframe, setTimeframe] = useState("1h");
  const [addMarketType, setAddMarketType] = useState<MarketType>("SPOT");
  const [fillsFor, setFillsFor] = useState<string | null>(null);
  const [fills, setFills] = useState<Array<Record<string, unknown>>>([]);
  const [analysis, setAnalysis] = useState<{ symbol: string; summary: string; model: string } | null>(null);

  const refreshWorkspace = useCallback(async () => {
    const [items, history] = await Promise.all([getWatchlist(), getSignals(40)]);
    setWatchlist(items);
    setSignals(history);
  }, []);

  const refreshPaper = useCallback(async () => {
    const [nextAccount, nextPositions, nextStats, nextSummary] = await Promise.all([
      getPaperAccount(marketType),
      getPaperPositions(marketType),
      getPaperStats(marketType),
      getPaperSummary(marketType),
    ]);
    setAccount(nextAccount);
    setPositions(nextPositions);
    setStats(nextStats);
    setSummary(nextSummary);
  }, [marketType]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await Promise.all([refreshWorkspace(), refreshPaper()]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the workspace.");
    } finally {
      setLoading(false);
    }
  }, [refreshPaper, refreshWorkspace]);

  useEffect(() => { void refreshAll(); }, [refreshAll]);

  const paperSignals = useMemo(
    () => signals.filter(signal => signal.market_type === marketType && (signal.side === "LONG" || signal.side === "SHORT")),
    [signals, marketType],
  );

  const runAction = async (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try { await action(); }
    catch (cause) {
      const message = cause instanceof Error ? cause.message : "The request failed.";
      setError(message);
      toast.error(message);
    } finally { setBusy(null); }
  };

  const handleAdd = () => runAction("add", async () => {
    const result = await addWatchlistItem({ symbol, exchange, timeframe, marketType: addMarketType });
    await refreshWorkspace();
    toast.success(result.duplicate ? "Pair already exists in your watchlist." : "Pair added.");
  });

  const handleScanAll = () => runAction("scan-all", async () => {
    const result = await scanAll();
    await refreshWorkspace();
    const succeeded = result.results.filter(item => item.ok).length;
    toast.success(`Scan complete: ${succeeded}/${result.results.length} pairs`);
  });

  const handleTrain = (item: WatchlistItem) => runAction(`train-${item.id}`, async () => {
    const result = await trainModel({
      symbol: item.symbol,
      exchange: item.exchange,
      timeframe: item.timeframe,
      marketType: item.market_type,
    });
    await refreshWorkspace();
    toast.success(`Model ${result.modelId.slice(0, 8)} trained: ${result.split.train} train / ${result.split.validation} validation rows.`);
  });

  const handleScanOne = (item: WatchlistItem) => runAction(`scan-${item.id}`, async () => {
    await scanOne(item.id);
    await refreshWorkspace();
    toast.success(`${item.symbol} scanned.`);
  });

  const handleCreateAccount = () => runAction("create-account", async () => {
    const result = await createPaperAccount({ marketType, startingEquity: 10000, leverageCap: marketType === "SPOT" ? 1 : 3 });
    setAccount(result.account);
    await refreshPaper();
    toast.success(`${marketType} paper account created.`);
  });

  const handleAnalyze = (signal: SignalRecord) => runAction(`analyze-${signal.id}`, async () => {
    const result = await analyzeSignal({
      symbol: signal.symbol,
      exchange: signal.exchange,
      timeframe: signal.timeframe,
      marketType: signal.market_type,
    });
    setAnalysis({ symbol: signal.symbol, summary: result.summary, model: result.model });
    toast.success(`AI note ready for ${signal.symbol} (${result.model}).`);
  });

  const handleFeedback = (signal: SignalRecord, outcome: "win" | "loss") => runAction(`feedback-${signal.id}`, async () => {
    const result = await submitSignalFeedback(signal.id, outcome);
    await refreshWorkspace();
    toast.success(result.duplicate ? "Feedback was already recorded." : `Feedback saved; ${result.updated} adaptive category weight(s) updated.`);
  });

  const handleOpen = (signal: SignalRecord) => runAction(`open-${signal.id}`, async () => {
    const result = await openPaperPosition({
      symbol: signal.symbol,
      exchange: signal.exchange,
      timeframe: signal.timeframe,
      marketType: signal.market_type,
      side: signal.side as "LONG" | "SHORT",
      ...(signal.stop_loss != null ? { stopLoss: signal.stop_loss } : {}),
      ...(signal.take_profit != null ? { takeProfit: signal.take_profit } : {}),
      leverage: signal.market_type === "FUTURES" ? Math.min(3, account?.leverage_cap ?? 3) : 1,
      signalId: signal.id,
      idempotencyKey: crypto.randomUUID(),
    });
    await refreshPaper();
    toast.success(`${signal.side} ${signal.symbol} opened in paper mode at ${price(Number(result.position.entry_price))}.`);
  });

  const handleClose = (position: PaperPosition) => runAction(`close-${position.id}`, async () => {
    const result = await closePaperPosition(position.id);
    await refreshPaper();
    toast.success(`Position closed. Realized PnL: ${money(result.pnlQuote)}`);
  });

  const handleSettle = () => runAction("settle", async () => {
    const result = await settlePaperPositions(marketType);
    await refreshPaper();
    const closed = result.results.filter(item => ["TP", "SL", "TIME"].includes(item.outcome)).length;
    toast.success(`Settlement pass complete: ${closed} position(s) closed, ${result.processed} checked.`);
  });

  const handleFills = (positionId: string) => runAction(`fills-${positionId}`, async () => {
    const rows = await getPaperFills(positionId);
    setFills(rows);
    setFillsFor(positionId);
  });

  if (loading) {
    return <main className="flex min-h-screen items-center justify-center gap-2 bg-background text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading your SignalDesk workspace…</main>;
  }

  return (
    <main className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-20 border-b border-border/70 bg-background/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-4"><Brand /><span className="hidden rounded-full border border-gate-pass/25 bg-gate-pass/10 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-gate-pass sm:inline-flex"><ShieldCheck className="mr-1 size-3" /> Independent API</span></div>
          <div className="flex items-center gap-3"><span className="hidden max-w-48 truncate text-xs text-muted-foreground sm:inline">{user.email}</span><Button variant="outline" size="sm" onClick={() => void runAction("signout", onSignOut)} disabled={busy === "signout"}><LogOut className="mr-2 size-3.5" /> Sign out</Button></div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
        <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div><p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-primary">SignalDesk terminal</p><h1 className="mt-2 text-2xl font-semibold tracking-tight">Your trading workspace</h1><p className="mt-1 text-sm text-muted-foreground">Watchlists, signal scans, and simulated paper trading.</p></div>
          <div className="flex items-center gap-2 rounded-lg border border-gate-warn/30 bg-gate-warn/10 px-3 py-2 text-xs text-gate-warn"><ShieldCheck className="size-4" /> Paper trading only — no real orders</div>
        </div>

        {error && <div className="mb-5 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm"><CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" /><ErrorText>{error}</ErrorText><button className="ml-auto text-muted-foreground" onClick={() => setError(null)} aria-label="Dismiss error"><X className="size-4" /></button></div>}

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="mb-5 grid h-auto w-full max-w-md grid-cols-2 rounded-xl bg-muted/70 p-1">
            <TabsTrigger value="watchlist" className="gap-2 py-2 text-xs"><Radar className="size-3.5" /> Watchlist & scans</TabsTrigger>
            <TabsTrigger value="paper" className="gap-2 py-2 text-xs"><Wallet className="size-3.5" /> Paper trading</TabsTrigger>
          </TabsList>

          <TabsContent value="watchlist" className="space-y-5">
            <Card className="border-border/70 bg-card/70">
              <CardHeader className="flex flex-row items-center justify-between space-y-0"><CardTitle className="text-sm">Add a market pair</CardTitle><span className="text-xs text-muted-foreground">{watchlist.length}/40 pairs</span></CardHeader>
              <CardContent className="grid gap-3 sm:grid-cols-5">
                <Input value={symbol} onChange={event => setSymbol(event.target.value)} placeholder="BTC/USDT" aria-label="Market symbol" />
                <Select value={exchange} onValueChange={value => { setExchange(value); if (addMarketType === "FUTURES" && !["binance", "bybit", "okx"].includes(value)) setAddMarketType("SPOT"); }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{exchanges.map(value => <SelectItem key={value} value={value}>{value.toUpperCase()}</SelectItem>)}</SelectContent></Select>
                <Select value={timeframe} onValueChange={setTimeframe}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{timeframes.map(value => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent></Select>
                <Select value={addMarketType} onValueChange={value => setAddMarketType(value as MarketType)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="SPOT">SPOT</SelectItem><SelectItem value="FUTURES" disabled={!["binance", "bybit", "okx"].includes(exchange)}>FUTURES</SelectItem></SelectContent></Select>
                <Button onClick={() => void handleAdd()} disabled={!!busy || !symbol.trim() || watchlist.length >= 40}><Plus className="mr-2 size-4" /> Add pair</Button>
              </CardContent>
            </Card>

            <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-base font-semibold">Your watchlist</h2><p className="text-xs text-muted-foreground">Scan requests use the selected exchange and stored market scope.</p></div><div className="flex gap-2"><Button variant="outline" size="sm" onClick={() => void refreshAll()} disabled={!!busy}><RefreshCw className="mr-2 size-3.5" /> Refresh</Button><Button size="sm" onClick={() => void handleScanAll()} disabled={!!busy || watchlist.length === 0}><Radar className="mr-2 size-3.5" /> {busy === "scan-all" ? "Scanning…" : "Scan all"}</Button></div></div>

            <div className="grid gap-3 lg:grid-cols-2">
              {watchlist.map(item => (
                <Card key={item.id} className="border-border/70 bg-card/60">
                  <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="min-w-0"><div className="flex items-center gap-2"><span className="font-semibold">{item.symbol}</span><span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{item.market_type}</span></div><p className="mt-1 text-xs text-muted-foreground">{item.exchange.toUpperCase()} · {item.timeframe}</p></div>
                    <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={() => void handleScanOne(item)} disabled={!!busy}><Radar className="mr-1.5 size-3.5" /> Scan</Button><Button variant="outline" size="sm" onClick={() => void handleTrain(item)} disabled={!!busy}><BrainCircuit className="mr-1.5 size-3.5" /> Train</Button><Button variant="ghost" size="icon" aria-label={`Remove ${item.symbol}`} onClick={() => void runAction(`remove-${item.id}`, async () => { await removeWatchlistItem(item.id); await refreshWorkspace(); toast.success("Pair removed."); })} disabled={!!busy}><Trash2 className="size-4" /></Button></div>
                  </CardContent>
                </Card>
              ))}
              {watchlist.length === 0 && <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground lg:col-span-2">Your watchlist is empty. Add a pair to start scanning.</div>}
            </div>

            <div className="flex items-center justify-between gap-3"><div><h2 className="text-base font-semibold">Recent ML models</h2><p className="text-xs text-muted-foreground">Training runs append a new artifact; the latest scoped artifact is used by the signal gate.</p></div><span className="text-xs text-muted-foreground">{models.length} stored</span></div>
            <div className="grid gap-2 sm:grid-cols-2">{models.slice(0,6).map(model => <div key={model.id} className="rounded-xl border border-border/70 bg-card/50 p-3 text-xs"><div className="flex items-center justify-between gap-2"><span className="font-semibold">{model.symbol}</span><span className="rounded bg-muted px-2 py-0.5 text-[10px]">{model.validation_status ?? "—"}</span></div><p className="mt-1 text-muted-foreground">{model.exchange.toUpperCase()} · {model.timeframe} · {model.market_type}</p><p className="mt-1 truncate text-muted-foreground">{model.model_version} · {date(model.trained_at)}</p></div>)}{models.length===0 && <p className="rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground sm:col-span-2">No trained model artifacts yet.</p>}</div>
            <div className="flex items-center justify-between gap-3"><div><h2 className="text-base font-semibold">System activity · 24h</h2><p className="text-xs text-muted-foreground">Per-user event counts, failure rates and measured latency.</p></div><span className="text-xs text-muted-foreground">{eventSummaries.length} action types</span></div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">{eventSummaries.slice(0,8).map(item => <div key={item.kind} className="rounded-xl border border-border/70 bg-card/50 p-3 text-xs"><div className="flex items-center justify-between gap-2"><span className="font-semibold">{item.kind.replaceAll("_"," ")}</span><span className={`rounded px-2 py-0.5 text-[10px] ${item.errorCount ? "bg-gate-warn/10 text-gate-warn" : "bg-gate-pass/10 text-gate-pass"}`}>{(item.errorRate*100).toFixed(1)}% errors</span></div><p className="mt-2 text-lg font-semibold tabular-nums">{item.count} <span className="text-[10px] font-normal text-muted-foreground">events</span></p><p className="mt-1 text-muted-foreground">Avg {item.avgMs == null ? "—" : Math.round(item.avgMs)+"ms"} · P95 {item.p95Ms == null ? "—" : Math.round(item.p95Ms)+"ms"}</p></div>)}{eventSummaries.length===0 && <p className="rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground sm:col-span-2 xl:col-span-4">No system events recorded in the last 24 hours.</p>}</div>
            <div className="flex items-center justify-between gap-3"><div><h2 className="text-base font-semibold">Recent signals</h2><p className="text-xs text-muted-foreground">Only signals with LONG/SHORT direction can be sent to the paper engine.</p></div><Button variant="outline" size="sm" onClick={() => void runAction("signals-refresh", async () => { await refreshWorkspace(); })} disabled={!!busy}><RefreshCw className="mr-2 size-3.5" /> Refresh signals</Button></div>
            <div className="space-y-3">
              {signals.slice(0,20).map(signal => (
                <Card key={signal.id} className="border-border/70 bg-card/60"><CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="font-semibold">{signal.symbol}</span><span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${signal.side === "LONG" ? "bg-gate-pass/10 text-gate-pass" : signal.side === "SHORT" ? "bg-gate-block/10 text-gate-block" : "bg-muted text-muted-foreground"}`}>{signal.side}</span><span className="rounded bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">{signal.gate}</span><span className="text-[10px] text-muted-foreground">{signal.market_type}</span></div><p className="mt-1 text-xs text-muted-foreground">{signal.exchange.toUpperCase()} · {signal.timeframe} · score {money(signal.score)} · probability {money(signal.probability)}%</p><p className="mt-1 text-[11px] text-muted-foreground">Price {price(signal.price)} · SL {price(signal.stop_loss)} · TP {price(signal.take_profit)}</p></div>
                  <div className="flex flex-wrap gap-1"><Button variant="outline" size="sm" onClick={() => void handleAnalyze(signal)} disabled={!!busy}><BrainCircuit className="mr-1 size-3.5" /> AI note</Button>{signal.side === "LONG" || signal.side === "SHORT" ? <>{signal.feedback ? <span className="rounded bg-muted px-2 py-1 text-[10px] text-muted-foreground">Feedback: {signal.feedback}</span> : <><Button variant="outline" size="sm" onClick={() => void handleFeedback(signal, "win")} disabled={!!busy}>Win</Button><Button variant="outline" size="sm" onClick={() => void handleFeedback(signal, "loss")} disabled={!!busy}>Loss</Button></>}<Button size="sm" onClick={() => void handleOpen(signal)} disabled={!!busy || signal.gate === "BLOCK" || signal.risk_verdict === "REJECTED" || !account || signal.market_type !== marketType}><ArrowUpFromLine className="mr-1.5 size-3.5" /> Paper {signal.side}</Button></> : null}</div>
                </CardContent></Card>
              ))}
              {signals.length === 0 && <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">No signal history yet. Scan your watchlist.</div>}
            </div>
            {analysis && <Card className="border-primary/30 bg-primary/[0.03]"><CardHeader className="flex flex-row items-center justify-between space-y-0"><CardTitle className="text-sm">{analysis.symbol} · AI desk note <span className="ml-2 text-[10px] font-normal text-muted-foreground">{analysis.model}</span></CardTitle><Button variant="ghost" size="icon" onClick={() => setAnalysis(null)} aria-label="Close AI note"><X className="size-4" /></Button></CardHeader><CardContent><p className="whitespace-pre-wrap text-sm leading-6">{analysis.summary}</p></CardContent></Card>}
          </TabsContent>

          <TabsContent value="paper" className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-base font-semibold">Paper account</h2><p className="text-xs text-muted-foreground">Simulated execution, fees, slippage and funding. No exchange orders. {paperSignals.length} eligible signal(s) in this market.</p></div><div className="flex items-center gap-2"><Select value={marketType} onValueChange={value => setMarketType(value as MarketType)}><SelectTrigger className="w-32"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="SPOT">SPOT</SelectItem><SelectItem value="FUTURES">FUTURES</SelectItem></SelectContent></Select><Button variant="outline" size="sm" onClick={() => void refreshPaper()} disabled={!!busy}><RefreshCw className="mr-2 size-3.5" /> Refresh</Button></div></div>

            {!account ? <Card className="border-border/70"><CardContent className="flex flex-col items-center gap-3 p-8 text-center"><Wallet className="size-8 text-primary" /><h3 className="font-semibold">No {marketType} paper account</h3><p className="max-w-md text-sm text-muted-foreground">Create a simulated account with 10,000 quote units. You can reset it later only when no positions are open.</p><Button onClick={() => void handleCreateAccount()} disabled={!!busy}><Plus className="mr-2 size-4" /> Create paper account</Button></CardContent></Card> : <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Metric label="Available cash" value={money(account.cash_quote)} detail={`Starting ${money(account.starting_equity)}`} />
                <Metric label="Open positions" value={String(summary?.openCount ?? positions.open.length)} detail={`Margin used ${money(summary?.marginUsed)}`} />
                <Metric label="Unrealized PnL" value={money(summary?.unrealizedPnlQuote)} />
                <Metric label="Realized PnL" value={money(summary?.realizedPnlQuote)} detail={`Win rate ${stats?.winRate == null ? "—" : (stats.winRate*100).toFixed(1)+"%"}`} />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-sm font-semibold">Open positions</h3><p className="text-xs text-muted-foreground">Settle pass evaluates TP/SL/TIME barriers using the stored exchange candle history.</p></div><Button onClick={() => void handleSettle()} disabled={!!busy || positions.open.length === 0}><Activity className="mr-2 size-3.5" /> {busy === "settle" ? "Settling…" : "Run settlement pass"}</Button></div>
              <div className="space-y-3">
                {positions.open.map(position => <Card key={position.id} className="border-border/70 bg-card/60"><CardContent className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex items-center gap-2"><span className="font-semibold">{position.symbol}</span><span className={`rounded px-2 py-0.5 text-[10px] font-semibold ${position.side === "LONG" ? "bg-gate-pass/10 text-gate-pass" : "bg-gate-block/10 text-gate-block"}`}>{position.side}</span><span className="text-[10px] text-muted-foreground">{position.market_type} · {position.exchange.toUpperCase()}</span></div><p className="mt-1 text-xs text-muted-foreground">Entry {price(position.entry_price)} · Mark {price(position.mark_price)} · Qty {money(position.qty)}</p></div><div className="flex gap-2"><Button variant="outline" size="sm" onClick={() => void handleFills(position.id)} disabled={!!busy}>Fills</Button><Button size="sm" variant="destructive" onClick={() => void handleClose(position)} disabled={!!busy}><X className="mr-1 size-3.5" /> Close</Button></div></div>
                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4"><div><span className="text-muted-foreground">Stop loss</span><p className="mt-1 font-medium">{price(position.stop_loss)}</p></div><div><span className="text-muted-foreground">Take profit</span><p className="mt-1 font-medium">{price(position.take_profit)}</p></div><div><span className="text-muted-foreground">Margin</span><p className="mt-1 font-medium">{money(position.margin_req)}</p></div><div><span className="text-muted-foreground">Unrealized</span><p className="mt-1 font-medium">{money(position.unrealized_pnl_quote)}</p></div></div>
                </CardContent></Card>)}
                {positions.open.length === 0 && <div className="rounded-xl border border-dashed border-border p-7 text-center text-sm text-muted-foreground">No open positions in this account.</div>}
              </div>
              {fillsFor && <Card className="border-primary/30"><CardHeader className="flex flex-row items-center justify-between space-y-0"><CardTitle className="text-sm">Position fills</CardTitle><Button variant="ghost" size="icon" onClick={() => {setFillsFor(null);setFills([]);}}><X className="size-4" /></Button></CardHeader><CardContent className="space-y-2">{fills.map((fill,index)=><div key={String(fill.id ?? index)} className="flex flex-wrap justify-between gap-2 rounded-lg bg-muted/40 p-3 text-xs"><span className="font-semibold">{String(fill.kind)} · {String(fill.symbol)}</span><span>{price(Number(fill.fill_price))} · Qty {money(Number(fill.qty))}</span><span className="text-muted-foreground">Fee {money(Number(fill.fees_quote))} · {date(Number(fill.created_at))}</span></div>)}{fills.length===0 && <p className="text-sm text-muted-foreground">No fills found.</p>}</CardContent></Card>}
              <div className="flex items-center justify-between"><h3 className="text-sm font-semibold">Closed positions</h3><span className="text-xs text-muted-foreground">{positions.closed.length} recent</span></div>
              <div className="space-y-2">{positions.closed.map(position=><div key={position.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card/50 p-3 text-xs"><div><span className="font-semibold">{position.symbol}</span><span className="ml-2 text-muted-foreground">{position.side} · {position.outcome}</span><p className="mt-1 text-muted-foreground">Closed {date(position.closed_at)}</p></div><div className="text-right"><p className={`font-semibold tabular-nums ${Number(position.pnl_quote)>=0?"text-gate-pass":"text-gate-block"}`}>{money(position.pnl_quote)}</p><p className="text-muted-foreground">Fees {money(position.fees_quote)} · Funding {money(position.funding_paid)}</p></div></div>)}{positions.closed.length===0 && <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">No closed positions yet.</p>}</div>
              <div className="grid gap-3 sm:grid-cols-3"><Metric label="Profit factor" value={stats?.profitFactor == null ? "—" : stats.profitFactor.toFixed(2)} /><Metric label="Total fees" value={money(stats?.totalFeesQuote)} /><Metric label="Total funding" value={money(stats?.totalFundingQuote)} /></div>
            </>}
          </TabsContent>
        </Tabs>
        <footer className="mt-10 border-t border-border/70 py-5 text-[11px] leading-5 text-muted-foreground">Independent Node/PostgreSQL workspace. Market quotes and candles are sourced from the exchange named on each item. Paper positions are simulations only; no real orders are placed. Missing funding/candle data is disclosed by the API and is not fabricated.</footer>
      </div>
    </main>
  );
}

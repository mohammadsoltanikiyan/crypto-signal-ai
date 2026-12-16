import { useMemo, useState } from "react";
import { MarketChart } from "./MarketChart";
import { fmtPrice, fmtQuote } from "./format";
import type { DemoSignalRow } from "@/demo/market";
import { signalAuditLines, signalWhy } from "@/engine/terminal";

type MarketFilter = "ALL" | "SPOT" | "FUTURES";

const sideTone = (side: string) =>
  side === "LONG"
    ? "border-gate-pass/30 bg-gate-pass/10 text-gate-pass"
    : side === "SHORT"
      ? "border-gate-block/30 bg-gate-block/10 text-gate-block"
      : side === "EXIT"
        ? "border-gate-warn/30 bg-gate-warn/10 text-gate-warn"
        : "border-border bg-secondary/60 text-muted-foreground";

const gateTone = (gate: string) =>
  gate === "PASS"
    ? "border-gate-pass/30 bg-gate-pass/10 text-gate-pass"
    : gate === "WARN"
      ? "border-gate-warn/30 bg-gate-warn/10 text-gate-warn"
      : "border-gate-block/30 bg-gate-block/10 text-gate-block";

const chip = "inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide";

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded px-2.5 py-1.5 text-[11px] font-medium uppercase tracking-wide transition-colors ${
        active
          ? "bg-primary/15 text-primary"
          : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * Market terminal workspace for the browser-side demo: instrument selection,
 * market type / exchange / timeframe filters, a large candle chart and the
 * full signal explanation for the selected instrument.
 */
export function MarketWorkspace({ rows }: { rows: DemoSignalRow[] }) {
  const [market, setMarket] = useState<MarketFilter>("ALL");
  const [exchange, setExchange] = useState<string>("ALL");
  const [timeframe, setTimeframe] = useState<string>("ALL");
  const [selectedKey, setSelectedKey] = useState<string>(rows[0]?.key ?? "");

  const exchanges = useMemo(
    () => [...new Set(rows.map((r) => r.exchange))].sort(),
    [rows],
  );
  const timeframes = useMemo(() => {
    const order = ["15m", "1h", "4h", "1d"];
    return [...new Set(rows.map((r) => r.timeframe))].sort(
      (a, b) => order.indexOf(a) - order.indexOf(b),
    );
  }, [rows]);

  const filtered = useMemo(
    () =>
      rows.filter((r) => {
        if (market !== "ALL" && r.marketType !== market) return false;
        if (exchange !== "ALL" && r.exchange !== exchange) return false;
        if (timeframe !== "ALL" && r.timeframe !== timeframe) return false;
        return true;
      }),
    [rows, market, exchange, timeframe],
  );

  const selected = filtered.find((r) => r.key === selectedKey) ?? filtered[0] ?? null;

  const why = useMemo(() => {
    if (!selected) return null;
    return signalWhy({
      side: selected.side,
      gate: selected.gate,
      score: selected.score,
      probability: selected.probability,
      categoryScores: selected.categories,
      emaStack: selected.emaStack,
      rsi: selected.rsi,
      atrPct: selected.atrPct,
      regime: selected.regime,
      riskVerdict: selected.risk.verdict,
      riskRejects: selected.risk.rejects,
      riskRewardNet: selected.risk.plan?.riskRewardNet ?? null,
      riskBand: selected.risk.riskScore?.band ?? null,
    });
  }, [selected]);

  const audit = useMemo(() => {
    if (!selected) return [];
    return signalAuditLines({
      strategyVersion: selected.version,
      regime: selected.regime,
      riskVerdict: selected.risk.verdict,
      riskRejects: selected.risk.rejects,
      liquidationDistancePct: selected.risk.liquidationDistancePct,
      unavailable: selected.unavailable,
      riskScore: selected.risk.riskScore?.score ?? null,
      riskBand: selected.risk.riskScore?.band ?? null,
      riskRewardNet: selected.risk.plan?.riskRewardNet ?? null,
      stopBasis: selected.risk.plan?.stopBasis ?? null,
    });
  }, [selected]);

  const plan = selected?.risk.plan;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-md border border-border bg-card p-0.5" role="group" aria-label="Market type">
          {(["ALL", "SPOT", "FUTURES"] as MarketFilter[]).map((m) => (
            <FilterChip key={m} active={market === m} onClick={() => setMarket(m)}>
              {m === "ALL" ? "All markets" : m}
            </FilterChip>
          ))}
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-md border border-border bg-card p-0.5" role="group" aria-label="Exchange">
          <FilterChip active={exchange === "ALL"} onClick={() => setExchange("ALL")}>
            All exchanges
          </FilterChip>
          {exchanges.map((ex) => (
            <FilterChip key={ex} active={exchange === ex} onClick={() => setExchange(ex)}>
              {ex}
            </FilterChip>
          ))}
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-0.5 rounded-md border border-border bg-card p-0.5" role="group" aria-label="Timeframe">
          <FilterChip active={timeframe === "ALL"} onClick={() => setTimeframe("ALL")}>
            All TF
          </FilterChip>
          {timeframes.map((tf) => (
            <FilterChip key={tf} active={timeframe === tf} onClick={() => setTimeframe(tf)}>
              {tf}
            </FilterChip>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="sd-panel px-5 py-12 text-center text-sm text-muted-foreground">
          No instruments in this scan.
        </div>
      ) : filtered.length === 0 ? (
        <div className="sd-panel px-5 py-12 text-center text-sm text-muted-foreground">
          No instrument matches these filters.{" "}
          <button
            type="button"
            onClick={() => {
              setMarket("ALL");
              setExchange("ALL");
              setTimeframe("ALL");
            }}
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[290px_minmax(0,1fr)]">
          {/* Instrument list */}
          <aside className="sd-panel flex max-h-[300px] min-w-0 flex-col overflow-hidden xl:max-h-[720px]" aria-label="Instruments">
            <div className="flex items-center justify-between border-b border-border px-3.5 py-2.5">
              <p className="sd-label">Instruments</p>
              <span className="sd-num text-[11px] text-faint">{filtered.length}</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              <ul className="space-y-1">
                {filtered.map((r) => {
                  const isActive = selected?.key === r.key;
                  return (
                    <li key={r.key}>
                      <button
                        type="button"
                        onClick={() => setSelectedKey(r.key)}
                        aria-pressed={isActive}
                        className={`w-full rounded-md border px-2.5 py-2 text-left transition-colors ${
                          isActive
                            ? "border-primary/40 bg-primary/10"
                            : "border-transparent hover:border-border hover:bg-secondary/40"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                            {r.symbol}
                            {r.risk.verdict === "APPROVED" && (
                              <span className="size-1.5 rounded-full bg-gate-pass" aria-label="Risk approved" />
                            )}
                          </span>
                          <span
                            className={`sd-num text-[11px] font-semibold ${
                              r.score > 0
                                ? "text-gate-pass"
                                : r.score < 0
                                  ? "text-gate-block"
                                  : "text-muted-foreground"
                            }`}
                          >
                            {r.score > 0 ? "+" : ""}
                            {r.score.toFixed(1)}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2">
                          <span className="truncate font-mono text-[10px] text-faint">
                            {r.exchange} · {r.timeframe} · {r.marketType}
                          </span>
                          <span className={`${chip} ${sideTone(r.side)}`}>{r.side}</span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          </aside>

          {/* Selected instrument workspace */}
          {selected && why && (
            <div className="min-w-0 space-y-4">
              <section className="sd-panel min-w-0 overflow-hidden" aria-label={`${selected.symbol} market workspace`}>
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold tracking-tight text-foreground">
                        {selected.symbol}
                      </h2>
                      <span className={`${chip} ${sideTone(selected.side)}`}>{selected.side}</span>
                      <span className={`${chip} ${gateTone(selected.gate)}`}>Gate {selected.gate}</span>
                      <span
                        className={`${chip} ${
                          selected.risk.verdict === "APPROVED"
                            ? "border-gate-pass/30 bg-gate-pass/10 text-gate-pass"
                            : "border-gate-block/30 bg-gate-block/10 text-gate-block"
                        }`}
                      >
                        Risk {selected.risk.verdict}
                      </span>
                    </div>
                    <p className="mt-1.5 font-mono text-[11px] text-faint">
                      {selected.exchange} · {selected.timeframe} · {selected.marketType} · strategy{" "}
                      {selected.version} · regime {selected.regime.replace(/_/g, " ")}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="sd-num text-xl font-semibold tracking-tight text-foreground">
                      ${fmtPrice(selected.price)}
                    </p>
                    <p
                      className={`sd-num mt-0.5 text-[11px] ${
                        selected.changePct24h >= 0 ? "text-gate-pass" : "text-gate-block"
                      }`}
                    >
                      {selected.changePct24h >= 0 ? "+" : ""}
                      {selected.changePct24h.toFixed(2)}% · 24h
                    </p>
                  </div>
                </div>

                <div className="space-y-4 p-3 sm:p-4">
                  <MarketChart
                    candles={selected.candles.slice(-120)}
                    timeframe={selected.timeframe}
                    marketType={selected.marketType}
                    stopLoss={plan?.stopLoss}
                    takeProfit={selected.risk.takeProfit}
                  />

                  <div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-4 xl:grid-cols-8">
                    {[
                      { label: "Score", value: `${selected.score > 0 ? "+" : ""}${selected.score.toFixed(1)}`, tone: selected.score > 0 ? "text-gate-pass" : selected.score < 0 ? "text-gate-block" : "" },
                      { label: "P(win)*", value: `${selected.probability.toFixed(0)}%`, tone: "" },
                      { label: "RSI", value: selected.rsi.toFixed(1), tone: "" },
                      { label: "ATR", value: `${selected.atrPct.toFixed(2)}%`, tone: "" },
                      { label: "EMA stack", value: selected.emaStack, tone: selected.emaStack === "BULL" ? "text-gate-pass" : selected.emaStack === "BEAR" ? "text-gate-block" : "" },
                      { label: "RQS", value: selected.risk.riskScore?.score != null ? selected.risk.riskScore.score.toFixed(0) : "—", tone: "" },
                      { label: "Net R:R", value: plan ? plan.riskRewardNet.toFixed(2) : "—", tone: "" },
                      { label: "Risk band", value: selected.risk.riskScore?.band ?? "—", tone: "" },
                    ].map((m) => (
                      <div key={m.label} className="bg-background/70 px-3 py-2">
                        <p className="sd-label">{m.label}</p>
                        <p className={`sd-num mt-1 text-[13px] font-semibold text-foreground ${m.tone}`}>
                          {m.value}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </section>

              <div className="grid gap-4 lg:grid-cols-2">
                <section className="sd-panel p-4 sm:p-5" aria-label="Signal explanation">
                  <p className="sd-label text-primary">Why this signal</p>
                  <p className="mt-2 text-[13px] font-medium leading-5 text-foreground">{why.headline}</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{why.gateReason}</p>
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    <div>
                      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-gate-pass">
                        Supports the signal
                      </p>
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
                      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-gate-block">
                        Contradicts / watch
                      </p>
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
                  <div className="mt-4 flex flex-wrap gap-1.5">
                    {selected.categories.map((c) => (
                      <span
                        key={c.category}
                        className={`rounded border px-2 py-0.5 font-mono text-[10px] tabular-nums ${
                          c.score > 0
                            ? "border-gate-pass/25 bg-gate-pass/10 text-gate-pass"
                            : c.score < 0
                              ? "border-gate-block/25 bg-gate-block/10 text-gate-block"
                              : "border-border bg-secondary/50 text-muted-foreground"
                        }`}
                      >
                        {c.category} {c.score > 0 ? "+" : ""}
                        {c.score.toFixed(0)}
                      </span>
                    ))}
                  </div>
                </section>

                <section className="sd-panel p-4 sm:p-5" aria-label="Risk plan and audit chain">
                  <p className="sd-label text-primary">Risk plan &amp; audit chain</p>
                  <dl className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border bg-border text-xs">
                    {[
                      { k: "Entry", v: `$${fmtPrice(selected.price)}` },
                      { k: "Stop loss", v: plan ? `$${fmtPrice(plan.stopLoss)}` : "—", tone: "text-gate-block" },
                      { k: "Target", v: selected.risk.takeProfit != null ? `$${fmtPrice(selected.risk.takeProfit)}` : "—", tone: "text-gate-pass" },
                      { k: "Net R:R", v: plan ? plan.riskRewardNet.toFixed(2) : "—" },
                      { k: "Stop basis", v: plan?.stopBasis ?? "—" },
                      { k: "Liquidation est.", v: selected.risk.liquidationDistancePct != null ? `${selected.risk.liquidationDistancePct.toFixed(1)}%` : selected.marketType === "SPOT" ? "None (spot)" : "—" },
                    ].map((row) => (
                      <div key={row.k} className="bg-background/70 px-3 py-2">
                        <dt className="sd-label">{row.k}</dt>
                        <dd className={`sd-num mt-1 text-[12px] font-medium ${row.tone ?? "text-foreground"}`}>{row.v}</dd>
                      </div>
                    ))}
                  </dl>

                  {selected.position && (
                    <div className="mt-3 grid gap-x-5 gap-y-1 rounded-md border border-border bg-background/50 p-3 font-mono text-[11px] text-muted-foreground sm:grid-cols-2">
                      <p>
                        Size {selected.position.qty.toPrecision(4)} · Notional $
                        {fmtQuote(selected.position.notional)}
                      </p>
                      <p>
                        Risk ${fmtQuote(selected.position.riskAmount)} ·{" "}
                        {selected.position.riskPctOfEquity.toFixed(2)}% equity
                        {selected.position.capped ? " · capped" : ""}
                      </p>
                      <p>Stop {selected.position.stopDistancePct.toFixed(2)}% · {plan?.stopBasis} anchor</p>
                      <p>
                        {selected.marketType === "FUTURES"
                          ? `Leverage ${selected.position.leverage}× · Liq est ${selected.risk.liquidationDistancePct?.toFixed(1) ?? "—"}%`
                          : "Spot · no liquidation"}
                      </p>
                    </div>
                  )}

                  <ul className="mt-4 space-y-1.5">
                    {audit.map((line, i) => (
                      <li
                        key={i}
                        className="border-l-2 border-border pl-3 font-mono text-[11px] leading-5 text-muted-foreground"
                      >
                        {line}
                      </li>
                    ))}
                    <li className="border-l-2 border-primary/60 pl-3 font-mono text-[11px] leading-5 text-muted-foreground">
                      {selected.regimeDescription}
                    </li>
                  </ul>

                  {selected.unavailable.length > 0 && (
                    <p className="mt-3 text-[11px] leading-5 text-gate-warn">
                      {selected.unavailable.length} futures metric
                      {selected.unavailable.length === 1 ? "" : "s"} unavailable and excluded from
                      scoring: {selected.unavailable.join(", ")}.
                    </p>
                  )}
                </section>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

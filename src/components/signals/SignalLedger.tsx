import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { OverviewSignal } from "@/components/dashboard/OverviewPanel";

export interface LedgerSignal extends OverviewSignal {
  riskBand?: string | null;
  dataQuality?: string | null;
  updatedLabel?: string;
}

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

type MarketFilter = "ALL" | "SPOT" | "FUTURES";

export function SignalLedger({ rows, emptyNote }: { rows: LedgerSignal[]; emptyNote?: string }) {
  const [query, setQuery] = useState("");
  const [market, setMarket] = useState<MarketFilter>("ALL");

  const visible = useMemo(() => {
    const q = query.trim().toUpperCase();
    return rows.filter((r) => {
      if (market !== "ALL" && r.marketType !== market) return false;
      if (q && !`${r.symbol} ${r.exchange}`.toUpperCase().includes(q)) return false;
      return true;
    });
  }, [rows, query, market]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search symbol or exchange…"
            aria-label="Search signals"
            className="h-9 w-56 rounded-md border-border bg-card pl-8 text-xs"
          />
        </div>
        <div className="flex items-center gap-0.5 rounded-md border border-border bg-card p-0.5" role="group" aria-label="Market type filter">
          {(["ALL", "SPOT", "FUTURES"] as MarketFilter[]).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={market === m}
              onClick={() => setMarket(m)}
              className={`rounded px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                market === m
                  ? "bg-primary/15 text-primary"
                  : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
              }`}
            >
              {m === "ALL" ? "All markets" : m === "SPOT" ? "Spot" : "Futures"}
            </button>
          ))}
        </div>
        <span className="ml-auto font-mono text-[11px] text-faint">
          {visible.length} of {rows.length} signals
        </span>
      </div>

      <section className="sd-panel overflow-hidden" aria-label="Signal table">
        {visible.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-muted-foreground">
            {rows.length === 0
              ? emptyNote ?? "No signals yet."
              : "No signal matches this filter."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-left text-xs">
              <thead className="border-b border-border bg-secondary/30 text-[10px] uppercase tracking-[0.1em] text-faint">
                <tr>
                  <th className="px-4 py-2.5 font-medium sm:px-5">Instrument</th>
                  <th className="px-3 py-2.5 font-medium">Market</th>
                  <th className="px-3 py-2.5 font-medium">TF</th>
                  <th className="px-3 py-2.5 font-medium">Side</th>
                  <th className="px-3 py-2.5 text-right font-medium">Score</th>
                  <th className="px-3 py-2.5 font-medium">Gate</th>
                  <th className="px-3 py-2.5 text-right font-medium">P(win)*</th>
                  <th className="px-3 py-2.5 font-medium">Risk</th>
                  <th className="px-3 py-2.5 text-right font-medium">Net R:R</th>
                  <th className="px-3 py-2.5 text-right font-medium">RQS</th>
                  <th className="px-3 py-2.5 font-medium">Data</th>
                  <th className="px-4 py-2.5 text-right font-medium sm:px-5">Updated</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((s) => (
                  <tr key={s.key} className="border-b border-border/60 last:border-0 hover:bg-secondary/20">
                    <td className="px-4 py-2.5 sm:px-5">
                      <p className="text-[13px] font-medium text-foreground">{s.symbol}</p>
                      <p className="mt-0.5 font-mono text-[10px] text-faint">{s.exchange}</p>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`${chip} ${
                          s.marketType === "FUTURES"
                            ? "border-gate-warn/30 bg-gate-warn/10 text-gate-warn"
                            : "border-primary/25 bg-primary/10 text-primary"
                        }`}
                      >
                        {s.marketType}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-muted-foreground">{s.timeframe}</td>
                    <td className="px-3 py-2.5">
                      <span className={`${chip} ${sideTone(s.side)}`}>{s.side}</span>
                    </td>
                    <td
                      className={`sd-num px-3 py-2.5 text-right font-semibold ${
                        s.score > 0
                          ? "text-gate-pass"
                          : s.score < 0
                            ? "text-gate-block"
                            : "text-muted-foreground"
                      }`}
                    >
                      {s.score > 0 ? "+" : ""}
                      {s.score.toFixed(1)}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`${chip} ${gateTone(s.gate)}`}>{s.gate}</span>
                    </td>
                    <td className="sd-num px-3 py-2.5 text-right text-foreground">
                      {s.probability != null ? `${s.probability.toFixed(0)}%` : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-[11px]">
                      {s.riskVerdict ? (
                        <span
                          className={
                            s.riskVerdict === "APPROVED" ? "text-gate-pass" : "text-gate-block"
                          }
                        >
                          {s.riskVerdict}
                        </span>
                      ) : (
                        <span className="text-faint">—</span>
                      )}
                    </td>
                    <td className="sd-num px-3 py-2.5 text-right text-foreground">
                      {s.riskRewardNet != null ? s.riskRewardNet.toFixed(2) : "—"}
                    </td>
                    <td className="sd-num px-3 py-2.5 text-right text-muted-foreground">
                      {s.riskScore != null ? s.riskScore.toFixed(0) : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-[11px]">
                      {s.dataQuality ? (
                        <span
                          className={
                            s.dataQuality === "GOOD"
                              ? "text-gate-pass"
                              : s.dataQuality === "DEGRADED"
                                ? "text-gate-warn"
                                : "text-gate-block"
                          }
                        >
                          {s.dataQuality}
                        </span>
                      ) : (
                        <span className="text-faint">—</span>
                      )}
                    </td>
                    <td className="sd-num px-4 py-2.5 text-right text-[11px] text-muted-foreground sm:px-5">
                      {s.updatedLabel ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-border px-4 py-2.5 text-[10px] text-faint sm:px-5">
          *Heuristic gate probability, not a validated ML probability. Risk verdicts come from the
          risk engine at scan time.
        </p>
      </section>
    </div>
  );
}

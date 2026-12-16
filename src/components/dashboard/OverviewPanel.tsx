import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatCard, type StatCardProps } from "./StatCard";
import type { DeskSection } from "@/components/layout/sections";

export interface OverviewSignal {
  key: string;
  symbol: string;
  exchange: string;
  timeframe: string;
  marketType: "SPOT" | "FUTURES";
  side: string;
  score: number;
  gate: string;
  probability?: number | null;
  riskVerdict?: string | null;
  riskRewardNet?: number | null;
  riskScore?: number | null;
}

export interface OverviewEvent {
  key: string;
  time: string;
  kind: string;
  detail: string;
  ok: boolean;
  latency?: string;
}

export interface OverviewPaper {
  equity: string;
  unrealized: string;
  unrealizedTone: "positive" | "negative";
  openPositions: number;
  note: string;
}

interface OverviewPanelProps {
  variant: "demo" | "live";
  stats: StatCardProps[];
  signals: OverviewSignal[];
  paper?: OverviewPaper;
  journal?: OverviewEvent[];
  onOpenSection: (section: DeskSection) => void;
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

export function OverviewPanel({
  variant,
  stats,
  signals,
  paper,
  journal,
  onOpenSection,
}: OverviewPanelProps) {
  const top = [...signals].sort((a, b) => Math.abs(b.score) - Math.abs(a.score)).slice(0, 6);
  const total = signals.length;
  const counts = {
    PASS: signals.filter((s) => s.gate === "PASS").length,
    WARN: signals.filter((s) => s.gate === "WARN").length,
    BLOCK: signals.filter((s) => s.gate === "BLOCK").length,
  };
  const longCount = signals.filter((s) => s.side === "LONG").length;
  const shortCount = signals.filter((s) => s.side === "SHORT").length;
  const pct = (n: number) => (total > 0 ? (n / total) * 100 : 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="sd-label text-primary">Overview</p>
          <h1 className="mt-1.5 text-xl font-semibold tracking-tight sm:text-2xl">Command overview</h1>
          <p className="mt-1.5 max-w-3xl text-[13px] leading-6 text-muted-foreground">
            {variant === "live"
              ? "A live read of your watchlist scans, gate decisions and paper account from Convex."
              : "A read of the synthetic demo scan. Every value below comes from the project's pure engine running in your browser."}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => onOpenSection("terminal")}
          className="h-8 gap-1.5 border-border bg-card text-xs"
        >
          Open market terminal <ArrowRight className="size-3.5" />
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {stats.map((s) => (
          <StatCard key={s.label} {...s} />
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(280px,1fr)]">
        {/* Priority signals */}
        <section className="sd-panel min-w-0 overflow-hidden" aria-label="Priority signals">
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
            <div>
              <h2 className="text-sm font-semibold tracking-tight">Priority signals</h2>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                Strongest scores across {total} scanned pair{total === 1 ? "" : "s"}
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onOpenSection("signals")}
              className="h-7 gap-1 px-2 text-[11px] text-muted-foreground hover:text-primary"
            >
              Full ledger <ArrowRight className="size-3.5" />
            </Button>
          </div>
          {top.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm text-muted-foreground">
                {variant === "live"
                  ? "No scans saved yet. Add a pair in the Market Terminal and run a scan."
                  : "No signals for this seed. Run a new scan."}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => onOpenSection("terminal")}
                className="mt-3 h-8 border-border bg-background text-xs"
              >
                Go to Market Terminal
              </Button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[660px] text-left text-xs">
                <thead className="border-b border-border bg-secondary/30 text-[10px] uppercase tracking-[0.1em] text-faint">
                  <tr>
                    <th className="px-4 py-2 font-medium sm:px-5">Instrument</th>
                    <th className="px-3 py-2 font-medium">Side</th>
                    <th className="px-3 py-2 text-right font-medium">Score</th>
                    <th className="px-3 py-2 font-medium">Gate</th>
                    <th className="px-3 py-2 text-right font-medium">P(win)*</th>
                    <th className="px-3 py-2 text-right font-medium">Net R:R</th>
                    <th className="px-4 py-2 text-right font-medium sm:px-5">RQS</th>
                  </tr>
                </thead>
                <tbody>
                  {top.map((s) => (
                    <tr key={s.key} className="border-b border-border/60 last:border-0 hover:bg-secondary/20">
                      <td className="px-4 py-2.5 sm:px-5">
                        <p className="text-[13px] font-medium text-foreground">{s.symbol}</p>
                        <p className="mt-0.5 font-mono text-[10px] text-faint">
                          {s.exchange} · {s.timeframe} · {s.marketType}
                        </p>
                      </td>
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
                      <td className="sd-num px-3 py-2.5 text-right text-foreground">
                        {s.riskRewardNet != null ? s.riskRewardNet.toFixed(2) : "—"}
                      </td>
                      <td className="sd-num px-4 py-2.5 text-right text-muted-foreground sm:px-5">
                        {s.riskScore != null ? s.riskScore.toFixed(0) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t border-border px-4 py-2.5 text-[10px] text-faint sm:px-5">
            *P(win) is the heuristic gate estimate. It is not a validated ML probability.
          </p>
        </section>

        {/* Right column */}
        <div className="space-y-4">
          <section className="sd-panel p-4 sm:p-5" aria-label="Gate distribution">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold tracking-tight">Gate distribution</h2>
              <span className="sd-num text-[11px] text-muted-foreground">{total} scanned</span>
            </div>
            <div className="mt-3 flex h-2 overflow-hidden rounded-full bg-secondary">
              {total > 0 && (
                <>
                  <span className="bg-gate-pass" style={{ width: `${pct(counts.PASS)}%` }} />
                  <span className="bg-gate-warn" style={{ width: `${pct(counts.WARN)}%` }} />
                  <span className="bg-gate-block" style={{ width: `${pct(counts.BLOCK)}%` }} />
                </>
              )}
            </div>
            <ul className="mt-3 space-y-1.5 text-xs">
              {[
                { label: "Pass", value: counts.PASS, dot: "bg-gate-pass", tone: "text-gate-pass" },
                { label: "Warn", value: counts.WARN, dot: "bg-gate-warn", tone: "text-gate-warn" },
                { label: "Block", value: counts.BLOCK, dot: "bg-gate-block", tone: "text-gate-block" },
              ].map((row) => (
                <li key={row.label} className="flex items-center gap-2">
                  <span aria-hidden className={`size-1.5 rounded-full ${row.dot}`} />
                  <span className="text-muted-foreground">{row.label}</span>
                  <span className={`sd-num ml-auto font-medium ${row.tone}`}>{row.value}</span>
                  <span className="sd-num w-10 text-right text-faint">
                    {total > 0 ? `${Math.round(pct(row.value))}%` : "—"}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 border-t border-border pt-2.5 text-[11px] text-muted-foreground">
              {longCount} long · {shortCount} short directional reads
            </p>
          </section>

          <section className="sd-panel p-4 sm:p-5" aria-label="Paper portfolio summary">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold tracking-tight">Paper portfolio</h2>
              <span className="rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-primary">
                Paper
              </span>
            </div>
            {paper ? (
              <>
                <p className="sd-num mt-3 text-2xl font-semibold tracking-tight text-foreground">
                  {paper.equity}
                </p>
                <p
                  className={`sd-num mt-0.5 text-xs ${
                    paper.unrealizedTone === "positive" ? "text-gate-pass" : "text-gate-block"
                  }`}
                >
                  {paper.unrealized} unrealized
                </p>
                <p className="mt-2 text-[11px] text-muted-foreground">{paper.note}</p>
              </>
            ) : (
              <p className="mt-3 text-xs leading-5 text-muted-foreground">
                Balance, open positions, realized PnL and portfolio risk are shown in the paper
                portfolio view.
              </p>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpenSection("portfolio")}
              className="mt-3 h-7 gap-1 border-border bg-background px-2 text-[11px]"
            >
              Open paper portfolio <ArrowRight className="size-3" />
            </Button>
          </section>

          <section className="sd-panel p-4 sm:p-5" aria-label="Recent system activity">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold tracking-tight">Recent activity</h2>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onOpenSection("system")}
                className="h-6 px-1.5 text-[10px] text-muted-foreground hover:text-primary"
              >
                System health
              </Button>
            </div>
            {journal && journal.length > 0 ? (
              <ul className="mt-2.5 divide-y divide-border/60">
                {journal.slice(0, 6).map((e) => (
                  <li key={e.key} className="flex items-start gap-2 py-1.5 text-[11px] first:pt-0 last:pb-0">
                    <span
                      aria-hidden
                      className={`mt-1.5 size-1.5 shrink-0 rounded-full ${e.ok ? "bg-gate-pass" : "bg-gate-block"}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="font-mono text-[10px] text-primary">{e.kind}</span>
                      <span className="ml-2 text-muted-foreground">{e.detail}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums text-faint">{e.time}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2.5 text-[11px] leading-5 text-muted-foreground">
                Action outcomes, durations and errors are recorded in the observability ledger.
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

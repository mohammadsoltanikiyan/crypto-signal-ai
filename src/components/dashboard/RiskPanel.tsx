import { Gauge, Scale, ShieldAlert, ShieldCheck } from "lucide-react";
import { StatCard } from "./StatCard";

export interface RiskRow {
  key: string;
  symbol: string;
  exchange: string;
  timeframe: string;
  marketType: "SPOT" | "FUTURES";
  side: string;
  gate?: string;
  riskVerdict?: string | null;
  riskRejects?: string[] | null;
  stopLoss?: number | null;
  takeProfit?: number | null;
  riskScore?: number | null;
  riskBand?: string | null;
  riskRewardNet?: number | null;
  stopBasis?: string | null;
  liquidationDistancePct?: number | null;
  price?: number | null;
  atrPct?: number | null;
  unavailable?: string[] | null;
}

function fmtPrice(p: number | null | undefined): string {
  if (p == null || !Number.isFinite(p)) return "—";
  if (p >= 1000) return p.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (p >= 1) return p.toFixed(2);
  return p.toPrecision(4);
}

const bandTone = (band: string | null | undefined) =>
  band === "STRONG"
    ? "border-gate-pass/30 bg-gate-pass/10 text-gate-pass"
    : band === "UNACCEPTABLE"
      ? "border-gate-block/30 bg-gate-block/10 text-gate-block"
      : band === "WEAK"
        ? "border-gate-warn/30 bg-gate-warn/10 text-gate-warn"
        : "border-border bg-secondary/60 text-muted-foreground";

const verdictTone = (verdict: string | null | undefined) =>
  verdict === "APPROVED"
    ? "border-gate-pass/30 bg-gate-pass/10 text-gate-pass"
    : verdict === "REJECTED"
      ? "border-gate-block/30 bg-gate-block/10 text-gate-block"
      : "border-border bg-secondary/60 text-muted-foreground";

const sideTone = (side: string) =>
  side === "LONG"
    ? "text-gate-pass"
    : side === "SHORT"
      ? "text-gate-block"
      : "text-muted-foreground";

const chip = "inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide";

export function RiskPanel({ rows }: { rows: RiskRow[] }) {
  const approved = rows.filter((r) => r.riskVerdict === "APPROVED").length;
  const rejected = rows.filter((r) => r.riskVerdict === "REJECTED").length;
  const rrRows = rows.filter((r) => r.riskRewardNet != null && Number.isFinite(r.riskRewardNet));
  const avgRr =
    rrRows.length > 0 ? rrRows.reduce((s, r) => s + (r.riskRewardNet ?? 0), 0) / rrRows.length : null;
  const rqsRows = rows.filter((r) => r.riskScore != null && Number.isFinite(r.riskScore));
  const avgRqs = rqsRows.length > 0 ? rqsRows.reduce((s, r) => s + (r.riskScore ?? 0), 0) / rqsRows.length : null;
  const ordered = [...rows].sort((a, b) => (b.riskScore ?? -1) - (a.riskScore ?? -1));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard
          label="Plans approved"
          value={String(approved)}
          sub={`${rows.length} scanned pair${rows.length === 1 ? "" : "s"}`}
          icon={ShieldCheck}
          tone="positive"
        />
        <StatCard
          label="Plans rejected"
          value={String(rejected)}
          sub="Risk veto blocked the signal"
          icon={ShieldAlert}
          tone={rejected > 0 ? "negative" : "default"}
        />
        <StatCard
          label="Avg net R:R"
          value={avgRr != null ? avgRr.toFixed(2) : "—"}
          sub="Cost-aware reward / risk"
          icon={Scale}
          tone="gold"
        />
        <StatCard
          label="Avg risk quality"
          value={avgRqs != null ? avgRqs.toFixed(0) : "—"}
          sub={`Out of 100 · ${rqsRows.length} scored`}
          icon={Gauge}
          tone="info"
        />
      </div>

      <section className="sd-panel overflow-hidden" aria-label="Risk plans">
        <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border px-4 py-3 sm:px-5">
          <div>
            <h2 className="text-sm font-semibold tracking-tight">Risk plans</h2>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Stop, target, net R:R and risk-quality score for every scanned instrument. Levels come
              from the risk engine.
            </p>
          </div>
        </div>
        {ordered.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-muted-foreground">
            No scanned signals yet. Risk plans appear after a scan.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-xs">
              <thead className="border-b border-border bg-secondary/30 text-[10px] uppercase tracking-[0.1em] text-faint">
                <tr>
                  <th className="px-4 py-2 font-medium sm:px-5">Instrument</th>
                  <th className="px-3 py-2 font-medium">Side</th>
                  <th className="px-3 py-2 text-right font-medium">Entry</th>
                  <th className="px-3 py-2 text-right font-medium">Stop loss</th>
                  <th className="px-3 py-2 text-right font-medium">Target</th>
                  <th className="px-3 py-2 text-right font-medium">Net R:R</th>
                  <th className="px-3 py-2 font-medium">Risk quality</th>
                  <th className="px-3 py-2 text-right font-medium">Liq. dist.</th>
                  <th className="px-3 py-2 font-medium">Verdict</th>
                  <th className="px-4 py-2 font-medium sm:px-5">Rejects</th>
                </tr>
              </thead>
              <tbody>
                {ordered.map((r) => (
                  <tr key={r.key} className="border-b border-border/60 align-top last:border-0 hover:bg-secondary/20">
                    <td className="px-4 py-2.5 sm:px-5">
                      <p className="text-[13px] font-medium text-foreground">{r.symbol}</p>
                      <p className="mt-0.5 font-mono text-[10px] text-faint">
                        {r.exchange} · {r.timeframe} · {r.marketType}
                      </p>
                    </td>
                    <td className={`px-3 py-2.5 font-semibold ${sideTone(r.side)}`}>{r.side}</td>
                    <td className="sd-num px-3 py-2.5 text-right text-foreground">{fmtPrice(r.price)}</td>
                    <td className="sd-num px-3 py-2.5 text-right text-gate-block">
                      {fmtPrice(r.stopLoss)}
                      {r.stopBasis && (
                        <span className="block font-sans text-[10px] text-faint">{r.stopBasis}</span>
                      )}
                    </td>
                    <td className="sd-num px-3 py-2.5 text-right text-gate-pass">{fmtPrice(r.takeProfit)}</td>
                    <td className="sd-num px-3 py-2.5 text-right text-foreground">
                      {r.riskRewardNet != null ? r.riskRewardNet.toFixed(2) : "—"}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`${chip} ${bandTone(r.riskBand)}`}>
                        {r.riskBand ?? "—"}
                        {r.riskScore != null ? ` · ${r.riskScore.toFixed(0)}` : ""}
                      </span>
                    </td>
                    <td className="sd-num px-3 py-2.5 text-right text-muted-foreground">
                      {r.liquidationDistancePct != null ? `${r.liquidationDistancePct.toFixed(1)}%` : "—"}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`${chip} ${verdictTone(r.riskVerdict)}`}>
                        {r.riskVerdict ?? "—"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-[10px] leading-4 text-muted-foreground sm:px-5">
                      {r.riskRejects && r.riskRejects.length > 0
                        ? r.riskRejects.join(", ")
                        : r.unavailable && r.unavailable.length > 0
                          ? `${r.unavailable.length} metric${r.unavailable.length === 1 ? "" : "s"} unavailable`
                          : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-border px-4 py-2.5 text-[10px] leading-4 text-faint sm:px-5">
          Net R:R accounts for round-trip costs. Risk quality (RQS) is a 0–100 score of plan quality.
          Missing futures metrics are listed as unavailable and excluded from scoring — never scored as
          zero. Risk verdicts do not guarantee an outcome.
        </p>
      </section>
    </div>
  );
}

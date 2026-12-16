import { BrainCircuit, FlaskConical } from "lucide-react";

export interface ModelRow {
  key: string;
  symbol: string;
  exchange: string;
  timeframe: string;
  marketType: string;
  modelVersion: string;
  algorithm: string;
  validationStatus: string;
  rocAuc?: number | null;
  brier?: number | null;
  calibrated?: boolean | null;
  trainedAt: number;
}

interface ResearchPanelProps {
  models: ModelRow[];
  note?: string;
}

const statusTone = (status: string) =>
  status === "VALIDATED"
    ? "border-gate-pass/30 bg-gate-pass/10 text-gate-pass"
    : status === "ADVISORY"
      ? "border-gate-warn/30 bg-gate-warn/10 text-gate-warn"
      : "border-gate-block/30 bg-gate-block/10 text-gate-block";

const chip = "inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide";

function fmtNum(v: number | null | undefined, digits = 3): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toFixed(digits);
}

export function ResearchPanel({ models, note }: ResearchPanelProps) {
  const validated = models.filter((m) => m.validationStatus === "VALIDATED").length;
  const advisory = models.filter((m) => m.validationStatus === "ADVISORY").length;
  const notValidated = models.length - validated - advisory;
  const demonstrated = validated > 0;

  return (
    <div className="space-y-4">
      <section
        className={`sd-panel p-4 sm:p-5 ${demonstrated ? "" : "border-gate-warn/30"}`}
        aria-label="Model validation status"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-primary/25 bg-primary/10 text-primary">
              <FlaskConical className="size-4" />
            </span>
            <div>
              <p className="sd-label text-primary">Validation status</p>
              <h2 className="mt-1 text-base font-semibold tracking-tight">
                {demonstrated ? "Validated models in registry" : "Edge not demonstrated"}
              </h2>
            </div>
          </div>
          <span
            className={`${chip} ${
              demonstrated
                ? "border-gate-pass/30 bg-gate-pass/10 text-gate-pass"
                : "border-gate-warn/30 bg-gate-warn/10 text-gate-warn"
            }`}
          >
            {demonstrated ? `${validated} validated` : "EDGE NOT DEMONSTRATED"}
          </span>
        </div>

        <p className="mt-3 max-w-4xl text-[13px] leading-6 text-muted-foreground">
          {models.length === 0
            ? note ??
              "No trained model is registered. The probability gate uses a heuristic win-probability estimate, marked P(win)* across the terminal — it is not a validated machine-learning probability."
            : demonstrated
              ? "At least one registered model passed purged walk-forward validation. Validation is historical evidence, not a guarantee of future results. Models without a VALIDATED status stay advisory or not validated."
              : "No registered model has passed purged walk-forward validation. Model scores are advisory only and are not shown as a validated edge."}
        </p>

        {models.length > 0 && (
          <div className="mt-4 overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[800px] text-left text-xs">
              <thead className="border-b border-border bg-secondary/30 text-[10px] uppercase tracking-[0.1em] text-faint">
                <tr>
                  <th className="px-4 py-2 font-medium">Scope</th>
                  <th className="px-3 py-2 font-medium">Model</th>
                  <th className="px-3 py-2 font-medium">Algorithm</th>
                  <th className="px-3 py-2 font-medium">Validation</th>
                  <th className="px-3 py-2 text-right font-medium">OOF AUC</th>
                  <th className="px-3 py-2 text-right font-medium">Brier</th>
                  <th className="px-3 py-2 font-medium">Calibration</th>
                  <th className="px-4 py-2 font-medium">Trained</th>
                </tr>
              </thead>
              <tbody>
                {models.map((m) => (
                  <tr key={m.key} className="border-b border-border/60 last:border-0 hover:bg-secondary/20">
                    <td className="px-4 py-2.5">
                      <p className="text-[13px] font-medium text-foreground">{m.symbol}</p>
                      <p className="mt-0.5 font-mono text-[10px] text-faint">
                        {m.exchange} · {m.timeframe} · {m.marketType}
                      </p>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-primary">{m.modelVersion}</td>
                    <td className="px-3 py-2.5 text-muted-foreground">{m.algorithm}</td>
                    <td className="px-3 py-2.5">
                      <span className={`${chip} ${statusTone(m.validationStatus)}`}>
                        {m.validationStatus.replace(/_/g, " ")}
                      </span>
                    </td>
                    <td className="sd-num px-3 py-2.5 text-right text-foreground">{fmtNum(m.rocAuc)}</td>
                    <td className="sd-num px-3 py-2.5 text-right text-foreground">{fmtNum(m.brier)}</td>
                    <td className="px-3 py-2.5 text-[11px] text-muted-foreground">
                      {m.calibrated == null ? "—" : m.calibrated ? "Applied" : "Not applied"}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-muted-foreground">
                      {new Date(m.trainedAt).toLocaleString(undefined, {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-4 grid gap-2 text-[11px] leading-5 text-muted-foreground sm:grid-cols-3">
          <p className="rounded-md border border-border bg-background/40 px-3 py-2">
            <span className="mr-1.5 inline-flex size-4 items-center justify-center rounded border border-gate-warn/30 bg-gate-warn/10 text-[9px] font-semibold text-gate-warn">
              *
            </span>
            P(win) is heuristic unless a signal carries a model version.
          </p>
          <p className="rounded-md border border-border bg-background/40 px-3 py-2">
            Walk-forward validation is purged and embargoed to limit leakage.
          </p>
          <p className="rounded-md border border-border bg-background/40 px-3 py-2">
            {models.length > 0
              ? `${validated} validated · ${advisory} advisory · ${notValidated} not validated`
              : "No model registry entries for this session."}
          </p>
        </div>
      </section>

      <div className="flex items-start gap-3 rounded-lg border border-border bg-card/60 p-4">
        <BrainCircuit className="mt-0.5 size-4 shrink-0 text-primary" />
        <p className="text-[11px] leading-5 text-muted-foreground">
          Model performance is reported exactly as the registry records it: out-of-sample ROC AUC,
          Brier score, calibration status and validation verdict. No backtest or live-trading
          performance is fabricated.
        </p>
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type Row = Record<string, unknown>;
const api = import.meta.env.VITE_SIGNALDESK_API_URL?.replace(/\/+$/, "");

async function load(path: string): Promise<Row[]> {
  if (!api) throw new Error("Research API is not configured.");
  const response = await fetch(`${api}/api/v1/research/${path}`, { credentials: "include" });
  if (!response.ok) throw new Error(response.status === 401 ? "Sign in to view private research records." : "Research records are unavailable.");
  const payload = await response.json() as { items?: Row[] };
  return payload.items ?? [];
}

function date(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? new Date(n).toLocaleString() : "—";
}

export default function ResearchWorkbench() {
  const [candidates, setCandidates] = useState<Row[]>([]);
  const [runs, setRuns] = useState<Row[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    Promise.all([load("candidates"), load("ai-runs")]).then(([a, b]) => {
      if (!active) return;
      setCandidates(a); setRuns(b);
    }).catch(e => { if (active) setError(e instanceof Error ? e.message : "Unable to load research."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 text-foreground sm:px-6">
        <header>
          <p className="text-xs font-medium uppercase tracking-[0.16em] text-primary">Isolated workspace</p>
          <h1 className="mt-2 text-2xl font-semibold">Research workbench</h1>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">Read-only view of your saved ML candidates and grounded AI analysis history. Nothing here changes live scoring or trading.</p>
        </header>
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
          Research-only · Read-only · Promotion disabled · Signal scoring integration disabled · Live trading authority disabled
        </div>
        {loading && <p className="text-sm text-muted-foreground">Loading private research records…</p>}
        {error && <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{error}</p>}
        <section className="grid gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader><CardTitle>ML candidates ({candidates.length})</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              {candidates.length > 0 && <div className="rounded-lg border p-3">
                <p className="text-xs font-medium">ML model-version comparison</p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {[...new Set(candidates.map(row => String(row.model_version)))].map(version => {
                    const group = candidates.filter(row => String(row.model_version) === version);
                    const reports = group.map(row => {
                      const candidate = row.candidate as Record<string, unknown> | undefined;
                      const training = candidate?.training as Record<string, unknown> | undefined;
                      const economics = training?.economicEvaluation as Record<string, unknown> | null | undefined;
                      return economics?.overall as Record<string, unknown> | undefined;
                    }).filter((item): item is Record<string, unknown> => !!item);
                    const net = reports.map(item => Number(item.netReturnPct)).filter(Number.isFinite);
                    const dd = reports.map(item => Number(item.maxDrawdownPct)).filter(Number.isFinite);
                    const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
                    const avgNet = mean(net);
                    const avgDd = mean(dd);
                    return <div key={version} className="rounded-md bg-muted/40 p-2 text-xs">
                      <p className="font-semibold">{version}</p>
                      <p className="text-muted-foreground">{group.length} candidates · {reports.length} economic reports</p>
                      <p className="mt-1">Avg. net OOS: {avgNet === null ? "—" : `${avgNet.toFixed(2)}%`} · Avg. max DD: {avgDd === null ? "—" : `${avgDd.toFixed(2)}%`}</p>
                    </div>;
                  })}
                </div>
              </div>}
              {candidates.length === 0 && !loading && <p className="text-sm text-muted-foreground">No persisted candidates yet.</p>}
              {candidates.map(row => {
                const candidate = row.candidate as Record<string, unknown> | undefined;
                const training = candidate?.training as Record<string, unknown> | undefined;
                const wf = training?.walkForward as Record<string, unknown> | null | undefined;
                const economics = training?.economicEvaluation as Record<string, unknown> | null | undefined;
                const overall = economics?.overall as Record<string, unknown> | undefined;
                return <article key={String(row.id)} className="rounded-lg border p-3">
                  <div className="flex flex-wrap justify-between gap-2"><strong>{String(row.symbol)} · {String(row.timeframe)}</strong><span className="text-xs text-muted-foreground">{date(row.created_at)}</span></div>
                  <p className="mt-1 text-xs text-muted-foreground">{String(row.exchange)} · {String(row.model_version)} · {String(row.validation_status)}</p>
                  <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                    <div><span className="text-muted-foreground">Candles</span><p className="font-semibold">{String(row.candle_count)}</p></div>
                    <div><span className="text-muted-foreground">Dataset</span><p className="font-semibold">{String(row.dataset_rows)}</p></div>
                    <div><span className="text-muted-foreground">WF folds</span><p className="font-semibold">{Array.isArray(wf?.folds) ? wf!.folds.length : "—"}</p></div>
                  </div>
                  {wf && <p className="mt-2 text-xs text-muted-foreground">Pooled AUC: {String(wf.pooledAuc ?? "—")} · PR-AUC: {String(wf.pooledPrAuc ?? "—")} · Brier: {String(wf.pooledBrier ?? "—")}</p>}
                  {Array.isArray(wf?.folds) && <div className="mt-2 space-y-1 border-t pt-2">
                    <p className="text-xs font-medium">Walk-forward fold results</p>
                    {wf.folds.map((fold, index) => {
                      const item = fold as Record<string, unknown>;
                      const economicFolds = Array.isArray(economics?.folds) ? economics!.folds as Array<Record<string, unknown>> : [];
                      const economic = economicFolds.find(entry => entry.fold === item.fold);
                      const metrics = economic?.metrics as Record<string, unknown> | undefined;
                      return <p key={String(item.fold ?? index)} className="text-xs text-muted-foreground">
                        Fold {String(item.fold ?? index + 1)} · AUC {String(item.testAuc ?? "—")} · Brier {String(item.testBrier ?? "—")} · OOS trades {String(economic?.trades ?? 0)} · Net {metrics ? `${Number(metrics.netReturnPct).toFixed(2)}%` : "—"}
                      </p>;
                    })}
                  </div>}
                  {overall && <p className="mt-2 text-xs font-medium">Net OOS: {Number(overall.netReturnPct).toFixed(2)}% · Max DD: {Number(overall.maxDrawdownPct).toFixed(2)}% · PF: {String(overall.profitFactor ?? "—")}</p>}
                </article>;
              })}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>AI analysis history ({runs.length})</CardTitle></CardHeader>
            <CardContent>
              <p className="text-xs text-muted-foreground">Model-version comparison</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {[...new Set(runs.map(row => String(row.model)))].map(model => {
                  const subset = runs.filter(row => String(row.model) === model);
                  const average = subset.reduce((sum, row) => sum + Number(row.duration_ms || 0), 0) / subset.length;
                  return <span key={model} className="rounded-md border px-2 py-1 text-xs">{model} · {subset.length} runs · {average.toFixed(0)} ms avg</span>;
                })}
              </div>
            </CardContent>
            <CardContent className="space-y-3">
              {runs.length === 0 && !loading && <p className="text-sm text-muted-foreground">No saved AI analysis runs yet.</p>}
              {runs.map(row => {
                const analysis = row.analysis as Record<string, unknown> | undefined;
                const quality = analysis?.qualityAudit as Record<string, unknown> | undefined;
                return <article key={String(row.id)} className="rounded-lg border p-3">
                  <div className="flex flex-wrap justify-between gap-2"><strong>{String(row.symbol)} · {String(row.timeframe)}</strong><span className="text-xs text-muted-foreground">{date(row.created_at)}</span></div>
                  <p className="mt-1 text-xs text-muted-foreground">{String(row.provider)} / {String(row.model)} · {String(row.prompt_version)}</p>
                  <p className="mt-2 text-sm">{String(analysis?.summary ?? "No summary")}</p>
                  <p className="mt-2 text-xs text-muted-foreground">Duration: {String(row.duration_ms)} ms · Signal: {String(row.signal_id)}</p>
                  {quality && <p className="mt-1 text-xs text-muted-foreground">Unsupported numeric claims: {String(quality.unsupportedNumericClaims ?? "—")} · Stability: {String(quality.stabilityVsPrevious ?? "—")} · Est. cost: {String(quality.estimatedCostUsd ?? "—")} USD</p>}
                </article>;
              })}
            </CardContent>
          </Card>
        </section>
    </main>
  );
}

import { Hono } from "hono";
import {
  EXCHANGES,
  FUTURES_EXCHANGES,
  TIMEFRAMES,
  fetchKlinesHistory,
  timeUnitFor,
  type ExchangeName,
  type Timeframe,
} from "../src/convex/exchanges";
import { runTrainingPipeline } from "../src/engine/ml/pipeline";
import type { Candle } from "../src/engine/indicators";
import { resolveAuthSession, type AuthenticatedSession } from "./auth";
import { reserveUserAction } from "./rate-limit";

const BAR_MS: Record<string, number> = {
  "15m": 15 * 60_000,
  "1h": 3_600_000,
  "4h": 4 * 3_600_000,
  "1d": 24 * 3_600_000,
};

const TRAINING_LABELING = {
  tpPct: 0.03,
  slPct: 0.02,
  maxHoldingBars: 24,
  feesPct: 0.0004,
  slippagePct: 0.0002,
  intrabarAssumption: "pessimistic" as const,
};

async function dbRpc<T>(
  session: AuthenticatedSession,
  name: string,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(`${session.database.url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: session.database.serviceKey,
      Authorization: `Bearer ${session.database.serviceKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("DATABASE_RPC_FAILED");
  return (await response.json()) as T;
}

export const mlRoutes = new Hono();

mlRoutes.post("/train", async (c) => {
  let session: AuthenticatedSession | null;
  try { session = await resolveAuthSession(c.req.header("cookie")); }
  catch { return c.json({ error: "Authentication service is unavailable." }, 503); }
  if (!session) return c.json({ error: "Authentication required." }, 401);

  let body: Record<string, unknown>;
  try { body = await c.req.json(); }
  catch { return c.json({ error: "Invalid request body." }, 400); }
  const exchange = typeof body.exchange === "string" ? body.exchange.trim().toLowerCase() : "";
  const symbol = typeof body.symbol === "string" ? body.symbol.trim().toUpperCase() : "";
  const timeframe = typeof body.timeframe === "string" ? body.timeframe : "";
  const marketType = typeof body.marketType === "string" ? body.marketType.toUpperCase() : "";
  if (!EXCHANGES.includes(exchange as ExchangeName)) return c.json({ error: "Unsupported exchange." }, 400);
  if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(symbol)) return c.json({ error: "Invalid symbol." }, 400);
  if (!TIMEFRAMES.includes(timeframe as Timeframe) || !BAR_MS[timeframe]) return c.json({ error: "Unsupported timeframe." }, 400);
  if (marketType !== "SPOT" && marketType !== "FUTURES") return c.json({ error: "marketType must be SPOT or FUTURES." }, 400);
  if (marketType === "FUTURES" && !FUTURES_EXCHANGES.includes(exchange as (typeof FUTURES_EXCHANGES)[number])) {
    return c.json({ error: "Futures are not supported by this exchange." }, 400);
  }

  const startedAt = Date.now();
  const scope = `${exchange} ${symbol} ${timeframe} ${marketType}`;
  const recordFailure = async (detail: string) => {
    try {
      await dbRpc(session!, "signaldesk_record_system_event", {
        p_user_id: session!.user.id,
        p_kind: "train_model",
        p_ok: false,
        p_duration_ms: Math.max(0, Date.now() - startedAt),
        p_scope: scope,
        p_detail: detail.slice(0, 300),
        p_created_at: Date.now(),
      });
    } catch { /* observability must never mask the original failure */ }
  };

  try {
    const allowed = await reserveUserAction(session, "train_model");
    if (!allowed) {
      await recordFailure("Model training rate limit reached");
      return c.json({ error: "Model training rate limit reached." }, 429);
    }

    const requested = exchange === "okx" ? 300 : 1000;
    const raw = await fetchKlinesHistory(
      exchange as ExchangeName,
      symbol,
      timeframe as Timeframe,
      marketType,
      requested,
    );
    if (!raw || raw.length < 200) {
      const detail = `INSUFFICIENT_DATA: got ${raw?.length ?? 0} candles, need >= 200`;
      await recordFailure(detail);
      return c.json({ error: detail }, 422);
    }

    const candles: Candle[] = timeUnitFor(exchange as ExchangeName) === "s"
      ? raw.map(k => ({ ...k, time: k.time * 1000 }))
      : raw;
    const artifacts = runTrainingPipeline(candles, {
      marketType,
      exchange,
      symbol,
      timeframe,
      barMs: BAR_MS[timeframe],
      labeling: TRAINING_LABELING,
      validationFraction: 0.3,
      walkForward: { nFolds: 3 },
    });

    const trainedAt = Date.now();
    const saved = await dbRpc<{ error?: string; modelId?: string }>(
      session, "signaldesk_record_ml_model",
      {
        p_user_id: session.user.id,
        p_model: {
          symbol,
          exchange,
          timeframe,
          market_type: marketType,
          model_version: artifacts.model.modelVersion,
          algorithm: artifacts.model.algorithm,
          feature_version: artifacts.model.featureVersion,
          labeling_version: "labeling-1.0.0",
          dataset_report: artifacts.dataset.report,
          train_config: artifacts.model.config,
          train_rows: artifacts.split.train.length,
          validation_rows: artifacts.split.validation.length,
          purged_rows: artifacts.split.purgedTrainRows,
          embargo_bars: TRAINING_LABELING.maxHoldingBars + 1,
          validation_fraction: 0.3,
          threshold: artifacts.threshold.threshold,
          metrics: artifacts.metrics,
          class_balance: artifacts.classBalance,
          selected_features: artifacts.selectedFeatures,
          standardizer: artifacts.model.standardizer,
          model_weights: artifacts.model.weights,
          model_bias: artifacts.model.bias,
          calibration: artifacts.calibration,
          walk_forward: artifacts.walkForward,
          validation_status: artifacts.validationStatus,
          trained_at: trainedAt,
        },
        p_duration_ms: Math.max(0, trainedAt - startedAt),
      },
    );
    if (saved.error || !saved.modelId) throw new Error(saved.error ?? "MODEL_PERSIST_FAILED");

    return c.json({
      modelId: saved.modelId,
      pipelineVersion: artifacts.pipelineVersion,
      dataset: artifacts.dataset.report,
      split: {
        train: artifacts.split.train.length,
        validation: artifacts.split.validation.length,
        purged: artifacts.split.purgedTrainRows,
        validationStartIndex: artifacts.split.validationStartIndex,
      },
      threshold: artifacts.threshold,
      metrics: artifacts.metrics,
      classBalance: artifacts.classBalance,
      walkForward: artifacts.walkForward,
      weights: artifacts.model.weights,
      featureNames: artifacts.model.featureNames,
      validationStatus: artifacts.validationStatus,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Model training failed.";
    await recordFailure(detail);
    return c.json({ error: "Model training failed. Check data sufficiency and retry later." }, 422);
  }
});

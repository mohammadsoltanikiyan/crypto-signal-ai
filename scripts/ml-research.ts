// Isolated ML candidate training. Persistence is opt-in and research-only; no promotion is possible.
import { fetchKlinesHistory, timeUnitFor, EXCHANGES, TIMEFRAMES, type ExchangeName, type Timeframe } from "../src/lib/exchanges";
import type { Candle } from "../src/engine/indicators";
import { runIsolatedMlResearch } from "../src/engine/ml/research";

const BAR_MS: Record<Timeframe, number> = {
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

async function main() {
  const args = process.argv.slice(2).filter(arg => arg !== "--persist");
  const persist = process.argv.includes("--persist");
  const symbol = (args[0] ?? "BTC/USDT").trim().toUpperCase();
  const timeframe = (args[1] ?? "1h") as Timeframe;
  const marketType = (args[2] ?? "SPOT").toUpperCase() as "SPOT" | "FUTURES";
  const exchange = (args[3] ?? "binance").toLowerCase() as ExchangeName;
  if (!EXCHANGES.includes(exchange)) throw new Error("Unsupported exchange.");
  if (!TIMEFRAMES.includes(timeframe)) throw new Error("Unsupported timeframe.");
  if (marketType !== "SPOT" && marketType !== "FUTURES") throw new Error("marketType must be SPOT or FUTURES.");
  if (marketType === "FUTURES") throw new Error("FUTURES_RESEARCH_BLOCKED: historical funding and derivatives are not available.");
  if (!/^[A-Z0-9]{2,20}\/[A-Z0-9]{2,10}$/.test(symbol)) throw new Error("Invalid symbol.");

  const barMs = BAR_MS[timeframe];
  const requested = exchange === "okx" ? 300 : 1000;
  const raw = await fetchKlinesHistory(exchange, symbol, timeframe, marketType, requested);
  if (!raw?.length) throw new Error("No historical candles returned by the exchange.");
  const normalized: Candle[] = timeUnitFor(exchange) === "s"
    ? raw.map((candle) => ({ ...candle, time: candle.time * 1000 }))
    : raw;
  const now = Date.now();
  const closed = normalized.filter((candle) => candle.time + barMs <= now);
  const candidate = runIsolatedMlResearch(closed, {
    exchange,
    sourceExchange: exchange,
    symbol,
    timeframe,
    marketType,
    barMs,
  });
  let candidateId: string | null = null;
  if (persist) {
    const databaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "");
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const userId = process.env.RESEARCH_OWNER_USER_ID;
    if (!databaseUrl || !serviceKey || !userId) {
      throw new Error("--persist requires SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and RESEARCH_OWNER_USER_ID.");
    }
    const response = await fetch(`${databaseUrl}/rest/v1/rpc/signaldesk_record_ml_research_candidate`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_user_id: userId, p_candidate: candidate, p_created_at: Date.now() }),
    });
    if (!response.ok) throw new Error("ML_RESEARCH_PERSIST_FAILED");
    const saved = await response.json() as { candidateId?: string; error?: string };
    if (saved.error || !saved.candidateId) throw new Error(saved.error ?? "ML_RESEARCH_PERSIST_FAILED");
    candidateId = saved.candidateId;
  }
  console.log(JSON.stringify({ ...candidate, persistedCandidateId: candidateId }, null, 2));
}

main().catch((error) => {
  console.error(`[ml-research] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});

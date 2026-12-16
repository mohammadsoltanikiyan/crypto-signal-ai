import { describe, expect, test } from "bun:test";
import { app } from "./app";

describe("SignalDesk API", () => {
  test("health endpoint reports service status", async () => {
    const response = await app.request("/health");
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.service).toBe("signaldesk-api");
    expect(typeof body.timestamp).toBe("string");
  });

  test("quote endpoint rejects an unsupported exchange", async () => {
    const response = await app.request(
      "/api/v1/market/quote?exchange=unknown&symbol=BTC%2FUSDT",
    );

    expect(response.status).toBe(400);
  });

  test("quote endpoint rejects malformed symbols", async () => {
    const response = await app.request(
      "/api/v1/market/quote?exchange=binance&symbol=BTCUSDT",
    );

    expect(response.status).toBe(400);
  });

  test("market endpoints reject unsupported futures venues", async () => {
    const response = await app.request(
      "/api/v1/market/quote?exchange=mexc&symbol=BTC%2FUSDT&marketType=FUTURES",
    );

    expect(response.status).toBe(400);
  });

  test("candles endpoint rejects unsupported timeframes", async () => {
    const response = await app.request(
      "/api/v1/market/candles?exchange=binance&symbol=BTC%2FUSDT&timeframe=5m",
    );

    expect(response.status).toBe(400);
  });

  test("unknown routes return JSON 404", async () => {
    const response = await app.request("/missing");
    expect(response.status).toBe(404);
  });
});

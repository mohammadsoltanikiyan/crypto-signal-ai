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


  test("health endpoint returns credentialed CORS headers for the configured origin", async () => {
    const response = await app.request("/health", {
      headers: { Origin: "http://localhost:5173" },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
  });

  test("auth preflight is answered before authentication routes", async () => {
    const response = await app.request("/api/v1/auth/request-code", {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    expect(response.headers.get("access-control-allow-methods")).toContain("POST");
  });
  test("private auth responses are not cacheable", async () => {
    const response = await app.request("/api/v1/auth/me");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

});

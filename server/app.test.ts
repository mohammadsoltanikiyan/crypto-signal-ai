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


  test("signal scan POST rejects a cross-origin request before auth lookup", async () => {
    const response = await app.request(
      "/api/v1/signals/scan/123e4567-e89b-42d3-a456-426614174000",
      {
        method: "POST",
        headers: { Origin: "https://attacker.example" },
      },
    );
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("learning, model training, and AI endpoints are disabled pending clean rebuild", async () => {
    const ml = await app.request("/api/v1/ml/train", { method: "POST" });
    const ai = await app.request("/api/v1/signals/analyze", { method: "POST" });
    const feedback = await app.request(
      "/api/v1/signals/123e4567-e89b-42d3-a456-426614174000/feedback",
      { method: "POST" },
    );
    expect(ml.status).toBe(410);
    expect(ai.status).toBe(410);
    expect(feedback.status).toBe(410);
  });

  test("bulk signal scan route requires an authenticated backend", async () => {
    const response = await app.request("/api/v1/signals/scan-all", {
      method: "POST",
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Authentication service is unavailable.",
    });
  });

  test("bulk signal scan route rejects cross-origin requests", async () => {
    const response = await app.request("/api/v1/signals/scan-all", {
      method: "POST",
      headers: { Origin: "https://attacker.example" },
    });
    expect(response.status).toBe(403);
  });

  test("signal scan route requires an available authenticated backend", async () => {
    const response = await app.request(
      "/api/v1/signals/scan/123e4567-e89b-42d3-a456-426614174000",
      { method: "POST" },
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Authentication service is unavailable.",
    });
  });

  test("signal scan route never exposes an internal implementation route", async () => {
    const response = await app.request("/api/v1/signals/scan/not-a-uuid", {
      method: "POST",
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });


  test("adaptive API rejects cross-origin writes before authentication", async () => {
    const response = await app.request("/api/v1/adaptive/settings", {
      method: "POST",
      headers: {
        Origin: "https://attacker.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ enabled: true }),
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("adaptive API requires an authenticated session", async () => {
    const response = await app.request("/api/v1/adaptive/status");
    expect([401, 503]).toContain(response.status);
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

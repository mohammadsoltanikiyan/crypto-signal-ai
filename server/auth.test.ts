import { afterEach, describe, expect, test } from "bun:test";
import { app } from "./app";

const authEnvKeys = [
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "AUTH_OTP_SECRET",
  "AUTH_SESSION_SECRET",
  "FREEBUFF_EMAIL_API_KEY",
  "NODE_ENV",
] as const;
const originalEnv = Object.fromEntries(
  authEnvKeys.map((key) => [key, process.env[key]]),
);

afterEach(() => {
  for (const key of authEnvKeys) {
    const value = originalEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("independent authentication API", () => {
  test("fails closed when the PostgreSQL auth service is not configured", async () => {
    for (const key of authEnvKeys) delete process.env[key];

    const response = await app.request("/api/v1/auth/request-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "trader@example.com" }),
    });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Authentication service is not configured.",
    });
  });

  test("rejects cross-origin authentication requests", async () => {
    const response = await app.request("/api/v1/auth/logout", {
      method: "POST",
      headers: {
        Origin: "https://attacker.example",
        "Content-Type": "application/json",
      },
      body: "{}",
    });

    expect(response.status).toBe(403);
  });

  test("rejects state-changing auth requests without an Origin header in production", async () => {
    process.env.NODE_ENV = "production";
    const response = await app.request("/api/v1/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(403);
  });

  test("validates email before contacting storage or email delivery", async () => {
    process.env.SUPABASE_URL = "http://127.0.0.1:54321";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
    process.env.AUTH_OTP_SECRET = "test-otp-secret-32-characters-minimum-value";
    process.env.AUTH_SESSION_SECRET = "test-session-secret-32-characters-minimum-value";
    process.env.FREEBUFF_EMAIL_API_KEY = "test-email-key";

    const response = await app.request("/api/v1/auth/request-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "not-an-email" }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Enter a valid email address.",
    });
  });

  test("validates six-digit OTP input", async () => {
    process.env.SUPABASE_URL = "http://127.0.0.1:54321";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
    process.env.AUTH_OTP_SECRET = "test-otp-secret-32-characters-minimum-value";
    process.env.AUTH_SESSION_SECRET = "test-session-secret-32-characters-minimum-value";
    process.env.FREEBUFF_EMAIL_API_KEY = "test-email-key";

    const response = await app.request("/api/v1/auth/verify-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "trader@example.com", code: "123" }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "The verification code is invalid or expired.",
    });
  });
});

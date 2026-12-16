import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { app } from "./app";

const env = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  AUTH_OTP_SECRET: "test-otp-secret-32-characters-minimum-value",
  AUTH_SESSION_SECRET: "test-session-secret-32-characters-minimum-value",
  FREEBUFF_EMAIL_API_KEY: "test-email-delivery-key",
};
const savedEnv = Object.fromEntries(
  [...Object.keys(env), "NODE_ENV"].map((key) => [key, process.env[key]]),
);
let fetchSpy: ReturnType<typeof spyOn> | undefined;

function configureEnv() {
  Object.entries(env).forEach(([key, value]) => {
    process.env[key] = value;
  });
  process.env.NODE_ENV = "test";
}

afterEach(() => {
  fetchSpy?.mockRestore();
  fetchSpy = undefined;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("email OTP and session lifecycle", () => {
  test("issues a code, verifies it, and creates an HttpOnly session cookie", async () => {
    configureEnv();
    let deliveredCode = "";
    let issuedHash = "";
    let sessionHash = "";

    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/rpc/signaldesk_issue_email_otp")) {
        const payload = JSON.parse(String(init?.body));
        issuedHash = payload.p_code_hash;
        return new Response("true", { status: 200 });
      }
      if (url === "https://auth.freebuff.app/send_otp") {
        deliveredCode = JSON.parse(String(init?.body)).otp;
        return new Response("{}", { status: 200 });
      }
      if (url.includes("/rpc/signaldesk_verify_email_otp")) {
        const payload = JSON.parse(String(init?.body));
        sessionHash = payload.p_session_hash;
        expect(payload.p_code_hash).toBe(issuedHash);
        return Response.json({
          id: "8a6c7d80-1111-4111-8111-111111111111",
          email: "trader@example.com",
          name: null,
        });
      }
      throw new Error(`Unexpected outbound request: ${url}`);
    });

    const requestResponse = await app.request("/api/v1/auth/request-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "Trader@Example.com" }),
    });
    expect(requestResponse.status).toBe(200);
    expect(deliveredCode).toMatch(/^\d{6}$/);
    expect(issuedHash).toMatch(/^[0-9a-f]{64}$/);

    const verifyResponse = await app.request("/api/v1/auth/verify-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "trader@example.com", code: deliveredCode }),
    });
    expect(verifyResponse.status).toBe(200);
    expect(sessionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyResponse.headers.get("set-cookie")).toContain("HttpOnly");
    expect(verifyResponse.headers.get("set-cookie")).toContain("SameSite=Lax");
    expect(verifyResponse.headers.get("set-cookie")).not.toContain(deliveredCode);
    expect(await verifyResponse.json()).toMatchObject({
      user: { email: "trader@example.com" },
    });
  });

  test("returns the current user without exposing the raw session token to storage", async () => {
    configureEnv();
    let requestedUrl = "";
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      requestedUrl = String(input);
      return Response.json([{
        user: { id: "8a6c7d80-1111-4111-8111-111111111111", email: "trader@example.com", name: null },
      }]);
    });

    const response = await app.request("/api/v1/auth/me", {
      headers: { Cookie: "signaldesk_session=raw-session-token" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      user: { email: "trader@example.com" },
    });
    expect(requestedUrl).toContain("token_hash=eq.");
    expect(requestedUrl).not.toContain("raw-session-token");
  });

  test("revokes the hashed session and clears the browser cookie on logout", async () => {
    configureEnv();
    let deletedUrl = "";
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      deletedUrl = String(input);
      return new Response(null, { status: 204 });
    });

    const response = await app.request("/api/v1/auth/logout", {
      method: "POST",
      headers: { Cookie: "signaldesk_session=raw-session-token" },
    });
    expect(response.status).toBe(200);
    expect(deletedUrl).toContain("/rest/v1/auth_sessions?token_hash=eq.");
    expect(deletedUrl).not.toContain("raw-session-token");
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
  });
});

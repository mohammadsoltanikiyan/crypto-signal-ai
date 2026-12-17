import { fetchWithTimeout } from "./http";
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { Hono } from "hono";

const SESSION_COOKIE = "signaldesk_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const OTP_TTL_SECONDS = 10 * 60;

type AuthUser = { id: string; email: string; name: string | null };

function config() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const otpSecret = process.env.AUTH_OTP_SECRET;
  const sessionSecret = process.env.AUTH_SESSION_SECRET;
  const emailKey = process.env.FREEBUFF_EMAIL_API_KEY;
  if (!url || !serviceKey || !otpSecret || !sessionSecret || !emailKey) return null;
  if (otpSecret.length < 32 || sessionSecret.length < 32) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") return null;
  } catch {
    return null;
  }
  return { url, serviceKey, otpSecret, sessionSecret, emailKey };
}

function digest(value: string, secret: string) {
  return createHmac("sha256", secret).update(value).digest("hex");
}

function cookieOptions(maxAge: number) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

function sessionCookie(token: string) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SECONDS}${secure}`;
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=") || null;
  }
  return null;
}

async function rpc<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const cfg = config();
  if (!cfg) throw new Error("AUTH_NOT_CONFIGURED");
  const response = await fetchWithTimeout(`${cfg.url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: cfg.serviceKey,
      Authorization: `Bearer ${cfg.serviceKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error("AUTH_STORAGE_UNAVAILABLE");
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

async function sendOtp(email: string, token: string) {
  const cfg = config();
  if (!cfg) throw new Error("AUTH_NOT_CONFIGURED");
  try {
    const response = await fetchWithTimeout("https://auth.freebuff.app/send_otp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": cfg.emailKey },
      body: JSON.stringify({
        to: email,
        otp: token,
        appName: process.env.VLY_APP_NAME || "SignalDesk",
      }),
    });
    if (!response.ok) throw new Error("EMAIL_DELIVERY_FAILED");
  } catch {
    // Normalize provider/network failures and never leak request headers or secrets.
    throw new Error("EMAIL_DELIVERY_FAILED");
  }
}

export interface AuthenticatedSession {
  user: AuthUser;
  database: { url: string; serviceKey: string };
}

export async function resolveAuthSession(
  cookieHeader: string | undefined,
): Promise<AuthenticatedSession | null> {
  const cfg = config();
  if (!cfg) throw new Error("AUTH_NOT_CONFIGURED");
  const token = readCookie(cookieHeader, SESSION_COOKIE);
  if (!token) return null;
  const sessionHash = digest(token, cfg.sessionSecret);
  const response = await fetchWithTimeout(
    `${cfg.url}/rest/v1/auth_sessions?token_hash=eq.${encodeURIComponent(sessionHash)}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=user:signaldesk_users(id,email,name)`,
    { headers: { apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}` } },
  );
  if (!response.ok) throw new Error("AUTH_STORAGE_UNAVAILABLE");
  const rows = (await response.json()) as Array<{ user: AuthUser | AuthUser[] | null }>;
  const raw = rows[0]?.user;
  const user = Array.isArray(raw) ? raw[0] ?? null : raw ?? null;
  if (!user?.id || !user.email) return null;
  return { user, database: { url: cfg.url, serviceKey: cfg.serviceKey } };
}

export const authRoutes = new Hono();

authRoutes.post("/request-code", async (c) => {
  const cfg = config();
  if (!cfg) return c.json({ error: "Authentication service is not configured." }, 503);

  let body: { email?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request body." }, 400);
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ error: "Enter a valid email address." }, 400);
  }

  const otp = randomInt(0, 1_000_000).toString().padStart(6, "0");
  const codeHash = digest(`${email}:${otp}`, cfg.otpSecret);
  const ip = c.req.header("x-signaldesk-client-ip") ?? "unknown";
  const ipHash = digest(ip, cfg.otpSecret);
  try {
    const accepted = await rpc<boolean>("signaldesk_issue_email_otp", {
      p_email: email,
      p_code_hash: codeHash,
      p_ip_hash: ipHash,
      p_expires_at: new Date(Date.now() + OTP_TTL_SECONDS * 1000).toISOString(),
    });
    if (!accepted) {
      return c.json({ error: "Please wait before requesting another code." }, 429);
    }
    await sendOtp(email, otp);
    return c.json({ ok: true, message: "If the address can receive mail, a verification code has been sent." });
  } catch (error) {
    if (error instanceof Error && error.message === "EMAIL_DELIVERY_FAILED") {
      try {
        await rpc("signaldesk_invalidate_email_otp", { p_email: email });
      } catch {
        // The OTP is short-lived and remains unusable without the email code.
      }
      return c.json({ error: "Email delivery is temporarily unavailable." }, 502);
    }
    return c.json({ error: "Authentication service is temporarily unavailable." }, 503);
  }
});

authRoutes.post("/verify-code", async (c) => {
  const cfg = config();
  if (!cfg) return c.json({ error: "Authentication service is not configured." }, 503);
  let body: { email?: unknown; code?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid request body." }, 400);
  }
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) {
    return c.json({ error: "The verification code is invalid or expired." }, 400);
  }

  const sessionToken = randomBytes(32).toString("base64url");
  const sessionHash = digest(sessionToken, cfg.sessionSecret);
  try {
    const result = await rpc<AuthUser | null>("signaldesk_verify_email_otp", {
      p_email: email,
      p_code_hash: digest(`${email}:${code}`, cfg.otpSecret),
      p_session_hash: sessionHash,
      p_session_expires_at: new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString(),
    });
    if (!result?.id || !result.email) {
      return c.json({ error: "The verification code is invalid or expired." }, 401);
    }
    c.header("Set-Cookie", sessionCookie(sessionToken));
    return c.json({ user: result });
  } catch {
    return c.json({ error: "Authentication service is temporarily unavailable." }, 503);
  }
});

authRoutes.get("/me", async (c) => {
  try {
    const session = await resolveAuthSession(c.req.header("cookie"));
    return c.json({ user: session?.user ?? null });
  } catch (error) {
    if (error instanceof Error && error.message === "AUTH_NOT_CONFIGURED") {
      return c.json({ error: "Authentication service is not configured." }, 503);
    }
    return c.json({ error: "Authentication service is temporarily unavailable." }, 503);
  }
});

authRoutes.post("/logout", async (c) => {
  const cfg = config();
  const token = readCookie(c.req.header("cookie"), SESSION_COOKIE);
  if (cfg && token) {
    const sessionHash = digest(token, cfg.sessionSecret);
    try {
      const response = await fetchWithTimeout(
        `${cfg.url}/rest/v1/auth_sessions?token_hash=eq.${encodeURIComponent(sessionHash)}`,
        {
          method: "DELETE",
          headers: {
            apikey: cfg.serviceKey,
            Authorization: `Bearer ${cfg.serviceKey}`,
          },
        },
      );
      if (!response.ok) {
        return c.json({ error: "Could not end the session. Please retry." }, 503);
      }
    } catch {
      return c.json({ error: "Could not end the session. Please retry." }, 503);
    }
  }
  c.header("Set-Cookie", cookieOptions(0));
  return c.json({ ok: true });
});

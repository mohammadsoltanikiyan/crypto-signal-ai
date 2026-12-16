import { getMarketApiBaseUrl } from "@/lib/market-api";

export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
}

interface AuthResponse {
  user?: AuthUser | null;
  error?: string;
  message?: string;
}

function authUrl(path: string) {
  const baseUrl = getMarketApiBaseUrl();
  if (!baseUrl) throw new Error("The independent API URL is not configured.");
  return `${baseUrl}/api/v1/auth/${path}`;
}

async function authRequest(path: string, init?: RequestInit): Promise<AuthResponse> {
  const response = await fetch(authUrl(path), {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  const body = (await response.json()) as AuthResponse;
  if (!response.ok) {
    throw new Error(body.error ?? `Authentication request failed (HTTP ${response.status}).`);
  }
  return body;
}

export async function requestEmailCode(email: string): Promise<void> {
  await authRequest("request-code", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function verifyEmailCode(email: string, code: string): Promise<AuthUser> {
  const result = await authRequest("verify-code", {
    method: "POST",
    body: JSON.stringify({ email, code }),
  });
  if (!result.user) throw new Error("The server did not return an authenticated user.");
  return result.user;
}

export async function getCurrentAuthUser(): Promise<AuthUser | null> {
  const result = await authRequest("me");
  return result.user ?? null;
}

export async function signOutFromAuthApi(): Promise<void> {
  await authRequest("logout", { method: "POST", body: "{}" });
}

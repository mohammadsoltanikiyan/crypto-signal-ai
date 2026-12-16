import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

const OTP_DIGITS = 6;
const OTP_SPACE = 10 ** OTP_DIGITS;

export function normalizeEmail(email: string): string {
  return email.trim().normalize("NFKC").toLowerCase();
}

export function generateEmailOtp(): string {
  return randomInt(0, OTP_SPACE).toString().padStart(OTP_DIGITS, "0");
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashAuthSecret(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

export function authSecretMatches(secret: string, expectedHash: Uint8Array): boolean {
  const actualHash = hashAuthSecret(secret);
  if (actualHash.byteLength !== expectedHash.byteLength) return false;
  return timingSafeEqual(actualHash, Buffer.from(expectedHash));
}

export interface SessionCookieOptions {
  name?: string;
  maxAgeSeconds: number;
  secure?: boolean;
}

export function serializeSessionCookie(
  token: string,
  options: SessionCookieOptions,
): string {
  const name = options.name ?? "signaldesk_session";
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
    throw new Error("Invalid session cookie name.");
  }
  if (!Number.isSafeInteger(options.maxAgeSeconds) || options.maxAgeSeconds < 0) {
    throw new Error("Session cookie max age must be a non-negative integer.");
  }

  return [
    `${name}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${options.maxAgeSeconds}`,
    ...(options.secure ? ["Secure"] : []),
  ].join("; ");
}

export function serializeClearedSessionCookie(
  options: Pick<SessionCookieOptions, "name" | "secure"> = {},
): string {
  return serializeSessionCookie("", { ...options, maxAgeSeconds: 0 });
}

export function readSessionCookie(
  cookieHeader: string | undefined,
  name = "signaldesk_session",
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    try {
      return value ? decodeURIComponent(value) : null;
    } catch {
      return null;
    }
  }
  return null;
}

import { describe, expect, test } from "bun:test";
import {
  authSecretMatches,
  generateEmailOtp,
  generateSessionToken,
  hashAuthSecret,
  normalizeEmail,
  readSessionCookie,
  serializeClearedSessionCookie,
  serializeSessionCookie,
} from "./crypto";

describe("auth cryptographic primitives", () => {
  test("normalizes email without changing its identity", () => {
    expect(normalizeEmail("  USER@Example.COM ")).toBe("user@example.com");
  });

  test("generates six-digit OTPs including leading zeroes", () => {
    for (let index = 0; index < 100; index += 1) {
      expect(generateEmailOtp()).toMatch(/^\d{6}$/);
    }
  });

  test("generates high-entropy URL-safe session tokens", () => {
    const first = generateSessionToken();
    const second = generateSessionToken();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).not.toBe(first);
  });

  test("stores verifiable hashes rather than raw secrets", () => {
    const secret = "one-time-secret";
    const digest = hashAuthSecret(secret);
    expect(digest.toString("hex")).not.toContain(secret);
    expect(authSecretMatches(secret, digest)).toBe(true);
    expect(authSecretMatches("wrong-secret", digest)).toBe(false);
    expect(authSecretMatches(secret, Buffer.alloc(8))).toBe(false);
  });

  test("sets HttpOnly and SameSite cookie attributes", () => {
    const cookie = serializeSessionCookie("opaque-token", {
      maxAgeSeconds: 3600,
      secure: true,
    });
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Max-Age=3600");
    expect(readSessionCookie(`other=x; ${cookie}`)).toBe("opaque-token");
  });

  test("clears cookie with zero max age", () => {
    expect(serializeClearedSessionCookie()).toContain("Max-Age=0");
  });

  test("rejects unsafe cookie names and invalid lifetimes", () => {
    expect(() =>
      serializeSessionCookie("x", { name: "bad name", maxAgeSeconds: 1 }),
    ).toThrow();
    expect(() =>
      serializeSessionCookie("x", { maxAgeSeconds: -1 }),
    ).toThrow();
  });

  test("returns null for malformed or missing cookie values", () => {
    expect(readSessionCookie(undefined)).toBeNull();
    expect(readSessionCookie("signaldesk_session=%E0%A4%A")).toBeNull();
    expect(readSessionCookie("unrelated=x")).toBeNull();
  });
});

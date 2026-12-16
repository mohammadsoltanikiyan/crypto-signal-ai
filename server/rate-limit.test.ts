import { afterEach, describe, expect, test } from "bun:test";
import { reserveUserAction, type CostActionKind } from "./rate-limit";
import type { AuthenticatedSession } from "./auth";

const session: AuthenticatedSession = {
  user: {
    id: "8a6c7d80-1111-4111-8111-111111111111",
    email: "trader@example.com",
    name: null,
  },
  database: {
    url: "https://signaldesk.example.supabase.co",
    serviceKey: "server-only-test-key",
  },
};
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("PostgreSQL action rate-limit client", () => {
  test("sends the authenticated user and exact action scope to the atomic RPC", async () => {
    let requestUrl = "";
    let requestInit: RequestInit | undefined;
    globalThis.fetch = (async (input, init) => {
      requestUrl = String(input);
      requestInit = init;
      return Response.json(true);
    }) as typeof fetch;

    const result = await reserveUserAction(session, "scan_one", 1_800_000_000_000);

    expect(result).toBe(true);
    expect(requestUrl).toBe(
      "https://signaldesk.example.supabase.co/rest/v1/rpc/signaldesk_reserve_action",
    );
    expect(requestInit?.method).toBe("POST");
    expect(requestInit?.headers).toMatchObject({
      apikey: "server-only-test-key",
      Authorization: "Bearer server-only-test-key",
    });
    expect(JSON.parse(String(requestInit?.body))).toEqual({
      p_user_id: session.user.id,
      p_kind: "scan_one" satisfies CostActionKind,
      p_now_ms: 1_800_000_000_000,
    });
  });

  test("returns false when the database denies a reservation", async () => {
    globalThis.fetch = (async (_input, _init) => Response.json(false)) as typeof fetch;
    await expect(reserveUserAction(session, "train_model", 1_800_000_000_000)).resolves.toBe(false);
  });

  test("fails closed when the rate-limit store is unavailable", async () => {
    globalThis.fetch = (async (_input, _init) => new Response("secret database detail", { status: 500 })) as typeof fetch;
    await expect(reserveUserAction(session, "scan_all", 1_800_000_000_000))
      .rejects.toThrow("ACTION_RATE_LIMIT_UNAVAILABLE");
  });

  test("sanitizes network failures", async () => {
    globalThis.fetch = (async (_input, _init): Promise<Response> => {
      throw new Error("private network configuration");
    }) as typeof fetch;
    await expect(reserveUserAction(session, "scan_all", 1_800_000_000_000))
      .rejects.toThrow("ACTION_RATE_LIMIT_UNAVAILABLE");
  });

  test("rejects malformed or non-boolean RPC responses", async () => {
    globalThis.fetch = (async (_input, _init) => new Response("not-json", { status: 200 })) as typeof fetch;
    await expect(reserveUserAction(session, "scan_all", 1_800_000_000_000))
      .rejects.toThrow("ACTION_RATE_LIMIT_INVALID_RESPONSE");

    globalThis.fetch = (async (_input, _init) => Response.json({ reserved: true })) as typeof fetch;
    await expect(reserveUserAction(session, "scan_all", 1_800_000_000_000))
      .rejects.toThrow("ACTION_RATE_LIMIT_INVALID_RESPONSE");
  });

  test("rejects malformed timestamps before making a network request", async () => {
    let called = false;
    globalThis.fetch = (async (_input, _init) => {
      called = true;
      return Response.json(true);
    }) as typeof fetch;
    await expect(reserveUserAction(session, "live_quotes", Number.NaN))
      .rejects.toThrow("Invalid rate-limit timestamp.");
    expect(called).toBe(false);
  });
});

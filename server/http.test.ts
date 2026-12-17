import { afterEach, describe, expect, test } from "bun:test";
import { fetchWithTimeout } from "./http";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("fetchWithTimeout", () => {
  test("passes a bounded abort signal to outbound fetch", async () => {
    const captured: AbortSignal[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      captured.push(init?.signal as AbortSignal);
      return new Response("ok", { status: 200 });
    }) as typeof fetch;

    const response = await fetchWithTimeout("https://example.test/health", {}, 1000);
    expect(response.status).toBe(200);
    expect(captured[0]).toBeInstanceOf(AbortSignal);
    expect(captured[0]?.aborted).toBe(false);
  });

  test("rejects when the outbound request exceeds its timeout", async () => {
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) {
          reject(new Error("Missing timeout signal"));
          return;
        }
        const abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      })) as typeof fetch;

    await expect(
      fetchWithTimeout("https://example.test/slow", {}, 5),
    ).rejects.toMatchObject({ name: "TimeoutError" });
  });

  test("rejects invalid timeout bounds", async () => {
    await expect(fetchWithTimeout("https://example.test", {}, 0)).rejects.toBeInstanceOf(RangeError);
    await expect(fetchWithTimeout("https://example.test", {}, 120_001)).rejects.toBeInstanceOf(RangeError);
  });
});

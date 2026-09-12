import { useSyncExternalStore } from "react";

/**
 * Phase 8 — render-safe wall-clock for UI decay displays.
 *
 * Date.now() is impure and cannot be called during render (react-hooks
 * purity). useSyncExternalStore gives a stable snapshot per store update,
 * which also acts as the re-render clock for staleness indicators. The
 * snapshot is quantized to 60 s: it is a decay display, not a stopwatch —
 * the server recomputes decay exactly at scan/feedback time.
 *
 * Pure module: no server calls, no side effects.
 *
 * Producer: Mohammad Mahdi Soltani Kiyan
 */

const QUANTUM_MS = 60_000;
const listeners = new Set<() => void>();

// Quantize once at module load so the client snapshot is always aligned.
let cached = Math.floor(Date.now() / QUANTUM_MS) * QUANTUM_MS;

function tick() {
  const next = Math.floor(Date.now() / QUANTUM_MS) * QUANTUM_MS;
  if (next !== cached) {
    cached = next;
    for (const l of listeners) l();
  }
}

// One 30 s interval ticks the clock; React only re-renders components whose
// snapshot value actually changed (useSyncExternalStore compares by value).
const interval = setInterval(tick, 30_000);
if (typeof interval === "object" && "unref" in interval) interval.unref();

export function useNowMs(): number {
  return useSyncExternalStore(
    (onStoreChange) => {
      listeners.add(onStoreChange);
      return () => listeners.delete(onStoreChange);
    },
    () => cached,
    () => cached,
  );
}

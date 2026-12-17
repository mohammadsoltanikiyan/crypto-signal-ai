import { fetchWithTimeout } from "./http";
import type { AuthenticatedSession } from "./auth";

export type CostActionKind =
  | "scan_one"
  | "scan_all"
  | "live_quotes"
  | "ai_analysis"
  | "train_model";

/**
 * Atomically reserves a per-user cost-bearing action slot in PostgreSQL.
 * A false result means the user has exhausted the configured window. Storage
 * failures throw a sanitized error so callers fail closed.
 */
export async function reserveUserAction(
  session: AuthenticatedSession,
  kind: CostActionKind,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) {
    throw new Error("Invalid rate-limit timestamp.");
  }

  let response: Response;
  try {
    response = await fetchWithTimeout(
      `${session.database.url}/rest/v1/rpc/signaldesk_reserve_action`,
      {
        method: "POST",
        headers: {
          apikey: session.database.serviceKey,
          Authorization: `Bearer ${session.database.serviceKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          p_user_id: session.user.id,
          p_kind: kind,
          p_now_ms: nowMs,
        }),
      },
    );
  } catch {
    throw new Error("ACTION_RATE_LIMIT_UNAVAILABLE");
  }

  if (!response.ok) throw new Error("ACTION_RATE_LIMIT_UNAVAILABLE");
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new Error("ACTION_RATE_LIMIT_INVALID_RESPONSE");
  }
  if (typeof result !== "boolean") {
    throw new Error("ACTION_RATE_LIMIT_INVALID_RESPONSE");
  }
  return result;
}

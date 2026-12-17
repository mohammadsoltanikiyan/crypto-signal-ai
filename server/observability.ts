import { fetchWithTimeout } from "./http";
import type { AuthenticatedSession } from "./auth";

export interface SystemEventInput {
  kind: string;
  ok: boolean;
  durationMs?: number;
  scope?: string;
  detail?: string;
  createdAt?: number;
}

/** Best-effort event writer. Instrumentation must never mask application results. */
export async function recordSystemEvent(
  session: AuthenticatedSession,
  event: SystemEventInput,
): Promise<void> {
  try {
    await fetchWithTimeout(`${session.database.url}/rest/v1/rpc/signaldesk_record_system_event`, {
      method: "POST",
      headers: {
        apikey: session.database.serviceKey,
        Authorization: `Bearer ${session.database.serviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_user_id: session.user.id,
        p_kind: event.kind.slice(0, 64),
        p_ok: event.ok,
        p_duration_ms: typeof event.durationMs === "number" && Number.isFinite(event.durationMs)
          ? Math.max(0, event.durationMs)
          : null,
        p_scope: event.scope?.slice(0, 200) ?? null,
        p_detail: event.detail?.slice(0, 300) ?? null,
        p_created_at: event.createdAt ?? Date.now(),
      }),
    });
  } catch {
    // Observability must never break the action being observed.
  }
}

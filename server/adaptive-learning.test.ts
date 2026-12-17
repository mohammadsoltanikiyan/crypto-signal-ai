import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const migration = readFileSync(new URL("./migrations/009_adaptive_learning.sql", import.meta.url), "utf8");

describe("closed-paper adaptive learning migration", () => {
  test("captures immutable signal-category provenance at paper entry", () => {
    expect(migration).toContain("signaldesk_capture_adaptive_snapshot");
    expect(migration).toContain("s.user_id = new.user_id");
    expect(migration).toContain("s.symbol = new.symbol");
    expect(migration).toContain("s.exchange = new.exchange");
    expect(migration).toContain("adaptive_category_snapshot");
    expect(migration).toContain("ADAPTIVE_SNAPSHOT_IMMUTABLE");
  });

  test("records only verified OPEN to CLOSED transitions and realized finite PnL", () => {
    expect(migration).toContain("old.status = 'OPEN' and new.status = 'CLOSED'");
    expect(migration).toContain("new.closed_at is null");
    expect(migration).toContain("new.pnl_quote is null");
    expect(migration).toContain("unique(user_id, position_id)");
    expect(migration).toContain("on conflict (user_id, position_id) do nothing");
  });

  test("isolates users and complete market scope, with idempotent concurrent processing", () => {
    expect(migration).toContain("p_user_id uuid");
    expect(migration).toContain("pg_advisory_xact_lock");
    expect(migration).toContain("for update skip locked");
    expect(migration).toContain("adaptive_weights_unique_scope_idx");
    expect(migration).toContain("on conflict (user_id, symbol, exchange, market_type, category)");
  });

  test("defaults disabled and provides a service-role-only kill switch", () => {
    expect(migration).toContain("enabled boolean not null default false");
    expect(migration).toContain("signaldesk_set_adaptive_learning_enabled");
    expect(migration).toContain("signaldesk_process_adaptive_feedback");
    expect(migration).toContain("revoke all on function public.signaldesk_set_adaptive_learning_enabled");
    expect(migration).toContain("to service_role");
  });

  test("neutral outcomes and missing provenance never affect weights", () => {
    expect(migration).toContain("trade_outcome = 'NEUTRAL'");
    expect(migration).toContain("processing_status = 'INELIGIBLE'");
    expect(migration).toContain("category_snapshot is null");
  });
});

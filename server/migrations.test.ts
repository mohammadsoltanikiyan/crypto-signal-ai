import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const authMigration = readFileSync(new URL("./migrations/001_auth.sql", import.meta.url), "utf8");
const dataMigration = readFileSync(new URL("./migrations/002_user_data.sql", import.meta.url), "utf8");
const paperMigration = readFileSync(new URL("./migrations/003_paper_account.sql", import.meta.url), "utf8");
const positionMigration = readFileSync(new URL("./migrations/004_paper_positions.sql", import.meta.url), "utf8");
const settlementMigration = readFileSync(new URL("./migrations/005_paper_settlement.sql", import.meta.url), "utf8");
const feedbackMigration = readFileSync(new URL("./migrations/006_adaptive_feedback.sql", import.meta.url), "utf8");
const aiMigration = readFileSync(new URL("./migrations/007_ai_analysis_events.sql", import.meta.url), "utf8");
const mlMigration = readFileSync(new URL("./migrations/008_ml_model_registry.sql", import.meta.url), "utf8");
const closedPaperAdaptiveMigration = readFileSync(new URL("./migrations/009_closed_paper_adaptive.sql", import.meta.url), "utf8");
const mlAiResearchStorageMigration = readFileSync(new URL("./migrations/010_ml_ai_research_storage.sql", import.meta.url), "utf8");
const mlResearchGapGateMigration = readFileSync(new URL("./migrations/011_ml_research_gap_gate.sql", import.meta.url), "utf8");

describe("PostgreSQL migration safety", () => {
  test("auth tables are protected by RLS and service-only RPC permissions", () => {
    for (const table of ["signaldesk_users", "auth_email_otps", "auth_otp_requests", "auth_sessions"]) {
      expect(authMigration).toContain(`alter table public.${table} enable row level security`);
    }
    expect(authMigration).toContain("revoke all on public.signaldesk_users");
    expect(authMigration).toContain("to service_role");
    expect(authMigration).toContain("security definer");
    expect(authMigration).toContain("set search_path = public, pg_temp");
    expect(authMigration.split("$function$").length - 1).toBe(6);
    expect(authMigration).toContain("length(p_code_hash) <> 64");
    expect(authMigration).toContain("p_code_hash ~ '[^0-9a-f]'");
  });

  test("OTP database functions enforce atomic limits and bounded verification attempts", () => {
    expect(authMigration).toContain("pg_advisory_xact_lock");
    expect(authMigration).toContain("interval '60 seconds'");
    expect(authMigration).toContain("v_email_count >= 5");
    expect(authMigration).toContain("v_ip_count >= 20");
    expect(authMigration).toContain("attempts >= 5");
    expect(authMigration).toContain("delete from public.auth_email_otps");
  });

  test("user-data schema covers every Convex application table", () => {
    for (const table of [
      "watchlist",
      "signals",
      "adaptive_weights",
      "ml_models",
      "paper_accounts",
      "paper_positions",
      "paper_fills",
      "action_log",
      "system_events",
      "ai_analyses",
    ]) {
      expect(dataMigration).toContain(`create table if not exists public.${table}`);
      expect(dataMigration).toContain(`alter table public.${table} enable row level security`);
    }
    expect(dataMigration).toContain("legacy_convex_id text unique");
    expect(dataMigration).toContain("add column if not exists image text");
    expect(dataMigration).toContain("add column if not exists email_verification_time bigint");
    expect(dataMigration).toContain("add column if not exists is_anonymous boolean");
    expect(dataMigration).toContain("role in ('admin', 'user', 'member')");
    expect(dataMigration).toContain("legacy_signal_id text");
    expect(dataMigration.split("$function$").length - 1).toBe(6);
    expect(dataMigration).toContain("length(p_symbol) <> length(v_base) + length(v_quote) + 1");
    expect(dataMigration).toContain("p_symbol ~ '[^A-Z0-9/]'");
  });

  test("cost-bearing action limits are atomic and match the Convex policy", () => {
    expect(dataMigration).toContain("signaldesk_reserve_action");
    expect(dataMigration).toContain("when 'scan_one' then v_cap := 60; v_window_ms := 600000");
    expect(dataMigration).toContain("when 'scan_all' then v_cap := 6; v_window_ms := 600000");
    expect(dataMigration).toContain("when 'live_quotes' then v_cap := 45; v_window_ms := 600000");
    expect(dataMigration).toContain("when 'ai_analysis' then v_cap := 10; v_window_ms := 3600000");
    expect(dataMigration).toContain("when 'train_model' then v_cap := 5; v_window_ms := 3600000");
    expect(dataMigration).toContain("pg_advisory_xact_lock");
  });

  test("watchlist mutations are transactional and preserve legacy cleanup rules", () => {
    expect(dataMigration).toContain("signaldesk_add_watchlist");
    expect(dataMigration).toContain("pg_advisory_xact_lock");
    expect(dataMigration).toContain("v_count >= 40");
    expect(dataMigration).toContain("signaldesk_remove_watchlist");
    expect(dataMigration).toContain("delete from public.signals");
    expect(dataMigration).toContain("delete from public.adaptive_weights");
  });

  test("paper account reset is transactional and refuses open-position resets", () => {
    expect(paperMigration).toContain("signaldesk_reset_paper_account");
    expect(paperMigration).toContain("pg_advisory_xact_lock");
    expect(paperMigration).toContain("for update");
    expect(paperMigration).toContain("v_open_count > 0");
    expect(paperMigration).toContain("'OPEN_POSITIONS'");
    expect(paperMigration).toContain("from public, anon, authenticated");
    expect(paperMigration).toContain("to service_role");
  });

  test("paper position lifecycle uses service-only atomic RPCs and account locks", () => {
    expect(positionMigration).toContain("signaldesk_open_paper_position");
    expect(positionMigration).toContain("signaldesk_close_paper_position");
    expect(positionMigration).toContain("for update");
    expect(positionMigration).toContain("pg_advisory_xact_lock");
    expect(positionMigration).toContain("idempotency_key");
    expect(positionMigration).toContain("v_open_count >= 5");
    expect(positionMigration).toContain("v_margin_used + v_margin");
    expect(positionMigration).toContain("POSITION_ALREADY_CLOSED");
    expect(positionMigration).toContain("from public, anon, authenticated");
    expect(positionMigration).toContain("to service_role");
  });

  test("paper mark and automatic settlement RPCs are atomic and service-role only", () => {
    expect(settlementMigration).toContain("signaldesk_mark_paper_position");
    expect(settlementMigration).toContain("signaldesk_settle_paper_position");
    expect(settlementMigration).toContain("for update");
    expect(settlementMigration).toContain("POSITION_ALREADY_CLOSED");
    expect(settlementMigration).toContain("v_gross - v_fees - v_funding");
    expect(settlementMigration).toContain("insert into public.paper_fills");
    expect(settlementMigration).toContain("cash_quote = cash_quote + v_position.margin_req + v_pnl");
    expect(settlementMigration).toContain("from public, anon, authenticated");
    expect(settlementMigration).toContain("to service_role");
  });

  test("adaptive feedback updates are atomic, user-scoped, and best-effort audited", () => {
    expect(feedbackMigration).toContain("signaldesk_apply_signal_feedback");
    expect(feedbackMigration).toContain("STALE_WEIGHTS");
    expect(feedbackMigration).toContain("for update");
    expect(feedbackMigration).toContain("pg_advisory_xact_lock");
    expect(feedbackMigration).toContain("set feedback = p_outcome");
    expect(feedbackMigration).toContain("insert into public.adaptive_weights");
    expect(feedbackMigration).toContain("insert into public.system_events");
    expect(feedbackMigration).toContain("exception when others");
    expect(feedbackMigration).toContain("from public, anon, authenticated");
    expect(feedbackMigration).toContain("to service_role");
  });

  test("AI analysis persistence and event recording are atomic and service-role only", () => {
    expect(aiMigration).toContain("signaldesk_record_system_event");
    expect(aiMigration).toContain("signaldesk_save_ai_analysis");
    expect(aiMigration).toContain("pg_advisory_xact_lock");
    expect(aiMigration).toContain("update public.ai_analyses");
    expect(aiMigration).toContain("insert into public.ai_analyses");
    expect(aiMigration).toContain("offset 500");
    expect(aiMigration).toContain("from public, anon, authenticated");
    expect(aiMigration).toContain("to service_role");
  });

  test("ML model registry is append-only and service-role only", () => {
    expect(mlMigration).toContain("signaldesk_record_ml_model");
    expect(mlMigration).toContain("insert into public.ml_models");
    expect(mlMigration).toContain("to service_role");
    expect(mlMigration).toContain("from public, anon, authenticated");
    expect(mlMigration).toContain("signaldesk_record_system_event");
  });

  test("closed-paper adaptive evidence is additive, immutable, source-verified, and globally disabled", () => {
    expect(closedPaperAdaptiveMigration).toContain("add column if not exists source_exchange text");
    expect(closedPaperAdaptiveMigration).toContain("s.source_exchange = new.exchange");
    expect(closedPaperAdaptiveMigration).toContain("paper-entry-snapshot-v1");
    expect(closedPaperAdaptiveMigration).toContain("ADAPTIVE_SNAPSHOT_IMMUTABLE");
    expect(closedPaperAdaptiveMigration).toContain("ADAPTIVE_EVENT_IMMUTABLE");
    expect(closedPaperAdaptiveMigration).toContain("old.status <> 'OPEN' or new.status <> 'CLOSED'");
    expect(closedPaperAdaptiveMigration).toContain("on conflict(user_id,position_id) do nothing");
    expect(closedPaperAdaptiveMigration).toContain("values (true,false)");
    expect(closedPaperAdaptiveMigration).not.toContain("delete from public.adaptive_weights");
    expect(closedPaperAdaptiveMigration).toContain("revoke all on public.adaptive_paper_events");
    expect(closedPaperAdaptiveMigration).toContain("signaldesk_process_closed_paper_adaptive");
    expect(closedPaperAdaptiveMigration).toContain("ADAPTIVE_SYSTEM_DISABLED");
    expect(closedPaperAdaptiveMigration).toContain("ADAPTIVE_USER_DISABLED");
    expect(closedPaperAdaptiveMigration).toContain("for update of p skip locked");
    expect(closedPaperAdaptiveMigration).toContain("v_score > 0 and v_event.side = 'LONG'");
    expect(closedPaperAdaptiveMigration).toContain("v_score < 0 and v_event.side = 'SHORT'");
    expect(closedPaperAdaptiveMigration).toContain("v_before - 0.05");
    expect(closedPaperAdaptiveMigration).toContain("COOLDOWN");
    expect(closedPaperAdaptiveMigration).toContain("adaptive_paper_audit_immutable");
  });

  test("ML candidates and grounded AI runs are append-only and owner-scoped", () => {
    expect(mlAiResearchStorageMigration).toContain("create table if not exists public.ml_research_candidates");
    expect(mlAiResearchStorageMigration).toContain("create table if not exists public.ai_analysis_runs");
    expect(mlAiResearchStorageMigration).toContain("signaldesk_record_ml_research_candidate");
    expect(mlAiResearchStorageMigration).toContain("signaldesk_record_grounded_ai_analysis");
    expect(mlAiResearchStorageMigration).toContain("promotionEligible");
    expect(mlAiResearchStorageMigration).toContain("FUTURES");
    expect(mlAiResearchStorageMigration).toContain("SIGNAL_SNAPSHOT_MISMATCH");
    expect(mlAiResearchStorageMigration).toContain("s.user_id=p_user_id");
    expect(mlAiResearchStorageMigration).toContain("from public,anon,authenticated,service_role");
    expect(mlAiResearchStorageMigration).toContain("grant select on public.ml_research_candidates,public.ai_analysis_runs to service_role");
    expect(mlAiResearchStorageMigration).toContain("grant execute on function public.signaldesk_record_ml_research_candidate");
    expect(mlAiResearchStorageMigration).toContain("grant execute on function public.signaldesk_record_grounded_ai_analysis");
    expect(mlAiResearchStorageMigration).not.toContain("grant insert on public.ml_research_candidates");
    expect(mlAiResearchStorageMigration).not.toContain("grant update on public.ai_analysis_runs");
  });

  test("ML research candidate persistence rejects any candle gaps", () => {
    expect(mlResearchGapGateMigration).toContain("RESEARCH_CANDIDATE_GAPS_PRESENT");
    expect(mlResearchGapGateMigration).toContain("candleAudit,gaps");
    expect(mlResearchGapGateMigration).toContain("::integer <> 0");
    expect(mlResearchGapGateMigration).toContain("grant execute on function public.signaldesk_record_ml_research_candidate");
  });

  test("all application data tables deny direct anonymous/authenticated access", () => {
    expect(dataMigration).toContain("from anon, authenticated");
    expect(dataMigration).toContain("to service_role");
  });
});

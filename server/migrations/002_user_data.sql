-- Additive user-data schema for the Convex -> PostgreSQL migration.
-- Convex timestamps are millisecond numbers; *_at columns intentionally use BIGINT.
-- legacy_convex_id preserves source IDs so imports can be resumed/idempotent.
begin;

alter table public.signaldesk_users
  add column if not exists legacy_convex_id text;
create unique index if not exists signaldesk_users_legacy_convex_id_idx
  on public.signaldesk_users(legacy_convex_id)
  where legacy_convex_id is not null;

-- Preserve all profile and authorization fields from the Convex users table.
-- Convex timestamps are millisecond numbers, so keep the verification time as BIGINT.
alter table public.signaldesk_users
  add column if not exists image text,
  add column if not exists email_verification_time bigint,
  add column if not exists is_anonymous boolean not null default false,
  add column if not exists role text not null default 'user'
    check (role in ('admin', 'user', 'member'));

create table if not exists public.watchlist (
  id uuid primary key default gen_random_uuid(),
  legacy_convex_id text unique,
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  symbol text not null,
  exchange text not null,
  timeframe text not null,
  market_type text not null default 'SPOT' check (market_type in ('SPOT','FUTURES')),
  created_at bigint not null
);
create index if not exists watchlist_user_idx on public.watchlist(user_id);
create index if not exists watchlist_user_symbol_idx on public.watchlist(user_id, symbol);

create table if not exists public.signals (
  id uuid primary key default gen_random_uuid(),
  legacy_convex_id text unique,
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  symbol text not null,
  exchange text not null,
  timeframe text not null,
  market_type text not null default 'SPOT' check (market_type in ('SPOT','FUTURES')),
  side text not null check (side in ('LONG','SHORT','NEUTRAL','HOLD','EXIT')),
  score double precision not null,
  price double precision not null,
  price_change_pct_24h double precision not null,
  rsi double precision not null,
  macd_hist double precision not null,
  atr_pct double precision not null,
  ema_stack text not null check (ema_stack in ('BULL','BEAR','MIXED')),
  probability double precision not null,
  gate text not null check (gate in ('PASS','WARN','BLOCK')),
  reasons jsonb not null default '[]'::jsonb,
  category_scores jsonb not null default '[]'::jsonb,
  strategy_version text,
  weight_version text,
  feature_version text,
  data_quality text,
  regime text,
  risk_verdict text check (risk_verdict in ('APPROVED','REJECTED')),
  risk_rejects jsonb,
  stop_loss double precision,
  take_profit double precision,
  liquidation_distance_pct double precision,
  risk_version text,
  risk_score double precision,
  risk_band text,
  risk_reward_net double precision,
  stop_basis text,
  unavailable jsonb,
  basis_pct double precision,
  ml_model_version text,
  feedback text check (feedback in ('win','loss')),
  created_at bigint not null
);
create index if not exists signals_user_created_idx on public.signals(user_id, created_at desc);
create index if not exists signals_user_symbol_idx on public.signals(user_id, symbol);
create index if not exists signals_user_symbol_time_idx on public.signals(user_id, symbol, created_at desc);

create table if not exists public.adaptive_weights (
  id uuid primary key default gen_random_uuid(),
  legacy_convex_id text unique,
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  symbol text not null,
  exchange text not null,
  market_type text not null default 'SPOT' check (market_type in ('SPOT','FUTURES')),
  category text not null,
  wins double precision not null,
  losses double precision not null,
  last_updated_at bigint
);
create index if not exists adaptive_weights_user_scope_idx
  on public.adaptive_weights(user_id, symbol, exchange, market_type, category);

create table if not exists public.ml_models (
  id uuid primary key default gen_random_uuid(),
  legacy_convex_id text unique,
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  symbol text not null,
  exchange text not null,
  timeframe text not null,
  market_type text not null check (market_type in ('SPOT','FUTURES')),
  model_version text not null,
  algorithm text not null,
  feature_version text not null,
  labeling_version text not null,
  dataset_report jsonb not null,
  train_config jsonb not null,
  train_rows integer not null,
  validation_rows integer not null,
  purged_rows integer not null,
  embargo_bars integer not null,
  validation_fraction double precision not null,
  threshold double precision not null,
  metrics jsonb not null,
  class_balance jsonb not null,
  selected_features text[],
  standardizer jsonb,
  model_weights double precision[],
  model_bias double precision,
  calibration jsonb,
  walk_forward jsonb,
  validation_status text check (validation_status in ('NOT_VALIDATED','ADVISORY','VALIDATED')),
  trained_at bigint not null
);
create index if not exists ml_models_user_idx on public.ml_models(user_id);
create index if not exists ml_models_scope_idx
  on public.ml_models(user_id, symbol, exchange, timeframe, market_type, trained_at desc);

create table if not exists public.paper_accounts (
  id uuid primary key default gen_random_uuid(),
  legacy_convex_id text unique,
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  market_type text not null check (market_type in ('SPOT','FUTURES')),
  cash_quote double precision not null,
  starting_equity double precision not null,
  leverage_cap double precision,
  created_at bigint not null,
  unique(user_id, market_type)
);
create index if not exists paper_accounts_user_idx on public.paper_accounts(user_id);

create table if not exists public.paper_positions (
  id uuid primary key default gen_random_uuid(),
  legacy_convex_id text unique,
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  account_id uuid not null references public.paper_accounts(id) on delete cascade,
  symbol text not null,
  exchange text not null,
  timeframe text not null,
  market_type text not null check (market_type in ('SPOT','FUTURES')),
  signal_id uuid references public.signals(id) on delete set null,
  legacy_signal_id text,
  side text not null check (side in ('LONG','SHORT')),
  status text not null check (status in ('OPEN','CLOSED')),
  entry_price double precision not null,
  qty double precision not null,
  notional double precision not null,
  margin_req double precision not null,
  leverage double precision not null,
  stop_loss double precision not null,
  take_profit double precision not null,
  max_holding_bars integer not null,
  bar_ms bigint not null,
  entry_time bigint not null,
  fees_pct double precision not null,
  slippage_pct double precision not null,
  version text not null,
  risk_version text,
  used_prior_levels boolean,
  entry_slippage_pct double precision,
  entry_volume_ref_pct double precision,
  slippage_note text,
  funding_pct_per_8h double precision,
  strategy_version text,
  ml_model_version text,
  base_asset text,
  quote_asset text,
  corr_version text,
  mark_price double precision,
  unrealized_pnl_quote double precision,
  outcome text check (outcome in ('TP','SL','TIME','MANUAL')),
  exit_time bigint,
  exit_price double precision,
  gross_return_pct double precision,
  net_return_pct double precision,
  mfe_pct double precision,
  mae_pct double precision,
  bars_held integer,
  fees_quote double precision,
  funding_paid double precision,
  exit_slippage_pct double precision,
  pnl_quote double precision,
  closed_at bigint
);
create index if not exists paper_positions_account_idx on public.paper_positions(account_id);
create index if not exists paper_positions_account_status_idx on public.paper_positions(account_id, status);
create index if not exists paper_positions_user_idx on public.paper_positions(user_id);

create table if not exists public.paper_fills (
  id uuid primary key default gen_random_uuid(),
  legacy_convex_id text unique,
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  position_id uuid not null references public.paper_positions(id) on delete cascade,
  account_id uuid not null references public.paper_accounts(id) on delete cascade,
  kind text not null check (kind in ('ENTRY','EXIT')),
  side text not null check (side in ('LONG','SHORT')),
  symbol text not null,
  market_type text not null check (market_type in ('SPOT','FUTURES')),
  qty double precision not null,
  price double precision not null,
  fill_price double precision not null,
  notional_quote double precision not null,
  fees_quote double precision not null,
  slippage_pct double precision not null,
  volume_ref_pct double precision,
  funding_quote double precision,
  outcome text,
  created_at bigint not null
);
create index if not exists paper_fills_position_idx on public.paper_fills(position_id);
create index if not exists paper_fills_user_created_idx on public.paper_fills(user_id, created_at desc);

create table if not exists public.action_log (
  id uuid primary key default gen_random_uuid(),
  legacy_convex_id text unique,
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  kind text not null,
  created_at bigint not null
);
create index if not exists action_log_user_kind_time_idx
  on public.action_log(user_id, kind, created_at desc);

create table if not exists public.system_events (
  id uuid primary key default gen_random_uuid(),
  legacy_convex_id text unique,
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  kind text not null,
  ok boolean not null,
  duration_ms double precision,
  scope text,
  detail text,
  created_at bigint not null
);
create index if not exists system_events_user_time_idx
  on public.system_events(user_id, created_at desc);
create index if not exists system_events_user_kind_time_idx
  on public.system_events(user_id, kind, created_at desc);

create table if not exists public.ai_analyses (
  id uuid primary key default gen_random_uuid(),
  legacy_convex_id text unique,
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  symbol text not null,
  exchange text not null,
  timeframe text not null,
  market_type text not null default 'SPOT' check (market_type in ('SPOT','FUTURES')),
  summary text not null,
  model text not null,
  created_at bigint not null
);
create index if not exists ai_analyses_user_symbol_idx
  on public.ai_analyses(user_id, symbol);

alter table public.watchlist enable row level security;
alter table public.signals enable row level security;
alter table public.adaptive_weights enable row level security;
alter table public.ml_models enable row level security;
alter table public.paper_accounts enable row level security;
alter table public.paper_positions enable row level security;
alter table public.paper_fills enable row level security;
alter table public.action_log enable row level security;
alter table public.system_events enable row level security;
alter table public.ai_analyses enable row level security;

revoke all on public.watchlist, public.signals, public.adaptive_weights,
  public.ml_models, public.paper_accounts, public.paper_positions,
  public.paper_fills, public.action_log, public.system_events, public.ai_analyses
  from anon, authenticated;
grant select, insert, update, delete on public.watchlist, public.signals,
  public.adaptive_weights, public.ml_models, public.paper_accounts,
  public.paper_positions, public.paper_fills, public.action_log,
  public.system_events, public.ai_analyses to service_role;


-- Watchlist mutations are transactional and mirror the existing Convex rules:
-- duplicate adds are idempotent, each user is capped at 40 entries, and
-- removing an entry also clears its matching signals/adaptive weights.
create or replace function public.signaldesk_add_watchlist(
  p_user_id uuid,
  p_symbol text,
  p_exchange text,
  p_timeframe text,
  p_market_type text,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_existing public.watchlist%rowtype;
  v_inserted public.watchlist%rowtype;
  v_count integer;
  v_base text;
  v_quote text;
begin
  if p_symbol is not null then
    v_base := split_part(p_symbol, '/', 1);
    v_quote := split_part(p_symbol, '/', 2);
  end if;

  if p_user_id is null or p_symbol is null
     or position('/' in p_symbol) = 0
     or length(v_base) not between 2 and 20
     or length(v_quote) not between 2 and 10
     or length(p_symbol) <> length(v_base) + length(v_quote) + 1
     or p_symbol ~ '[^A-Z0-9/]'
     or p_exchange is null or p_exchange not in ('binance','mexc','bybit','kucoin','okx')
     or p_timeframe is null or p_timeframe not in ('15m','1h','4h','1d')
     or p_market_type is null or p_market_type not in ('SPOT','FUTURES')
     or (p_market_type = 'FUTURES' and p_exchange not in ('binance','bybit','okx'))
     or p_created_at is null then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 2));

  select * into v_existing from public.watchlist
    where user_id = p_user_id
      and symbol = p_symbol
      and exchange = p_exchange
      and timeframe = p_timeframe
      and market_type = p_market_type
    order by created_at asc
    limit 1;

  if found then
    return jsonb_build_object('item',to_jsonb(v_existing),'duplicate',true);
  end if;

  select count(*) into v_count from public.watchlist where user_id = p_user_id;
  if v_count >= 40 then
    return jsonb_build_object('error','WATCHLIST_LIMIT');
  end if;

  insert into public.watchlist(
    user_id, symbol, exchange, timeframe, market_type, created_at
  ) values (
    p_user_id, p_symbol, p_exchange, p_timeframe, p_market_type, p_created_at
  ) returning * into v_inserted;

  return jsonb_build_object('item',to_jsonb(v_inserted),'duplicate',false);
end;
$function$;

create or replace function public.signaldesk_remove_watchlist(
  p_user_id uuid,
  p_item_id uuid
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_item public.watchlist%rowtype;
begin
  if p_user_id is null or p_item_id is null then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 2));
  select * into v_item from public.watchlist
    where id = p_item_id and user_id = p_user_id
    for update;
  if not found then
    return false;
  end if;

  delete from public.watchlist where id = p_item_id and user_id = p_user_id;
  delete from public.signals
    where user_id = p_user_id
      and symbol = v_item.symbol
      and exchange = v_item.exchange
      and timeframe = v_item.timeframe
      and market_type = coalesce(v_item.market_type,'SPOT');
  delete from public.adaptive_weights
    where user_id = p_user_id
      and symbol = v_item.symbol
      and exchange = v_item.exchange
      and market_type = coalesce(v_item.market_type,'SPOT');

  return true;
end;
$function$;

revoke all on function public.signaldesk_add_watchlist(uuid, text, text, text, text, bigint) from public, anon, authenticated;
revoke all on function public.signaldesk_remove_watchlist(uuid, uuid) from public, anon, authenticated;
grant execute on function public.signaldesk_add_watchlist(uuid, text, text, text, text, bigint) to service_role;
grant execute on function public.signaldesk_remove_watchlist(uuid, uuid) to service_role;


-- Reserve a cost-bearing action slot atomically, matching the Convex limits.
-- A per-user/per-kind advisory lock prevents concurrent requests from racing
-- past the cap. The timestamp is supplied by the trusted API server in ms.
create or replace function public.signaldesk_reserve_action(
  p_user_id uuid,
  p_kind text,
  p_now_ms bigint
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_cap integer;
  v_window_ms bigint;
  v_count integer;
begin
  if p_user_id is null or p_now_ms is null or p_now_ms <= 0 then
    return false;
  end if;

  case p_kind
    when 'scan_one' then v_cap := 60; v_window_ms := 600000;
    when 'scan_all' then v_cap := 6; v_window_ms := 600000;
    when 'live_quotes' then v_cap := 45; v_window_ms := 600000;
    when 'ai_analysis' then v_cap := 10; v_window_ms := 3600000;
    when 'train_model' then v_cap := 5; v_window_ms := 3600000;
    else return false;
  end case;

  perform pg_advisory_xact_lock(
    hashtextextended(p_user_id::text || ':' || p_kind, 3)
  );

  select count(*) into v_count
    from public.action_log
    where user_id = p_user_id
      and kind = p_kind
      and created_at > p_now_ms - v_window_ms;

  if v_count >= v_cap then
    return false;
  end if;

  insert into public.action_log(user_id, kind, created_at)
    values (p_user_id, p_kind, p_now_ms);

  -- Keep a small audit tail while bounding the rate-limit ledger.
  delete from public.action_log
    where user_id = p_user_id
      and kind = p_kind
      and created_at < p_now_ms - (v_window_ms * 2);

  return true;
end;
$function$;

revoke all on function public.signaldesk_reserve_action(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.signaldesk_reserve_action(uuid, text, bigint) to service_role;

commit;

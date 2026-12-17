-- First-principles adaptive evidence from verified, closed paper positions.
-- This migration is additive, non-destructive, append-only, and globally disabled.
begin;

alter table public.signals
  add column if not exists source_exchange text;

alter table public.paper_positions
  add column if not exists adaptive_category_snapshot jsonb,
  add column if not exists adaptive_snapshot_version text;

-- Immutable event facts intentionally have no FK to paper_positions/signals:
-- deleting or pruning operational rows must never erase the audit record.
create table if not exists public.adaptive_paper_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  position_id uuid not null,
  signal_id uuid,
  symbol text not null,
  source_exchange text not null,
  timeframe text not null,
  market_type text not null check (market_type in ('SPOT','FUTURES')),
  side text not null check (side in ('LONG','SHORT')),
  outcome text not null check (outcome in ('WIN','LOSS','NEUTRAL')),
  realized_pnl_quote double precision not null,
  closed_at bigint not null check (closed_at > 0),
  category_snapshot jsonb,
  snapshot_version text,
  created_at bigint not null default floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
  unique(user_id, position_id),
  check (realized_pnl_quote not in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision))
);
create index if not exists adaptive_paper_events_user_time_idx
  on public.adaptive_paper_events(user_id, closed_at desc);

-- Processing state is separate from immutable event facts.
create table if not exists public.adaptive_paper_user_settings (
  user_id uuid primary key,
  enabled boolean not null default false,
  updated_at bigint not null default floor(extract(epoch from clock_timestamp()) * 1000)::bigint
);

create table if not exists public.adaptive_paper_processing (
  event_id uuid primary key,
  status text not null default 'PENDING'
    check (status in ('PENDING','HELD','PROCESSED','NEUTRAL','INELIGIBLE')),
  reason text,
  retry_after bigint,
  processed_at bigint
);

create table if not exists public.adaptive_paper_weights (
  user_id uuid not null,
  symbol text not null,
  source_exchange text not null,
  timeframe text not null,
  market_type text not null check (market_type in ('SPOT','FUTURES')),
  category text not null,
  wins double precision not null default 0 check (wins >= 0),
  losses double precision not null default 0 check (losses >= 0),
  multiplier double precision not null default 1 check (multiplier between 0.5 and 1.5),
  last_event_at bigint,
  updated_at bigint not null,
  primary key(user_id,symbol,source_exchange,timeframe,market_type,category)
);

-- A database-level owner gate. No API or user-facing route can turn this on.
create table if not exists public.adaptive_paper_control (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  algorithm_version text not null default 'closed-paper-adaptive-v1',
  updated_at bigint not null default floor(extract(epoch from clock_timestamp()) * 1000)::bigint
);
insert into public.adaptive_paper_control(singleton,enabled)
values (true,false)
on conflict (singleton) do nothing;

alter table public.adaptive_paper_events enable row level security;
alter table public.adaptive_paper_user_settings enable row level security;
alter table public.adaptive_paper_processing enable row level security;
alter table public.adaptive_paper_weights enable row level security;
alter table public.adaptive_paper_control enable row level security;
revoke all on public.adaptive_paper_events, public.adaptive_paper_user_settings, public.adaptive_paper_processing,
  public.adaptive_paper_weights, public.adaptive_paper_control
  from public, anon, authenticated, service_role;
grant select on public.adaptive_paper_events, public.adaptive_paper_processing,
  public.adaptive_paper_weights to service_role;

create or replace function public.signaldesk_capture_paper_adaptive_snapshot()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_scores jsonb;
  v_snapshot jsonb;
begin
  new.adaptive_category_snapshot := null;
  new.adaptive_snapshot_version := null;
  if new.signal_id is null then return new; end if;

  -- Only trust the actual data venue. A failover signal whose preferred venue
  -- differs from the paper position venue is deliberately ineligible.
  select s.category_scores into v_scores
  from public.signals s
  where s.id = new.signal_id
    and s.user_id = new.user_id
    and s.symbol = new.symbol
    and s.exchange = new.exchange
    and s.source_exchange = new.exchange
    and s.timeframe = new.timeframe
    and s.market_type = new.market_type
    and s.side = new.side;

  if not found or jsonb_typeof(v_scores) <> 'array' then return new; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'category', item->>'category',
    'score', (item->>'score')::double precision
  ) order by item->>'category'), '[]'::jsonb)
  into v_snapshot
  from jsonb_array_elements(v_scores) item
  where jsonb_typeof(item) = 'object'
    and jsonb_typeof(item->'category') = 'string'
    and jsonb_typeof(item->'score') = 'number'
    and (item->>'score')::double precision not in (
      'NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision
    )
    and (item->>'score')::double precision <> 0
    and item->>'category' in
      ('TREND','MOMENTUM','VOLATILITY','VOLUME','STRUCTURE','LIQUIDITY',
       'FUNDING','OPEN_INTEREST','POSITIONING');

  if jsonb_array_length(v_snapshot) > 0 then
    new.adaptive_category_snapshot := v_snapshot;
    new.adaptive_snapshot_version := 'paper-entry-snapshot-v1';
  end if;
  return new;
exception when others then
  -- Learning metadata must never block paper execution.
  new.adaptive_category_snapshot := null;
  new.adaptive_snapshot_version := null;
  return new;
end;
$function$;

drop trigger if exists paper_position_capture_adaptive_snapshot on public.paper_positions;
create trigger paper_position_capture_adaptive_snapshot
before insert on public.paper_positions
for each row execute function public.signaldesk_capture_paper_adaptive_snapshot();

create or replace function public.signaldesk_protect_paper_adaptive_snapshot()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
begin
  if new.adaptive_category_snapshot is distinct from old.adaptive_category_snapshot
     or new.adaptive_snapshot_version is distinct from old.adaptive_snapshot_version then
    raise exception 'ADAPTIVE_SNAPSHOT_IMMUTABLE';
  end if;
  return new;
end;
$function$;
drop trigger if exists paper_position_protect_adaptive_snapshot on public.paper_positions;
create trigger paper_position_protect_adaptive_snapshot
before update of adaptive_category_snapshot, adaptive_snapshot_version on public.paper_positions
for each row execute function public.signaldesk_protect_paper_adaptive_snapshot();

create or replace function public.signaldesk_reject_adaptive_event_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
begin
  raise exception 'ADAPTIVE_EVENT_IMMUTABLE';
end;
$function$;
drop trigger if exists adaptive_paper_event_immutable on public.adaptive_paper_events;
create trigger adaptive_paper_event_immutable
before update or delete on public.adaptive_paper_events
for each row execute function public.signaldesk_reject_adaptive_event_mutation();

create or replace function public.signaldesk_record_closed_paper_adaptive_event()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_outcome text;
  v_closed_at bigint;
begin
  if old.status <> 'OPEN' or new.status <> 'CLOSED' then return new; end if;
  if new.closed_at is null or new.closed_at <= 0 or new.pnl_quote is null
     or new.pnl_quote in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision) then
    return new;
  end if;
  v_outcome := case when new.pnl_quote > 0 then 'WIN'
                    when new.pnl_quote < 0 then 'LOSS' else 'NEUTRAL' end;
  v_closed_at := new.closed_at;

  insert into public.adaptive_paper_events(
    user_id,position_id,signal_id,symbol,source_exchange,timeframe,market_type,
    side,outcome,realized_pnl_quote,closed_at,category_snapshot,snapshot_version
  ) values (
    new.user_id,new.id,new.signal_id,new.symbol,new.exchange,new.timeframe,new.market_type,
    new.side,v_outcome,new.pnl_quote,v_closed_at,
    new.adaptive_category_snapshot,new.adaptive_snapshot_version
  ) on conflict(user_id,position_id) do nothing;

  insert into public.adaptive_paper_processing(event_id,status,reason)
  select id, case when category_snapshot is null then 'INELIGIBLE'
                  when outcome = 'NEUTRAL' then 'NEUTRAL' else 'PENDING' end,
         case when category_snapshot is null then 'MISSING_VERIFIED_ENTRY_SNAPSHOT'
              when outcome = 'NEUTRAL' then 'ZERO_REALIZED_PNL' else null end
  from public.adaptive_paper_events
  where user_id = new.user_id and position_id = new.id
  on conflict(event_id) do nothing;
  return new;
end;
$function$;

drop trigger if exists paper_position_record_adaptive_event on public.paper_positions;
create trigger paper_position_record_adaptive_event
after update of status on public.paper_positions
for each row execute function public.signaldesk_record_closed_paper_adaptive_event();

-- Deliberately fail closed. A future processor must check this gate AND the
-- user's opt-in. This function cannot activate learning; it only reports state.
create or replace function public.signaldesk_adaptive_paper_activation_status()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare v_enabled boolean;
begin
  select enabled into v_enabled from public.adaptive_paper_control where singleton = true;
  return jsonb_build_object('enabled',coalesce(v_enabled,false),
    'algorithm_version','closed-paper-adaptive-v1');
end;
$function$;
revoke all on function public.signaldesk_adaptive_paper_activation_status() from public, anon, authenticated;
grant execute on function public.signaldesk_adaptive_paper_activation_status() to service_role;

commit;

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
revoke all on public.adaptive_paper_events, public.adaptive_paper_user_settings, public.adaptive_paper_processing, public.adaptive_paper_audit,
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


create table if not exists public.adaptive_paper_audit (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null,
  user_id uuid not null,
  symbol text not null,
  source_exchange text not null,
  timeframe text not null,
  market_type text not null,
  category text not null,
  side text not null,
  trade_outcome text not null,
  effective_outcome text not null,
  category_score double precision not null,
  wins_before double precision not null,
  losses_before double precision not null,
  wins_after double precision not null,
  losses_after double precision not null,
  multiplier_before double precision not null,
  multiplier_after double precision not null,
  step_applied double precision not null,
  reason text not null,
  algorithm_version text not null,
  created_at bigint not null
);
create index if not exists adaptive_paper_audit_user_time_idx
  on public.adaptive_paper_audit(user_id,created_at desc);
alter table public.adaptive_paper_audit enable row level security;
revoke all on public.adaptive_paper_audit from public,anon,authenticated,service_role;
alter table public.adaptive_paper_audit enable row level security;
revoke all on public.adaptive_paper_audit from public,anon,authenticated,service_role;

create or replace function public.signaldesk_reject_adaptive_audit_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $function$
begin
  raise exception 'ADAPTIVE_AUDIT_IMMUTABLE';
end;
$function$;
drop trigger if exists adaptive_paper_audit_immutable on public.adaptive_paper_audit;
create trigger adaptive_paper_audit_immutable
before update or delete on public.adaptive_paper_audit
for each row execute function public.signaldesk_reject_adaptive_audit_mutation();

create or replace function public.signaldesk_process_closed_paper_adaptive(
  p_user_id uuid,
  p_limit integer default 50
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_event public.adaptive_paper_events%rowtype;
  v_state public.adaptive_paper_weights%rowtype;
  v_item jsonb;
  v_category text;
  v_score double precision;
  v_aligned boolean;
  v_effective_outcome text;
  v_decay double precision;
  v_wins_before double precision;
  v_losses_before double precision;
  v_wins_after double precision;
  v_losses_after double precision;
  v_rate double precision;
  v_ramp double precision;
  v_target double precision;
  v_before double precision;
  v_after double precision;
  v_step double precision;
  v_hold_until bigint;
  v_hold boolean;
  v_processed integer := 0;
  v_held integer := 0;
  v_now bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
  v_version text;
begin
  if p_user_id is null or p_limit is null or p_limit < 1 or p_limit > 100 then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  if not exists (
    select 1 from public.adaptive_paper_control
    where singleton = true and enabled = true
  ) then
    return jsonb_build_object('error','ADAPTIVE_SYSTEM_DISABLED');
  end if;
  if not exists (
    select 1 from public.adaptive_paper_user_settings
    where user_id = p_user_id and enabled = true
  ) then
    return jsonb_build_object('error','ADAPTIVE_USER_DISABLED');
  end if;

  select algorithm_version into v_version
  from public.adaptive_paper_control where singleton = true;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text,73));

  for v_event in
    select e.*
    from public.adaptive_paper_events e
    join public.adaptive_paper_processing p on p.event_id = e.id
    where e.user_id = p_user_id
      and p.status in ('PENDING','HELD')
      and coalesce(p.retry_after,0) <= v_now
    order by e.closed_at asc,e.position_id asc
    limit p_limit
    for update of p skip locked
  loop
    if v_event.category_snapshot is null
       or jsonb_typeof(v_event.category_snapshot) <> 'array'
       or jsonb_array_length(v_event.category_snapshot) = 0 then
      update public.adaptive_paper_processing
        set status='INELIGIBLE',reason='MISSING_VERIFIED_ENTRY_SNAPSHOT',
            retry_after=null,processed_at=v_now
      where event_id=v_event.id;
      continue;
    end if;

    -- Preflight every category first. If any scope is cooling down, hold the
    -- whole event so no subset of a trade's evidence is applied.
    v_hold := false;
    v_hold_until := v_now;
    for v_item in
      select value from jsonb_array_elements(v_event.category_snapshot)
      order by value->>'category'
    loop
      v_category := v_item->>'category';
      v_score := (v_item->>'score')::double precision;
      if v_category is null or v_score is null or v_score = 0
         or v_score in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
         or v_category not in ('TREND','MOMENTUM','VOLATILITY','VOLUME','STRUCTURE','LIQUIDITY','FUNDING','OPEN_INTEREST','POSITIONING') then
        update public.adaptive_paper_processing
          set status='INELIGIBLE',reason='INVALID_CATEGORY_SNAPSHOT',
              retry_after=null,processed_at=v_now
        where event_id=v_event.id;
        v_hold := false;
        v_hold_until := -1;
        exit;
      end if;

      insert into public.adaptive_paper_weights(
        user_id,symbol,source_exchange,timeframe,market_type,category,
        wins,losses,multiplier,last_event_at,updated_at
      ) values (
        v_event.user_id,v_event.symbol,v_event.source_exchange,v_event.timeframe,
        v_event.market_type,v_category,0,0,1,null,0
      ) on conflict(user_id,symbol,source_exchange,timeframe,market_type,category) do nothing;

      select * into v_state from public.adaptive_paper_weights
      where user_id=v_event.user_id and symbol=v_event.symbol
        and source_exchange=v_event.source_exchange and timeframe=v_event.timeframe
        and market_type=v_event.market_type and category=v_category
      for update;

      if v_state.updated_at > 0 and v_now - v_state.updated_at < 60000 then
        v_hold := true;
        v_hold_until := greatest(v_hold_until,v_state.updated_at + 60000);
      end if;
    end loop;

    if v_hold_until = -1 then
      continue;
    end if;
    if v_hold then
      update public.adaptive_paper_processing
        set status='HELD',reason='COOLDOWN',retry_after=v_hold_until,processed_at=null
      where event_id=v_event.id;
      v_held := v_held + 1;
      continue;
    end if;

    for v_item in
      select value from jsonb_array_elements(v_event.category_snapshot)
      order by value->>'category'
    loop
      v_category := v_item->>'category';
      v_score := (v_item->>'score')::double precision;
      v_aligned := (v_score > 0 and v_event.side = 'LONG')
                   or (v_score < 0 and v_event.side = 'SHORT');
      v_effective_outcome := case
        when (v_event.outcome = 'WIN' and v_aligned)
          or (v_event.outcome = 'LOSS' and not v_aligned) then 'WIN'
        else 'LOSS' end;

      select * into v_state from public.adaptive_paper_weights
      where user_id=v_event.user_id and symbol=v_event.symbol
        and source_exchange=v_event.source_exchange and timeframe=v_event.timeframe
        and market_type=v_event.market_type and category=v_category
      for update;

      v_decay := case when v_state.last_event_at is null then 1
        else power(0.5::double precision,
          greatest(0,v_now-v_state.last_event_at)::double precision / 1209600000.0) end;
      v_wins_before := v_state.wins * v_decay;
      v_losses_before := v_state.losses * v_decay;
      v_wins_after := v_wins_before + case when v_effective_outcome='WIN' then 1 else 0 end;
      v_losses_after := v_losses_before + case when v_effective_outcome='LOSS' then 1 else 0 end;
      v_rate := (v_wins_after + 2.5) / (v_wins_after + v_losses_after + 5);
      v_ramp := (v_wins_after + v_losses_after) / (v_wins_after + v_losses_after + 8);
      v_target := greatest(0.5::double precision,
        least(1.5::double precision,1 + (v_rate - 0.5) * 2 * v_ramp));
      v_before := v_state.multiplier;
      v_after := greatest(v_before - 0.05,least(v_before + 0.05,v_target));
      v_step := v_after - v_before;

      update public.adaptive_paper_weights set
        wins=v_wins_after,losses=v_losses_after,multiplier=v_after,
        last_event_at=v_now,updated_at=v_now
      where user_id=v_event.user_id and symbol=v_event.symbol
        and source_exchange=v_event.source_exchange and timeframe=v_event.timeframe
        and market_type=v_event.market_type and category=v_category;

      insert into public.adaptive_paper_audit(
        event_id,user_id,symbol,source_exchange,timeframe,market_type,category,
        side,trade_outcome,effective_outcome,category_score,
        wins_before,losses_before,wins_after,losses_after,
        multiplier_before,multiplier_after,step_applied,reason,algorithm_version,created_at
      ) values (
        v_event.id,v_event.user_id,v_event.symbol,v_event.source_exchange,
        v_event.timeframe,v_event.market_type,v_category,v_event.side,
        v_event.outcome,v_effective_outcome,v_score,
        v_wins_before,v_losses_before,v_wins_after,v_losses_after,
        v_before,v_after,v_step,
        case when v_aligned then 'CATEGORY_ALIGNED_WITH_TRADE_SIDE' else 'CATEGORY_OPPOSED_TRADE_SIDE' end,
        coalesce(v_version,'closed-paper-adaptive-v1'),v_now
      );
    end loop;

    update public.adaptive_paper_processing
      set status='PROCESSED',reason='APPLIED',retry_after=null,processed_at=v_now
    where event_id=v_event.id;
    v_processed := v_processed + 1;
  end loop;

  return jsonb_build_object('processed',v_processed,'held',v_held);
end;
$function$;
revoke all on function public.signaldesk_process_closed_paper_adaptive(uuid,integer) from public,anon,authenticated;
grant execute on function public.signaldesk_process_closed_paper_adaptive(uuid,integer) to service_role;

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

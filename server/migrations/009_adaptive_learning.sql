-- Adaptive learning from verified, closed paper positions only.
-- Clean-start safe: no Convex history or manual signal feedback is imported.
begin;

alter table public.paper_positions
  add column if not exists adaptive_category_snapshot jsonb,
  add column if not exists adaptive_snapshot_version text;

create table if not exists public.adaptive_learning_settings (
  user_id uuid primary key references public.signaldesk_users(id) on delete cascade,
  enabled boolean not null default false,
  created_at bigint not null default floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
  updated_at bigint not null default floor(extract(epoch from clock_timestamp()) * 1000)::bigint
);
alter table public.adaptive_learning_settings enable row level security;
revoke all on public.adaptive_learning_settings from anon, authenticated;
grant select, insert, update, delete on public.adaptive_learning_settings to service_role;

create table if not exists public.adaptive_feedback_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  position_id uuid not null references public.paper_positions(id) on delete cascade,
  signal_id uuid references public.signals(id) on delete set null,
  symbol text not null,
  exchange text not null,
  timeframe text not null,
  market_type text not null check (market_type in ('SPOT','FUTURES')),
  trade_outcome text not null check (trade_outcome in ('WIN','LOSS','NEUTRAL')),
  realized_pnl_quote double precision not null,
  closed_at bigint not null,
  category_snapshot jsonb,
  snapshot_version text,
  processing_status text not null default 'PENDING'
    check (processing_status in ('PENDING','PROCESSED','NEUTRAL','INELIGIBLE')),
  processed_at bigint,
  created_at bigint not null default floor(extract(epoch from clock_timestamp()) * 1000)::bigint,
  unique(user_id, position_id),
  check (realized_pnl_quote not in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision))
);
create index if not exists adaptive_feedback_pending_idx
  on public.adaptive_feedback_events(user_id, closed_at, position_id)
  where processing_status = 'PENDING';
create index if not exists adaptive_feedback_user_time_idx
  on public.adaptive_feedback_events(user_id, closed_at desc);
alter table public.adaptive_feedback_events enable row level security;
revoke all on public.adaptive_feedback_events from anon, authenticated;
grant select, insert, update, delete on public.adaptive_feedback_events to service_role;

-- The existing scoring reader uses adaptive_weights. Enforce one row per full
-- user/symbol/venue/market/category scope after reconciling any duplicate rows.
with ranked as (
  select id, row_number() over (
    partition by user_id, symbol, exchange, market_type, category
    order by coalesce(last_updated_at,0) desc, id
  ) as rn
  from public.adaptive_weights
)
delete from public.adaptive_weights w using ranked r
where w.id = r.id and r.rn > 1;

create unique index if not exists adaptive_weights_unique_scope_idx
  on public.adaptive_weights(user_id, symbol, exchange, market_type, category);

-- Capture an immutable, entry-time category snapshot only when the originating
-- signal belongs to the same user and exact paper-trade scope. Missing or
-- mismatched provenance deliberately leaves the snapshot NULL (no learning).
create or replace function public.signaldesk_capture_adaptive_snapshot()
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

  select s.category_scores into v_scores
  from public.signals s
  where s.id = new.signal_id
    and s.user_id = new.user_id
    and s.symbol = new.symbol
    and s.exchange = new.exchange
    and s.timeframe = new.timeframe
    and coalesce(s.market_type,'SPOT') = new.market_type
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
    and (
      (new.market_type = 'SPOT' and item->>'category' in
        ('TREND','MOMENTUM','VOLATILITY','VOLUME','STRUCTURE','LIQUIDITY'))
      or
      (new.market_type = 'FUTURES' and item->>'category' in
        ('TREND','MOMENTUM','VOLATILITY','VOLUME','STRUCTURE','FUNDING','OPEN_INTEREST','POSITIONING'))
    );

  if jsonb_array_length(v_snapshot) > 0 then
    new.adaptive_category_snapshot := v_snapshot;
    new.adaptive_snapshot_version := 'paper-entry-category-snapshot-1';
  end if;
  return new;
exception when others then
  -- A malformed or unavailable provenance record must never block paper
  -- execution or be converted into evidence.
  new.adaptive_category_snapshot := null;
  new.adaptive_snapshot_version := null;
  return new;
end;
$function$;

drop trigger if exists paper_position_capture_adaptive_snapshot on public.paper_positions;
create trigger paper_position_capture_adaptive_snapshot
before insert on public.paper_positions
for each row execute function public.signaldesk_capture_adaptive_snapshot();

-- Prevent any later mutation of the provenance snapshot.
create or replace function public.signaldesk_protect_adaptive_snapshot()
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
for each row execute function public.signaldesk_protect_adaptive_snapshot();

-- Process closed-position evidence atomically and idempotently. The API never
-- supplies outcome, PnL, categories, or user ID from the request body.
create or replace function public.signaldesk_process_adaptive_feedback(
  p_user_id uuid,
  p_limit integer default 50
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_event public.adaptive_feedback_events%rowtype;
  v_item jsonb;
  v_category text;
  v_score double precision;
  v_win boolean;
  v_processed integer := 0;
  v_neutral integer := 0;
  v_ineligible integer := 0;
  v_now bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if p_user_id is null or p_limit is null or p_limit < 1 or p_limit > 100 then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 41));
  if not exists (
    select 1 from public.adaptive_learning_settings
    where user_id = p_user_id and enabled = true
  ) then
    return jsonb_build_object('error','ADAPTIVE_DISABLED');
  end if;

  for v_event in
    select * from public.adaptive_feedback_events
    where user_id = p_user_id and processing_status = 'PENDING'
    order by closed_at asc, position_id asc
    limit p_limit
    for update skip locked
  loop
    if v_event.trade_outcome = 'NEUTRAL' then
      update public.adaptive_feedback_events set
        processing_status = 'NEUTRAL', processed_at = v_now
      where id = v_event.id;
      v_neutral := v_neutral + 1;
      continue;
    end if;

    if v_event.category_snapshot is null
       or jsonb_typeof(v_event.category_snapshot) <> 'array'
       or jsonb_array_length(v_event.category_snapshot) = 0 then
      update public.adaptive_feedback_events set
        processing_status = 'INELIGIBLE', processed_at = v_now
      where id = v_event.id;
      v_ineligible := v_ineligible + 1;
      continue;
    end if;

    for v_item in
      select value from jsonb_array_elements(v_event.category_snapshot)
      order by value->>'category'
    loop
      v_category := v_item->>'category';
      if jsonb_typeof(v_item->'score') <> 'number'
         or v_category is null
         or (v_event.market_type = 'SPOT' and v_category not in
           ('TREND','MOMENTUM','VOLATILITY','VOLUME','STRUCTURE','LIQUIDITY'))
         or (v_event.market_type = 'FUTURES' and v_category not in
           ('TREND','MOMENTUM','VOLATILITY','VOLUME','STRUCTURE','FUNDING','OPEN_INTEREST','POSITIONING')) then
        continue;
      end if;
      v_score := (v_item->>'score')::double precision;
      if not (v_score > 0 or v_score < 0) then continue; end if;

      v_win := (v_event.trade_outcome = 'WIN' and v_score > 0)
        or (v_event.trade_outcome = 'LOSS' and v_score < 0);

      perform pg_advisory_xact_lock(hashtextextended(
        p_user_id::text || ':' || v_event.symbol || ':' || v_event.exchange ||
        ':' || v_event.market_type || ':' || v_category, 42
      ));

      insert into public.adaptive_weights(
        user_id, symbol, exchange, market_type, category,
        wins, losses, last_updated_at
      ) values (
        p_user_id, v_event.symbol, v_event.exchange, v_event.market_type,
        v_category, case when v_win then 1 else 0 end,
        case when v_win then 0 else 1 end, v_event.closed_at
      )
      on conflict (user_id, symbol, exchange, market_type, category)
      do update set
        wins = public.adaptive_weights.wins + excluded.wins,
        losses = public.adaptive_weights.losses + excluded.losses,
        last_updated_at = greatest(public.adaptive_weights.last_updated_at, excluded.last_updated_at);
    end loop;

    update public.adaptive_feedback_events set
      processing_status = 'PROCESSED', processed_at = v_now
    where id = v_event.id;
    v_processed := v_processed + 1;
  end loop;

  return jsonb_build_object(
    'processed',v_processed,'neutral',v_neutral,'ineligible',v_ineligible
  );
end;
$function$;

create or replace function public.signaldesk_set_adaptive_learning_enabled(
  p_user_id uuid,
  p_enabled boolean
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_result jsonb;
  v_now bigint := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if p_user_id is null or p_enabled is null then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;
  insert into public.adaptive_learning_settings(user_id, enabled, updated_at)
  values (p_user_id, p_enabled, v_now)
  on conflict (user_id) do update set enabled = excluded.enabled, updated_at = excluded.updated_at;

  if p_enabled then
    v_result := public.signaldesk_process_adaptive_feedback(p_user_id, 100);
  else
    v_result := jsonb_build_object('processed',0,'disabled',true);
  end if;
  return jsonb_build_object('enabled',p_enabled,'processing',v_result);
end;
$function$;

-- Every verified close creates exactly one immutable-source feedback event.
-- Processing is immediate only for users who explicitly enabled the feature;
-- otherwise the event remains pending and has no scoring effect.
create or replace function public.signaldesk_record_closed_paper_outcome()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_outcome text;
  v_enabled boolean := false;
begin
  if old.status <> 'OPEN' or new.status <> 'CLOSED' then return new; end if;
  if new.closed_at is null or new.closed_at <= 0
     or new.pnl_quote is null
     or new.pnl_quote in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision) then
    return new;
  end if;

  v_outcome := case when new.pnl_quote > 0 then 'WIN'
                    when new.pnl_quote < 0 then 'LOSS'
                    else 'NEUTRAL' end;

  insert into public.adaptive_feedback_events(
    user_id, position_id, signal_id, symbol, exchange, timeframe, market_type,
    trade_outcome, realized_pnl_quote, closed_at, category_snapshot, snapshot_version
  ) values (
    new.user_id, new.id, new.signal_id, new.symbol, new.exchange, new.timeframe,
    new.market_type, v_outcome, new.pnl_quote, new.closed_at,
    new.adaptive_category_snapshot, new.adaptive_snapshot_version
  ) on conflict (user_id, position_id) do nothing;

  select enabled into v_enabled from public.adaptive_learning_settings
  where user_id = new.user_id;
  if coalesce(v_enabled,false) then
    perform public.signaldesk_process_adaptive_feedback(new.user_id, 100);
  end if;
  return new;
end;
$function$;

drop trigger if exists paper_position_record_adaptive_outcome on public.paper_positions;
create trigger paper_position_record_adaptive_outcome
after update of status on public.paper_positions
for each row when (old.status = 'OPEN' and new.status = 'CLOSED')
execute function public.signaldesk_record_closed_paper_outcome();

revoke all on function public.signaldesk_capture_adaptive_snapshot() from public, anon, authenticated;
revoke all on function public.signaldesk_protect_adaptive_snapshot() from public, anon, authenticated;
revoke all on function public.signaldesk_record_closed_paper_outcome() from public, anon, authenticated;
revoke all on function public.signaldesk_process_adaptive_feedback(uuid,integer) from public, anon, authenticated;
revoke all on function public.signaldesk_set_adaptive_learning_enabled(uuid,boolean) from public, anon, authenticated;
grant execute on function public.signaldesk_process_adaptive_feedback(uuid,integer) to service_role;
grant execute on function public.signaldesk_set_adaptive_learning_enabled(uuid,boolean) to service_role;

commit;

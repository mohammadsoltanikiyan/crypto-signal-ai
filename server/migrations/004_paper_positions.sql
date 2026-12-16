-- Atomic paper position lifecycle. These RPCs are service-role only; the API
-- derives p_user_id from the verified HttpOnly session, never the request body.
begin;

alter table public.paper_positions
  add column if not exists idempotency_key text;
create unique index if not exists paper_positions_user_idempotency_idx
  on public.paper_positions(user_id, idempotency_key)
  where idempotency_key is not null;

create or replace function public.signaldesk_open_paper_position(
  p_user_id uuid,
  p_account_id uuid,
  p_position jsonb,
  p_fill jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_account public.paper_accounts%rowtype;
  v_position public.paper_positions%rowtype;
  v_open_count integer;
  v_margin_used double precision;
  v_margin double precision;
  v_key text;
begin
  if p_user_id is null or p_account_id is null
     or jsonb_typeof(p_position) <> 'object'
     or jsonb_typeof(p_fill) <> 'object' then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  v_key := nullif(p_position->>'idempotency_key','');
  v_margin := (p_position->>'margin_req')::double precision;
  if v_margin is null or v_margin <= 0 or v_margin = 'NaN'::double precision
     or v_margin = 'Infinity'::double precision then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  -- Advisory + row locks serialize every mutation for this account.
  perform pg_advisory_xact_lock(hashtextextended(p_account_id::text, 7));
  select * into v_account from public.paper_accounts
    where id = p_account_id and user_id = p_user_id
    for update;
  if not found then return jsonb_build_object('error','ACCOUNT_NOT_FOUND'); end if;

  if v_key is not null then
    select * into v_position from public.paper_positions
      where user_id = p_user_id and idempotency_key = v_key;
    if found then
      return jsonb_build_object('position',to_jsonb(v_position),'account',to_jsonb(v_account),'duplicate',true);
    end if;
  end if;

  if p_position->>'market_type' <> v_account.market_type
     or p_position->>'user_id' <> p_user_id::text
     or p_position->>'account_id' <> p_account_id::text
     or p_position->>'status' <> 'OPEN'
     or (p_position->>'qty')::double precision <= 0
     or (p_position->>'entry_price')::double precision <= 0
     or (p_position->>'notional')::double precision <= 0
     or abs((p_position->>'notional')::double precision -
            (p_position->>'qty')::double precision * (p_position->>'entry_price')::double precision)
          > greatest(0.0000001, (p_position->>'notional')::double precision * 0.000001)
     or (p_position->>'stop_loss')::double precision <= 0
     or (p_position->>'take_profit')::double precision <= 0
     or (p_position->>'qty')::double precision in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
     or (p_position->>'entry_price')::double precision in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
     or (p_position->>'notional')::double precision in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
     or (p_position->>'stop_loss')::double precision in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
     or (p_position->>'take_profit')::double precision in ('NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision)
     or (p_position->>'leverage')::double precision < 1
     or (p_position->>'leverage')::double precision > 20
     or abs(v_margin - (p_position->>'notional')::double precision / (p_position->>'leverage')::double precision)
          > greatest(0.0000001, v_margin * 0.000001)
     or (p_position->>'max_holding_bars')::integer <= 0
     or (p_position->>'bar_ms')::bigint <= 0
     or (p_position->>'entry_time')::bigint <= 0
     or (p_position->>'fees_pct')::double precision < 0
     or (p_position->>'slippage_pct')::double precision < 0
     or (p_position->>'side' = 'LONG' and (p_position->>'stop_loss')::double precision >= (p_position->>'entry_price')::double precision)
     or (p_position->>'side' = 'SHORT' and (p_position->>'stop_loss')::double precision <= (p_position->>'entry_price')::double precision)
     or (p_position->>'side' = 'LONG' and (p_position->>'take_profit')::double precision <= (p_position->>'entry_price')::double precision)
     or (p_position->>'side' = 'SHORT' and (p_position->>'take_profit')::double precision >= (p_position->>'entry_price')::double precision)
     or (v_account.market_type = 'SPOT' and (p_position->>'leverage')::double precision <> 1) then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  select count(*), coalesce(sum(margin_req),0)
    into v_open_count, v_margin_used
    from public.paper_positions
    where account_id = p_account_id and status = 'OPEN';
  if v_open_count >= 5 then return jsonb_build_object('error','MAX_OPEN_POSITIONS'); end if;
  if v_account.cash_quote < v_margin then return jsonb_build_object('error','INSUFFICIENT_CASH'); end if;
  if v_account.cash_quote <= 0
     or (v_margin_used + v_margin) / v_account.cash_quote > 0.8 then
    return jsonb_build_object('error','MARGIN_USE_CAP');
  end if;

  insert into public.paper_positions(
    user_id, account_id, symbol, exchange, timeframe, market_type,
    signal_id, legacy_signal_id, side, status, entry_price, qty, notional,
    margin_req, leverage, stop_loss, take_profit, max_holding_bars, bar_ms,
    entry_time, fees_pct, slippage_pct, version, risk_version, used_prior_levels,
    entry_slippage_pct, entry_volume_ref_pct, slippage_note, funding_pct_per_8h,
    strategy_version, ml_model_version, base_asset, quote_asset, corr_version,
    idempotency_key
  ) values (
    p_user_id, p_account_id, p_position->>'symbol', p_position->>'exchange',
    p_position->>'timeframe', p_position->>'market_type',
    nullif(p_position->>'signal_id','')::uuid, p_position->>'legacy_signal_id',
    p_position->>'side', 'OPEN', (p_position->>'entry_price')::double precision,
    (p_position->>'qty')::double precision, (p_position->>'notional')::double precision,
    v_margin, (p_position->>'leverage')::double precision,
    (p_position->>'stop_loss')::double precision,
    (p_position->>'take_profit')::double precision,
    (p_position->>'max_holding_bars')::integer, (p_position->>'bar_ms')::bigint,
    (p_position->>'entry_time')::bigint, (p_position->>'fees_pct')::double precision,
    (p_position->>'slippage_pct')::double precision, p_position->>'version',
    p_position->>'risk_version', coalesce((p_position->>'used_prior_levels')::boolean,false),
    (p_position->>'entry_slippage_pct')::double precision,
    (p_position->>'entry_volume_ref_pct')::double precision,
    p_position->>'slippage_note', (p_position->>'funding_pct_per_8h')::double precision,
    p_position->>'strategy_version', p_position->>'ml_model_version',
    p_position->>'base_asset', p_position->>'quote_asset', p_position->>'corr_version',
    v_key
  ) returning * into v_position;

  insert into public.paper_fills(
    user_id, position_id, account_id, kind, side, symbol, market_type, qty,
    price, fill_price, notional_quote, fees_quote, slippage_pct, volume_ref_pct,
    funding_quote, outcome, created_at
  ) values (
    p_user_id, v_position.id, p_account_id, 'ENTRY', v_position.side,
    v_position.symbol, v_position.market_type, v_position.qty,
    (p_fill->>'price')::double precision, (p_fill->>'fill_price')::double precision,
    (p_fill->>'notional_quote')::double precision, (p_fill->>'fees_quote')::double precision,
    (p_fill->>'slippage_pct')::double precision,
    (p_fill->>'volume_ref_pct')::double precision, null, null,
    (p_fill->>'created_at')::bigint
  );

  update public.paper_accounts set cash_quote = cash_quote - v_margin
    where id = p_account_id returning * into v_account;

  return jsonb_build_object('position',to_jsonb(v_position),'account',to_jsonb(v_account),'duplicate',false);
end;
$function$;

create or replace function public.signaldesk_close_paper_position(
  p_user_id uuid,
  p_position_id uuid,
  p_exit jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_account_id uuid;
  v_account public.paper_accounts%rowtype;
  v_position public.paper_positions%rowtype;
  v_pnl double precision;
begin
  if p_user_id is null or p_position_id is null or jsonb_typeof(p_exit) <> 'object' then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  select account_id into v_account_id from public.paper_positions
    where id = p_position_id and user_id = p_user_id;
  if not found then return jsonb_build_object('error','POSITION_NOT_FOUND'); end if;

  select * into v_account from public.paper_accounts
    where id = v_account_id and user_id = p_user_id
    for update;
  if not found then return jsonb_build_object('error','ACCOUNT_NOT_FOUND'); end if;

  select * into v_position from public.paper_positions
    where id = p_position_id and user_id = p_user_id
    for update;
  if not found then return jsonb_build_object('error','POSITION_NOT_FOUND'); end if;
  if v_position.status <> 'OPEN' then
    return jsonb_build_object('error','POSITION_ALREADY_CLOSED');
  end if;

  v_pnl := (p_exit->>'pnl_quote')::double precision;
  if v_pnl is null or v_pnl = 'NaN'::double precision
     or v_pnl = 'Infinity'::double precision or v_pnl = '-Infinity'::double precision
     or (p_exit->>'exit_price')::double precision <= 0 then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  update public.paper_positions set
    status = 'CLOSED',
    outcome = 'MANUAL',
    exit_time = (p_exit->>'exit_time')::bigint,
    exit_price = (p_exit->>'exit_price')::double precision,
    gross_return_pct = (p_exit->>'gross_return_pct')::double precision,
    net_return_pct = (p_exit->>'net_return_pct')::double precision,
    mfe_pct = 0, mae_pct = 0, bars_held = 0,
    fees_quote = (p_exit->>'fees_quote')::double precision,
    funding_paid = (p_exit->>'funding_paid')::double precision,
    exit_slippage_pct = (p_exit->>'exit_slippage_pct')::double precision,
    pnl_quote = v_pnl,
    closed_at = (p_exit->>'exit_time')::bigint
  where id = p_position_id returning * into v_position;

  insert into public.paper_fills(
    user_id, position_id, account_id, kind, side, symbol, market_type, qty,
    price, fill_price, notional_quote, fees_quote, slippage_pct, volume_ref_pct,
    funding_quote, outcome, created_at
  ) values (
    p_user_id, v_position.id, v_account_id, 'EXIT', v_position.side,
    v_position.symbol, v_position.market_type, v_position.qty,
    (p_exit->>'price')::double precision, (p_exit->>'exit_price')::double precision,
    (p_exit->>'notional_quote')::double precision,
    (p_exit->>'exit_fee_quote')::double precision,
    (p_exit->>'exit_slippage_pct')::double precision,
    (p_exit->>'volume_ref_pct')::double precision,
    (p_exit->>'funding_paid')::double precision, 'MANUAL',
    (p_exit->>'exit_time')::bigint
  );

  update public.paper_accounts
    set cash_quote = cash_quote + v_position.margin_req + v_pnl
    where id = v_account_id returning * into v_account;

  return jsonb_build_object('position',to_jsonb(v_position),'account',to_jsonb(v_account),'pnl_quote',v_pnl);
end;
$function$;

revoke all on function public.signaldesk_open_paper_position(uuid,uuid,jsonb,jsonb) from public, anon, authenticated;
revoke all on function public.signaldesk_close_paper_position(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.signaldesk_open_paper_position(uuid,uuid,jsonb,jsonb) to service_role;
grant execute on function public.signaldesk_close_paper_position(uuid,uuid,jsonb) to service_role;

commit;

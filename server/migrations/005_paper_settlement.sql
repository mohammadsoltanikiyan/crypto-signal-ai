-- User-triggered TP/SL/time-bar paper settlement and live mark updates.
begin;

create or replace function public.signaldesk_mark_paper_position(
  p_user_id uuid,
  p_position_id uuid,
  p_mark jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_account_id uuid;
  v_position public.paper_positions%rowtype;
begin
  if p_user_id is null or p_position_id is null or jsonb_typeof(p_mark) <> 'object'
     or (p_mark->>'mark_price')::double precision <= 0
     or (p_mark->>'mark_price')::double precision in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or (p_mark->>'unrealized_pnl_quote')::double precision in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision) then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  select account_id into v_account_id from public.paper_positions
    where id = p_position_id and user_id = p_user_id;
  if not found then return jsonb_build_object('error','POSITION_NOT_FOUND'); end if;

  perform pg_advisory_xact_lock(hashtextextended(v_account_id::text, 7));
  perform 1 from public.paper_accounts where id = v_account_id and user_id = p_user_id for update;
  if not found then return jsonb_build_object('error','ACCOUNT_NOT_FOUND'); end if;

  select * into v_position from public.paper_positions
    where id = p_position_id and user_id = p_user_id for update;
  if not found then return jsonb_build_object('error','POSITION_NOT_FOUND'); end if;
  if v_position.status <> 'OPEN' then
    return jsonb_build_object('error','POSITION_ALREADY_CLOSED');
  end if;

  update public.paper_positions set
    mark_price = (p_mark->>'mark_price')::double precision,
    unrealized_pnl_quote = (p_mark->>'unrealized_pnl_quote')::double precision
  where id = p_position_id returning * into v_position;
  return jsonb_build_object('position',to_jsonb(v_position));
end;
$function$;

create or replace function public.signaldesk_settle_paper_position(
  p_user_id uuid,
  p_position_id uuid,
  p_settlement jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_account_id uuid;
  v_account public.paper_accounts%rowtype;
  v_position public.paper_positions%rowtype;
  v_outcome text;
  v_exit_price double precision;
  v_exit_notional double precision;
  v_fees double precision;
  v_funding double precision;
  v_gross double precision;
  v_pnl double precision;
begin
  if p_user_id is null or p_position_id is null or jsonb_typeof(p_settlement) <> 'object' then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  select account_id into v_account_id from public.paper_positions
    where id = p_position_id and user_id = p_user_id;
  if not found then return jsonb_build_object('error','POSITION_NOT_FOUND'); end if;

  perform pg_advisory_xact_lock(hashtextextended(v_account_id::text, 7));
  select * into v_account from public.paper_accounts
    where id = v_account_id and user_id = p_user_id for update;
  if not found then return jsonb_build_object('error','ACCOUNT_NOT_FOUND'); end if;

  select * into v_position from public.paper_positions
    where id = p_position_id and user_id = p_user_id for update;
  if not found then return jsonb_build_object('error','POSITION_NOT_FOUND'); end if;
  if v_position.status <> 'OPEN' then
    return jsonb_build_object('error','POSITION_ALREADY_CLOSED');
  end if;

  v_outcome := p_settlement->>'outcome';
  v_exit_price := (p_settlement->>'exit_price')::double precision;
  v_exit_notional := v_position.qty * v_exit_price;
  v_fees := v_position.fees_pct * (v_position.notional + v_exit_notional);
  v_funding := (p_settlement->>'funding_paid')::double precision;
  v_gross := case when v_position.side = 'LONG'
    then (v_exit_price - v_position.entry_price) * v_position.qty
    else (v_position.entry_price - v_exit_price) * v_position.qty end;
  v_pnl := (p_settlement->>'pnl_quote')::double precision;

  if v_outcome not in ('TP','SL','TIME')
     or v_exit_price is null or v_exit_price <= 0
     or v_exit_price in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or v_funding is null or v_funding in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or v_pnl is null or v_pnl in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or abs(v_pnl - (v_gross - v_fees - v_funding)) > greatest(0.000001, abs(v_pnl) * 0.000001)
     or abs((p_settlement->>'notional_quote')::double precision - v_exit_notional) > greatest(0.000001, v_exit_notional * 0.000001)
     or (p_settlement->>'exit_time')::bigint <= 0
     or (p_settlement->>'bars_held')::integer <= 0
     or (p_settlement->>'raw_exit_price')::double precision <= 0
     or (p_settlement->>'fees_quote')::double precision is null
     or abs((p_settlement->>'fees_quote')::double precision - v_fees) > greatest(0.000001, v_fees * 0.000001) then
    return jsonb_build_object('error','INVALID_SETTLEMENT');
  end if;

  update public.paper_positions set
    status = 'CLOSED',
    outcome = v_outcome,
    exit_time = (p_settlement->>'exit_time')::bigint,
    exit_price = v_exit_price,
    gross_return_pct = (p_settlement->>'gross_return_pct')::double precision,
    net_return_pct = (p_settlement->>'net_return_pct')::double precision,
    mfe_pct = (p_settlement->>'mfe_pct')::double precision,
    mae_pct = (p_settlement->>'mae_pct')::double precision,
    bars_held = (p_settlement->>'bars_held')::integer,
    fees_quote = v_fees,
    funding_paid = v_funding,
    exit_slippage_pct = (p_settlement->>'exit_slippage_pct')::double precision,
    pnl_quote = v_pnl,
    unrealized_pnl_quote = 0,
    closed_at = floor(extract(epoch from clock_timestamp()) * 1000)::bigint
  where id = p_position_id returning * into v_position;

  insert into public.paper_fills(
    user_id, position_id, account_id, kind, side, symbol, market_type, qty,
    price, fill_price, notional_quote, fees_quote, slippage_pct, volume_ref_pct,
    funding_quote, outcome, created_at
  ) values (
    p_user_id, v_position.id, v_account_id, 'EXIT', v_position.side,
    v_position.symbol, v_position.market_type, v_position.qty,
    (p_settlement->>'raw_exit_price')::double precision, v_exit_price,
    v_exit_notional, v_position.fees_pct * v_exit_notional,
    (p_settlement->>'exit_slippage_pct')::double precision,
    (p_settlement->>'volume_ref_pct')::double precision,
    v_funding, v_outcome, (p_settlement->>'exit_time')::bigint
  );

  update public.paper_accounts
    set cash_quote = cash_quote + v_position.margin_req + v_pnl
    where id = v_account_id returning * into v_account;

  return jsonb_build_object('position',to_jsonb(v_position),'account',to_jsonb(v_account),'pnl_quote',v_pnl);
end;
$function$;

revoke all on function public.signaldesk_mark_paper_position(uuid,uuid,jsonb) from public, anon, authenticated;
revoke all on function public.signaldesk_settle_paper_position(uuid,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.signaldesk_mark_paper_position(uuid,uuid,jsonb) to service_role;
grant execute on function public.signaldesk_settle_paper_position(uuid,uuid,jsonb) to service_role;

commit;

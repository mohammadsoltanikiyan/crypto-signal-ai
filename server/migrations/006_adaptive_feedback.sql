-- Atomic user-scoped signal feedback and adaptive-weight updates.
begin;

create or replace function public.signaldesk_apply_signal_feedback(
  p_user_id uuid,
  p_signal_id uuid,
  p_outcome text,
  p_updates jsonb,
  p_now_ms bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_signal public.signals%rowtype;
  v_row public.adaptive_weights%rowtype;
  v_update jsonb;
  v_updated integer := 0;
  v_expected_exists boolean;
  v_category text;
  v_market_type text;
begin
  if p_user_id is null or p_signal_id is null
     or p_outcome not in ('win','loss')
     or p_now_ms is null or p_now_ms <= 0
     or jsonb_typeof(p_updates) <> 'array' then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  select * into v_signal from public.signals
    where id = p_signal_id and user_id = p_user_id
    for update;
  if not found then return jsonb_build_object('error','SIGNAL_NOT_FOUND'); end if;
  if v_signal.side in ('NEUTRAL','HOLD') then
    return jsonb_build_object('error','NON_DIRECTIONAL_SIGNAL');
  end if;
  if v_signal.feedback is not null then
    return jsonb_build_object('duplicate',true,'updated',0);
  end if;
  v_market_type := coalesce(v_signal.market_type,'SPOT');

  -- Lock every category key in a deterministic order before checking snapshots.
  for v_update in
    select value from jsonb_array_elements(p_updates)
    order by value->>'category'
  loop
    v_category := v_update->>'category';
    if v_update->>'symbol' <> v_signal.symbol
       or v_update->>'exchange' <> v_signal.exchange
       or v_update->>'market_type' <> v_market_type
       or v_category not in ('TREND','MOMENTUM','VOLATILITY','VOLUME','STRUCTURE','LIQUIDITY','FUNDING','OPEN_INTEREST','POSITIONING') then
      return jsonb_build_object('error','INVALID_UPDATE_SCOPE');
    end if;
    perform pg_advisory_xact_lock(hashtextextended(
      p_user_id::text || ':' || v_signal.symbol || ':' || v_signal.exchange || ':' || v_market_type || ':' || v_category,
      13
    ));
  end loop;

  -- Verify every expected row version before mutating anything. A stale
  -- snapshot asks the API to re-read and re-plan through planAdaptation().
  for v_update in
    select value from jsonb_array_elements(p_updates)
    order by value->>'category'
  loop
    v_expected_exists := coalesce((v_update->>'expected_exists')::boolean,false);
    select * into v_row from public.adaptive_weights
      where user_id = p_user_id
        and symbol = v_signal.symbol
        and exchange = v_signal.exchange
        and market_type = v_market_type
        and category = v_update->>'category'
      for update;
    if found then
      if not v_expected_exists
         or v_row.wins is distinct from (v_update->>'expected_wins')::double precision
         or v_row.losses is distinct from (v_update->>'expected_losses')::double precision
         or v_row.last_updated_at is distinct from (v_update->>'expected_last_updated_at')::bigint then
        return jsonb_build_object('error','STALE_WEIGHTS');
      end if;
    elsif v_expected_exists then
      return jsonb_build_object('error','STALE_WEIGHTS');
    end if;
    if (v_update->>'wins')::double precision < 0
       or (v_update->>'losses')::double precision < 0
       or (v_update->>'wins')::double precision + (v_update->>'losses')::double precision <>
          coalesce((v_update->>'expected_wins')::double precision,0) +
          coalesce((v_update->>'expected_losses')::double precision,0) + 1
       or (v_update->>'last_updated_at')::bigint <> p_now_ms then
      return jsonb_build_object('error','INVALID_UPDATE');
    end if;
  end loop;

  update public.signals set feedback = p_outcome
    where id = p_signal_id and user_id = p_user_id and feedback is null;
  if not found then return jsonb_build_object('duplicate',true,'updated',0); end if;

  for v_update in
    select value from jsonb_array_elements(p_updates)
    order by value->>'category'
  loop
    v_expected_exists := coalesce((v_update->>'expected_exists')::boolean,false);
    if v_expected_exists then
      update public.adaptive_weights set
        wins = (v_update->>'wins')::double precision,
        losses = (v_update->>'losses')::double precision,
        last_updated_at = p_now_ms
      where user_id = p_user_id
        and symbol = v_signal.symbol
        and exchange = v_signal.exchange
        and market_type = v_market_type
        and category = v_update->>'category';
    else
      insert into public.adaptive_weights(
        user_id, symbol, exchange, market_type, category,
        wins, losses, last_updated_at
      ) values (
        p_user_id, v_signal.symbol, v_signal.exchange, v_market_type,
        v_update->>'category',
        (v_update->>'wins')::double precision,
        (v_update->>'losses')::double precision,
        p_now_ms
      );
    end if;

    -- Observability is best-effort, matching the Convex writer contract.
    begin
      insert into public.system_events(user_id, kind, ok, scope, detail, created_at)
      values (
        p_user_id, 'adaptation', true,
        v_update->>'scope',
        left(coalesce(v_update->>'detail',''),300),
        p_now_ms
      );
    exception when others then
      null;
    end;
    v_updated := v_updated + 1;
  end loop;

  return jsonb_build_object('duplicate',false,'updated',v_updated);
end;
$function$;

revoke all on function public.signaldesk_apply_signal_feedback(uuid,uuid,text,jsonb,bigint) from public, anon, authenticated;
grant execute on function public.signaldesk_apply_signal_feedback(uuid,uuid,text,jsonb,bigint) to service_role;

commit;

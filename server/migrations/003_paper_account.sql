-- Safe paper-account initialization/reset. Closed position history is preserved;
-- resetting is refused while any position remains open.
begin;

create or replace function public.signaldesk_reset_paper_account(
  p_user_id uuid,
  p_market_type text,
  p_starting_equity double precision,
  p_leverage_cap double precision default 3
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_account public.paper_accounts%rowtype;
  v_open_count integer;
  v_cap double precision;
begin
  if p_user_id is null
     or p_market_type is null
     or p_market_type not in ('SPOT','FUTURES')
     or p_starting_equity is null
     or p_starting_equity < 100
     or p_starting_equity > 10000000
     or p_starting_equity = 'NaN'::double precision
     or p_starting_equity = 'Infinity'::double precision
     or p_starting_equity = '-Infinity'::double precision then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  v_cap := case
    when p_market_type = 'SPOT' then 1
    else greatest(1, least(20, coalesce(p_leverage_cap, 3)))
  end;

  perform pg_advisory_xact_lock(
    hashtextextended(p_user_id::text || ':' || p_market_type, 4)
  );

  select * into v_account
    from public.paper_accounts
    where user_id = p_user_id and market_type = p_market_type
    for update;

  if found then
    select count(*) into v_open_count
      from public.paper_positions
      where account_id = v_account.id and status = 'OPEN';
    if v_open_count > 0 then
      return jsonb_build_object('error','OPEN_POSITIONS');
    end if;

    update public.paper_accounts
      set cash_quote = p_starting_equity,
          starting_equity = p_starting_equity,
          leverage_cap = v_cap
      where id = v_account.id
      returning * into v_account;

    return jsonb_build_object('account',to_jsonb(v_account),'reset',true);
  end if;

  insert into public.paper_accounts(
    user_id, market_type, cash_quote, starting_equity, leverage_cap, created_at
  ) values (
    p_user_id, p_market_type, p_starting_equity, p_starting_equity, v_cap,
    floor(extract(epoch from clock_timestamp()) * 1000)::bigint
  ) returning * into v_account;

  return jsonb_build_object('account',to_jsonb(v_account),'reset',false);
end;
$function$;

revoke all on function public.signaldesk_reset_paper_account(uuid,text,double precision,double precision) from public, anon, authenticated;
grant execute on function public.signaldesk_reset_paper_account(uuid,text,double precision,double precision) to service_role;

commit;

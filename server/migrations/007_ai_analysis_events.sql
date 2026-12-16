-- AI analysis upsert and general best-effort user event recording.
begin;

create or replace function public.signaldesk_record_system_event(
  p_user_id uuid,
  p_kind text,
  p_ok boolean,
  p_duration_ms double precision,
  p_scope text,
  p_detail text,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
begin
  if p_user_id is null or p_kind is null or length(p_kind) < 1 or length(p_kind) > 64
     or p_ok is null or p_created_at is null or p_created_at <= 0
     or (p_duration_ms is not null and
         (p_duration_ms < 0 or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision))) then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  insert into public.system_events(user_id,kind,ok,duration_ms,scope,detail,created_at)
  values (p_user_id,p_kind,p_ok,p_duration_ms,left(p_scope,200),left(p_detail,300),p_created_at)
  returning id into v_id;

  delete from public.system_events
    where user_id = p_user_id
      and id in (
        select id from public.system_events
        where user_id = p_user_id
        order by created_at desc
        offset 500
      );
  return jsonb_build_object('id',v_id);
end;
$function$;

create or replace function public.signaldesk_save_ai_analysis(
  p_user_id uuid,
  p_symbol text,
  p_exchange text,
  p_timeframe text,
  p_market_type text,
  p_summary text,
  p_model text,
  p_created_at bigint,
  p_duration_ms double precision
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_row public.ai_analyses%rowtype;
  v_scope text;
begin
  if p_user_id is null or p_symbol is null or p_exchange is null
     or p_timeframe is null or p_market_type not in ('SPOT','FUTURES')
     or p_summary is null or length(p_summary) < 1 or length(p_summary) > 12000
     or p_model is null or length(p_model) < 1 or length(p_model) > 128
     or p_created_at is null or p_created_at <= 0
     or p_duration_ms is null or p_duration_ms < 0
     or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision) then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;

  v_scope := p_exchange || ' ' || p_symbol || ' ' || p_timeframe || ' ' || p_market_type;
  perform pg_advisory_xact_lock(hashtextextended(
    p_user_id::text || ':' || v_scope,
    19
  ));

  select * into v_row from public.ai_analyses
    where user_id = p_user_id and symbol = p_symbol and exchange = p_exchange
      and timeframe = p_timeframe and market_type = p_market_type
    order by created_at desc
    limit 1
    for update;
  if found then
    update public.ai_analyses set
      summary = p_summary, model = p_model, created_at = p_created_at
    where id = v_row.id returning * into v_row;
  else
    insert into public.ai_analyses(
      user_id,symbol,exchange,timeframe,market_type,summary,model,created_at
    ) values (
      p_user_id,p_symbol,p_exchange,p_timeframe,p_market_type,p_summary,p_model,p_created_at
    ) returning * into v_row;
  end if;

  begin
    insert into public.system_events(user_id,kind,ok,duration_ms,scope,detail,created_at)
    values (p_user_id,'ai_analysis',true,p_duration_ms,v_scope,
      left('Analysis generated using ' || p_model,300),p_created_at);
  exception when others then
    null;
  end;

  return jsonb_build_object('analysis',to_jsonb(v_row));
end;
$function$;

revoke all on function public.signaldesk_record_system_event(uuid,text,boolean,double precision,text,text,bigint) from public, anon, authenticated;
revoke all on function public.signaldesk_save_ai_analysis(uuid,text,text,text,text,text,text,bigint,double precision) from public, anon, authenticated;
grant execute on function public.signaldesk_record_system_event(uuid,text,boolean,double precision,text,text,bigint) to service_role;
grant execute on function public.signaldesk_save_ai_analysis(uuid,text,text,text,text,text,text,bigint,double precision) to service_role;

commit;

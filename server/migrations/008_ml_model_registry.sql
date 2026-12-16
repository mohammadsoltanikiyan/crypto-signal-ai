-- Append-only ML model registry writes for the independent training API.
begin;

create or replace function public.signaldesk_record_ml_model(
  p_user_id uuid,
  p_model jsonb,
  p_duration_ms double precision
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
  v_symbol text;
  v_exchange text;
  v_timeframe text;
  v_market_type text;
  v_trained_at bigint;
  v_scope text;
begin
  if p_user_id is null or jsonb_typeof(p_model) <> 'object' then
    return jsonb_build_object('error','INVALID_INPUT');
  end if;
  v_symbol := p_model->>'symbol';
  v_exchange := p_model->>'exchange';
  v_timeframe := p_model->>'timeframe';
  v_market_type := p_model->>'market_type';
  v_trained_at := (p_model->>'trained_at')::bigint;
  v_scope := v_exchange || ' ' || v_symbol || ' ' || v_timeframe || ' ' || v_market_type;

  if v_symbol is null or v_exchange is null or v_timeframe is null
     or v_market_type not in ('SPOT','FUTURES')
     or p_model->>'model_version' is null or p_model->>'algorithm' is null
     or p_model->>'feature_version' is null or p_model->>'labeling_version' is null
     or jsonb_typeof(p_model->'dataset_report') <> 'object'
     or jsonb_typeof(p_model->'train_config') <> 'object'
     or jsonb_typeof(p_model->'metrics') <> 'object'
     or jsonb_typeof(p_model->'class_balance') <> 'object'
     or (p_model->>'train_rows')::integer < 1
     or (p_model->>'validation_rows')::integer < 1
     or (p_model->>'purged_rows')::integer < 0
     or (p_model->>'embargo_bars')::integer < 0
     or (p_model->>'validation_fraction')::double precision <= 0
     or (p_model->>'validation_fraction')::double precision >= 1
     or (p_model->>'threshold')::double precision <= 0
     or (p_model->>'threshold')::double precision >= 1
     or v_trained_at is null or v_trained_at <= 0
     or p_duration_ms is null or p_duration_ms < 0
     or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or (p_model ? 'validation_status' and p_model->>'validation_status' not in ('NOT_VALIDATED','ADVISORY','VALIDATED')) then
    return jsonb_build_object('error','INVALID_MODEL_ARTIFACT');
  end if;

  insert into public.ml_models(
    user_id,symbol,exchange,timeframe,market_type,model_version,algorithm,
    feature_version,labeling_version,dataset_report,train_config,train_rows,
    validation_rows,purged_rows,embargo_bars,validation_fraction,threshold,
    metrics,class_balance,selected_features,standardizer,model_weights,model_bias,
    calibration,walk_forward,validation_status,trained_at
  ) values (
    p_user_id,v_symbol,v_exchange,v_timeframe,v_market_type,
    p_model->>'model_version',p_model->>'algorithm',
    p_model->>'feature_version',p_model->>'labeling_version',
    p_model->'dataset_report',p_model->'train_config',
    (p_model->>'train_rows')::integer,(p_model->>'validation_rows')::integer,
    (p_model->>'purged_rows')::integer,(p_model->>'embargo_bars')::integer,
    (p_model->>'validation_fraction')::double precision,
    (p_model->>'threshold')::double precision,
    p_model->'metrics',p_model->'class_balance',
    case when jsonb_typeof(p_model->'selected_features') = 'array'
      then array(select jsonb_array_elements_text(p_model->'selected_features')) else null end,
    p_model->'standardizer',
    case when jsonb_typeof(p_model->'model_weights') = 'array'
      then array(select value::text::double precision from jsonb_array_elements(p_model->'model_weights')) else null end,
    (p_model->>'model_bias')::double precision,
    p_model->'calibration',p_model->'walk_forward',
    p_model->>'validation_status',v_trained_at
  ) returning id into v_id;

  begin
    perform public.signaldesk_record_system_event(
      p_user_id,'train_model',true,p_duration_ms,v_scope,
      'ML model trained and appended to the registry',v_trained_at
    );
  exception when others then
    null;
  end;

  return jsonb_build_object('modelId',v_id);
end;
$function$;

revoke all on function public.signaldesk_record_ml_model(uuid,jsonb,double precision) from public, anon, authenticated;
grant execute on function public.signaldesk_record_ml_model(uuid,jsonb,double precision) to service_role;

commit;

-- Block persistence of ML candidates trained on discontinuous candle histories.
-- Gap-bearing data may be inspected by the audit tools but must not be trained or stored.
begin;

create or replace function public.signaldesk_record_ml_research_candidate(
  p_user_id uuid,
  p_candidate jsonb,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
  v_scope jsonb;
  v_versions jsonb;
  v_training jsonb;
  v_restrictions jsonb;
begin
  if jsonb_typeof(p_candidate) is distinct from 'object'
     or p_candidate #>> '{candleAudit,gaps}' is null
     or (p_candidate #>> '{candleAudit,gaps}') !~ '^[0-9]+
     or octet_length(p_candidate::text) > 1000000
     or p_candidate->>'status' is distinct from 'RESEARCH_ONLY'
     or p_candidate->'promotionEligible' is distinct from 'false'::jsonb
     or p_created_at is null or p_created_at <= 0 then
    return jsonb_build_object('error','INVALID_RESEARCH_CANDIDATE');
  end if;
  v_scope := p_candidate->'scope';
  v_versions := p_candidate->'versions';
  v_training := p_candidate->'training';
  v_restrictions := p_candidate->'restrictions';
  if jsonb_typeof(v_scope) is distinct from 'object'
     or jsonb_typeof(v_versions) is distinct from 'object'
     or jsonb_typeof(v_training) is distinct from 'object'
     or jsonb_typeof(v_restrictions) is distinct from 'object'
     or v_scope->>'exchange' is null
     or v_scope->>'sourceExchange' is distinct from v_scope->>'exchange'
     or v_scope->>'symbol' is null
     or v_scope->>'symbol' !~ '^[A-Z0-9]{2,20}/[A-Z0-9]{2,10}$'
     or v_scope->>'timeframe' is null
     or v_scope->>'timeframe' not in ('15m','1h','4h','1d')
     or v_scope->>'marketType' is distinct from 'SPOT'
     or v_versions->>'model' is null
     or v_versions->>'pipeline' is null
     or v_versions->>'feature' is null
     or v_training->>'validationStatus' is null
     or v_training->>'validationStatus' not in ('NOT_VALIDATED','ADVISORY','VALIDATED')
     or p_candidate #>> '{candleAudit,count}' is null
     or (p_candidate #>> '{candleAudit,count}') !~ '^[0-9]+$'
     or p_candidate #>> '{candleAudit,closedBarsOnly}' is distinct from 'true'
     or p_candidate #>> '{training,datasetRows}' is null
     or (p_candidate #>> '{training,datasetRows}') !~ '^[0-9]+$'
     or (p_candidate #>> '{candleAudit,count}')::integer < 200
     or (p_candidate #>> '{training,datasetRows}')::integer < 20
     or v_restrictions->'persisted' is distinct from 'false'::jsonb
     or v_restrictions->'promoted' is distinct from 'false'::jsonb
     or v_restrictions->'usedBySignalScoring' is distinct from 'false'::jsonb
     or v_restrictions->'liveTradingAuthority' is distinct from 'false'::jsonb then
    return jsonb_build_object('error','RESEARCH_CANDIDATE_GATE_REJECTED');
  end if;

  insert into public.ml_research_candidates(
    user_id,symbol,exchange,source_exchange,timeframe,market_type,
    model_version,pipeline_version,feature_version,validation_status,
    candle_count,dataset_rows,candidate,created_at
  ) values (
    p_user_id,v_scope->>'symbol',v_scope->>'exchange',v_scope->>'sourceExchange',
    v_scope->>'timeframe','SPOT',v_versions->>'model',v_versions->>'pipeline',
    v_versions->>'feature',v_training->>'validationStatus',
    (p_candidate #>> '{candleAudit,count}')::integer,
    (p_candidate #>> '{training,datasetRows}')::integer,
    jsonb_set(p_candidate,'{restrictions,persisted}','true'::jsonb),
    p_created_at
  ) returning id into v_id;
  return jsonb_build_object('candidateId',v_id,'status','RESEARCH_ONLY');
end;
$function$;
     or (p_candidate #>> '{candleAudit,gaps}')::integer <> 0 then
    return jsonb_build_object('error','RESEARCH_CANDIDATE_GAPS_PRESENT');
  end if;

  if p_user_id is null or jsonb_typeof(p_candidate) is distinct from 'object'
     or octet_length(p_candidate::text) > 1000000
     or p_candidate->>'status' is distinct from 'RESEARCH_ONLY'
     or p_candidate->'promotionEligible' is distinct from 'false'::jsonb
     or p_created_at is null or p_created_at <= 0 then
    return jsonb_build_object('error','INVALID_RESEARCH_CANDIDATE');
  end if;
  v_scope := p_candidate->'scope';
  v_versions := p_candidate->'versions';
  v_training := p_candidate->'training';
  v_restrictions := p_candidate->'restrictions';
  if jsonb_typeof(v_scope) is distinct from 'object'
     or jsonb_typeof(v_versions) is distinct from 'object'
     or jsonb_typeof(v_training) is distinct from 'object'
     or jsonb_typeof(v_restrictions) is distinct from 'object'
     or v_scope->>'exchange' is null
     or v_scope->>'sourceExchange' is distinct from v_scope->>'exchange'
     or v_scope->>'symbol' is null
     or v_scope->>'symbol' !~ '^[A-Z0-9]{2,20}/[A-Z0-9]{2,10}$'
     or v_scope->>'timeframe' is null
     or v_scope->>'timeframe' not in ('15m','1h','4h','1d')
     or v_scope->>'marketType' is distinct from 'SPOT'
     or v_versions->>'model' is null
     or v_versions->>'pipeline' is null
     or v_versions->>'feature' is null
     or v_training->>'validationStatus' is null
     or v_training->>'validationStatus' not in ('NOT_VALIDATED','ADVISORY','VALIDATED')
     or p_candidate #>> '{candleAudit,count}' is null
     or (p_candidate #>> '{candleAudit,count}') !~ '^[0-9]+$'
     or p_candidate #>> '{candleAudit,closedBarsOnly}' is distinct from 'true'
     or p_candidate #>> '{training,datasetRows}' is null
     or (p_candidate #>> '{training,datasetRows}') !~ '^[0-9]+$'
     or (p_candidate #>> '{candleAudit,count}')::integer < 200
     or (p_candidate #>> '{training,datasetRows}')::integer < 20
     or v_restrictions->'persisted' is distinct from 'false'::jsonb
     or v_restrictions->'promoted' is distinct from 'false'::jsonb
     or v_restrictions->'usedBySignalScoring' is distinct from 'false'::jsonb
     or v_restrictions->'liveTradingAuthority' is distinct from 'false'::jsonb then
    return jsonb_build_object('error','RESEARCH_CANDIDATE_GATE_REJECTED');
  end if;

  insert into public.ml_research_candidates(
    user_id,symbol,exchange,source_exchange,timeframe,market_type,
    model_version,pipeline_version,feature_version,validation_status,
    candle_count,dataset_rows,candidate,created_at
  ) values (
    p_user_id,v_scope->>'symbol',v_scope->>'exchange',v_scope->>'sourceExchange',
    v_scope->>'timeframe','SPOT',v_versions->>'model',v_versions->>'pipeline',
    v_versions->>'feature',v_training->>'validationStatus',
    (p_candidate #>> '{candleAudit,count}')::integer,
    (p_candidate #>> '{training,datasetRows}')::integer,
    jsonb_set(p_candidate,'{restrictions,persisted}','true'::jsonb),
    p_created_at
  ) returning id into v_id;
  return jsonb_build_object('candidateId',v_id,'status','RESEARCH_ONLY');
end;
$function$;

revoke all on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) from public,anon,authenticated;
grant execute on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) to service_role;

commit;

-- Append-only storage for isolated ML research candidates and grounded AI runs.
-- Neither table is read by live scoring. Writes are available only through
-- validated security-definer RPCs; service_role receives SELECT, not DML.
begin;

create table if not exists public.ml_research_candidates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  symbol text not null,
  exchange text not null,
  source_exchange text not null,
  timeframe text not null,
  market_type text not null check (market_type = 'SPOT'),
  model_version text not null,
  pipeline_version text not null,
  feature_version text not null,
  validation_status text not null check (validation_status in ('NOT_VALIDATED','ADVISORY','VALIDATED')),
  candle_count integer not null check (candle_count >= 200),
  dataset_rows integer not null check (dataset_rows >= 20),
  candidate jsonb not null,
  created_at bigint not null check (created_at > 0),
  check (exchange = source_exchange)
);
create index if not exists ml_research_candidates_user_scope_idx
  on public.ml_research_candidates(user_id,symbol,exchange,timeframe,created_at desc);

create table if not exists public.ai_analysis_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  signal_id uuid not null,
  symbol text not null,
  preferred_exchange text not null,
  source_exchange text not null,
  timeframe text not null,
  market_type text not null check (market_type in ('SPOT','FUTURES')),
  provider text not null check (provider = 'groq'),
  model text not null,
  prompt_version text not null,
  signal_snapshot jsonb not null,
  analysis jsonb not null,
  observed_at bigint not null check (observed_at > 0),
  duration_ms double precision not null check (
    duration_ms >= 0 and duration_ms not in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
  ),
  created_at bigint not null check (created_at > 0)
);
create index if not exists ai_analysis_runs_user_signal_idx
  on public.ai_analysis_runs(user_id,signal_id,created_at desc);

alter table public.ml_research_candidates enable row level security;
alter table public.ai_analysis_runs enable row level security;
revoke all on public.ml_research_candidates,public.ai_analysis_runs from public,anon,authenticated,service_role;
grant select on public.ml_research_candidates,public.ai_analysis_runs to service_role;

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
  if p_user_id is null or jsonb_typeof(p_candidate) <> 'object'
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
  if jsonb_typeof(v_scope) <> 'object'
     or jsonb_typeof(v_versions) <> 'object'
     or jsonb_typeof(v_training) <> 'object'
     or jsonb_typeof(v_restrictions) <> 'object'
     or v_scope->>'exchange' is null
     or v_scope->>'sourceExchange' is distinct from v_scope->>'exchange'
     or v_scope->>'symbol' is null or v_scope->>'symbol' !~ '^[A-Z0-9]{2,20}/[A-Z0-9]{2,10}$'
     or v_scope->>'timeframe' is null or v_scope->>'timeframe' not in ('15m','1h','4h','1d')
     or v_scope->>'marketType' is distinct from 'SPOT'
     or v_versions->>'model' is null
     or v_versions->>'pipeline' is null
     or v_versions->>'feature' is null
     or v_training->>'validationStatus' is null or v_training->>'validationStatus' not in ('NOT_VALIDATED','ADVISORY','VALIDATED')
     or p_candidate #>> '{candleAudit,count}' is null or (p_candidate #>> '{candleAudit,count}') !~ '^[0-9]+$'
     or p_candidate #>> '{candleAudit,closedBarsOnly}' is distinct from 'true'
     or p_candidate #>> '{training,datasetRows}' is null or (p_candidate #>> '{training,datasetRows}') !~ '^[0-9]+$'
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

create or replace function public.signaldesk_record_grounded_ai_analysis(
  p_user_id uuid,
  p_signal_id uuid,
  p_signal_snapshot jsonb,
  p_analysis jsonb,
  p_provider text,
  p_model text,
  p_prompt_version text,
  p_duration_ms double precision,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
  v_symbol text;
  v_exchange text;
  v_source_exchange text;
  v_timeframe text;
  v_market_type text;
  v_signal_side text;
  v_signal_score double precision;
  v_probability double precision;
  v_price double precision;
  v_observed_at bigint;
begin
  if p_user_id is null or p_signal_id is null
     or jsonb_typeof(p_signal_snapshot) <> 'object'
     or jsonb_typeof(p_analysis) <> 'object'
     or octet_length(p_signal_snapshot::text) > 32768
     or octet_length(p_analysis::text) > 12000
     or p_provider is distinct from 'groq'
     or p_model is null or length(p_model) < 3 or length(p_model) > 128
     or p_prompt_version is distinct from 'grounded-signal-analysis-v1'
     or p_duration_ms is null or p_duration_ms < 0
     or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or p_created_at is null or p_created_at <= 0 then
    return jsonb_build_object('error','INVALID_GROUNDED_AI_ANALYSIS');
  end if;

  select s.symbol,s.exchange,s.source_exchange,s.timeframe,s.market_type,
         s.side,s.score,s.probability,s.price,s.created_at
    into v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
         v_signal_side,v_signal_score,v_probability,v_price,v_observed_at
  from public.signals s
  where s.id=p_signal_id and s.user_id=p_user_id;
  if not found then return jsonb_build_object('error','SIGNAL_NOT_FOUND'); end if;

  if p_signal_snapshot->>'signalId' is distinct from p_signal_id::text
     or p_signal_snapshot->>'symbol' is distinct from v_symbol
     or p_signal_snapshot->>'preferredExchange' is distinct from v_exchange
     or p_signal_snapshot->>'sourceExchange' is distinct from v_source_exchange
     or p_signal_snapshot->>'timeframe' is distinct from v_timeframe
     or p_signal_snapshot->>'marketType' is distinct from v_market_type
     or p_signal_snapshot->>'side' is distinct from v_signal_side
     or jsonb_typeof(p_signal_snapshot->'score') is distinct from 'number'
     or (p_signal_snapshot->>'score')::double precision is distinct from v_signal_score
     or jsonb_typeof(p_signal_snapshot->'probability') is distinct from 'number'
     or (p_signal_snapshot->>'probability')::double precision is distinct from v_probability
     or jsonb_typeof(p_signal_snapshot->'price') is distinct from 'number'
     or (p_signal_snapshot->>'price')::double precision is distinct from v_price
     or (p_signal_snapshot->>'observedAt')::bigint is distinct from v_observed_at then
    return jsonb_build_object('error','SIGNAL_SNAPSHOT_MISMATCH');
  end if;

  if not (p_analysis ? 'summary' and p_analysis ? 'supportingEvidence'
      and p_analysis ? 'counterEvidence' and p_analysis ? 'risks'
      and p_analysis ? 'dataQualityCaveats' and p_analysis ? 'invalidationConditions'
      and p_analysis ? 'uncertainty') then
    return jsonb_build_object('error','INVALID_ANALYSIS_SCHEMA');
  end if;

  insert into public.ai_analysis_runs(
    user_id,signal_id,symbol,preferred_exchange,source_exchange,timeframe,market_type,
    provider,model,prompt_version,signal_snapshot,analysis,observed_at,duration_ms,created_at
  ) values (
    p_user_id,p_signal_id,v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
    p_provider,p_model,p_prompt_version,p_signal_snapshot,p_analysis,v_observed_at,
    p_duration_ms,p_created_at
  ) returning id into v_id;
  return jsonb_build_object('analysisRunId',v_id);
end;
$function$;

revoke all on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) from public,anon,authenticated;
revoke all on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) from public,anon,authenticated;
grant execute on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) to service_role;
grant execute on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) to service_role;

commit;

     or v_scope->>'timeframe' not in ('15m','1h','4h','1d')
     or v_scope->>'marketType' <> 'SPOT'
     or v_versions->>'model' is null
     or v_versions->>'pipeline' is null
     or v_versions->>'feature' is null
     or v_training->>'validationStatus' not in ('NOT_VALIDATED','ADVISORY','VALIDATED')
     or (p_candidate #>> '{candleAudit,count}') !~ '^[0-9]+$'
     or (p_candidate #>> '{training,datasetRows}') !~ '^[0-9]+$'
     or (p_candidate #>> '{candleAudit,count}')::integer < 200
     or (p_candidate #>> '{training,datasetRows}')::integer < 20
     or v_restrictions->'persisted' <> 'false'::jsonb
     or v_restrictions->'promoted' <> 'false'::jsonb
     or v_restrictions->'usedBySignalScoring' <> 'false'::jsonb
     or v_restrictions->'liveTradingAuthority' <> 'false'::jsonb then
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

create or replace function public.signaldesk_record_grounded_ai_analysis(
  p_user_id uuid,
  p_signal_id uuid,
  p_signal_snapshot jsonb,
  p_analysis jsonb,
  p_provider text,
  p_model text,
  p_prompt_version text,
  p_duration_ms double precision,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
  v_symbol text;
  v_exchange text;
  v_source_exchange text;
  v_timeframe text;
  v_market_type text;
  v_signal_side text;
  v_signal_score double precision;
  v_probability double precision;
  v_price double precision;
  v_observed_at bigint;
begin
  if p_user_id is null or p_signal_id is null
     or jsonb_typeof(p_signal_snapshot) <> 'object'
     or jsonb_typeof(p_analysis) <> 'object'
     or octet_length(p_signal_snapshot::text) > 32768
     or octet_length(p_analysis::text) > 12000
     or p_provider <> 'groq'
     or p_model is null or length(p_model) < 3 or length(p_model) > 128
     or p_prompt_version <> 'grounded-signal-analysis-v1'
     or p_duration_ms is null or p_duration_ms < 0
     or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or p_created_at is null or p_created_at <= 0 then
    return jsonb_build_object('error','INVALID_GROUNDED_AI_ANALYSIS');
  end if;

  select s.symbol,s.exchange,s.source_exchange,s.timeframe,s.market_type,
         s.side,s.score,s.probability,s.price,s.created_at
    into v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
         v_signal_side,v_signal_score,v_probability,v_price,v_observed_at
  from public.signals s
  where s.id=p_signal_id and s.user_id=p_user_id;
  if not found then return jsonb_build_object('error','SIGNAL_NOT_FOUND'); end if;

  if p_signal_snapshot->>'signalId' is distinct from p_signal_id::text
     or p_signal_snapshot->>'symbol' is distinct from v_symbol
     or p_signal_snapshot->>'preferredExchange' is distinct from v_exchange
     or p_signal_snapshot->>'sourceExchange' is distinct from v_source_exchange
     or p_signal_snapshot->>'timeframe' is distinct from v_timeframe
     or p_signal_snapshot->>'marketType' is distinct from v_market_type
     or p_signal_snapshot->>'side' is distinct from v_signal_side
     or jsonb_typeof(p_signal_snapshot->'score') <> 'number'
     or (p_signal_snapshot->>'score')::double precision is distinct from v_signal_score
     or jsonb_typeof(p_signal_snapshot->'probability') <> 'number'
     or (p_signal_snapshot->>'probability')::double precision is distinct from v_probability
     or jsonb_typeof(p_signal_snapshot->'price') <> 'number'
     or (p_signal_snapshot->>'price')::double precision is distinct from v_price
     or (p_signal_snapshot->>'observedAt')::bigint is distinct from v_observed_at then
    return jsonb_build_object('error','SIGNAL_SNAPSHOT_MISMATCH');
  end if;

  if not (p_analysis ? 'summary' and p_analysis ? 'supportingEvidence'
      and p_analysis ? 'counterEvidence' and p_analysis ? 'risks'
      and p_analysis ? 'dataQualityCaveats' and p_analysis ? 'invalidationConditions'
      and p_analysis ? 'uncertainty') then
    return jsonb_build_object('error','INVALID_ANALYSIS_SCHEMA');
  end if;

  insert into public.ai_analysis_runs(
    user_id,signal_id,symbol,preferred_exchange,source_exchange,timeframe,market_type,
    provider,model,prompt_version,signal_snapshot,analysis,observed_at,duration_ms,created_at
  ) values (
    p_user_id,p_signal_id,v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
    p_provider,p_model,p_prompt_version,p_signal_snapshot,p_analysis,v_observed_at,
    p_duration_ms,p_created_at
  ) returning id into v_id;
  return jsonb_build_object('analysisRunId',v_id);
end;
$function$;

revoke all on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) from public,anon,authenticated;
revoke all on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) from public,anon,authenticated;
grant execute on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) to service_role;
grant execute on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) to service_role;

commit;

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

create or replace function public.signaldesk_record_grounded_ai_analysis(
  p_user_id uuid,
  p_signal_id uuid,
  p_signal_snapshot jsonb,
  p_analysis jsonb,
  p_provider text,
  p_model text,
  p_prompt_version text,
  p_duration_ms double precision,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
  v_symbol text;
  v_exchange text;
  v_source_exchange text;
  v_timeframe text;
  v_market_type text;
  v_signal_side text;
  v_signal_score double precision;
  v_probability double precision;
  v_price double precision;
  v_observed_at bigint;
begin
  if p_user_id is null or p_signal_id is null
     or jsonb_typeof(p_signal_snapshot) <> 'object'
     or jsonb_typeof(p_analysis) <> 'object'
     or octet_length(p_signal_snapshot::text) > 32768
     or octet_length(p_analysis::text) > 12000
     or p_provider <> 'groq'
     or p_model is null or length(p_model) < 3 or length(p_model) > 128
     or p_prompt_version <> 'grounded-signal-analysis-v1'
     or p_duration_ms is null or p_duration_ms < 0
     or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or p_created_at is null or p_created_at <= 0 then
    return jsonb_build_object('error','INVALID_GROUNDED_AI_ANALYSIS');
  end if;

  select s.symbol,s.exchange,s.source_exchange,s.timeframe,s.market_type,
         s.side,s.score,s.probability,s.price,s.created_at
    into v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
         v_signal_side,v_signal_score,v_probability,v_price,v_observed_at
  from public.signals s
  where s.id=p_signal_id and s.user_id=p_user_id;
  if not found then return jsonb_build_object('error','SIGNAL_NOT_FOUND'); end if;

  if p_signal_snapshot->>'signalId' is distinct from p_signal_id::text
     or p_signal_snapshot->>'symbol' is distinct from v_symbol
     or p_signal_snapshot->>'preferredExchange' is distinct from v_exchange
     or p_signal_snapshot->>'sourceExchange' is distinct from v_source_exchange
     or p_signal_snapshot->>'timeframe' is distinct from v_timeframe
     or p_signal_snapshot->>'marketType' is distinct from v_market_type
     or p_signal_snapshot->>'side' is distinct from v_signal_side
     or jsonb_typeof(p_signal_snapshot->'score') <> 'number'
     or (p_signal_snapshot->>'score')::double precision is distinct from v_signal_score
     or jsonb_typeof(p_signal_snapshot->'probability') <> 'number'
     or (p_signal_snapshot->>'probability')::double precision is distinct from v_probability
     or jsonb_typeof(p_signal_snapshot->'price') <> 'number'
     or (p_signal_snapshot->>'price')::double precision is distinct from v_price
     or (p_signal_snapshot->>'observedAt')::bigint is distinct from v_observed_at then
    return jsonb_build_object('error','SIGNAL_SNAPSHOT_MISMATCH');
  end if;

  if not (p_analysis ? 'summary' and p_analysis ? 'supportingEvidence'
      and p_analysis ? 'counterEvidence' and p_analysis ? 'risks'
      and p_analysis ? 'dataQualityCaveats' and p_analysis ? 'invalidationConditions'
      and p_analysis ? 'uncertainty') then
    return jsonb_build_object('error','INVALID_ANALYSIS_SCHEMA');
  end if;

  insert into public.ai_analysis_runs(
    user_id,signal_id,symbol,preferred_exchange,source_exchange,timeframe,market_type,
    provider,model,prompt_version,signal_snapshot,analysis,observed_at,duration_ms,created_at
  ) values (
    p_user_id,p_signal_id,v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
    p_provider,p_model,p_prompt_version,p_signal_snapshot,p_analysis,v_observed_at,
    p_duration_ms,p_created_at
  ) returning id into v_id;
  return jsonb_build_object('analysisRunId',v_id);
end;
$function$;

revoke all on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) from public,anon,authenticated;
revoke all on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) from public,anon,authenticated;
grant execute on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) to service_role;
grant execute on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) to service_role;

commit;

     or v_scope->>'timeframe' not in ('15m','1h','4h','1d')
     or v_scope->>'marketType' <> 'SPOT'
     or v_versions->>'model' is null
     or v_versions->>'pipeline' is null
     or v_versions->>'feature' is null
     or v_training->>'validationStatus' not in ('NOT_VALIDATED','ADVISORY','VALIDATED')
     or (p_candidate #>> '{candleAudit,count}') !~ '^[0-9]+$'
     or (p_candidate #>> '{training,datasetRows}') !~ '^[0-9]+$'
     or (p_candidate #>> '{candleAudit,count}')::integer < 200
     or (p_candidate #>> '{training,datasetRows}')::integer < 20
     or v_restrictions->'persisted' <> 'false'::jsonb
     or v_restrictions->'promoted' <> 'false'::jsonb
     or v_restrictions->'usedBySignalScoring' <> 'false'::jsonb
     or v_restrictions->'liveTradingAuthority' <> 'false'::jsonb then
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

create or replace function public.signaldesk_record_grounded_ai_analysis(
  p_user_id uuid,
  p_signal_id uuid,
  p_signal_snapshot jsonb,
  p_analysis jsonb,
  p_provider text,
  p_model text,
  p_prompt_version text,
  p_duration_ms double precision,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
  v_symbol text;
  v_exchange text;
  v_source_exchange text;
  v_timeframe text;
  v_market_type text;
  v_signal_side text;
  v_signal_score double precision;
  v_probability double precision;
  v_price double precision;
  v_observed_at bigint;
begin
  if p_user_id is null or p_signal_id is null
     or jsonb_typeof(p_signal_snapshot) <> 'object'
     or jsonb_typeof(p_analysis) <> 'object'
     or octet_length(p_signal_snapshot::text) > 32768
     or octet_length(p_analysis::text) > 12000
     or p_provider <> 'groq'
     or p_model is null or length(p_model) < 3 or length(p_model) > 128
     or p_prompt_version <> 'grounded-signal-analysis-v1'
     or p_duration_ms is null or p_duration_ms < 0
     or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or p_created_at is null or p_created_at <= 0 then
    return jsonb_build_object('error','INVALID_GROUNDED_AI_ANALYSIS');
  end if;

  select s.symbol,s.exchange,s.source_exchange,s.timeframe,s.market_type,
         s.side,s.score,s.probability,s.price,s.created_at
    into v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
         v_signal_side,v_signal_score,v_probability,v_price,v_observed_at
  from public.signals s
  where s.id=p_signal_id and s.user_id=p_user_id;
  if not found then return jsonb_build_object('error','SIGNAL_NOT_FOUND'); end if;

  if p_signal_snapshot->>'signalId' is distinct from p_signal_id::text
     or p_signal_snapshot->>'symbol' is distinct from v_symbol
     or p_signal_snapshot->>'preferredExchange' is distinct from v_exchange
     or p_signal_snapshot->>'sourceExchange' is distinct from v_source_exchange
     or p_signal_snapshot->>'timeframe' is distinct from v_timeframe
     or p_signal_snapshot->>'marketType' is distinct from v_market_type
     or p_signal_snapshot->>'side' is distinct from v_signal_side
     or jsonb_typeof(p_signal_snapshot->'score') <> 'number'
     or (p_signal_snapshot->>'score')::double precision is distinct from v_signal_score
     or jsonb_typeof(p_signal_snapshot->'probability') <> 'number'
     or (p_signal_snapshot->>'probability')::double precision is distinct from v_probability
     or jsonb_typeof(p_signal_snapshot->'price') <> 'number'
     or (p_signal_snapshot->>'price')::double precision is distinct from v_price
     or (p_signal_snapshot->>'observedAt')::bigint is distinct from v_observed_at then
    return jsonb_build_object('error','SIGNAL_SNAPSHOT_MISMATCH');
  end if;

  if not (p_analysis ? 'summary' and p_analysis ? 'supportingEvidence'
      and p_analysis ? 'counterEvidence' and p_analysis ? 'risks'
      and p_analysis ? 'dataQualityCaveats' and p_analysis ? 'invalidationConditions'
      and p_analysis ? 'uncertainty') then
    return jsonb_build_object('error','INVALID_ANALYSIS_SCHEMA');
  end if;

  insert into public.ai_analysis_runs(
    user_id,signal_id,symbol,preferred_exchange,source_exchange,timeframe,market_type,
    provider,model,prompt_version,signal_snapshot,analysis,observed_at,duration_ms,created_at
  ) values (
    p_user_id,p_signal_id,v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
    p_provider,p_model,p_prompt_version,p_signal_snapshot,p_analysis,v_observed_at,
    p_duration_ms,p_created_at
  ) returning id into v_id;
  return jsonb_build_object('analysisRunId',v_id);
end;
$function$;

revoke all on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) from public,anon,authenticated;
revoke all on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) from public,anon,authenticated;
grant execute on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) to service_role;
grant execute on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) to service_role;

commit;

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

create or replace function public.signaldesk_record_grounded_ai_analysis(
  p_user_id uuid,
  p_signal_id uuid,
  p_signal_snapshot jsonb,
  p_analysis jsonb,
  p_provider text,
  p_model text,
  p_prompt_version text,
  p_duration_ms double precision,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
  v_symbol text;
  v_exchange text;
  v_source_exchange text;
  v_timeframe text;
  v_market_type text;
  v_signal_side text;
  v_signal_score double precision;
  v_probability double precision;
  v_price double precision;
  v_observed_at bigint;
begin
  if p_user_id is null or p_signal_id is null
     or jsonb_typeof(p_signal_snapshot) <> 'object'
     or jsonb_typeof(p_analysis) <> 'object'
     or octet_length(p_signal_snapshot::text) > 32768
     or octet_length(p_analysis::text) > 12000
     or p_provider <> 'groq'
     or p_model is null or length(p_model) < 3 or length(p_model) > 128
     or p_prompt_version <> 'grounded-signal-analysis-v1'
     or p_duration_ms is null or p_duration_ms < 0
     or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or p_created_at is null or p_created_at <= 0 then
    return jsonb_build_object('error','INVALID_GROUNDED_AI_ANALYSIS');
  end if;

  select s.symbol,s.exchange,s.source_exchange,s.timeframe,s.market_type,
         s.side,s.score,s.probability,s.price,s.created_at
    into v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
         v_signal_side,v_signal_score,v_probability,v_price,v_observed_at
  from public.signals s
  where s.id=p_signal_id and s.user_id=p_user_id;
  if not found then return jsonb_build_object('error','SIGNAL_NOT_FOUND'); end if;

  if p_signal_snapshot->>'signalId' is distinct from p_signal_id::text
     or p_signal_snapshot->>'symbol' is distinct from v_symbol
     or p_signal_snapshot->>'preferredExchange' is distinct from v_exchange
     or p_signal_snapshot->>'sourceExchange' is distinct from v_source_exchange
     or p_signal_snapshot->>'timeframe' is distinct from v_timeframe
     or p_signal_snapshot->>'marketType' is distinct from v_market_type
     or p_signal_snapshot->>'side' is distinct from v_signal_side
     or jsonb_typeof(p_signal_snapshot->'score') <> 'number'
     or (p_signal_snapshot->>'score')::double precision is distinct from v_signal_score
     or jsonb_typeof(p_signal_snapshot->'probability') <> 'number'
     or (p_signal_snapshot->>'probability')::double precision is distinct from v_probability
     or jsonb_typeof(p_signal_snapshot->'price') <> 'number'
     or (p_signal_snapshot->>'price')::double precision is distinct from v_price
     or (p_signal_snapshot->>'observedAt')::bigint is distinct from v_observed_at then
    return jsonb_build_object('error','SIGNAL_SNAPSHOT_MISMATCH');
  end if;

  if not (p_analysis ? 'summary' and p_analysis ? 'supportingEvidence'
      and p_analysis ? 'counterEvidence' and p_analysis ? 'risks'
      and p_analysis ? 'dataQualityCaveats' and p_analysis ? 'invalidationConditions'
      and p_analysis ? 'uncertainty') then
    return jsonb_build_object('error','INVALID_ANALYSIS_SCHEMA');
  end if;

  insert into public.ai_analysis_runs(
    user_id,signal_id,symbol,preferred_exchange,source_exchange,timeframe,market_type,
    provider,model,prompt_version,signal_snapshot,analysis,observed_at,duration_ms,created_at
  ) values (
    p_user_id,p_signal_id,v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
    p_provider,p_model,p_prompt_version,p_signal_snapshot,p_analysis,v_observed_at,
    p_duration_ms,p_created_at
  ) returning id into v_id;
  return jsonb_build_object('analysisRunId',v_id);
end;
$function$;

revoke all on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) from public,anon,authenticated;
revoke all on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) from public,anon,authenticated;
grant execute on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) to service_role;
grant execute on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) to service_role;

commit;

     or v_scope->>'timeframe' not in ('15m','1h','4h','1d')
     or v_scope->>'marketType' <> 'SPOT'
     or v_versions->>'model' is null
     or v_versions->>'pipeline' is null
     or v_versions->>'feature' is null
     or v_training->>'validationStatus' not in ('NOT_VALIDATED','ADVISORY','VALIDATED')
     or (p_candidate #>> '{candleAudit,count}') !~ '^[0-9]+$'
     or (p_candidate #>> '{training,datasetRows}') !~ '^[0-9]+$'
     or (p_candidate #>> '{candleAudit,count}')::integer < 200
     or (p_candidate #>> '{training,datasetRows}')::integer < 20
     or v_restrictions->'persisted' <> 'false'::jsonb
     or v_restrictions->'promoted' <> 'false'::jsonb
     or v_restrictions->'usedBySignalScoring' <> 'false'::jsonb
     or v_restrictions->'liveTradingAuthority' <> 'false'::jsonb then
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

create or replace function public.signaldesk_record_grounded_ai_analysis(
  p_user_id uuid,
  p_signal_id uuid,
  p_signal_snapshot jsonb,
  p_analysis jsonb,
  p_provider text,
  p_model text,
  p_prompt_version text,
  p_duration_ms double precision,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
  v_symbol text;
  v_exchange text;
  v_source_exchange text;
  v_timeframe text;
  v_market_type text;
  v_signal_side text;
  v_signal_score double precision;
  v_probability double precision;
  v_price double precision;
  v_observed_at bigint;
begin
  if p_user_id is null or p_signal_id is null
     or jsonb_typeof(p_signal_snapshot) <> 'object'
     or jsonb_typeof(p_analysis) <> 'object'
     or octet_length(p_signal_snapshot::text) > 32768
     or octet_length(p_analysis::text) > 12000
     or p_provider <> 'groq'
     or p_model is null or length(p_model) < 3 or length(p_model) > 128
     or p_prompt_version <> 'grounded-signal-analysis-v1'
     or p_duration_ms is null or p_duration_ms < 0
     or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or p_created_at is null or p_created_at <= 0 then
    return jsonb_build_object('error','INVALID_GROUNDED_AI_ANALYSIS');
  end if;

  select s.symbol,s.exchange,s.source_exchange,s.timeframe,s.market_type,
         s.side,s.score,s.probability,s.price,s.created_at
    into v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
         v_signal_side,v_signal_score,v_probability,v_price,v_observed_at
  from public.signals s
  where s.id=p_signal_id and s.user_id=p_user_id;
  if not found then return jsonb_build_object('error','SIGNAL_NOT_FOUND'); end if;

  if p_signal_snapshot->>'signalId' is distinct from p_signal_id::text
     or p_signal_snapshot->>'symbol' is distinct from v_symbol
     or p_signal_snapshot->>'preferredExchange' is distinct from v_exchange
     or p_signal_snapshot->>'sourceExchange' is distinct from v_source_exchange
     or p_signal_snapshot->>'timeframe' is distinct from v_timeframe
     or p_signal_snapshot->>'marketType' is distinct from v_market_type
     or p_signal_snapshot->>'side' is distinct from v_signal_side
     or jsonb_typeof(p_signal_snapshot->'score') <> 'number'
     or (p_signal_snapshot->>'score')::double precision is distinct from v_signal_score
     or jsonb_typeof(p_signal_snapshot->'probability') <> 'number'
     or (p_signal_snapshot->>'probability')::double precision is distinct from v_probability
     or jsonb_typeof(p_signal_snapshot->'price') <> 'number'
     or (p_signal_snapshot->>'price')::double precision is distinct from v_price
     or (p_signal_snapshot->>'observedAt')::bigint is distinct from v_observed_at then
    return jsonb_build_object('error','SIGNAL_SNAPSHOT_MISMATCH');
  end if;

  if not (p_analysis ? 'summary' and p_analysis ? 'supportingEvidence'
      and p_analysis ? 'counterEvidence' and p_analysis ? 'risks'
      and p_analysis ? 'dataQualityCaveats' and p_analysis ? 'invalidationConditions'
      and p_analysis ? 'uncertainty') then
    return jsonb_build_object('error','INVALID_ANALYSIS_SCHEMA');
  end if;

  insert into public.ai_analysis_runs(
    user_id,signal_id,symbol,preferred_exchange,source_exchange,timeframe,market_type,
    provider,model,prompt_version,signal_snapshot,analysis,observed_at,duration_ms,created_at
  ) values (
    p_user_id,p_signal_id,v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
    p_provider,p_model,p_prompt_version,p_signal_snapshot,p_analysis,v_observed_at,
    p_duration_ms,p_created_at
  ) returning id into v_id;
  return jsonb_build_object('analysisRunId',v_id);
end;
$function$;

revoke all on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) from public,anon,authenticated;
revoke all on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) from public,anon,authenticated;
grant execute on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) to service_role;
grant execute on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) to service_role;

commit;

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

create or replace function public.signaldesk_record_grounded_ai_analysis(
  p_user_id uuid,
  p_signal_id uuid,
  p_signal_snapshot jsonb,
  p_analysis jsonb,
  p_provider text,
  p_model text,
  p_prompt_version text,
  p_duration_ms double precision,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
  v_symbol text;
  v_exchange text;
  v_source_exchange text;
  v_timeframe text;
  v_market_type text;
  v_signal_side text;
  v_signal_score double precision;
  v_probability double precision;
  v_price double precision;
  v_observed_at bigint;
begin
  if p_user_id is null or p_signal_id is null
     or jsonb_typeof(p_signal_snapshot) <> 'object'
     or jsonb_typeof(p_analysis) <> 'object'
     or octet_length(p_signal_snapshot::text) > 32768
     or octet_length(p_analysis::text) > 12000
     or p_provider <> 'groq'
     or p_model is null or length(p_model) < 3 or length(p_model) > 128
     or p_prompt_version <> 'grounded-signal-analysis-v1'
     or p_duration_ms is null or p_duration_ms < 0
     or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or p_created_at is null or p_created_at <= 0 then
    return jsonb_build_object('error','INVALID_GROUNDED_AI_ANALYSIS');
  end if;

  select s.symbol,s.exchange,s.source_exchange,s.timeframe,s.market_type,
         s.side,s.score,s.probability,s.price,s.created_at
    into v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
         v_signal_side,v_signal_score,v_probability,v_price,v_observed_at
  from public.signals s
  where s.id=p_signal_id and s.user_id=p_user_id;
  if not found then return jsonb_build_object('error','SIGNAL_NOT_FOUND'); end if;

  if p_signal_snapshot->>'signalId' is distinct from p_signal_id::text
     or p_signal_snapshot->>'symbol' is distinct from v_symbol
     or p_signal_snapshot->>'preferredExchange' is distinct from v_exchange
     or p_signal_snapshot->>'sourceExchange' is distinct from v_source_exchange
     or p_signal_snapshot->>'timeframe' is distinct from v_timeframe
     or p_signal_snapshot->>'marketType' is distinct from v_market_type
     or p_signal_snapshot->>'side' is distinct from v_signal_side
     or jsonb_typeof(p_signal_snapshot->'score') <> 'number'
     or (p_signal_snapshot->>'score')::double precision is distinct from v_signal_score
     or jsonb_typeof(p_signal_snapshot->'probability') <> 'number'
     or (p_signal_snapshot->>'probability')::double precision is distinct from v_probability
     or jsonb_typeof(p_signal_snapshot->'price') <> 'number'
     or (p_signal_snapshot->>'price')::double precision is distinct from v_price
     or (p_signal_snapshot->>'observedAt')::bigint is distinct from v_observed_at then
    return jsonb_build_object('error','SIGNAL_SNAPSHOT_MISMATCH');
  end if;

  if not (p_analysis ? 'summary' and p_analysis ? 'supportingEvidence'
      and p_analysis ? 'counterEvidence' and p_analysis ? 'risks'
      and p_analysis ? 'dataQualityCaveats' and p_analysis ? 'invalidationConditions'
      and p_analysis ? 'uncertainty') then
    return jsonb_build_object('error','INVALID_ANALYSIS_SCHEMA');
  end if;

  insert into public.ai_analysis_runs(
    user_id,signal_id,symbol,preferred_exchange,source_exchange,timeframe,market_type,
    provider,model,prompt_version,signal_snapshot,analysis,observed_at,duration_ms,created_at
  ) values (
    p_user_id,p_signal_id,v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
    p_provider,p_model,p_prompt_version,p_signal_snapshot,p_analysis,v_observed_at,
    p_duration_ms,p_created_at
  ) returning id into v_id;
  return jsonb_build_object('analysisRunId',v_id);
end;
$function$;

revoke all on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) from public,anon,authenticated;
revoke all on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) from public,anon,authenticated;
grant execute on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) to service_role;
grant execute on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) to service_role;

commit;

     or v_scope->>'timeframe' not in ('15m','1h','4h','1d')
     or v_scope->>'marketType' <> 'SPOT'
     or v_versions->>'model' is null
     or v_versions->>'pipeline' is null
     or v_versions->>'feature' is null
     or v_training->>'validationStatus' not in ('NOT_VALIDATED','ADVISORY','VALIDATED')
     or (p_candidate #>> '{candleAudit,count}') !~ '^[0-9]+$'
     or (p_candidate #>> '{training,datasetRows}') !~ '^[0-9]+$'
     or (p_candidate #>> '{candleAudit,count}')::integer < 200
     or (p_candidate #>> '{training,datasetRows}')::integer < 20
     or v_restrictions->'persisted' <> 'false'::jsonb
     or v_restrictions->'promoted' <> 'false'::jsonb
     or v_restrictions->'usedBySignalScoring' <> 'false'::jsonb
     or v_restrictions->'liveTradingAuthority' <> 'false'::jsonb then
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

create or replace function public.signaldesk_record_grounded_ai_analysis(
  p_user_id uuid,
  p_signal_id uuid,
  p_signal_snapshot jsonb,
  p_analysis jsonb,
  p_provider text,
  p_model text,
  p_prompt_version text,
  p_duration_ms double precision,
  p_created_at bigint
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_id uuid;
  v_symbol text;
  v_exchange text;
  v_source_exchange text;
  v_timeframe text;
  v_market_type text;
  v_signal_side text;
  v_signal_score double precision;
  v_probability double precision;
  v_price double precision;
  v_observed_at bigint;
begin
  if p_user_id is null or p_signal_id is null
     or jsonb_typeof(p_signal_snapshot) <> 'object'
     or jsonb_typeof(p_analysis) <> 'object'
     or octet_length(p_signal_snapshot::text) > 32768
     or octet_length(p_analysis::text) > 12000
     or p_provider <> 'groq'
     or p_model is null or length(p_model) < 3 or length(p_model) > 128
     or p_prompt_version <> 'grounded-signal-analysis-v1'
     or p_duration_ms is null or p_duration_ms < 0
     or p_duration_ms in ('NaN'::double precision,'Infinity'::double precision,'-Infinity'::double precision)
     or p_created_at is null or p_created_at <= 0 then
    return jsonb_build_object('error','INVALID_GROUNDED_AI_ANALYSIS');
  end if;

  select s.symbol,s.exchange,s.source_exchange,s.timeframe,s.market_type,
         s.side,s.score,s.probability,s.price,s.created_at
    into v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
         v_signal_side,v_signal_score,v_probability,v_price,v_observed_at
  from public.signals s
  where s.id=p_signal_id and s.user_id=p_user_id;
  if not found then return jsonb_build_object('error','SIGNAL_NOT_FOUND'); end if;

  if p_signal_snapshot->>'signalId' is distinct from p_signal_id::text
     or p_signal_snapshot->>'symbol' is distinct from v_symbol
     or p_signal_snapshot->>'preferredExchange' is distinct from v_exchange
     or p_signal_snapshot->>'sourceExchange' is distinct from v_source_exchange
     or p_signal_snapshot->>'timeframe' is distinct from v_timeframe
     or p_signal_snapshot->>'marketType' is distinct from v_market_type
     or p_signal_snapshot->>'side' is distinct from v_signal_side
     or jsonb_typeof(p_signal_snapshot->'score') <> 'number'
     or (p_signal_snapshot->>'score')::double precision is distinct from v_signal_score
     or jsonb_typeof(p_signal_snapshot->'probability') <> 'number'
     or (p_signal_snapshot->>'probability')::double precision is distinct from v_probability
     or jsonb_typeof(p_signal_snapshot->'price') <> 'number'
     or (p_signal_snapshot->>'price')::double precision is distinct from v_price
     or (p_signal_snapshot->>'observedAt')::bigint is distinct from v_observed_at then
    return jsonb_build_object('error','SIGNAL_SNAPSHOT_MISMATCH');
  end if;

  if not (p_analysis ? 'summary' and p_analysis ? 'supportingEvidence'
      and p_analysis ? 'counterEvidence' and p_analysis ? 'risks'
      and p_analysis ? 'dataQualityCaveats' and p_analysis ? 'invalidationConditions'
      and p_analysis ? 'uncertainty') then
    return jsonb_build_object('error','INVALID_ANALYSIS_SCHEMA');
  end if;

  insert into public.ai_analysis_runs(
    user_id,signal_id,symbol,preferred_exchange,source_exchange,timeframe,market_type,
    provider,model,prompt_version,signal_snapshot,analysis,observed_at,duration_ms,created_at
  ) values (
    p_user_id,p_signal_id,v_symbol,v_exchange,v_source_exchange,v_timeframe,v_market_type,
    p_provider,p_model,p_prompt_version,p_signal_snapshot,p_analysis,v_observed_at,
    p_duration_ms,p_created_at
  ) returning id into v_id;
  return jsonb_build_object('analysisRunId',v_id);
end;
$function$;

revoke all on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) from public,anon,authenticated;
revoke all on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) from public,anon,authenticated;
grant execute on function public.signaldesk_record_ml_research_candidate(uuid,jsonb,bigint) to service_role;
grant execute on function public.signaldesk_record_grounded_ai_analysis(uuid,uuid,jsonb,jsonb,text,text,text,double precision,bigint) to service_role;

commit;

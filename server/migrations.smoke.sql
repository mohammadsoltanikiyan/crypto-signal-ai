-- Executable PostgreSQL integration checks for migrations 001 through 010.
do $smoke$
declare
  v_accepted boolean;
  v_user jsonb;
  v_user_id uuid;
  v_item jsonb;
  v_duplicate jsonb;
  v_item_id uuid;
  v_account_result jsonb;
  v_account_id uuid;
  v_removed boolean;
  v_count integer;
  v_signal_id uuid;
  v_analysis_id uuid;
  v_model_id uuid;
  v_i integer;
  v_now_ms bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  -- Email/IP rate limit: the first request is accepted, the immediate repeat is denied.
  v_accepted := public.signaldesk_issue_email_otp(
    'rate-limit@example.com', repeat('a',64), repeat('b',64), now() + interval '10 minutes'
  );
  if not v_accepted then raise exception 'first OTP request should be accepted'; end if;

  v_accepted := public.signaldesk_issue_email_otp(
    'rate-limit@example.com', repeat('c',64), repeat('b',64), now() + interval '10 minutes'
  );
  if v_accepted then raise exception 'OTP cooldown should reject an immediate repeat'; end if;

  -- Five incorrect codes consume the attempt budget; the correct code is then rejected.
  v_accepted := public.signaldesk_issue_email_otp(
    'attempt-limit@example.com', repeat('d',64), repeat('e',64), now() + interval '10 minutes'
  );
  if not v_accepted then raise exception 'attempt-limit OTP request should be accepted'; end if;

  for v_i in 1..5 loop
    v_user := public.signaldesk_verify_email_otp(
      'attempt-limit@example.com', repeat('f',64), repeat('1',64), now() + interval '30 days'
    );
    if v_user is not null then raise exception 'incorrect OTP must not create a user'; end if;
  end loop;

  v_user := public.signaldesk_verify_email_otp(
    'attempt-limit@example.com', repeat('d',64), repeat('1',64), now() + interval '30 days'
  );
  if v_user is not null then raise exception 'OTP must be locked after five incorrect attempts'; end if;

  -- Successful verification creates the user and a hashed session.
  v_accepted := public.signaldesk_issue_email_otp(
    'verified@example.com', repeat('a',64), repeat('2',64), now() + interval '10 minutes'
  );
  if not v_accepted then raise exception 'valid OTP request should be accepted'; end if;

  v_user := public.signaldesk_verify_email_otp(
    'verified@example.com', repeat('a',64), repeat('3',64), now() + interval '30 days'
  );
  if v_user is null or v_user->>'email' <> 'verified@example.com' then
    raise exception 'successful OTP verification should return the verified user';
  end if;
  v_user_id := (v_user->>'id')::uuid;

  if not exists (
    select 1 from public.auth_sessions
    where user_id = v_user_id and token_hash = repeat('3',64)
  ) then
    raise exception 'successful verification should persist the session hash';
  end if;

  -- Watchlist duplicate behavior, 40-row cap, and cascade-like cleanup.
  v_item := public.signaldesk_add_watchlist(
    v_user_id, 'BTC/USDT', 'mexc', '15m', 'SPOT', v_now_ms
  );
  if v_item->>'duplicate' <> 'false' then raise exception 'first watchlist add should insert'; end if;
  v_item_id := (v_item->'item'->>'id')::uuid;

  v_duplicate := public.signaldesk_add_watchlist(
    v_user_id, 'BTC/USDT', 'mexc', '15m', 'SPOT', v_now_ms
  );
  if v_duplicate->>'duplicate' <> 'true' then raise exception 'duplicate watchlist add should be idempotent'; end if;

  insert into public.signals(
    user_id, symbol, exchange, timeframe, market_type, side, score, price,
    price_change_pct_24h, rsi, macd_hist, atr_pct, ema_stack, probability,
    gate, reasons, category_scores, created_at
  ) values (
    v_user_id, 'BTC/USDT', 'mexc', '15m', 'SPOT', 'LONG', 1, 100,
    0, 50, 0, 1, 'MIXED', 50, 'WARN', '[]'::jsonb, '[]'::jsonb, v_now_ms
  );

  insert into public.adaptive_weights(
    user_id, symbol, exchange, market_type, category, wins, losses
  ) values (v_user_id, 'BTC/USDT', 'mexc', 'SPOT', 'momentum', 1, 0);

  v_removed := public.signaldesk_remove_watchlist(v_user_id, v_item_id);
  if not v_removed then raise exception 'owned watchlist item should be removable'; end if;

  select count(*) into v_count from public.signals
    where user_id = v_user_id and symbol = 'BTC/USDT' and exchange = 'mexc';
  if v_count <> 0 then raise exception 'removing watchlist should clear matching signals'; end if;

  select count(*) into v_count from public.adaptive_weights
    where user_id = v_user_id and symbol = 'BTC/USDT' and exchange = 'mexc';
  if v_count <> 0 then raise exception 'removing watchlist should clear matching adaptive weights'; end if;

  -- Cost-bearing action slots are reserved atomically and respect per-kind caps.
  for v_i in 1..6 loop
    if not public.signaldesk_reserve_action(v_user_id, 'scan_all', v_now_ms + v_i) then
      raise exception 'scan_all reservation % should be accepted', v_i;
    end if;
  end loop;
  if public.signaldesk_reserve_action(v_user_id, 'scan_all', v_now_ms + 7) then
    raise exception 'scan_all reservation beyond the six-per-ten-minute cap should be rejected';
  end if;

  for v_i in 1..5 loop
    if not public.signaldesk_reserve_action(v_user_id, 'train_model', v_now_ms + 100 + v_i) then
      raise exception 'train_model reservation % should be accepted', v_i;
    end if;
  end loop;
  if public.signaldesk_reserve_action(v_user_id, 'train_model', v_now_ms + 106) then
    raise exception 'train_model reservation beyond the five-per-hour cap should be rejected';
  end if;

  for v_i in 1..40 loop
    v_item := public.signaldesk_add_watchlist(
      v_user_id,
      'T' || lpad(v_i::text, 2, '0') || '/USDT',
      'mexc',
      '15m',
      'SPOT',
      v_now_ms + v_i
    );
    if v_item ? 'error' then raise exception 'watchlist item % should fit within the 40-row cap', v_i; end if;
  end loop;

  v_item := public.signaldesk_add_watchlist(
    v_user_id, 'T99/USDT', 'mexc', '15m', 'SPOT', v_now_ms + 100
  );
  if v_item->>'error' <> 'WATCHLIST_LIMIT' then
    raise exception '41st watchlist item should be rejected';
  end if;

  -- Paper account create/reset is atomic, clamps spot leverage, and refuses
  -- to reset while open positions exist without changing the account balance.
  v_account_result := public.signaldesk_reset_paper_account(
    v_user_id, 'SPOT', 1000, 9
  );
  if v_account_result->>'reset' <> 'false' then
    raise exception 'first paper account call should create, not reset';
  end if;
  v_account_id := (v_account_result->'account'->>'id')::uuid;
  if (v_account_result->'account'->>'leverage_cap')::double precision <> 1 then
    raise exception 'spot paper account leverage cap must be 1';
  end if;

  v_account_result := public.signaldesk_reset_paper_account(
    v_user_id, 'SPOT', 2500, 9
  );
  if v_account_result->>'reset' <> 'true'
     or (v_account_result->'account'->>'cash_quote')::double precision <> 2500 then
    raise exception 'paper account reset should update starting equity';
  end if;

  insert into public.paper_positions(
    user_id, account_id, symbol, exchange, timeframe, market_type,
    side, status, entry_price, qty, notional, margin_req, leverage,
    stop_loss, take_profit, max_holding_bars, bar_ms, entry_time,
    fees_pct, slippage_pct, version
  ) values (
    v_user_id, v_account_id, 'BTC/USDT', 'binance', '1h', 'SPOT',
    'LONG', 'OPEN', 100, 1, 100, 100, 1,
    98, 104, 96, 3600000, v_now_ms, 0.001, 0.0005, 'paper-smoke'
  );

  v_account_result := public.signaldesk_reset_paper_account(
    v_user_id, 'SPOT', 5000, 1
  );
  if v_account_result->>'error' <> 'OPEN_POSITIONS' then
    raise exception 'paper account reset must be blocked while a position is open';
  end if;

  -- Open through the atomic RPC: one position, one ENTRY fill, one margin debit.
  v_account_result := public.signaldesk_open_paper_position(
    v_user_id, v_account_id,
    jsonb_build_object(
      'user_id',v_user_id,'account_id',v_account_id,
      'symbol','ETH/USDT','exchange','binance','timeframe','1h','market_type','SPOT',
      'side','LONG','status','OPEN','entry_price',100,'qty',0.5,'notional',50,
      'margin_req',50,'leverage',1,'stop_loss',98,'take_profit',104,
      'max_holding_bars',24,'bar_ms',3600000,'entry_time',v_now_ms,
      'fees_pct',0.0004,'slippage_pct',0.0005,'version','paper-test',
      'risk_version','risk-test','idempotency_key','d0000000-0000-4000-8000-000000000001'
    ),
    jsonb_build_object(
      'price',100,'fill_price',100.05,'notional_quote',50,
      'fees_quote',0.02,'slippage_pct',0.0005,'created_at',v_now_ms
    )
  );
  if v_account_result->>'duplicate' <> 'false' then raise exception 'first position open should create a new row'; end if;
  v_item_id := (v_account_result->'position'->>'id')::uuid;
  if (v_account_result->'account'->>'cash_quote')::double precision <> 2450 then
    raise exception 'opening a position should reserve exactly its margin';
  end if;
  select count(*) into v_count from public.paper_fills where position_id = v_item_id and kind = 'ENTRY';
  if v_count <> 1 then raise exception 'opening should append exactly one ENTRY fill'; end if;

  -- Same idempotency key returns the original position without a second debit.
  v_duplicate := public.signaldesk_open_paper_position(
    v_user_id, v_account_id,
    jsonb_build_object(
      'user_id',v_user_id,'account_id',v_account_id,
      'symbol','ETH/USDT','exchange','binance','timeframe','1h','market_type','SPOT',
      'side','LONG','status','OPEN','entry_price',100,'qty',0.5,'notional',50,
      'margin_req',50,'leverage',1,'stop_loss',98,'take_profit',104,
      'max_holding_bars',24,'bar_ms',3600000,'entry_time',v_now_ms,
      'fees_pct',0.0004,'slippage_pct',0.0005,'version','paper-test',
      'idempotency_key','d0000000-0000-4000-8000-000000000001'
    ),
    jsonb_build_object('price',100,'fill_price',100.05,'notional_quote',50,'fees_quote',0.02,'slippage_pct',0.0005,'created_at',v_now_ms)
  );
  if v_duplicate->>'duplicate' <> 'true' then raise exception 'duplicate open should be idempotent'; end if;
  if (v_duplicate->'account'->>'cash_quote')::double precision <> 2450 then
    raise exception 'duplicate open must not debit cash again';
  end if;

  -- Close releases margin and realizes PnL atomically; repeat close cannot credit twice.
  v_account_result := public.signaldesk_close_paper_position(
    v_user_id, v_item_id,
    jsonb_build_object(
      'price',120,'exit_price',119.9,'notional_quote',59.95,
      'exit_fee_quote',0.02398,'fees_quote',0.04398,
      'exit_slippage_pct',0.0005,'volume_ref_pct',null,
      'funding_paid',0,'pnl_quote',9.90602,
      'gross_return_pct',0.199,'net_return_pct',0.1981204,
      'exit_time',v_now_ms + 1000
    )
  );
  if v_account_result->>'error' is not null then raise exception 'close should succeed'; end if;
  if (v_account_result->'account'->>'cash_quote')::double precision < 2509.9 then
    raise exception 'close should release margin and realize net PnL';
  end if;
  v_duplicate := public.signaldesk_close_paper_position(
    v_user_id, v_item_id,
    jsonb_build_object('price',120,'exit_price',119.9,'notional_quote',59.95,
      'exit_fee_quote',0.02,'fees_quote',0.04,'exit_slippage_pct',0.0005,
      'funding_paid',0,'pnl_quote',10,'gross_return_pct',0.2,
      'net_return_pct',0.2,'exit_time',v_now_ms + 2000)
  );
  if v_duplicate->>'error' <> 'POSITION_ALREADY_CLOSED' then
    raise exception 'repeat close must be rejected';
  end if;
  select count(*) into v_count from public.paper_fills where position_id = v_item_id and kind = 'EXIT';
  if v_count <> 1 then raise exception 'repeat close must not append a second EXIT fill'; end if;

  -- Automatic TP/SL/TIME settlement reuses the same account/position ledger locks.
  select id into v_item_id from public.paper_positions
    where user_id = v_user_id and symbol = 'BTC/USDT' and status = 'OPEN'
    order by entry_time asc limit 1;
  v_duplicate := public.signaldesk_mark_paper_position(
    v_user_id, v_item_id,
    jsonb_build_object('mark_price',102,'unrealized_pnl_quote',2)
  );
  if v_duplicate->>'error' is not null
     or (v_duplicate->'position'->>'mark_price')::double precision <> 102 then
    raise exception 'open paper position should accept a live mark without changing cash';
  end if;

  v_account_result := public.signaldesk_settle_paper_position(
    v_user_id, v_item_id,
    jsonb_build_object(
      'outcome','TP','raw_exit_price',103,'exit_price',103,
      'notional_quote',103,'exit_fee_quote',0.103,'fees_quote',0.203,
      'funding_paid',0,'pnl_quote',2.797,
      'gross_return_pct',0.03,'net_return_pct',0.02797,
      'mfe_pct',0.04,'mae_pct',0.01,'bars_held',2,
      'exit_slippage_pct',0.0005,'volume_ref_pct',null,
      'exit_time',v_now_ms + 3000
    )
  );
  if v_account_result->>'error' is not null then
    raise exception 'automatic TP settlement should succeed';
  end if;
  if (v_account_result->'position'->>'outcome') <> 'TP'
     or (v_account_result->'account'->>'cash_quote')::double precision < 2612.6 then
    raise exception 'automatic settlement should close the position and realize PnL';
  end if;

  v_duplicate := public.signaldesk_settle_paper_position(
    v_user_id, v_item_id,
    jsonb_build_object(
      'outcome','TP','raw_exit_price',103,'exit_price',103,
      'notional_quote',103,'fees_quote',0.203,'funding_paid',0,
      'pnl_quote',2.797,'exit_time',v_now_ms + 4000
    )
  );
  if v_duplicate->>'error' <> 'POSITION_ALREADY_CLOSED' then
    raise exception 'automatic settlement retry must not credit the account twice';
  end if;
  select count(*) into v_count from public.paper_fills
    where position_id = v_item_id and kind = 'EXIT';
  if v_count <> 1 then raise exception 'automatic settlement must append exactly one EXIT fill'; end if;

  -- Adaptive feedback is scoped, idempotent, and updates all category weights atomically.
  insert into public.signals(
    user_id, symbol, exchange, timeframe, market_type, side, score, price,
    price_change_pct_24h, rsi, macd_hist, atr_pct, ema_stack, probability,
    gate, reasons, category_scores, created_at
  ) values (
    v_user_id, 'SOL/USDT', 'binance', '1h', 'SPOT', 'LONG', 20, 100,
    0, 50, 0, 1, 'MIXED', 60, 'PASS', '[]'::jsonb,
    '[{"category":"TREND","score":25},{"category":"MOMENTUM","score":-15}]'::jsonb,
    v_now_ms
  ) returning id into v_signal_id;

  v_account_result := public.signaldesk_apply_signal_feedback(
    v_user_id, v_signal_id, 'win',
    jsonb_build_array(
      jsonb_build_object(
        'symbol','SOL/USDT','exchange','binance','market_type','SPOT','category','TREND',
        'expected_exists',false,'expected_wins',0,'expected_losses',0,'expected_last_updated_at',null,
        'wins',1,'losses',0,'last_updated_at',v_now_ms,
        'scope','binance SOL/USDT TREND SPOT','detail','WIN adaptation smoke'
      ),
      jsonb_build_object(
        'symbol','SOL/USDT','exchange','binance','market_type','SPOT','category','MOMENTUM',
        'expected_exists',false,'expected_wins',0,'expected_losses',0,'expected_last_updated_at',null,
        'wins',0,'losses',1,'last_updated_at',v_now_ms,
        'scope','binance SOL/USDT MOMENTUM SPOT','detail','LOSS adaptation smoke'
      )
    ),
    v_now_ms
  );
  if v_account_result->>'duplicate' <> 'false'
     or (v_account_result->>'updated')::integer <> 2 then
    raise exception 'feedback should atomically update two category weights';
  end if;
  select count(*) into v_count from public.adaptive_weights
    where user_id = v_user_id and symbol = 'SOL/USDT' and exchange = 'binance'
      and market_type = 'SPOT' and wins + losses = 1;
  if v_count <> 2 then raise exception 'feedback should persist the planned category post-states'; end if;
  select count(*) into v_count from public.system_events
    where user_id = v_user_id and kind = 'adaptation' and created_at = v_now_ms;
  if v_count <> 2 then raise exception 'feedback should append one adaptation event per category'; end if;

  v_duplicate := public.signaldesk_apply_signal_feedback(
    v_user_id, v_signal_id, 'win', '[]'::jsonb, v_now_ms + 1
  );
  if v_duplicate->>'duplicate' <> 'true' then
    raise exception 'repeated feedback must not update weights twice';
  end if;
  select count(*) into v_count from public.adaptive_weights
    where user_id = v_user_id and symbol = 'SOL/USDT' and exchange = 'binance'
      and market_type = 'SPOT' and wins + losses = 1;
  if v_count <> 2 then raise exception 'duplicate feedback must not change adaptive weights'; end if;

  -- AI analysis is upserted by user/scope and records bounded success/failure events.
  v_account_result := public.signaldesk_save_ai_analysis(
    v_user_id,'SOL/USDT','binance','1h','SPOT',
    'Initial deterministic analysis note','rule-based',
    v_now_ms + 100,12.5
  );
  v_analysis_id := (v_account_result->'analysis'->>'id')::uuid;
  if v_analysis_id is null then raise exception 'AI analysis should be persisted'; end if;

  v_duplicate := public.signaldesk_save_ai_analysis(
    v_user_id,'SOL/USDT','binance','1h','SPOT',
    'Updated deterministic analysis note','rule-based',
    v_now_ms + 200,14.5
  );
  if (v_duplicate->'analysis'->>'id')::uuid <> v_analysis_id
     or v_duplicate->'analysis'->>'summary' <> 'Updated deterministic analysis note' then
    raise exception 'AI analysis should update the existing scope row';
  end if;
  select count(*) into v_count from public.ai_analyses
    where user_id = v_user_id and symbol = 'SOL/USDT'
      and exchange = 'binance' and timeframe = '1h' and market_type = 'SPOT';
  if v_count <> 1 then raise exception 'AI analysis upsert should keep one row per scope'; end if;

  perform public.signaldesk_record_system_event(
    v_user_id,'ai_analysis',false,8.5,'binance SOL/USDT 1h SPOT',
    'Groq provider unavailable in smoke test',v_now_ms + 300
  );
  select count(*) into v_count from public.system_events
    where user_id = v_user_id and kind = 'ai_analysis';
  if v_count <> 3 then raise exception 'AI analysis should record both successes and the failure event'; end if;

  -- ML registry writes are append-only and persist the full scoring artifact.
  v_account_result := public.signaldesk_record_ml_model(
    v_user_id,
    jsonb_build_object(
      'symbol','SOL/USDT','exchange','binance','timeframe','1h','market_type','SPOT',
      'model_version','ml-smoke-v1','algorithm','logistic',
      'feature_version','features-smoke-v1','labeling_version','labeling-smoke-v1',
      'dataset_report',jsonb_build_object('rows',150),
      'train_config',jsonb_build_object('validationFraction',0.3),
      'train_rows',100,'validation_rows',50,'purged_rows',24,'embargo_bars',25,
      'validation_fraction',0.3,'threshold',0.55,
      'metrics',jsonb_build_object('accuracy',0.62),
      'class_balance',jsonb_build_object('positive',55,'negative',95),
      'selected_features',jsonb_build_array('rsi','macd'),
      'standardizer',jsonb_build_object('mean',jsonb_build_array(0.1,0.2),'std',jsonb_build_array(1,1)),
      'model_weights',jsonb_build_array(0.2,0.3),'model_bias',0.1,
      'calibration',jsonb_build_object('method','platt'),
      'walk_forward',jsonb_build_object('folds',3),
      'validation_status','VALIDATED','trained_at',v_now_ms + 400
    ),
    12.5
  );
  v_model_id := (v_account_result->>'modelId')::uuid;
  if v_model_id is null then raise exception 'ML artifact should be appended'; end if;
  select count(*) into v_count from public.ml_models
    where id = v_model_id and user_id = v_user_id
      and model_version = 'ml-smoke-v1' and model_weights = array[0.2,0.3]::double precision[]
      and selected_features = array['rsi','macd']::text[];
  if v_count <> 1 then raise exception 'ML artifact arrays and metadata should persist exactly'; end if;
  select count(*) into v_count from public.system_events
    where user_id = v_user_id and kind = 'train_model' and created_at = v_now_ms + 400;
  if v_count <> 1 then raise exception 'successful model training should record an event'; end if;

end;
$smoke$;


-- First-principles closed-paper adaptive evidence: source venue must match,
-- entry snapshots are immutable, close events are append-only and idempotent,
-- and the global owner gate remains OFF.
do $adaptive_smoke$
declare
  v_user_id uuid;
  v_account_id uuid;
  v_signal_id uuid;
  v_position_id uuid;
  v_signal_id2 uuid;
  v_position_id2 uuid;
  v_snapshot jsonb;
  v_snapshot2 jsonb;
  v_process jsonb;
  v_count integer;
  v_enabled boolean;
begin
  select id into v_user_id from public.signaldesk_users where email='verified@example.com';
  select id into v_account_id from public.paper_accounts
    where user_id=v_user_id and market_type='SPOT' limit 1;

  insert into public.signals(
    user_id,symbol,exchange,source_exchange,timeframe,market_type,side,score,price,
    price_change_pct_24h,rsi,macd_hist,atr_pct,ema_stack,probability,gate,
    reasons,category_scores,created_at
  ) values (
    v_user_id,'ADA/USDT','binance','binance','1h','SPOT','LONG',10,1,
    0,50,0,1,'BULL',60,'PASS','[]'::jsonb,
    '[{"category":"TREND","score":12},{"category":"MOMENTUM","score":-4}]'::jsonb,
    (extract(epoch from now())*1000)::bigint
  ) returning id into v_signal_id;

  insert into public.paper_positions(
    user_id,account_id,symbol,exchange,timeframe,market_type,signal_id,
    side,status,entry_price,qty,notional,margin_req,leverage,stop_loss,take_profit,
    max_holding_bars,bar_ms,entry_time,fees_pct,slippage_pct,version
  ) values (
    v_user_id,v_account_id,'ADA/USDT','binance','1h','SPOT',v_signal_id,
    'LONG','OPEN',1,10,10,10,1,0.98,1.04,24,3600000,
    (extract(epoch from now())*1000)::bigint,0.0004,0.0002,'adaptive-smoke'
  ) returning id,adaptive_category_snapshot into v_position_id,v_snapshot;

  if v_snapshot is null or jsonb_array_length(v_snapshot) <> 2 then
    raise exception 'verified entry should capture the category snapshot';
  end if;

  begin
    update public.paper_positions set adaptive_category_snapshot='[]'::jsonb
      where id=v_position_id;
    raise exception 'snapshot mutation should have been rejected';
  exception when others then
    if sqlerrm <> 'ADAPTIVE_SNAPSHOT_IMMUTABLE' then raise; end if;
  end;

  update public.paper_positions set
    status='CLOSED',outcome='MANUAL',pnl_quote=2.5,
    closed_at=(extract(epoch from now())*1000)::bigint
  where id=v_position_id;

  select count(*) into v_count from public.adaptive_paper_events
    where user_id=v_user_id and position_id=v_position_id
      and outcome='WIN' and realized_pnl_quote=2.5
      and category_snapshot is not null;
  if v_count <> 1 then raise exception 'closed position should append one realized outcome event'; end if;

  begin
    update public.adaptive_paper_events set outcome='LOSS'
      where user_id=v_user_id and position_id=v_position_id;
    raise exception 'adaptive event mutation should have been rejected';
  exception when others then
    if sqlerrm <> 'ADAPTIVE_EVENT_IMMUTABLE' then raise; end if;
  end;

  select enabled into v_enabled from public.adaptive_paper_control where singleton=true;
  if coalesce(v_enabled,true) then raise exception 'global adaptive activation must remain disabled'; end if;
  v_process := public.signaldesk_process_closed_paper_adaptive(v_user_id,10);
  if v_process->>'error' <> 'ADAPTIVE_SYSTEM_DISABLED' then
    raise exception 'adaptive processor must fail closed while global gate is off';
  end if;

  -- Enable only inside this disposable CI transaction to exercise the processor.
  update public.adaptive_paper_control set enabled=true where singleton=true;
  insert into public.adaptive_paper_user_settings(user_id,enabled)
    values (v_user_id,true) on conflict(user_id) do update set enabled=true;

  v_process := public.signaldesk_process_closed_paper_adaptive(v_user_id,10);
  if (v_process->>'processed')::integer <> 1 then
    raise exception 'LONG WIN event should process exactly once';
  end if;
  select count(*) into v_count from public.adaptive_paper_audit
    where user_id=v_user_id and symbol='ADA/USDT'
      and ((category='TREND' and effective_outcome='WIN')
        or (category='MOMENTUM' and effective_outcome='LOSS'));
  if v_count <> 2 then raise exception 'LONG outcome must respect signed category direction'; end if;

  insert into public.signals(
    user_id,symbol,exchange,source_exchange,timeframe,market_type,side,score,price,
    price_change_pct_24h,rsi,macd_hist,atr_pct,ema_stack,probability,gate,
    reasons,category_scores,created_at
  ) values (
    v_user_id,'XRP/USDT','binance','binance','1h','SPOT','SHORT',-10,1,
    0,50,0,1,'BEAR',60,'PASS','[]'::jsonb,
    '[{"category":"TREND","score":-10},{"category":"MOMENTUM","score":5}]'::jsonb,
    (extract(epoch from now())*1000)::bigint
  ) returning id into v_signal_id2;

  insert into public.paper_positions(
    user_id,account_id,symbol,exchange,timeframe,market_type,signal_id,
    side,status,entry_price,qty,notional,margin_req,leverage,stop_loss,take_profit,
    max_holding_bars,bar_ms,entry_time,fees_pct,slippage_pct,version
  ) values (
    v_user_id,v_account_id,'XRP/USDT','binance','1h','SPOT',v_signal_id2,
    'SHORT','OPEN',1,10,10,10,1,1.02,0.96,24,3600000,
    (extract(epoch from now())*1000)::bigint,0.0004,0.0002,'adaptive-smoke-short'
  ) returning id,adaptive_category_snapshot into v_position_id2,v_snapshot2;

  if v_snapshot2 is null or jsonb_array_length(v_snapshot2) <> 2 then
    raise exception 'verified SHORT entry should capture the category snapshot';
  end if;

  update public.paper_positions set
    status='CLOSED',outcome='MANUAL',pnl_quote=-1.5,
    closed_at=(extract(epoch from now())*1000)::bigint
  where id=v_position_id2;

  -- Simulate elapsed cooldown in the smoke database without sleeping.
  update public.adaptive_paper_weights set updated_at=0 where user_id=v_user_id;
  v_process := public.signaldesk_process_closed_paper_adaptive(v_user_id,10);
  if (v_process->>'processed')::integer <> 1 then
    raise exception 'SHORT LOSS event should process exactly once';
  end if;
  select count(*) into v_count from public.adaptive_paper_audit
    where user_id=v_user_id and symbol='XRP/USDT'
      and ((category='TREND' and effective_outcome='LOSS')
        or (category='MOMENTUM' and effective_outcome='WIN'));
  if v_count <> 2 then raise exception 'SHORT loss must not reward a negative aligned category'; end if;

  v_process := public.signaldesk_process_closed_paper_adaptive(v_user_id,10);
  if coalesce((v_process->>'processed')::integer,0) <> 0 then
    raise exception 'processed adaptive events must be idempotent';
  end if;

  update public.adaptive_paper_control set enabled=false where singleton=true;
end;
$adaptive_smoke$;

select 'postgres migrations, auth/watchlist, paper-position, automatic-settlement, legacy-feedback, AI-analysis/event, ML-registry, closed-paper adaptive, append-only ML candidate, and grounded AI run smoke checks passed' as status;


-- Isolated ML candidate storage and grounded AI run storage: append-only,
-- owner-scoped, signal-snapshot verified, and not wired to live scoring.
do $ml_ai_research_smoke$
declare
  v_user_id uuid;
  v_signal_id uuid;
  v_now_ms bigint := (extract(epoch from now())*1000)::bigint;
  v_candidate jsonb;
  v_snapshot jsonb;
  v_analysis jsonb;
  v_result jsonb;
  v_candidate_id uuid;
  v_analysis_id uuid;
  v_count integer;
begin
  select id into v_user_id from public.signaldesk_users where email='verified@example.com';

  v_candidate := jsonb_build_object(
    'status','RESEARCH_ONLY','promotionEligible',false,
    'scope',jsonb_build_object('exchange','binance','sourceExchange','binance','symbol','DOGE/USDT','timeframe','1h','marketType','SPOT'),
    'versions',jsonb_build_object('model','logreg-smoke-v1','pipeline','pipeline-smoke-v1','feature','features-smoke-v1'),
    'candleAudit',jsonb_build_object('count',220,'closedBarsOnly',true,'gaps',0),
    'training',jsonb_build_object('datasetRows',80,'validationStatus','NOT_VALIDATED'),
    'artifact',jsonb_build_object('weights',jsonb_build_array(0.1,0.2)),
    'restrictions',jsonb_build_object('persisted',false,'promoted',false,'usedBySignalScoring',false,'liveTradingAuthority',false)
  );
  v_result := public.signaldesk_record_ml_research_candidate(v_user_id,v_candidate,v_now_ms);
  v_candidate_id := (v_result->>'candidateId')::uuid;
  if v_candidate_id is null or v_result->>'status' <> 'RESEARCH_ONLY' then
    raise exception 'ML research candidate should be appended as research-only';
  end if;
  select count(*) into v_count from public.ml_research_candidates
    where id=v_candidate_id and user_id=v_user_id
      and market_type='SPOT' and candidate #>> '{restrictions,persisted}' = 'true'
      and candidate #>> '{restrictions,promoted}' = 'false';
  if v_count <> 1 then raise exception 'ML candidate must persist with promotion disabled'; end if;

  v_candidate := jsonb_set(v_candidate,'{candleAudit,gaps}','1'::jsonb);
  v_result := public.signaldesk_record_ml_research_candidate(v_user_id,v_candidate,v_now_ms+1);
  if v_result->>'error' <> 'RESEARCH_CANDIDATE_GAPS_PRESENT' then
    raise exception 'candidate with missing candle intervals must be rejected';
  end if;
  v_candidate := jsonb_set(v_candidate,'{candleAudit,gaps}','0'::jsonb);

  v_candidate := jsonb_set(v_candidate,'{promotionEligible}','true'::jsonb);
  v_result := public.signaldesk_record_ml_research_candidate(v_user_id,v_candidate,v_now_ms+1);
  if v_result->>'error' <> 'INVALID_RESEARCH_CANDIDATE' then
    raise exception 'candidate promotion flag must be rejected';
  end if;
  v_candidate := jsonb_set(v_candidate,'{promotionEligible}','false'::jsonb);
  v_candidate := jsonb_set(v_candidate,'{scope,marketType}','"FUTURES"'::jsonb);
  v_result := public.signaldesk_record_ml_research_candidate(v_user_id,v_candidate,v_now_ms+2);
  if v_result->>'error' <> 'RESEARCH_CANDIDATE_GATE_REJECTED' then
    raise exception 'futures candidate without historical funding must be rejected';
  end if;

  insert into public.signals(
    user_id,symbol,exchange,source_exchange,timeframe,market_type,side,score,price,
    price_change_pct_24h,rsi,macd_hist,atr_pct,ema_stack,probability,gate,
    reasons,category_scores,regime,risk_verdict,stop_loss,take_profit,risk_reward_net,created_at
  ) values (
    v_user_id,'DOGE/USDT','binance','binance','1h','SPOT','LONG',15,100,
    1.2,58,0.2,1.4,'BULL',60,'PASS','["Trend alignment"]'::jsonb,
    '[{"category":"TREND","score":18}]'::jsonb,'TRENDING','APPROVED',95,110,2,v_now_ms
  ) returning id into v_signal_id;

  v_snapshot := jsonb_build_object(
    'signalId',v_signal_id::text,'symbol','DOGE/USDT',
    'preferredExchange','binance','sourceExchange','binance',
    'timeframe','1h','marketType','SPOT','side','LONG',
    'score',15,'probability',60,'observedAt',v_now_ms,'price',100,
    'priceChangePct24h',1.2,
    'indicators',jsonb_build_object('rsi',58,'macdHistogram',0.2,'atrPct',1.4,'emaStack','BULL'),
    'regime','TRENDING','reasons',jsonb_build_array('Trend alignment'),
    'categoryScores',jsonb_build_array(jsonb_build_object('category','TREND','score',18)),
    'risk',jsonb_build_object('verdict','APPROVED','stopLoss',95,'takeProfit',110,'riskRewardNet',2),
    'dataQuality',jsonb_build_object('ok',true,'issues',jsonb_build_array())
  );
  v_analysis := jsonb_build_object(
    'summary','Grounded smoke-test explanation.',
    'supportingEvidence',jsonb_build_array(jsonb_build_object('field','side','interpretation','Stored side is LONG.')),
    'counterEvidence','[]'::jsonb,'risks','[]'::jsonb,
    'dataQualityCaveats','[]'::jsonb,'invalidationConditions','[]'::jsonb,
    'uncertainty','Snapshot only; not a forecast.'
  );
  v_result := public.signaldesk_record_grounded_ai_analysis(
    v_user_id,v_signal_id,v_snapshot,v_analysis,'groq','llama-smoke',
    'grounded-signal-analysis-v1',12.5,v_now_ms+1
  );
  v_analysis_id := (v_result->>'analysisRunId')::uuid;
  if v_analysis_id is null then raise exception 'Grounded AI run should be appended'; end if;
  select count(*) into v_count from public.ai_analysis_runs
    where id=v_analysis_id and user_id=v_user_id and signal_id=v_signal_id
      and source_exchange='binance' and provider='groq';
  if v_count <> 1 then raise exception 'AI run must retain verified signal provenance'; end if;

  v_snapshot := jsonb_set(v_snapshot,'{sourceExchange}','"bybit"'::jsonb);
  v_result := public.signaldesk_record_grounded_ai_analysis(
    v_user_id,v_signal_id,v_snapshot,v_analysis,'groq','llama-smoke',
    'grounded-signal-analysis-v1',12.5,v_now_ms+2
  );
  if v_result->>'error' <> 'SIGNAL_SNAPSHOT_MISMATCH' then
    raise exception 'AI persistence must reject a forged source venue';
  end if;

  if has_table_privilege('service_role','public.ml_research_candidates','INSERT')
     or has_table_privilege('service_role','public.ml_research_candidates','UPDATE')
     or has_table_privilege('service_role','public.ai_analysis_runs','DELETE') then
    raise exception 'service_role must not have direct mutation privileges on research audit tables';
  end if;
end;
$ml_ai_research_smoke$;

-- Executable PostgreSQL integration checks for migrations 001, 002, and 003.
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

end;
$smoke$;

select 'postgres migrations and auth/watchlist smoke checks passed' as status;

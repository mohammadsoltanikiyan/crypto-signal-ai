-- SignalDesk independent authentication schema (PostgreSQL / Supabase).
-- Apply with the Supabase SQL editor or your normal migration runner.
begin;

create table if not exists public.signaldesk_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint signaldesk_users_email_normalized check (email = lower(trim(email)))
);

create table if not exists public.auth_email_otps (
  email text primary key,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default now()
);

create table if not exists public.auth_otp_requests (
  id bigint generated always as identity primary key,
  email text not null,
  ip_hash text not null,
  created_at timestamptz not null default now()
);
create index if not exists auth_otp_requests_email_created_idx
  on public.auth_otp_requests (email, created_at desc);
create index if not exists auth_otp_requests_ip_created_idx
  on public.auth_otp_requests (ip_hash, created_at desc);

create table if not exists public.auth_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.signaldesk_users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists auth_sessions_user_idx on public.auth_sessions(user_id);
create index if not exists auth_sessions_expiry_idx on public.auth_sessions(expires_at);

alter table public.signaldesk_users enable row level security;
alter table public.auth_email_otps enable row level security;
alter table public.auth_otp_requests enable row level security;
alter table public.auth_sessions enable row level security;

revoke all on public.signaldesk_users, public.auth_email_otps,
  public.auth_otp_requests, public.auth_sessions from anon, authenticated;
-- The API uses the service role only for the session lookup/revocation REST calls.
grant select on public.signaldesk_users to service_role;
grant select, delete on public.auth_sessions to service_role;

create or replace function public.signaldesk_issue_email_otp(
  p_email text,
  p_code_hash text,
  p_ip_hash text,
  p_expires_at timestamptz
) returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email_count integer;
  v_ip_count integer;
  v_last_request timestamptz;
begin
  if p_email is null or p_email <> lower(trim(p_email))
     or length(p_email) > 254 or p_code_hash is null
     or p_code_hash !~ '^[0-9a-f]{64}
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash, 1));

  select created_at into v_last_request
    from public.auth_otp_requests
    where email = p_email
    order by created_at desc limit 1;
  if v_last_request is not null and v_last_request > now() - interval '60 seconds' then
    return false;
  end if;

  select count(*) into v_email_count from public.auth_otp_requests
    where email = p_email and created_at > now() - interval '1 hour';
  select count(*) into v_ip_count from public.auth_otp_requests
    where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if v_email_count >= 5 or v_ip_count >= 20 then
    return false;
  end if;

  insert into public.auth_otp_requests(email, ip_hash) values (p_email, p_ip_hash);
  insert into public.auth_email_otps(email, code_hash, expires_at, attempts, created_at)
    values (p_email, p_code_hash, p_expires_at, 0, now())
    on conflict (email) do update set
      code_hash = excluded.code_hash,
      expires_at = excluded.expires_at,
      attempts = 0,
      created_at = now();

  delete from public.auth_otp_requests where created_at < now() - interval '24 hours';
  delete from public.auth_sessions where expires_at < now();
  return true;
end;
$$;

create or replace function public.signaldesk_invalidate_email_otp(p_email text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.auth_email_otps where email = lower(trim(p_email));
$$;

create or replace function public.signaldesk_verify_email_otp(
  p_email text,
  p_code_hash text,
  p_session_hash text,
  p_session_expires_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_otp public.auth_email_otps%rowtype;
  v_user public.signaldesk_users%rowtype;
begin
  if p_email is null or p_email <> lower(trim(p_email))
     or p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  select * into v_otp from public.auth_email_otps
    where email = p_email for update;
  if not found or v_otp.expires_at <= now() or v_otp.attempts >= 5 then
    delete from public.auth_email_otps where email = p_email;
    return null;
  end if;

  if v_otp.code_hash <> p_code_hash then
    update public.auth_email_otps set attempts = attempts + 1 where email = p_email;
    return null;
  end if;

  delete from public.auth_email_otps where email = p_email;
  insert into public.signaldesk_users(email)
    values (p_email)
    on conflict (email) do update set updated_at = now()
    returning * into v_user;

  insert into public.auth_sessions(user_id, token_hash, expires_at)
    values (v_user.id, p_session_hash, p_session_expires_at);

  return jsonb_build_object('id', v_user.id, 'email', v_user.email, 'name', v_user.name);
end;
$$;

revoke all on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.signaldesk_invalidate_email_otp(text) from public, anon, authenticated;
revoke all on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) to service_role;
grant execute on function public.signaldesk_invalidate_email_otp(text) to service_role;
grant execute on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) to service_role;

commit;
 or p_ip_hash is null
     or p_ip_hash !~ '^[0-9a-f]{64}
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash, 1));

  select created_at into v_last_request
    from public.auth_otp_requests
    where email = p_email
    order by created_at desc limit 1;
  if v_last_request is not null and v_last_request > now() - interval '60 seconds' then
    return false;
  end if;

  select count(*) into v_email_count from public.auth_otp_requests
    where email = p_email and created_at > now() - interval '1 hour';
  select count(*) into v_ip_count from public.auth_otp_requests
    where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if v_email_count >= 5 or v_ip_count >= 20 then
    return false;
  end if;

  insert into public.auth_otp_requests(email, ip_hash) values (p_email, p_ip_hash);
  insert into public.auth_email_otps(email, code_hash, expires_at, attempts, created_at)
    values (p_email, p_code_hash, p_expires_at, 0, now())
    on conflict (email) do update set
      code_hash = excluded.code_hash,
      expires_at = excluded.expires_at,
      attempts = 0,
      created_at = now();

  delete from public.auth_otp_requests where created_at < now() - interval '24 hours';
  delete from public.auth_sessions where expires_at < now();
  return true;
end;
$$;

create or replace function public.signaldesk_invalidate_email_otp(p_email text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.auth_email_otps where email = lower(trim(p_email));
$$;

create or replace function public.signaldesk_verify_email_otp(
  p_email text,
  p_code_hash text,
  p_session_hash text,
  p_session_expires_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_otp public.auth_email_otps%rowtype;
  v_user public.signaldesk_users%rowtype;
begin
  if p_email is null or p_email <> lower(trim(p_email))
     or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_session_hash !~ '^[0-9a-f]{64}$'
     or p_session_expires_at <= now()
     or p_session_expires_at > now() + interval '31 days' then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  select * into v_otp from public.auth_email_otps
    where email = p_email for update;
  if not found or v_otp.expires_at <= now() or v_otp.attempts >= 5 then
    delete from public.auth_email_otps where email = p_email;
    return null;
  end if;

  if v_otp.code_hash <> p_code_hash then
    update public.auth_email_otps set attempts = attempts + 1 where email = p_email;
    return null;
  end if;

  delete from public.auth_email_otps where email = p_email;
  insert into public.signaldesk_users(email)
    values (p_email)
    on conflict (email) do update set updated_at = now()
    returning * into v_user;

  insert into public.auth_sessions(user_id, token_hash, expires_at)
    values (v_user.id, p_session_hash, p_session_expires_at);

  return jsonb_build_object('id', v_user.id, 'email', v_user.email, 'name', v_user.name);
end;
$$;

revoke all on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.signaldesk_invalidate_email_otp(text) from public, anon, authenticated;
revoke all on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) to service_role;
grant execute on function public.signaldesk_invalidate_email_otp(text) to service_role;
grant execute on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) to service_role;

commit;
 or p_expires_at is null
     or p_expires_at <= now() or p_expires_at > now() + interval '15 minutes' then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash, 1));

  select created_at into v_last_request
    from public.auth_otp_requests
    where email = p_email
    order by created_at desc limit 1;
  if v_last_request is not null and v_last_request > now() - interval '60 seconds' then
    return false;
  end if;

  select count(*) into v_email_count from public.auth_otp_requests
    where email = p_email and created_at > now() - interval '1 hour';
  select count(*) into v_ip_count from public.auth_otp_requests
    where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if v_email_count >= 5 or v_ip_count >= 20 then
    return false;
  end if;

  insert into public.auth_otp_requests(email, ip_hash) values (p_email, p_ip_hash);
  insert into public.auth_email_otps(email, code_hash, expires_at, attempts, created_at)
    values (p_email, p_code_hash, p_expires_at, 0, now())
    on conflict (email) do update set
      code_hash = excluded.code_hash,
      expires_at = excluded.expires_at,
      attempts = 0,
      created_at = now();

  delete from public.auth_otp_requests where created_at < now() - interval '24 hours';
  delete from public.auth_sessions where expires_at < now();
  return true;
end;
$$;

create or replace function public.signaldesk_invalidate_email_otp(p_email text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.auth_email_otps where email = lower(trim(p_email));
$$;

create or replace function public.signaldesk_verify_email_otp(
  p_email text,
  p_code_hash text,
  p_session_hash text,
  p_session_expires_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_otp public.auth_email_otps%rowtype;
  v_user public.signaldesk_users%rowtype;
begin
  if p_email is null or p_email <> lower(trim(p_email))
     or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_session_hash !~ '^[0-9a-f]{64}$'
     or p_session_expires_at <= now()
     or p_session_expires_at > now() + interval '31 days' then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  select * into v_otp from public.auth_email_otps
    where email = p_email for update;
  if not found or v_otp.expires_at <= now() or v_otp.attempts >= 5 then
    delete from public.auth_email_otps where email = p_email;
    return null;
  end if;

  if v_otp.code_hash <> p_code_hash then
    update public.auth_email_otps set attempts = attempts + 1 where email = p_email;
    return null;
  end if;

  delete from public.auth_email_otps where email = p_email;
  insert into public.signaldesk_users(email)
    values (p_email)
    on conflict (email) do update set updated_at = now()
    returning * into v_user;

  insert into public.auth_sessions(user_id, token_hash, expires_at)
    values (v_user.id, p_session_hash, p_session_expires_at);

  return jsonb_build_object('id', v_user.id, 'email', v_user.email, 'name', v_user.name);
end;
$$;

revoke all on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.signaldesk_invalidate_email_otp(text) from public, anon, authenticated;
revoke all on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) to service_role;
grant execute on function public.signaldesk_invalidate_email_otp(text) to service_role;
grant execute on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) to service_role;

commit;

     or p_session_hash is null or p_session_hash !~ '^[0-9a-f]{64}
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  select * into v_otp from public.auth_email_otps
    where email = p_email for update;
  if not found or v_otp.expires_at <= now() or v_otp.attempts >= 5 then
    delete from public.auth_email_otps where email = p_email;
    return null;
  end if;

  if v_otp.code_hash <> p_code_hash then
    update public.auth_email_otps set attempts = attempts + 1 where email = p_email;
    return null;
  end if;

  delete from public.auth_email_otps where email = p_email;
  insert into public.signaldesk_users(email)
    values (p_email)
    on conflict (email) do update set updated_at = now()
    returning * into v_user;

  insert into public.auth_sessions(user_id, token_hash, expires_at)
    values (v_user.id, p_session_hash, p_session_expires_at);

  return jsonb_build_object('id', v_user.id, 'email', v_user.email, 'name', v_user.name);
end;
$$;

revoke all on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.signaldesk_invalidate_email_otp(text) from public, anon, authenticated;
revoke all on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) to service_role;
grant execute on function public.signaldesk_invalidate_email_otp(text) to service_role;
grant execute on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) to service_role;

commit;
 or p_ip_hash is null
     or p_ip_hash !~ '^[0-9a-f]{64}
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash, 1));

  select created_at into v_last_request
    from public.auth_otp_requests
    where email = p_email
    order by created_at desc limit 1;
  if v_last_request is not null and v_last_request > now() - interval '60 seconds' then
    return false;
  end if;

  select count(*) into v_email_count from public.auth_otp_requests
    where email = p_email and created_at > now() - interval '1 hour';
  select count(*) into v_ip_count from public.auth_otp_requests
    where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if v_email_count >= 5 or v_ip_count >= 20 then
    return false;
  end if;

  insert into public.auth_otp_requests(email, ip_hash) values (p_email, p_ip_hash);
  insert into public.auth_email_otps(email, code_hash, expires_at, attempts, created_at)
    values (p_email, p_code_hash, p_expires_at, 0, now())
    on conflict (email) do update set
      code_hash = excluded.code_hash,
      expires_at = excluded.expires_at,
      attempts = 0,
      created_at = now();

  delete from public.auth_otp_requests where created_at < now() - interval '24 hours';
  delete from public.auth_sessions where expires_at < now();
  return true;
end;
$$;

create or replace function public.signaldesk_invalidate_email_otp(p_email text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.auth_email_otps where email = lower(trim(p_email));
$$;

create or replace function public.signaldesk_verify_email_otp(
  p_email text,
  p_code_hash text,
  p_session_hash text,
  p_session_expires_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_otp public.auth_email_otps%rowtype;
  v_user public.signaldesk_users%rowtype;
begin
  if p_email is null or p_email <> lower(trim(p_email))
     or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_session_hash !~ '^[0-9a-f]{64}$'
     or p_session_expires_at <= now()
     or p_session_expires_at > now() + interval '31 days' then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  select * into v_otp from public.auth_email_otps
    where email = p_email for update;
  if not found or v_otp.expires_at <= now() or v_otp.attempts >= 5 then
    delete from public.auth_email_otps where email = p_email;
    return null;
  end if;

  if v_otp.code_hash <> p_code_hash then
    update public.auth_email_otps set attempts = attempts + 1 where email = p_email;
    return null;
  end if;

  delete from public.auth_email_otps where email = p_email;
  insert into public.signaldesk_users(email)
    values (p_email)
    on conflict (email) do update set updated_at = now()
    returning * into v_user;

  insert into public.auth_sessions(user_id, token_hash, expires_at)
    values (v_user.id, p_session_hash, p_session_expires_at);

  return jsonb_build_object('id', v_user.id, 'email', v_user.email, 'name', v_user.name);
end;
$$;

revoke all on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.signaldesk_invalidate_email_otp(text) from public, anon, authenticated;
revoke all on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) to service_role;
grant execute on function public.signaldesk_invalidate_email_otp(text) to service_role;
grant execute on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) to service_role;

commit;
 or p_expires_at is null
     or p_expires_at <= now() or p_expires_at > now() + interval '15 minutes' then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash, 1));

  select created_at into v_last_request
    from public.auth_otp_requests
    where email = p_email
    order by created_at desc limit 1;
  if v_last_request is not null and v_last_request > now() - interval '60 seconds' then
    return false;
  end if;

  select count(*) into v_email_count from public.auth_otp_requests
    where email = p_email and created_at > now() - interval '1 hour';
  select count(*) into v_ip_count from public.auth_otp_requests
    where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if v_email_count >= 5 or v_ip_count >= 20 then
    return false;
  end if;

  insert into public.auth_otp_requests(email, ip_hash) values (p_email, p_ip_hash);
  insert into public.auth_email_otps(email, code_hash, expires_at, attempts, created_at)
    values (p_email, p_code_hash, p_expires_at, 0, now())
    on conflict (email) do update set
      code_hash = excluded.code_hash,
      expires_at = excluded.expires_at,
      attempts = 0,
      created_at = now();

  delete from public.auth_otp_requests where created_at < now() - interval '24 hours';
  delete from public.auth_sessions where expires_at < now();
  return true;
end;
$$;

create or replace function public.signaldesk_invalidate_email_otp(p_email text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.auth_email_otps where email = lower(trim(p_email));
$$;

create or replace function public.signaldesk_verify_email_otp(
  p_email text,
  p_code_hash text,
  p_session_hash text,
  p_session_expires_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_otp public.auth_email_otps%rowtype;
  v_user public.signaldesk_users%rowtype;
begin
  if p_email is null or p_email <> lower(trim(p_email))
     or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_session_hash !~ '^[0-9a-f]{64}$'
     or p_session_expires_at <= now()
     or p_session_expires_at > now() + interval '31 days' then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  select * into v_otp from public.auth_email_otps
    where email = p_email for update;
  if not found or v_otp.expires_at <= now() or v_otp.attempts >= 5 then
    delete from public.auth_email_otps where email = p_email;
    return null;
  end if;

  if v_otp.code_hash <> p_code_hash then
    update public.auth_email_otps set attempts = attempts + 1 where email = p_email;
    return null;
  end if;

  delete from public.auth_email_otps where email = p_email;
  insert into public.signaldesk_users(email)
    values (p_email)
    on conflict (email) do update set updated_at = now()
    returning * into v_user;

  insert into public.auth_sessions(user_id, token_hash, expires_at)
    values (v_user.id, p_session_hash, p_session_expires_at);

  return jsonb_build_object('id', v_user.id, 'email', v_user.email, 'name', v_user.name);
end;
$$;

revoke all on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.signaldesk_invalidate_email_otp(text) from public, anon, authenticated;
revoke all on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) to service_role;
grant execute on function public.signaldesk_invalidate_email_otp(text) to service_role;
grant execute on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) to service_role;

commit;

     or p_session_expires_at is null or p_session_expires_at <= now()
     or p_session_expires_at > now() + interval '31 days' then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  select * into v_otp from public.auth_email_otps
    where email = p_email for update;
  if not found or v_otp.expires_at <= now() or v_otp.attempts >= 5 then
    delete from public.auth_email_otps where email = p_email;
    return null;
  end if;

  if v_otp.code_hash <> p_code_hash then
    update public.auth_email_otps set attempts = attempts + 1 where email = p_email;
    return null;
  end if;

  delete from public.auth_email_otps where email = p_email;
  insert into public.signaldesk_users(email)
    values (p_email)
    on conflict (email) do update set updated_at = now()
    returning * into v_user;

  insert into public.auth_sessions(user_id, token_hash, expires_at)
    values (v_user.id, p_session_hash, p_session_expires_at);

  return jsonb_build_object('id', v_user.id, 'email', v_user.email, 'name', v_user.name);
end;
$$;

revoke all on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.signaldesk_invalidate_email_otp(text) from public, anon, authenticated;
revoke all on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) to service_role;
grant execute on function public.signaldesk_invalidate_email_otp(text) to service_role;
grant execute on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) to service_role;

commit;
 or p_ip_hash is null
     or p_ip_hash !~ '^[0-9a-f]{64}
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash, 1));

  select created_at into v_last_request
    from public.auth_otp_requests
    where email = p_email
    order by created_at desc limit 1;
  if v_last_request is not null and v_last_request > now() - interval '60 seconds' then
    return false;
  end if;

  select count(*) into v_email_count from public.auth_otp_requests
    where email = p_email and created_at > now() - interval '1 hour';
  select count(*) into v_ip_count from public.auth_otp_requests
    where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if v_email_count >= 5 or v_ip_count >= 20 then
    return false;
  end if;

  insert into public.auth_otp_requests(email, ip_hash) values (p_email, p_ip_hash);
  insert into public.auth_email_otps(email, code_hash, expires_at, attempts, created_at)
    values (p_email, p_code_hash, p_expires_at, 0, now())
    on conflict (email) do update set
      code_hash = excluded.code_hash,
      expires_at = excluded.expires_at,
      attempts = 0,
      created_at = now();

  delete from public.auth_otp_requests where created_at < now() - interval '24 hours';
  delete from public.auth_sessions where expires_at < now();
  return true;
end;
$$;

create or replace function public.signaldesk_invalidate_email_otp(p_email text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.auth_email_otps where email = lower(trim(p_email));
$$;

create or replace function public.signaldesk_verify_email_otp(
  p_email text,
  p_code_hash text,
  p_session_hash text,
  p_session_expires_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_otp public.auth_email_otps%rowtype;
  v_user public.signaldesk_users%rowtype;
begin
  if p_email is null or p_email <> lower(trim(p_email))
     or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_session_hash !~ '^[0-9a-f]{64}$'
     or p_session_expires_at <= now()
     or p_session_expires_at > now() + interval '31 days' then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  select * into v_otp from public.auth_email_otps
    where email = p_email for update;
  if not found or v_otp.expires_at <= now() or v_otp.attempts >= 5 then
    delete from public.auth_email_otps where email = p_email;
    return null;
  end if;

  if v_otp.code_hash <> p_code_hash then
    update public.auth_email_otps set attempts = attempts + 1 where email = p_email;
    return null;
  end if;

  delete from public.auth_email_otps where email = p_email;
  insert into public.signaldesk_users(email)
    values (p_email)
    on conflict (email) do update set updated_at = now()
    returning * into v_user;

  insert into public.auth_sessions(user_id, token_hash, expires_at)
    values (v_user.id, p_session_hash, p_session_expires_at);

  return jsonb_build_object('id', v_user.id, 'email', v_user.email, 'name', v_user.name);
end;
$$;

revoke all on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.signaldesk_invalidate_email_otp(text) from public, anon, authenticated;
revoke all on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) to service_role;
grant execute on function public.signaldesk_invalidate_email_otp(text) to service_role;
grant execute on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) to service_role;

commit;
 or p_expires_at is null
     or p_expires_at <= now() or p_expires_at > now() + interval '15 minutes' then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_ip_hash, 1));

  select created_at into v_last_request
    from public.auth_otp_requests
    where email = p_email
    order by created_at desc limit 1;
  if v_last_request is not null and v_last_request > now() - interval '60 seconds' then
    return false;
  end if;

  select count(*) into v_email_count from public.auth_otp_requests
    where email = p_email and created_at > now() - interval '1 hour';
  select count(*) into v_ip_count from public.auth_otp_requests
    where ip_hash = p_ip_hash and created_at > now() - interval '1 hour';
  if v_email_count >= 5 or v_ip_count >= 20 then
    return false;
  end if;

  insert into public.auth_otp_requests(email, ip_hash) values (p_email, p_ip_hash);
  insert into public.auth_email_otps(email, code_hash, expires_at, attempts, created_at)
    values (p_email, p_code_hash, p_expires_at, 0, now())
    on conflict (email) do update set
      code_hash = excluded.code_hash,
      expires_at = excluded.expires_at,
      attempts = 0,
      created_at = now();

  delete from public.auth_otp_requests where created_at < now() - interval '24 hours';
  delete from public.auth_sessions where expires_at < now();
  return true;
end;
$$;

create or replace function public.signaldesk_invalidate_email_otp(p_email text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  delete from public.auth_email_otps where email = lower(trim(p_email));
$$;

create or replace function public.signaldesk_verify_email_otp(
  p_email text,
  p_code_hash text,
  p_session_hash text,
  p_session_expires_at timestamptz
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_otp public.auth_email_otps%rowtype;
  v_user public.signaldesk_users%rowtype;
begin
  if p_email is null or p_email <> lower(trim(p_email))
     or p_code_hash !~ '^[0-9a-f]{64}$'
     or p_session_hash !~ '^[0-9a-f]{64}$'
     or p_session_expires_at <= now()
     or p_session_expires_at > now() + interval '31 days' then
    return null;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  select * into v_otp from public.auth_email_otps
    where email = p_email for update;
  if not found or v_otp.expires_at <= now() or v_otp.attempts >= 5 then
    delete from public.auth_email_otps where email = p_email;
    return null;
  end if;

  if v_otp.code_hash <> p_code_hash then
    update public.auth_email_otps set attempts = attempts + 1 where email = p_email;
    return null;
  end if;

  delete from public.auth_email_otps where email = p_email;
  insert into public.signaldesk_users(email)
    values (p_email)
    on conflict (email) do update set updated_at = now()
    returning * into v_user;

  insert into public.auth_sessions(user_id, token_hash, expires_at)
    values (v_user.id, p_session_hash, p_session_expires_at);

  return jsonb_build_object('id', v_user.id, 'email', v_user.email, 'name', v_user.name);
end;
$$;

revoke all on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.signaldesk_invalidate_email_otp(text) from public, anon, authenticated;
revoke all on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.signaldesk_issue_email_otp(text, text, text, timestamptz) to service_role;
grant execute on function public.signaldesk_invalidate_email_otp(text) to service_role;
grant execute on function public.signaldesk_verify_email_otp(text, text, text, timestamptz) to service_role;

commit;

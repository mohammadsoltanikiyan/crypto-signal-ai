# PostgreSQL migration foundation

This directory contains ordered SQL migrations for the independent Node API.
Migrations are intentionally **not** run automatically when the server starts:
apply them through a controlled deployment/migration step after configuring
and backing up the target PostgreSQL database.

## Current slice

`0001_auth_foundation.sql` creates the identity primitives required for the
replacement passwordless email authentication:

- `app_users`: normalized-email uniqueness and constrained roles.
- `email_otp_challenges`: hashed one-time codes, expiry, consumption and
  bounded failed-attempt tracking.
- `app_sessions`: hashed bearer tokens, expiry and server-side revocation.
- `auth_rate_limit_buckets`: database-backed rate-limit counters.

The migration requires PostgreSQL with `gen_random_uuid()` available (built
into supported modern PostgreSQL versions via pgcrypto/core). It does not
store raw OTP codes or session tokens.

## Security invariants for the API implementation

1. Generate OTPs and session tokens with Node's cryptographic random generator.
2. Persist only SHA-256 hashes of OTPs/session tokens; compare hashes in
   constant time where comparison occurs in application code.
3. Consume OTP challenges atomically, enforce expiry and a maximum of 10
   failed attempts, and rate-limit both email and network-origin buckets.
4. Set sessions only in HttpOnly cookies; use Secure in production and
   SameSite=Lax. Revoke server-side on logout.
5. Never trust a user ID supplied by the browser. Resolve identity from the
   validated session on every protected request.
6. Do not log OTPs, cookies, tokens, authorization headers, or provider errors
   containing request configuration.
7. Do not enable guest/demo identity as an authenticated production user.

## Migration order

The existing Convex schema contains these user-scoped application areas:
watchlist, signals, adaptiveWeights, mlModels, paperAccounts, paperPositions,
paperFills, actionLog, systemEvents and aiAnalyses. They must be migrated with
ownership constraints and data validation before Convex is removed. This first
migration does not copy or delete any Convex data and does not change the
current frontend auth flow.

## Required configuration (planned API integration)

- `DATABASE_URL`: PostgreSQL connection string (server-only).
- Email delivery provider credentials: server-only; never use VITE_ variables.
- `AUTH_COOKIE_NAME`: optional cookie name override.
- `AUTH_SESSION_TTL_DAYS`: optional session lifetime override.

No credentials belong in this repository. A database connection, mail sender,
auth routes and end-to-end sign-in are not considered complete until they are
implemented and tested against a real PostgreSQL instance and a real delivery
provider.

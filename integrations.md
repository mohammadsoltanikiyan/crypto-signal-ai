# SignalDesk service integrations

This document describes the integrations used by the current Node.js/PostgreSQL application. The former Convex Actions integration examples are retired and must not be used.

## Primary application backend

- **Runtime:** Node.js native HTTP server with Hono routing.
- **Database:** PostgreSQL accessed through the Supabase PostgREST endpoint.
- **Authentication:** Email one-time codes and hashed sessions managed by the Node API.
- **Configuration:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `AUTH_OTP_SECRET`, and `AUTH_SESSION_SECRET` are server-only variables.
- The browser talks only to the authenticated Node API. No Convex client, action, schema, deployment, or fallback is part of the active application path.

The current PostgreSQL deployment is Supabase-managed. It is independent of Convex, but it is not a self-hosted PostgreSQL deployment.

## Email delivery

Email OTP delivery uses the configured Freebuff email provider through the server-side `FREEBUFF_EMAIL_API_KEY`. Missing configuration fails closed; there is no hard-coded OTP or demo authentication fallback.

## Market data

Exchange market-data adapters use public endpoints for supported venues. No exchange API key is required for the currently wired public market-data paths. The API reports the actual source venue and does not silently substitute another exchange.

## ML and AI research

- ML candidate research is isolated from live scoring and emits `RESEARCH_ONLY` candidates.
- AI provider evaluation is research-only and requires both `AI_RESEARCH_EVAL_ENABLED=true` and `AI_RESEARCH_EVAL_OWNER_APPROVED=true`.
- The ML training HTTP routes, AI signal-analysis route, and adaptive-feedback route remain fail-closed with HTTP 410 while the systems are rebuilt and validated.
- Research history is owner-scoped and read-only through the authenticated research endpoints.
- The three production approvals (ML training/candidate API, ML scoring, and AI analysis) remain DENIED.

## Payments and live execution

Payment-provider flows and real-money exchange execution are not active application capabilities. Paper trading is simulation-only. Do not add credentials or enable external execution as part of this integration map.

## VLY project tooling

The browser shell retains the VLY editor/tooling integration used by the hosted development environment. This is separate from application persistence, authentication, market data, ML/AI research, and Convex. Do not treat the VLY tooling package as a database or backend dependency.

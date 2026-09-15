# Environment & Secret Hygiene — SignalDesk

*Phase 20 prerequisite (mandate §5). No real values are ever written here.*

Real values live ONLY in the platform secret store (Keys / API keys UI) or an
equivalent secret manager. `.env*` files are excluded from every release
artifact by construction (the packager skips all hidden files).

## Server-side variables (Convex actions; never exposed to the browser)

| Variable | Purpose | Scope | Required | Safe example |
|---|---|---|---|---|
| `FREEBUFF_EMAIL_API_KEY` | Email OTP delivery for sign-in (`src/convex/auth/emailOtp.ts`) | server | **yes** for email-OTP auth; app fails safely with a clear, secret-free error if absent | `fb_email_XXXX…` (placeholder) |
| `GROQ_API_KEY` | LLM narrative for the AI-analysis tab | server | no — rule-based narrator fallback is documented behavior | `gsk_XXXX…` (placeholder) |
| `GROQ_MODEL` | Groq model id | server | no (default `llama-3.3-70b-versatile`) | `llama-3.3-70b-versatile` |
| `VLY_APP_NAME` | Display name used inside OTP emails | server | no | `SignalDesk` |

## Frontend-visible configuration

The Convex deployment URL is intentionally **public** — it grants only
authenticated, user-scoped read/write through Convex queries and carries no
secrets. No other client-side configuration exists.

## Explicitly not needed and not allowed

- **No exchange API keys** — all market data uses public endpoints.
- **No trading credentials** — live trading is permanently disabled by design;
  no order endpoints are integrated anywhere in the codebase.

## Historical exposure note (rotation REQUIRED)

The email API key previously lived hardcoded in
`src/convex/auth/emailOtp.ts`. Removing it from source (done in this
remediation) does **not** un-leak it: it existed in past release archives and
platform-synchronized build state. **The credential must be revoked/rotated at
the provider** — that step is external to this repository and belongs to the
project owner.

## Verification

`bun scripts/secret-scan.ts [archive.zip]` scans the source tree and any
release archive for credential-shape patterns and prints file names + counts
only (never values). Exit 0 = clean. This scanner gates the release process
(mandate §39) and currently reports **CLEAN for both source and archive**.

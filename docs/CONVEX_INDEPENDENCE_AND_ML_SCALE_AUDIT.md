# Convex independence and large-scale ML audit

**Audited base:** \`876d523438591d51b39f299b88c0d8de7b5e57af\`

## Findings

- No \`convex/\` or \`src/convex/\` runtime directory exists in the audited tree.
- No direct \`convex\` / \`@convex-dev/*\` dependency, Convex client import, or Convex deployment environment key was found in the runtime source search.
- PostgreSQL persistence currently uses the Supabase PostgREST endpoint and server-only service-role credentials. This is independent of Convex, but is **not** a self-hosted database deployment; replacing Supabase requires a database adapter/migration and deployment change.
- \`legacy_convex_id\` remains as a compatibility/provenance column in SQL. It is not a Convex SDK or runtime dependency.
- CI passed on the audited commit, including PostgreSQL 16 migration/smoke execution, concurrent rate-limit checks, Node API smoke, unit tests, frontend build, and API bundle build.
- ML training and candidate generation routes remain HTTP 410; AI analysis and adaptive feedback remain HTTP 410. The three production approvals remain DENIED in \`docs/RESEARCH_GOVERNANCE.md\`.

## ML scale finding

The existing quote-volume calculation re-summed up to 24 hours of bars for each candidate index. This change adds one-pass rolling precomputation and equivalence tests, including a one-million-row input test.

**Important remaining bottleneck:** \`historicalCandidates\` still slices and re-runs the complete prefix through the signal engine for every bar. That remains approximately quadratic in history length and can dominate one-million-candle research. It is intentionally not replaced with a rolling/truncated window here: EMA/indicator warm-up and structure calculations can change when history is truncated. A correct incremental engine requires parity tests against the current engine over all features and market regimes before replacing the reference implementation.

## Validation boundary

The CI PostgreSQL service proves migrations and SQL smoke behavior against a fresh PostgreSQL 16 instance. It does not prove that the production Supabase project is configured, reachable, backed up, or independently deployable. Those require deployment access and a controlled environment.

The collection workflow is separate. A one-million-candle research result is not accepted until its manifest verifies exactly 200,000 closed candles per target symbol and artifact upload succeeds.

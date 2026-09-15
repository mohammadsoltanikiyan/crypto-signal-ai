import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { Infer, v } from "convex/values";

// default user roles. can add / remove based on the project as needed
export const ROLES = {
  ADMIN: "admin",
  USER: "user",
  MEMBER: "member",
} as const;

export const roleValidator = v.union(
  v.literal(ROLES.ADMIN),
  v.literal(ROLES.USER),
  v.literal(ROLES.MEMBER),
);
export type Role = Infer<typeof roleValidator>;

const schema = defineSchema(
  {
    // default auth tables using convex auth.
    ...authTables, // do not remove or modify

    // the users table is the default users table that is brought in by the authTables
    users: defineTable({
      name: v.optional(v.string()), // name of the user. do not remove
      image: v.optional(v.string()), // image of the user. do not remove
      email: v.optional(v.string()), // email of the user. do not remove
      emailVerificationTime: v.optional(v.number()), // email verification time. do not remove
      isAnonymous: v.optional(v.boolean()), // is the user anonymous. do not remove

      role: v.optional(roleValidator), // role of the user. do not remove
    }).index("email", ["email"]), // index for the email. do not remove or modify

    // add other tables here

    // tableName: defineTable({
    //   ...
    //   // table fields
    // }).index("by_field", ["field"])

    // Per-user watchlist of symbols scanned by the signal engine.
    watchlist: defineTable({
      userId: v.id("users"),
      symbol: v.string(), // e.g. "BTC/USDT" (public symbol, no API keys needed)
      exchange: v.string(), // "binance" | "mexc" | "bybit" | "kucoin" | "okx"
      timeframe: v.string(), // "15m" | "1h" | "4h" | "1d"
      marketType: v.optional(
        v.union(v.literal("SPOT"), v.literal("FUTURES")),
      ), // pre-Phase-2 rows are SPOT by convention (handled in code)
      createdAt: v.number(),
    })
      .index("by_user", ["userId"])
      .index("by_user_symbol", ["userId", "symbol"]),

    // Result of one engine scan for a watchlist symbol.
    // marketType/strategyVersion/weightVersion are optional for backward
    // compatibility with pre-Phase-2 rows (v1 signals, strategy v1.x).
    signals: defineTable({
      userId: v.id("users"),
      symbol: v.string(),
      exchange: v.string(),
      timeframe: v.string(),
      marketType: v.optional(v.union(v.literal("SPOT"), v.literal("FUTURES"))),
      side: v.union(
        v.literal("LONG"),
        v.literal("SHORT"),
        v.literal("NEUTRAL"),
        v.literal("HOLD"),
        v.literal("EXIT"),
      ),
      score: v.number(),
      price: v.number(),
      priceChangePct24h: v.number(),
      rsi: v.number(),
      macdHist: v.number(),
      atrPct: v.number(),
      emaStack: v.union(v.literal("BULL"), v.literal("BEAR"), v.literal("MIXED")),
      probability: v.number(), // heuristic win-probability gate, 0-100 (NOT an ML prob)
      gate: v.union(
        v.literal("PASS"),
        v.literal("WARN"),
        v.literal("BLOCK"),
      ),
      reasons: v.array(v.string()),
      categoryScores: v.array(
        v.object({ category: v.string(), score: v.number() }),
      ),
      strategyVersion: v.optional(v.string()),
      weightVersion: v.optional(v.string()),
      featureVersion: v.optional(v.string()), // feature definitions used (spec §44/47)
      dataQuality: v.optional(v.string()), // JSON DataQualityReport from the Phase 3 gate
      regime: v.optional(v.string()), // Phase 4 regime name (e.g. STRONG_BULL)
      riskVerdict: v.optional(v.union(v.literal("APPROVED"), v.literal("REJECTED"))),
      riskRejects: v.optional(v.array(v.string())), // machine-readable guard codes
      stopLoss: v.optional(v.number()), // planned SL (absolute price)
      takeProfit: v.optional(v.number()), // planned TP1 (absolute price)
      liquidationDistancePct: v.optional(v.number()), // futures only
      // Master Phase 13: risk-plan analytics persisted with the signal.
      riskVersion: v.optional(v.string()), // risk engine version at scan time
      riskScore: v.optional(v.number()), // Risk Quality Score 0..100 (null = n/a)
      riskBand: v.optional(v.string()), // STRONG / ACCEPTABLE / WEAK / UNACCEPTABLE
      riskRewardNet: v.optional(v.number()), // cost-aware R:R of the plan
      stopBasis: v.optional(v.string()), // structure / atr / fallback-prior
      unavailable: v.optional(v.array(v.string())), // futures metrics excluded, with reasons
      basisPct: v.optional(v.number()),
      mlModelVersion: v.optional(v.string()), // Phase 7: model behind the probability, when ML-gated
      feedback: v.optional(
        v.union(v.literal("win"), v.literal("loss")),
      ), // win/loss feedback feeding adaptive weights
      createdAt: v.number(),
    })
      .index("by_user_created", ["userId", "createdAt"])
      .index("by_user_symbol", ["userId", "symbol"])
      // P14-2 (baseline §9): newest-signal-per-scope lookups walk this index
      // newest-first with a bounded take, instead of collecting every signal
      // for the symbol and sorting in JS.
      .index("by_user_symbol_time", ["userId", "symbol", "createdAt"]),

    // Adaptive scoring: per symbol + category win/loss feedback (like the bot's
    // adaptive_weights.json). Categories with better historical outcomes get
    // higher weight in future scans.
    adaptiveWeights: defineTable({
      userId: v.id("users"),
      symbol: v.string(),
      exchange: v.string(),
      marketType: v.optional(v.union(v.literal("SPOT"), v.literal("FUTURES"))), // pre-Phase-2 rows = SPOT
      category: v.string(), // market-specific category set (see src/engine/weightConfig.ts)
      wins: v.number(),
      losses: v.number(),
      lastUpdatedAt: v.optional(v.number()), // Phase 8: time-decay anchor (ms); legacy rows grandfathered fresh
    }).index("by_user_symbol", ["userId", "symbol", "exchange", "category"]),

    // ML model registry (spec §43): every trained model is appended, never
    // overwritten. Reproducibility: features + labeling + backtest + model
    // versions, split boundaries, and full metrics are all recorded.
    mlModels: defineTable({
      userId: v.id("users"),
      symbol: v.string(),
      exchange: v.string(),
      timeframe: v.string(),
      marketType: v.union(v.literal("SPOT"), v.literal("FUTURES")),
      modelVersion: v.string(),
      algorithm: v.string(),
      featureVersion: v.string(),
      labelingVersion: v.string(),
      datasetReport: v.any(),
      trainConfig: v.any(),
      trainRows: v.number(),
      validationRows: v.number(),
      purgedRows: v.number(),
      embargoBars: v.number(),
      validationFraction: v.number(),
      threshold: v.number(),
      // Pre-Phase-20 P: OutOfSampleMetrics shape (typed — scored at the gate).
      metrics: v.object({
        rocAuc: v.union(v.number(), v.null()),
        prAuc: v.union(v.number(), v.null()),
        brier: v.union(v.number(), v.null()),
        precisionRecallF1: v.object({
          precision: v.union(v.number(), v.null()),
          recall: v.union(v.number(), v.null()),
          f1: v.union(v.number(), v.null()),
        }),
        confusion: v.object({
          tp: v.number(),
          fp: v.number(),
          tn: v.number(),
          fn: v.number(),
        }),
        calibrationBins: v.array(
          v.object({
            binLow: v.number(),
            binHigh: v.number(),
            count: v.number(),
            meanPredicted: v.number(),
            empiricalRate: v.number(),
          }),
        ),
      }),
      classBalance: v.object({
        positives: v.number(),
        negatives: v.number(),
        positiveRate: v.union(v.number(), v.null()),
      }),
      // Phase 7: full reproducibility artifact (spec §43/§44/§48)
      selectedFeatures: v.optional(v.array(v.string())),
      // Pre-Phase-20 P: scoring-critical — typed (Standardizer: { mean, std }).
      standardizer: v.optional(
        v.object({ mean: v.array(v.number()), std: v.array(v.number()) }),
      ),
      modelWeights: v.optional(v.array(v.number())),
      modelBias: v.optional(v.number()),
      calibration: v.optional(
        v.union(
          v.object({
            calibrationVersion: v.string(),
            status: v.union(v.literal("APPLIED"), v.literal("NOT_JUSTIFIED")),
            a: v.union(v.number(), v.null()),
            b: v.union(v.number(), v.null()),
            reason: v.union(v.string(), v.null()),
            oofBrierBefore: v.union(v.number(), v.null()),
            oofBrierAfter: v.union(v.number(), v.null()),
          }),
          v.null(), // explicitly "not applied" — distinct from absent
        ),
      ), // PlattCalibration or null (typed per Pre-Phase-20 P)
      walkForward: v.optional(v.any()), // WalkForwardOutcome (APPLIED or NOT_JUSTIFIED + reason)
      // Pre-Phase-20 G/H: explicit validation status — NOT_VALIDATED (no
      // out-of-sample evidence worth the name) / ADVISORY (some OOS evidence,
      // below the validated bar) / VALIDATED (purged walk-forward applied with
      // meaningful AUC + sample). Absent on pre-gate artifacts ⇒ read as
      // NOT_VALIDATED (see effectiveValidationStatus in ml.ts).
      validationStatus: v.optional(
        v.union(v.literal("NOT_VALIDATED"), v.literal("ADVISORY"), v.literal("VALIDATED")),
      ),
      trainedAt: v.number(),
    })
      .index("by_user", ["userId"])
      // Latest-model lookups: model selection is per (user, symbol, exchange,
      // timeframe, marketType); .order("desc") on this index returns the
      // newest first (documents are ordered by insertion within identical
      // field values, so the newest-trained model comes first).
      .index("by_scope", ["userId", "symbol", "exchange", "timeframe", "marketType"]),

    // Phase 9: paper-trading account — one per user + marketType. cashQuote is
    // REALIZED equity only (fees/funding-inclusive); unrealized is computed live
    // from open positions and never stored as equity.
    paperAccounts: defineTable({
      userId: v.id("users"),
      marketType: v.union(v.literal("SPOT"), v.literal("FUTURES")),
      cashQuote: v.number(),
      startingEquity: v.number(),
      // Futures: max leverage accepted on this account (1..20).
      leverageCap: v.optional(v.number()),
      createdAt: v.number(),
    })
      .index("by_user", ["userId"])
      .index("by_user_market", ["userId", "marketType"]),

    // Phase 9: one paper position. Entry uses the shared labeling.ts fill
    // convention (adverse slippage); settlement reuses checkBarrier so paper
    // fills and backtests can never diverge. signalId is optional — entries
    // may come from a scanned signal or a manual decision.
    paperPositions: defineTable({
      userId: v.id("users"),
      accountId: v.id("paperAccounts"),
      symbol: v.string(),
      exchange: v.string(),
      timeframe: v.string(),
      marketType: v.union(v.literal("SPOT"), v.literal("FUTURES")),
      signalId: v.optional(v.id("signals")),
      side: v.union(v.literal("LONG"), v.literal("SHORT")),
      status: v.union(v.literal("OPEN"), v.literal("CLOSED")),
      entryPrice: v.number(), // fill incl. adverse slippage
      qty: v.number(),
      notional: v.number(),
      marginReq: v.number(),
      leverage: v.number(),
      stopLoss: v.number(),
      takeProfit: v.number(),
      maxHoldingBars: v.number(),
      barMs: v.number(),
      entryTime: v.number(), // ms anchor; settlement starts strictly after
      feesPct: v.number(),
      slippagePct: v.number(),
      version: v.string(), // PAPER_VERSION at entry
      riskVersion: v.optional(v.string()), // Master Phase 13: risk engine at entry
      usedPriorLevels: v.optional(v.boolean()),
      // Master Phase 15: execution realism + reproducibility stamps.
      entrySlippagePct: v.optional(v.number()), // applied one-way entry slippage (size-aware)
      entryVolumeRefPct: v.optional(v.number()), // order notional / 24h ADV (null = ADV unknown)
      slippageNote: v.optional(v.string()), // execution disclosure (fallback/cap)
      fundingPctPer8h: v.optional(v.number()), // real rate at entry; 0/absent = not modeled
      strategyVersion: v.optional(v.string()), // scoring engine version at entry
      mlModelVersion: v.optional(v.string()), // validated model that gated the origin signal, if any
      // Master Phase 16: cluster identity + concentration-guard audit.
      baseAsset: v.optional(v.string()), // parsed base asset (correlation clustering)
      quoteAsset: v.optional(v.string()), // parsed quote asset
      corrVersion: v.optional(v.string()), // correlation-prior version at entry
      // Live mark from the latest settle pass (open positions only).
      markPrice: v.optional(v.number()),
      unrealizedPnlQuote: v.optional(v.number()),
      // Settlement results (written when CLOSED).
      outcome: v.optional(
        v.union(
          v.literal("TP"),
          v.literal("SL"),
          v.literal("TIME"),
          v.literal("MANUAL"),
        ),
      ),
      exitTime: v.optional(v.number()),
      exitPrice: v.optional(v.number()),
      grossReturnPct: v.optional(v.number()),
      netReturnPct: v.optional(v.number()),
      mfePct: v.optional(v.number()),
      maePct: v.optional(v.number()),
      barsHeld: v.optional(v.number()),
      feesQuote: v.optional(v.number()),
      fundingPaid: v.optional(v.number()),
      exitSlippagePct: v.optional(v.number()), // M15: applied one-way exit slippage
      pnlQuote: v.optional(v.number()),
      closedAt: v.optional(v.number()),
    })
      .index("by_account", ["accountId"])
      .index("by_account_status", ["accountId", "status"]),

    // Master Phase 15: append-only fill ledger — one row per simulated fill
    // (ENTRY on open; EXIT on TP/SL/TIME settlement and manual close). Order
    // lifecycle is first-class: every fill records its own price, slippage,
    // fees, and volume reference for audit.
    paperFills: defineTable({
      userId: v.id("users"),
      positionId: v.id("paperPositions"),
      accountId: v.id("paperAccounts"),
      kind: v.union(v.literal("ENTRY"), v.literal("EXIT")),
      side: v.union(v.literal("LONG"), v.literal("SHORT")),
      symbol: v.string(),
      marketType: v.union(v.literal("SPOT"), v.literal("FUTURES")),
      qty: v.number(),
      price: v.number(), // raw price at the fill
      fillPrice: v.number(), // after adverse slippage
      notionalQuote: v.number(),
      feesQuote: v.number(), // one-way fee on this fill
      slippagePct: v.number(), // applied one-way slippage
      volumeRefPct: v.optional(v.number()), // notional / 24h ADV (null = unknown)
      fundingQuote: v.optional(v.number()), // EXIT only: net funding over the hold
      outcome: v.optional(v.string()), // EXIT: TP / SL / TIME / MANUAL
      createdAt: v.number(),
    }).index("by_position", ["positionId"]),

    // S2: per-user rate-limit ledger for cost-bearing actions (scans, AI,
    // training). Rows are append-only; helpers count rows inside the window.
    actionLog: defineTable({
      userId: v.id("users"),
      kind: v.string(), // "scan_all" | "scan_one" | "ai_analysis" | "train_model"
      createdAt: v.number(),
    }).index("by_user_kind_time", ["userId", "kind", "createdAt"]),

    // Phase 11 (T9): per-user system-event ledger — one row per cost-bearing
    // action outcome (ok/failed, duration, scope). Append-only; retention is
    // enforced by the writer (prune oldest to RETENTION_MAX_EVENTS).
    systemEvents: defineTable({
      userId: v.id("users"),
      kind: v.string(), // same vocabulary as the rate-limit kinds + paper events
      ok: v.boolean(),
      durationMs: v.optional(v.number()),
      scope: v.optional(v.string()), // short context, e.g. "binance BTC/USDT 1h SPOT"
      detail: v.optional(v.string()), // truncated error/note (bounded server-side)
      createdAt: v.number(),
    })
      .index("by_user_time", ["userId", "createdAt"])
      .index("by_user_kind_time", ["userId", "kind", "createdAt"]),

    // Groq-generated narrative analysis for a symbol, keyed on the user.
    aiAnalyses: defineTable({
      userId: v.id("users"),
      symbol: v.string(),
      exchange: v.string(),
      timeframe: v.string(),
      marketType: v.optional(v.union(v.literal("SPOT"), v.literal("FUTURES"))), // pre-Phase-2 rows = SPOT
      summary: v.string(), // markdown-ish narrative from the LLM
      model: v.string(),
      createdAt: v.number(),
    }).index("by_user_symbol", ["userId", "symbol"]),
  },
  {
    // Phase 13 (T10/S3 closure): validation enabled after the full write-path
    // audit (Phase 12 P12-1..P12-4) confirmed every insert/patch in the
    // codebase matches its table's validator. Convex validates WRITES only,
    // so historical documents are untouched; app-table writers pass Convex
    // validators by construction, and the auth tables are written by
    // @convex-dev/auth against these same authTables definitions.
    schemaValidation: true,
  },
);

export default schema;

import { describe, expect, test } from "bun:test";
import { auditConvexIndependence } from "./architecture-audit";

const cleanManifest = JSON.stringify({ dependencies: { hono: "1.0.0" }, devDependencies: {} });

describe("Convex independence audit", () => {
  test("accepts a source tree without Convex runtime coupling", () => {
    expect(auditConvexIndependence([
      { path: "server/app.ts", content: 'import { Hono } from "hono";' },
      { path: "src/main.tsx", content: "export const app = true;" },
    ], cleanManifest)).toEqual([]);
  });

  test("rejects direct and scoped Convex dependencies", () => {
    const manifest = JSON.stringify({ dependencies: { convex: "1.0.0", "@convex-dev/auth": "1.0.0" } });
    expect(auditConvexIndependence([], manifest)).toEqual([
      "package.json: Convex dependency @convex-dev/auth",
      "package.json: Convex dependency convex",
    ]);
  });

  test("rejects runtime imports, client configuration, and legacy runtime directories", () => {
    expect(auditConvexIndependence([
      { path: "src/convex/client.ts", content: "export {};" },
      { path: "src/data.ts", content: 'import { ConvexReactClient } from "convex/react";' },
      { path: "server/config.ts", content: "const url = process.env.CONVEX_DEPLOYMENT;" },
    ], cleanManifest)).toEqual([
      "server/config.ts: Convex client/deployment configuration",
      "src/convex/client.ts: legacy Convex runtime directory",
      "src/data.ts: Convex client/deployment configuration",
      "src/data.ts: Convex runtime import",
    ]);
  });

  test("does not mistake legacy migration identifiers in SQL for runtime coupling", () => {
    expect(auditConvexIndependence([
      { path: "server/migrations/002_user_data.sql", content: "legacy_convex_id text unique" },
    ], cleanManifest)).toEqual([]);
  });
});

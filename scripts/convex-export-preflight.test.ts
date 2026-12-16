import { describe, expect, test } from "bun:test";
import { inspectTableLines } from "./convex-export-preflight";

describe("Convex export preflight", () => {
  test("counts valid documents and preserves millisecond creation times", () => {
    const report = inspectTableLines("watchlist", [
      JSON.stringify({ _id: "watchlist:1", _creationTime: 1760000000123, userId: "users:1" }),
    ]);
    expect(report.count).toBe(1);
    expect(report.invalidDocuments).toBe(0);
    expect(report.duplicateIds).toBe(0);
  });

  test("rejects malformed rows and missing Convex metadata", () => {
    const report = inspectTableLines("signals", [
      "{not-json",
      JSON.stringify({ _id: "signals:1" }),
    ]);
    expect(report.invalidDocuments).toBe(2);
  });

  test("detects duplicate IDs without exposing document contents", () => {
    const row = JSON.stringify({ _id: "users:1", _creationTime: 1760000000000, isAnonymous: true });
    const report = inspectTableLines("users", [row, row]);
    expect(report.duplicateIds).toBe(1);
    expect(report.anonymousUsers).toBe(2);
    expect(JSON.stringify(report)).not.toContain("users:1");
  });
});

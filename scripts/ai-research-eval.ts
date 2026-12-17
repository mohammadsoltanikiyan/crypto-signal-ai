import { readFile } from "node:fs/promises";
import {
  generateGroundedAiAnalysis,
  parseGroundedAiAnalysis,
  validateGroundedSignalContext,
  type GroundedSignalContext,
} from "../server/ai-analysis";

// Research-only provider evaluation. It does not expose an HTTP endpoint,
// persist analysis, change production AI gates, or connect to signal scoring.
async function main() {
  const inputPath = process.argv[2];
  if (!inputPath) throw new Error("Usage: bun run ai:research-eval <signal-context.json> [previous-analysis.json]");
  const context = validateGroundedSignalContext(
    JSON.parse(await readFile(inputPath, "utf8")) as GroundedSignalContext,
  );
  const previousPath = process.argv[3];
  const previous = previousPath
    ? parseGroundedAiAnalysis(await readFile(previousPath, "utf8"))
    : undefined;
  const result = await generateGroundedAiAnalysis(
    context,
    process.env,
    "research",
    previous,
  );
  console.log(JSON.stringify({
    mode: "RESEARCH_ONLY",
    provider: result.provider,
    model: result.model,
    promptVersion: result.promptVersion,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    qualityAudit: result.qualityAudit,
    analysis: result.analysis,
    productionAiActivation: "UNCHANGED",
    signalScoringIntegration: "UNCHANGED",
  }, null, 2));
}

main().catch(error => {
  console.error(`[ai-research-eval] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});

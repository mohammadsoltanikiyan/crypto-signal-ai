// Throwaway parity diagnostic — reports per-feature max |diff| vs engine.
import { computeFeatures, FEATURE_NAMES } from "../../src/engine/features";
import { buildFeatureMatrix } from "../../src/engine/research/phase21";
import { mulberry32 } from "../../src/engine/research/phase21";
import type { Candle } from "../../src/engine/indicators";

function synth(n: number, seed: number): Candle[] {
  const rng = mulberry32(seed);
  const out: Candle[] = [];
  let price = 100;
  let t = 1_700_000_000_000;
  let drift = 0.0003;
  for (let i = 0; i < n; i++) {
    if (i % 200 === 0) drift = (rng() - 0.5) * 0.002;
    const ret = drift + (rng() - 0.5) * 0.02;
    const open = price;
    const close = price * (1 + ret);
    const hi = Math.max(open, close) * (1 + rng() * 0.008);
    const lo = Math.min(open, close) * (1 - rng() * 0.008);
    out.push({ time: t, open, high: hi, low: lo, close, volume: 50 + rng() * 100 });
    price = close;
    t += 86_400_000;
  }
  return out;
}

const series = synth(320, 20260916);
const m = buildFeatureMatrix(series);
const maxDiff = new Array(FEATURE_NAMES.length).fill(0);
const worstBar = new Array(FEATURE_NAMES.length).fill(-1);
for (let i = 61; i < series.length; i++) {
  const fs = computeFeatures(series.slice(0, i + 1));
  if (!fs) continue;
  FEATURE_NAMES.forEach((name, j) => {
    const d = Math.abs(m.rows[i]![j]! - fs.values[name]);
    if (d > maxDiff[j]) { maxDiff[j] = d; worstBar[j] = i; }
  });
}
FEATURE_NAMES.forEach((name, j) => {
  if (maxDiff[j] > 1e-9) console.log(`DRIFT ${name}: max ${maxDiff[j].toExponential(3)} at bar ${worstBar[j]}`);
  else console.log(`ok    ${name}`);
});

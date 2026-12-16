import { ema } from "@/engine/indicators";
import type { Candle } from "@/engine/indicators";
import { chartScale } from "@/engine/terminal";
import { fmtPrice } from "./format";

const CHART_W = 760;
const CHART_H = 230;
const VOLUME_H = 38;

interface MarketChartProps {
  candles: Candle[];
  timeframe: string;
  marketType: string;
  stopLoss?: number | null;
  takeProfit?: number | null;
  className?: string;
}

/**
 * Candle chart for the market terminal: green up candles, red down candles,
 * subdued directional volume, gold EMA21, blue dashed VWAP and labeled SL/TP
 * levels. Deterministic SVG from props, so it is render-safe and resizes with
 * its container.
 */
export function MarketChart({
  candles,
  timeframe,
  marketType,
  stopLoss,
  takeProfit,
  className,
}: MarketChartProps) {
  const closes = candles.map((c) => c.close);
  const emaVals = ema(closes, 21);
  const emaPad = candles.length - emaVals.length;
  // Session VWAP computed from the same candle slice.
  const vwapVals: (number | null)[] = [];
  {
    let pv = 0;
    let vol = 0;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i]!;
      const typical = (c.high + c.low + c.close) / 3;
      pv += typical * c.volume;
      vol += c.volume;
      vwapVals.push(vol > 0 ? pv / vol : null);
    }
  }
  const sl = stopLoss ?? NaN;
  const tp = takeProfit ?? NaN;
  const scale = chartScale(candles, [...emaVals, ...vwapVals], [sl, tp], CHART_W, CHART_H);
  if (!scale || candles.length === 0) {
    return (
      <p className="py-10 text-center text-xs text-muted-foreground">
        No chart data for this instrument.
      </p>
    );
  }

  const maxVol = Math.max(...candles.map((c) => c.volume), 1e-9);
  const bodyW = Math.max(1, scale.band * 0.6);
  const line = (vals: (number | null)[]) =>
    vals
      .map((v, i) =>
        v != null && Number.isFinite(v)
          ? `${scale.x(i).toFixed(1)},${scale.y(v).toFixed(1)}`
          : null,
      )
      .filter((p): p is string => p != null)
      .join(" ");
  const emaPts = line(
    candles.map((_, i) => (i - emaPad >= 0 ? (emaVals[i - emaPad] ?? null) : null)),
  );
  const vwapPts = line(vwapVals);

  return (
    <div className={className}>
      <div className="rounded-lg border border-border/80 bg-background/60 p-2 sm:p-3">
        <svg
          viewBox={`0 0 ${CHART_W} ${CHART_H + VOLUME_H + 18}`}
          className="w-full select-none"
          role="img"
          aria-label={`Candlestick chart for ${timeframe} ${marketType} with EMA21, VWAP and risk levels`}
        >
          {[0, 1, 2, 3, 4].map((i) => {
            const price = scale.max - ((scale.max - scale.min) * i) / 4;
            const yy = scale.y(price);
            return (
              <g key={i}>
                <line
                  x1="0"
                  x2={CHART_W}
                  y1={yy}
                  y2={yy}
                  className="stroke-border"
                  strokeOpacity={0.55}
                  strokeWidth={1}
                />
                <text
                  x={CHART_W - 4}
                  y={yy - 4}
                  textAnchor="end"
                  className="fill-faint font-mono"
                  fontSize={10}
                >
                  {fmtPrice(price)}
                </text>
              </g>
            );
          })}

          {candles.map((c, i) => {
            const vh = (c.volume / maxVol) * VOLUME_H;
            return (
              <rect
                key={`v${i}`}
                x={scale.x(i) - bodyW / 2}
                y={CHART_H + VOLUME_H - vh}
                width={bodyW}
                height={vh}
                className={c.close >= c.open ? "fill-gate-pass/20" : "fill-gate-block/20"}
              />
            );
          })}

          {candles.map((c, i) => {
            const up = c.close >= c.open;
            const yO = scale.y(c.open);
            const yC = scale.y(c.close);
            return (
              <g key={i}>
                <line
                  x1={scale.x(i)}
                  x2={scale.x(i)}
                  y1={scale.y(c.high)}
                  y2={scale.y(c.low)}
                  className={up ? "stroke-gate-pass/75" : "stroke-gate-block/75"}
                  strokeWidth={1}
                />
                <rect
                  x={scale.x(i) - bodyW / 2}
                  y={Math.min(yO, yC)}
                  width={bodyW}
                  height={Math.max(1, Math.abs(yC - yO))}
                  className={up ? "fill-gate-pass/60" : "fill-gate-block/60"}
                />
              </g>
            );
          })}

          {emaPts && (
            <polyline
              points={emaPts}
              fill="none"
              className="stroke-primary"
              strokeWidth={1.5}
              strokeOpacity={0.9}
            />
          )}
          {vwapPts && (
            <polyline
              points={vwapPts}
              fill="none"
              className="stroke-info"
              strokeWidth={1.4}
              strokeOpacity={0.85}
              strokeDasharray="4 3"
            />
          )}

          {Number.isFinite(sl) && (
            <>
              <line
                x1={0}
                x2={CHART_W}
                y1={scale.y(sl)}
                y2={scale.y(sl)}
                className="stroke-gate-block"
                strokeWidth={1}
                strokeDasharray="6 4"
              />
              <text
                x={4}
                y={scale.y(sl) - 3}
                className="fill-gate-block font-mono font-semibold"
                fontSize={9}
              >
                SL {fmtPrice(sl)}
              </text>
            </>
          )}
          {Number.isFinite(tp) && (
            <>
              <line
                x1={0}
                x2={CHART_W}
                y1={scale.y(tp)}
                y2={scale.y(tp)}
                className="stroke-gate-pass"
                strokeWidth={1}
                strokeDasharray="6 4"
              />
              <text
                x={4}
                y={scale.y(tp) - 3}
                className="fill-gate-pass font-mono font-semibold"
                fontSize={9}
              >
                TP {fmtPrice(tp)}
              </text>
            </>
          )}

          <text
            x={2}
            y={CHART_H + VOLUME_H + 12}
            className="fill-faint font-mono"
            fontSize={9}
          >
            {candles.length} bars · {timeframe} · {marketType}
          </text>
        </svg>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded bg-primary" /> EMA21
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded border-t border-dashed border-info" /> VWAP
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded border-t border-dashed border-gate-block" /> Stop loss
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded border-t border-dashed border-gate-pass" /> Target
          </span>
        </div>
      </div>
    </div>
  );
}

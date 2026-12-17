import { describe, expect, test } from "bun:test";
import { computeFeatures, FEATURE_NAMES } from "../features";
import type { Candle } from "../indicators";
import { buildDataset } from "./dataset";
import type { StrategySignal } from "../labeling";

function series(n:number):Candle[]{
  let p=100;
  return Array.from({length:n},(_,i)=>{
    const open=p,close=p+Math.sin(i*.19)*.7+.04;
    p=close;
    return {time:(i+1)*900_000,open,high:Math.max(open,close)+.3,low:Math.min(open,close)-.25,close,volume:1000+(i%13)*40};
  });
}

describe("incremental dataset feature snapshots",()=>{
  test("dataset rows equal legacy computeFeatures at each decision index",()=>{
    const candles=series(240);
    const signals:StrategySignal[]=[70,95,120,145,170,195,210].map(index=>({index,side:"LONG"}));
    const data=buildDataset(candles,signals,{
      tpPct:.03,slPct:.02,maxHoldingBars:5,feesPct:.0004,slippagePct:.0002,intrabarAssumption:"pessimistic"
    });
    expect(data.report.droppedInvalidCandles).toBe(0);
    for(const row of data.rows){
      const legacy=computeFeatures(candles.slice(0,row.signalIndex+1));
      expect(legacy).not.toBeNull();
      if(!legacy)continue;
      for(let j=0;j<FEATURE_NAMES.length;j++){
        expect(Math.abs(row.x[j]!-legacy.values[FEATURE_NAMES[j]!] )).toBeLessThan(1e-7);
      }
    }
    expect(data.report.built).toBeGreaterThan(0);
  });
});

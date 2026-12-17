import { describe, expect, test } from "bun:test";
import { computeFeatures, FEATURE_NAMES } from "./features";
import { IncrementalFeatureEngine } from "./incrementalFeatures";
import type { Candle } from "./indicators";

function fixture(n:number, offset=0):Candle[]{
  let p=100;
  return Array.from({length:n},(_,i)=>{
    const j=i+offset, open=p, close=p+Math.sin(j*.17)*.8+Math.cos(j*.037)*.25+.03;
    p=close;
    return {time:(j+1)*900_000,open,high:Math.max(open,close)+.2+(j%5)*.03,
      low:Math.min(open,close)-.18-(j%7)*.02,close,volume:800+(j%19)*37};
  });
}

describe("streaming incremental feature equivalence",()=>{
  test("matches the legacy point-in-time vector at every bar",()=>{
    const rows=fixture(800), engine=new IncrementalFeatureEngine();
    for(let i=0;i<rows.length;i++){
      const actual=engine.push(rows[i]!);
      const expected=computeFeatures(rows.slice(0,i+1));
      expect(actual===null).toBe(expected===null);
      if(!actual||!expected)continue;
      expect(actual.timestamp).toBe(expected.timestamp);
      expect(actual.candleCount).toBe(expected.candleCount);
      for(const name of FEATURE_NAMES){
        const delta=Math.abs(actual.values[name]-expected.values[name]);
        if(delta>=1e-7) throw new Error(`bar=${i} feature=${name} actual=${actual.values[name]} expected=${expected.values[name]} delta=${delta}`);
      }
    }
  });

  test("reset creates a clean independent stream after a gap",()=>{
    const engine=new IncrementalFeatureEngine();
    for(const c of fixture(90))engine.push(c);
    engine.reset();
    const rows=fixture(100,1000);
    for(let i=0;i<rows.length;i++){
      const actual=engine.push(rows[i]!);
      const expected=computeFeatures(rows.slice(0,i+1));
      if(!actual||!expected){expect(actual).toBeNull();expect(expected).toBeNull();continue;}
      for(const name of FEATURE_NAMES){const delta=Math.abs(actual.values[name]-expected.values[name]);if(delta>=1e-7)throw new Error(`reset bar=${i} feature=${name} actual=${actual.values[name]} expected=${expected.values[name]} delta=${delta}`);}
    }
  });

  test("rejects out-of-order bars",()=>{
    const engine=new IncrementalFeatureEngine();
    engine.push(fixture(1)[0]!);
    expect(()=>engine.push({...fixture(1)[0]!,time:1})).toThrow("NON_MONOTONIC_CANDLE");
  });
});

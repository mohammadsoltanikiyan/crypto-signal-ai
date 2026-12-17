import { describe, expect, test } from "bun:test";
import type { Candle } from "../indicators";
import { runSpotScan } from "../spotEngine";
import { runFuturesScan } from "../futuresEngine";
import { unavailable } from "../derivatives";
import { buildQuoteVolume24hSeries, historicalCandidates } from "./pipeline";

function data(n:number):Candle[]{
  let p=100;
  return Array.from({length:n},(_,i)=>{
    const open=p,close=p+Math.sin(i*.17)*.8+Math.cos(i*.037)*.25+.03;
    p=close;
    return {time:(i+1)*900_000,open,high:Math.max(open,close)+.2+(i%5)*.03,
      low:Math.min(open,close)-.18-(i%7)*.02,close,volume:800+(i%19)*37};
  });
}
const NOW=1_700_000_000_000;

describe("incremental historical candidate engine parity",()=>{
  test("SPOT candidate indices and sides match the full-prefix engine",()=>{
    const candles=data(900),opts={marketType:"SPOT" as const,exchange:"BINANCE",symbol:"BTC/USDT",timeframe:"15m",barMs:900_000};
    const actual=historicalCandidates(opts,candles),qv=buildQuoteVolume24hSeries(candles,opts.barMs),expected:{index:number;side:"LONG"}[]=[];
    for(let i=60;i<candles.length-1;i++){
      const res=runSpotScan({symbol:opts.symbol,exchange:opts.exchange,timeframe:opts.timeframe,candles:candles.slice(0,i+1),price:candles[i]!.close,quoteVolume24h:qv[i]!,weights:{},now:NOW});
      if(res.side==="LONG")expected.push({index:i,side:"LONG"});
    }
    console.log("candidate parity", {actual:actual.slice(0,10),expected:expected.slice(0,10)});
    expect(actual).toEqual(expected);
  });

  test("FUTURES candidate indices and sides match with unavailable historical derivatives",()=>{
    const candles=data(900),opts={marketType:"FUTURES" as const,exchange:"BINANCE",symbol:"BTC/USDT",timeframe:"15m",barMs:900_000};
    const actual=historicalCandidates(opts,candles),qv=buildQuoteVolume24hSeries(candles,opts.barMs),expected:{index:number;side:"LONG"|"SHORT"}[]=[];
    for(let i=60;i<candles.length-1;i++){
      const res=runFuturesScan({symbol:opts.symbol,exchange:opts.exchange,timeframe:opts.timeframe,candles:candles.slice(0,i+1),price:candles[i]!.close,quoteVolume24h:qv[i]!,spotPrice:unavailable("historical spot series not wired for training"),derivatives:{
        fundingRatePct:unavailable("historical funding not wired for training"),fundingHistory:unavailable("historical funding not wired for training"),
        oiChangePct:unavailable("historical OI not wired for training"),takerImbalance:unavailable("historical taker flow not wired for training")
      },weights:{},now:NOW});
      if(res.side==="LONG"||res.side==="SHORT")expected.push({index:i,side:res.side});
    }
    expect(actual).toEqual(expected);
  });
});

import type { Candle } from "./indicators";
import { FEATURE_LOOKBACK_NEEDED, FEATURE_VERSION, type FeatureName, type FeatureSet } from "./features";

/**
 * Streaming, per-symbol feature state. Recursive indicators are seeded exactly
 * like indicators.ts; rolling statistics retain only their mathematical
 * windows. Call reset() at every data gap. Do not share an instance between
 * symbols, venues, or timeframes.
 */
export class IncrementalFeatureEngine {
  private count = 0;
  private last?: Candle;
  private recent: Candle[] = [];
  private emaStates = new Map<number, { value: number; seed: number[] }>();
  private ema21History: number[] = [];
  private rsiSeed: number[] = [];
  private rsiAvgGain = 0;
  private rsiAvgLoss = 0;
  private rsiValue = 50;
  private atrSeed: number[] = [];
  private atrValue = 0;
  private adxTrSeed: number[] = [];
  private adxPlusSeed: number[] = [];
  private adxMinusSeed: number[] = [];
  private adxTr = 0;
  private adxPlus = 0;
  private adxMinus = 0;
  private dxSeed: number[] = [];
  private adxValue = 0;
  private macdSignalSeed: number[] = [];
  private macdSignal = 0;
  private macdHist = 0;
  private macdLine = 0;
  private obvValue = 0;
  private obvHistory: number[] = [];
  private swingsHigh: number[] = [];
  private swingsLow: number[] = [];
  private values: Record<FeatureName, number> | null = null;

  reset(): void {
    this.count = 0; this.last = undefined; this.recent = [];
    this.emaStates.clear(); this.ema21History = [];
    this.rsiSeed = []; this.rsiAvgGain = 0; this.rsiAvgLoss = 0; this.rsiValue = 50;
    this.atrSeed = []; this.atrValue = 0;
    this.adxTrSeed = []; this.adxPlusSeed = []; this.adxMinusSeed = [];
    this.adxTr = 0; this.adxPlus = 0; this.adxMinus = 0; this.dxSeed = []; this.adxValue = 0;
    this.macdSignalSeed = []; this.macdSignal = 0; this.macdHist = 0; this.macdLine = 0;
    this.obvValue = 0; this.obvHistory = []; this.swingsHigh = []; this.swingsLow = [];
    this.values = null;
  }

  private ema(period: number, x: number): number | null {
    let s = this.emaStates.get(period);
    if (!s) { s = { value: 0, seed: [] }; this.emaStates.set(period, s); }
    if (s.seed.length < period) {
      s.seed.push(x);
      if (s.seed.length === period) s.value = s.seed.reduce((a,b)=>a+b,0)/period;
      else return null;
    } else s.value = x * (2/(period+1)) + s.value * (1-2/(period+1));
    return s.value;
  }

  /**
   * Reproduce the legacy engine's side decision from streaming state. This is
   * intentionally limited to the historical pipeline's empty adaptive
   * weights and unavailable historical futures derivatives.
   */
  candidateSide(marketType: "SPOT" | "FUTURES", quoteVolume24h: number): "LONG" | "EXIT" | "HOLD" | "SHORT" | "NEUTRAL" | null {
    if (this.count < 35 || !this.last) return null;
    const c=this.last, price=c.close, e9=this.emaStates.get(9)?.value, e21=this.emaStates.get(21)?.value, e50=this.emaStates.get(50)?.value;
    const r1=(x:number)=>Math.round(x*10)/10, clamp=(x:number)=>Math.max(-100,Math.min(100,x));
    const close=this.recent.map(x=>x.close), high=this.recent.map(x=>x.high), low=this.recent.map(x=>x.low), volume=this.recent.map(x=>x.volume);
    const stack=e9!==undefined&&e21!==undefined&&e9>e21&&(e50===undefined||e21>e50)?"BULL":
      e9!==undefined&&e21!==undefined&&e9<e21&&(e50===undefined||e21<e50)?"BEAR":"MIXED";
    const e21Prev=this.ema21History.length===6?this.ema21History[0]!:e21??0;
    const slope=e21!==undefined&&e21!==0?(e21-e21Prev)/e21*100:0;
    let trend=0;
    if(stack==="BULL")trend+=45;else if(stack==="BEAR")trend-=45;
    if(e50!==undefined){const dist=e50?((price-e50)/e50)*100:0;trend+=Math.max(-20,Math.min(20,dist*6.7));}
    trend+=Math.max(-20,Math.min(20,slope*40));trend=clamp(trend);

    const r=this.rsiValue, macdPct=price>0?this.macdHist/price*100:0;
    const rocPrev=close[close.length-11]??0, roc10=rocPrev!==0?(price-rocPrev)/Math.abs(rocPrev)*100:0;
    let momentum=0;
    if(r>85||r<15){}else if(r>=72)momentum+=35*((85-r)/13);else if(r>=55)momentum+=35;else if(r>45)momentum+=(r-50)*7;else if(r>=28)momentum-=35;else momentum-=35*((r-15)/13);
    momentum+=Math.max(-35,Math.min(35,macdPct*350));
    momentum+=Math.max(-20,Math.min(20,roc10*3.3));momentum=clamp(momentum);

    const atrPct=price>0?this.atrValue/price*100:0;
    const ret:number[]=[];for(let i=Math.max(1,close.length-30);i<close.length;i++)if(close[i-1]!>0&&close[i]!>0)ret.push(Math.log(close[i]!/close[i-1]!));
    const rm=ret.length?ret.reduce((a,v)=>a+v,0)/ret.length:0;
    const rv=ret.length?Math.sqrt(ret.reduce((a,v)=>a+(v-rm)**2,0)/ret.length)*Math.sqrt(30)*100:0;
    let volatility=atrPct<.3?-30:atrPct<=3.5?25:atrPct<=8?5:-35;
    if(rv>120)volatility-=20;else if(rv>0&&rv<15)volatility-=10;volatility=clamp(volatility);

    const priorVol=volume.slice(-31,-1),avgVol=priorVol.length?priorVol.reduce((a,v)=>a+v,0)/priorVol.length:0;
    const vr=avgVol>0?volume[volume.length-1]!/avgVol:1;
    let volumeScore=vr>1.5?30:vr>1.1?15:vr<.5?-20:0;
    if(quoteVolume24h>10_000_000)volumeScore+=15;else if(quoteVolume24h>0&&quoteVolume24h<1_000_000)volumeScore-=25;
    if(this.obvHistory.length>=11){const diff=this.obvHistory[this.obvHistory.length-1]!-this.obvHistory[this.obvHistory.length-11]!;
      const norm=diff/Math.max(1,Math.abs(this.obvValue))*100;volumeScore+=Math.max(-15,Math.min(15,norm*3));}
    volumeScore=clamp(volumeScore);

    const up=this.swingsHigh.length===2&&this.swingsLow.length===2&&this.swingsHigh[1]!>this.swingsHigh[0]!&&this.swingsLow[1]!>this.swingsLow[0]!;
    const down=this.swingsHigh.length===2&&this.swingsLow.length===2&&this.swingsHigh[1]!<this.swingsHigh[0]!&&this.swingsLow[1]!<this.swingsLow[0]!;
    const known=this.swingsHigh.length===2&&this.swingsLow.length===2;
    let structure=known?(up?45:down?-45:0):0;
    const channel=this.recent.slice(-20), dh=Math.max(...channel.map(x=>x.high)), dl=Math.min(...channel.map(x=>x.low));
    if(known&&dh>dl&&price>0){const range=dh-dl,pos=((price-dl)/range)*2-1;
      structure+=pos*25;const atrAbs=this.atrValue,distTopAtr=atrAbs>0?(dh-price)/atrAbs:0;
      if(pos>.85&&distTopAtr<.5&&up)structure+=15;
    }
    structure=clamp(structure);

    const cats:Array<[number,number]>=[[trend,1],[momentum,.9],[volatility,.7],[volume,marketType==="SPOT"?.8:.7],[structure,.8]];
    if(marketType==="SPOT"){
      const vw=this.recent.slice(-30);const total=vw.reduce((a,x)=>a+x.volume,0);
      let liquidity=0;
      if(total>0){const vwap=vw.reduce((a,x)=>a+((x.high+x.low+x.close)/3)*x.volume,0)/total;
        if(vwap!==0&&price>0){const d=(price-vwap)/vwap*100;if(d>0&&d<=2.5)liquidity+=25;else if(d<0&&d>=-2.5)liquidity-=25;else if(Math.abs(d)>6)liquidity-=15;}}
      if(quoteVolume24h>=50_000_000)liquidity+=20;else if(quoteVolume24h>0&&quoteVolume24h<2_000_000)liquidity-=25;
      cats.push([clamp(liquidity),.6]);
    } else cats.push([0,.6],[0,.7],[0,.5]);
    const score=cats.reduce((a,[v,w])=>a+v*w,0)/cats.reduce((a,[,w])=>a+w,0);
    if(this.count===88)console.log("incremental scorer debug",{trend,momentum,volatility,volumeScore,structure,cats,score,ema9:e9,ema21:e21,ema50:e50,swingsHigh:this.swingsHigh,swingsLow:this.swingsLow});
    if(marketType==="SPOT")return score>=25?"LONG":score<=-25?"EXIT":"HOLD";
    return score>=25?"LONG":score<=-25?"SHORT":"NEUTRAL";
  }

  push(c: Candle): FeatureSet | null {
    if (this.last && c.time <= this.last.time) throw new Error("NON_MONOTONIC_CANDLE");
    const prev = this.last;
    this.count++;
    const e9 = this.ema(9,c.close), e12 = this.ema(12,c.close), e21 = this.ema(21,c.close), e26 = this.ema(26,c.close), e50 = this.ema(50,c.close);
    if (e21 !== null) { this.ema21History.push(e21); if (this.ema21History.length>6) this.ema21History.shift(); }

    if (prev) {
      const d=c.close-prev.close, gain=Math.max(d,0), loss=Math.max(-d,0);
      if (this.rsiSeed.length<14) {
        this.rsiSeed.push(d);
        if(this.rsiSeed.length===14) {
          this.rsiAvgGain=this.rsiSeed.reduce((a,v)=>a+Math.max(v,0),0)/14;
          this.rsiAvgLoss=this.rsiSeed.reduce((a,v)=>a+Math.max(-v,0),0)/14;
        }
      } else {
        this.rsiAvgGain=(this.rsiAvgGain*13+gain)/14;
        this.rsiAvgLoss=(this.rsiAvgLoss*13+loss)/14;
      }
      if(this.rsiSeed.length===14) this.rsiValue=this.rsiAvgLoss===0?(this.rsiAvgGain===0?50:100):100-100/(1+this.rsiAvgGain/this.rsiAvgLoss);

      const tr=Math.max(c.high-c.low,Math.abs(c.high-prev.close),Math.abs(c.low-prev.close));
      if(this.atrSeed.length<14){this.atrSeed.push(tr);if(this.atrSeed.length===14)this.atrValue=this.atrSeed.reduce((a,v)=>a+v,0)/14;}
      else this.atrValue=(this.atrValue*13+tr)/14;

      const up=c.high-prev.high, down=prev.low-c.low;
      const pdm=up>down&&up>0?up:0, mdm=down>up&&down>0?down:0;
      if(this.adxTrSeed.length<14){
        this.adxTrSeed.push(tr);this.adxPlusSeed.push(pdm);this.adxMinusSeed.push(mdm);
        if(this.adxTrSeed.length===14){this.adxTr=this.adxTrSeed.reduce((a,v)=>a+v,0);this.adxPlus=this.adxPlusSeed.reduce((a,v)=>a+v,0);this.adxMinus=this.adxMinusSeed.reduce((a,v)=>a+v,0);}
      } else {
        this.adxTr=this.adxTr-this.adxTr/14+tr;
        this.adxPlus=this.adxPlus-this.adxPlus/14+pdm;
        this.adxMinus=this.adxMinus-this.adxMinus/14+mdm;
      }
      if(this.adxTrSeed.length===14){
        const dp=this.adxTr>0?100*this.adxPlus/this.adxTr:0;
        const dm=this.adxTr>0?100*this.adxMinus/this.adxTr:0;
        const sum=dp+dm, dx=sum>0?100*Math.abs(dp-dm)/sum:0;
        if(this.dxSeed.length<14){this.dxSeed.push(dx);if(this.dxSeed.length===14)this.adxValue=this.dxSeed.reduce((a,v)=>a+v,0)/14;}
        else this.adxValue=(this.adxValue*13+dx)/14;
      }

      const e12=this.emaStates.get(12)?.value, e26=this.emaStates.get(26)?.value;
      if(this.count>=26 && e12!==undefined && e26!==undefined){
        this.macdLine=e12-e26;
        if(this.macdSignalSeed.length<9){
          this.macdSignalSeed.push(this.macdLine);
          if(this.macdSignalSeed.length===9)this.macdSignal=this.macdSignalSeed.reduce((a,v)=>a+v,0)/9;
        } else this.macdSignal=this.macdLine*(2/10)+this.macdSignal*(8/10);
        this.macdHist=this.macdLine-(this.macdSignalSeed.length===9?this.macdSignal:0);
      }
      if(c.close>prev.close)this.obvValue+=c.volume;
      else if(c.close<prev.close)this.obvValue-=c.volume;
    }
    this.obvHistory.push(this.obvValue); if(this.obvHistory.length>11)this.obvHistory.shift();
    this.recent.push(c); if(this.recent.length>60)this.recent.shift();
    this.last=c;

    // Confirm only the swing whose right-hand window has just closed.
    if(this.recent.length>=7){
      const w=this.recent.slice(-7), mid=w[3]!;
      let hi=true,lo=true;
      for(let j=0;j<7;j++){if(j===3)continue;if(w[j]!.high>=mid.high)hi=false;if(w[j]!.low<=mid.low)lo=false;}
      if(hi){this.swingsHigh.push(mid.high);if(this.swingsHigh.length>2)this.swingsHigh.shift();}
      else if(lo){this.swingsLow.push(mid.low);if(this.swingsLow.length>2)this.swingsLow.shift();}
    }
    if(this.count<FEATURE_LOOKBACK_NEEDED)return null;
    const tail=this.recent, n=tail.length, price=c.close;
    const ema21Prev=this.ema21History.length===6?this.ema21History[0]!:e21??0;
    const emaStackSpreadPct=e9!==null&&e50!==null&&price>0?(e9-e50)/price*100:0;
    const emaSlopePct=e21!==null&&ema21Prev!==0?(e21-ema21Prev)/Math.abs(ema21Prev)*100:0;
    const adx14=this.adxValue;
    const diPlus=this.adxTr>0?100*this.adxPlus/this.adxTr:0, diMinus=this.adxTr>0?100*this.adxMinus/this.adxTr:0;
    const rsi14=this.rsiValue;
    const macdHistPct=price>0?this.macdHist/price*100:0;
    const rocPrev=tail.length>=11?tail[tail.length-11]!.close:0;
    const roc10Pct=rocPrev!==0?(price-rocPrev)/Math.abs(rocPrev)*100:0;
    const st=tail.slice(-14);const hh=Math.max(...st.map(x=>x.high)),ll=Math.min(...st.map(x=>x.low));
    const stochK14=hh<=ll?50:(price-ll)/(hh-ll)*100;
    const atrPct=price>0?this.atrValue/price*100:0;
    const bb=tail.slice(-20).map(x=>x.close),mid=bb.reduce((a,v)=>a+v,0)/20;
    const sd=Math.sqrt(bb.reduce((a,v)=>a+(v-mid)**2,0)/20), upper=mid+2*sd;
    const lower=mid-2*sd;const bbWidthPct=mid!==0?((upper-lower)/mid)*100:0,bbPosZ=upper!==mid?(price-mid)/(upper-mid):0;
    const ret:number[]=[];const cls=tail.slice(-31).map(x=>x.close);
    for(let i=1;i<cls.length;i++)if(cls[i-1]!>0&&cls[i]!>0)ret.push(Math.log(cls[i]!/cls[i-1]!));
    const rm=ret.length?ret.reduce((a,v)=>a+v,0)/ret.length:0;
    const rv=ret.length?Math.sqrt(ret.reduce((a,v)=>a+(v-rm)**2,0)/ret.length)*Math.sqrt(30)*100:0;
    const priorVol=tail.slice(-31,-1).map(x=>x.volume),avgVol=priorVol.length?priorVol.reduce((a,v)=>a+v,0)/priorVol.length:0;
    const volumeRatio30=avgVol>0?c.volume/avgVol:1;
    const mf=tail.slice(-15);let pos=0,neg=0;
    for(let i=1;i<mf.length;i++){const a=mf[i-1]!,b=mf[i]!;const ap=(a.high+a.low+a.close)/3,bp=(b.high+b.low+b.close)/3,flow=bp*b.volume;if(bp>ap)pos+=flow;else if(bp<ap)neg+=flow;}
    const mfi14=pos+neg===0?50:100*pos/(pos+neg);
    const obvPrev=this.obvHistory.length===11?this.obvHistory[0]!:this.obvValue;
    const flowVol=tail.slice(-10).reduce((a,v)=>a+v.volume,0);
    const obvFlow10=flowVol>0?(this.obvValue-obvPrev)/flowVol:0;
    const vw=tail.slice(-30);const vol=vw.reduce((a,v)=>a+v.volume,0),pv=vw.reduce((a,v)=>a+((v.high+v.low+v.close)/3)*v.volume,0);
    const vwap=vol>0?pv/vol:null,vwapDistPct=vwap&&vwap>0?(price-vwap)/vwap*100:0;
    const structureBias=this.swingsHigh.length===2&&this.swingsLow.length===2?
      (this.swingsHigh[1]!>this.swingsHigh[0]!&&this.swingsLow[1]!>this.swingsLow[0]!?1:
       this.swingsHigh[1]!<this.swingsHigh[0]!&&this.swingsLow[1]!<this.swingsLow[0]!?-1:0):0;
    const prior=tail.slice(-21,-1),dh=prior.length?Math.max(...prior.map(x=>x.high)):0,dl=prior.length?Math.min(...prior.map(x=>x.low)):0;
    const rangePosPct=dh>dl?((price-dl)/(dh-dl)-.5)*200:0,breakoutFlag=prior.length?(price>dh?1:price<dl?-1:0):0;
    const values:Record<FeatureName,number>={
      emaStackSpreadPct,emaSlopePct,adx14,diSpread:diPlus-diMinus,rsi14,macdHistPct,roc10Pct,stochK14,atrPct,
      bbWidthPct,bbPosZ,realizedVolPct:rv,volumeRatio30,mfi14,obvFlow10,vwapDistPct,structureBias,rangePosPct,breakoutFlag
    };
    for(const k of Object.keys(values) as FeatureName[])if(!Number.isFinite(values[k]))values[k]=0;
    this.values=values;
    return {timestamp:c.time,featureVersion:FEATURE_VERSION,candleCount:this.count,values};
  }
}

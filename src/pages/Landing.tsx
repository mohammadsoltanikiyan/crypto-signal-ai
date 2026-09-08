// SignalDesk landing — produced by Mohammad Mahdi Soltani Kiyan
import { motion } from "framer-motion";
import {
  Activity,
  ArrowRight,
  BrainCircuit,
  Gauge,
  ShieldAlert,
  TerminalSquare,
  TrendingUp,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

const fadeUp = {
  initial: { opacity: 0, y: 24 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: "-80px" },
  transition: { duration: 0.5 },
};

function TerminalMockup() {
  return (
    <div className="relative overflow-hidden rounded-xl border border-primary/25 bg-card/80 shadow-[0_0_60px_-15px] shadow-primary/20">
      <div className="flex items-center gap-2 border-b border-border/70 bg-secondary/40 px-4 py-2.5">
        <span className="size-2.5 rounded-full bg-gate-block/80" />
        <span className="size-2.5 rounded-full bg-gate-warn/80" />
        <span className="size-2.5 rounded-full bg-gate-pass/80" />
        <span className="ml-2 font-mono text-xs text-muted-foreground">signaldesk — scan.log</span>
      </div>
      <div className="space-y-1.5 p-5 font-mono text-[13px] leading-relaxed">
        <p className="text-muted-foreground">$ scan --all --exchange binance</p>
        <p>
          <span className="text-muted-foreground">BTC/USDT 1h</span>{" "}
          <span className="text-gate-pass font-semibold">LONG</span>{" "}
          <span className="text-gate-pass">GATE:PASS</span>{" "}
          <span>score +61.2 · P(win) 68%</span>
        </p>
        <p className="text-muted-foreground/80">├ EMA stack bullish (9&gt;21&gt;50)</p>
        <p className="text-muted-foreground/80">├ RSI 61 bullish momentum · MACD hist +14.2</p>
        <p className="text-muted-foreground/80">└ Volume 1.8x average · ATR 1.9% healthy</p>
        <p className="pt-1">
          <span className="text-muted-foreground">SOL/USDT 15m</span>{" "}
          <span className="text-gate-warn font-semibold">LONG</span>{" "}
          <span className="text-gate-warn">GATE:WARN</span>{" "}
          <span>score +33.7 · P(win) 44%</span>
        </p>
        <p className="text-muted-foreground/80">└ ML gate warning — below 50% confidence</p>
        <p className="pt-1">
          <span className="text-muted-foreground">PEPE/USDT 1h</span>{" "}
          <span className="text-gate-block font-semibold">SHORT</span>{" "}
          <span className="text-gate-block">GATE:BLOCK</span>{" "}
          <span>score −48.9 · P(win) 29%</span>
        </p>
        <p className="text-muted-foreground/80">└ ML gate BLOCK — signal suppressed</p>
        <p className="pt-2 text-foreground">
          $ <span className="ml-0.5 inline-block h-4 w-2 translate-y-0.5 animate-pulse bg-primary" />
        </p>
      </div>
    </div>
  );
}

const features = [
  {
    icon: Gauge,
    title: "Weighted multi-factor scoring",
    body: "Trend, momentum, volatility and volume are scored independently from live klines, then blended into one normalized score from −100 to +100.",
  },
  {
    icon: ShieldAlert,
    title: "Hard ML probability gate",
    body: "Every signal carries a win-probability estimate. Below the warn line you get flagged; below the block line the trade is suppressed outright.",
  },
  {
    icon: BrainCircuit,
    title: "Adaptive weights that learn",
    body: "Mark outcomes as win or loss and the engine re-weights the categories that actually predicted your results — per symbol and exchange.",
  },
  {
    icon: TerminalSquare,
    title: "AI trading-desk notes",
    body: "One click turns a scan into a concise narrative brief: verdict, drivers, risk, and what the gate thinks — saved next to the signal.",
  },
];

const steps = [
  {
    n: "01",
    title: "Build your watchlist",
    body: "Pick pairs across Binance, MEXC, Bybit, KuCoin or OKX with 15m to 1d timeframes. Public market data only — no exchange keys.",
  },
  {
    n: "02",
    title: "Run the scan",
    body: "The engine pulls candles and tickers through a 2-minute cache with per-exchange rate limiting, computes indicators and blends the category scores.",
  },
  {
    n: "03",
    title: "Trade, then grade it",
    body: "Take the trades that pass the gate, mark the outcome, and watch the adaptive weights tilt future scans toward what works for you.",
  },
];

export default function Landing() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Nav */}
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex size-8 items-center justify-center rounded-md bg-primary font-mono text-sm font-bold text-primary-foreground">
              &gt;_
            </span>
            <span className="font-mono text-sm font-bold tracking-[0.2em]">SIGNALDESK</span>
          </div>
          <nav className="flex items-center gap-2">
            <Button variant="ghost" asChild className="font-mono text-sm">
              <a href="/auth">Sign in</a>
            </Button>
            <Button asChild className="font-mono text-sm">
              <a href="/auth">
                Launch terminal <ArrowRight className="size-4" />
              </a>
            </Button>
          </nav>
        </div>
      </header>

      {/* Hero */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.13]"
          style={{
            backgroundImage:
              "linear-gradient(to right, var(--border) 1px, transparent 1px), linear-gradient(to bottom, var(--border) 1px, transparent 1px)",
            backgroundSize: "44px 44px",
            maskImage: "radial-gradient(ellipse 90% 70% at 50% 0%, black 40%, transparent 100%)",
            WebkitMaskImage: "radial-gradient(ellipse 90% 70% at 50% 0%, black 40%, transparent 100%)",
          }}
        />
        <div className="relative mx-auto grid max-w-6xl gap-12 px-4 pb-20 pt-16 sm:px-6 lg:grid-cols-2 lg:items-center lg:gap-10 lg:pt-24">
          <div>
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5 }}
            >
              <Badge variant="outline" className="mb-5 gap-2 border-primary/40 font-mono text-xs text-primary">
                <Activity className="size-3.5" />
                QUANTITATIVE SIGNAL ENGINE
              </Badge>
            </motion.div>
            <motion.h1
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.08 }}
              className="text-balance text-4xl font-bold leading-[1.05] tracking-tight sm:text-5xl lg:text-6xl"
            >
              Trading signals with a{" "}
              <span className="text-primary">hard ML gate</span>.
            </motion.h1>
            <motion.p
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.16 }}
              className="mt-5 max-w-xl text-pretty text-base leading-7 text-muted-foreground sm:text-lg"
            >
              SignalDesk scans live crypto markets across five exchanges, scores trend,
              momentum, volatility and volume, and blocks any trade whose estimated
              win probability falls under your threshold. No keys, no noise — just
              gated signals you can grade so the engine adapts to you.
            </motion.p>
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.24 }}
              className="mt-8 flex flex-wrap items-center gap-3"
            >
              <Button size="lg" asChild className="gap-2 font-mono">
                <a href="/auth">
                  Open the terminal <ArrowRight className="size-4" />
                </a>
              </Button>
              <Button size="lg" variant="outline" asChild className="font-mono">
                <a href="#how">How the gate works</a>
              </Button>
            </motion.div>
            <motion.p
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.5, delay: 0.4 }}
              className="mt-6 font-mono text-xs text-muted-foreground"
            >
              5 EXCHANGES · 4 TIMEFRAMES · 2-MIN CACHE · WIN/LOSS FEEDBACK LOOP
            </motion.p>
          </div>
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.6, delay: 0.2 }}
          >
            <TerminalMockup />
          </motion.div>
        </div>
      </section>

      {/* Features */}
      <section className="border-y border-border/60 bg-card/40">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <motion.div {...fadeUp} className="max-w-2xl">
            <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
              An engine that refuses bad trades
            </h2>
            <p className="mt-3 text-muted-foreground">
              Most signal tools show you everything. SignalDesk is built around
              suppression — the ML gate exists to keep low-conviction setups off your screen.
            </p>
          </motion.div>
          <div className="mt-12 grid gap-5 sm:grid-cols-2">
            {features.map((f, i) => (
              <motion.div
                key={f.title}
                {...fadeUp}
                transition={{ duration: 0.5, delay: i * 0.06 }}
                className="group rounded-xl border border-border/70 bg-card p-6 transition-colors hover:border-primary/40"
              >
                <div className="mb-4 flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <f.icon className="size-5" />
                </div>
                <h3 className="font-semibold">{f.title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">{f.body}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* How it works */}
      <section id="how" className="scroll-mt-16">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <motion.div {...fadeUp} className="max-w-2xl">
            <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">How it works</h2>
            <p className="mt-3 text-muted-foreground">
              A tight loop: scan, trade, grade, adapt.
            </p>
          </motion.div>
          <div className="mt-12 grid gap-8 md:grid-cols-3">
            {steps.map((s, i) => (
              <motion.div
                key={s.n}
                {...fadeUp}
                transition={{ duration: 0.5, delay: i * 0.08 }}
                className="relative border-l-2 border-primary/30 pl-6"
              >
                <span className="font-mono text-sm font-bold text-primary">{s.n}</span>
                <h3 className="mt-2 flex items-center gap-2 font-semibold">
                  {s.n === "02" && <TrendingUp className="size-4 text-primary" />}
                  {s.title}
                </h3>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">{s.body}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="border-t border-border/60 bg-primary/5">
        <div className="mx-auto flex max-w-6xl flex-col items-center gap-6 px-4 py-20 text-center sm:px-6">
          <motion.h2 {...fadeUp} className="max-w-2xl text-3xl font-bold tracking-tight sm:text-4xl">
            Stop taking trades the gate would block.
          </motion.h2>
          <motion.div {...fadeUp}>
            <Button size="lg" asChild className="gap-2 font-mono">
              <a href="/auth">
                Launch SignalDesk <ArrowRight className="size-4" />
              </a>
            </Button>
          </motion.div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-border/60">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-4 py-8 font-mono text-xs text-muted-foreground sm:flex-row sm:px-6">
          <span className="flex items-center gap-2">
            <span className="flex size-5 items-center justify-center rounded bg-primary font-bold text-primary-foreground">
              &gt;_
            </span>
            SIGNALDESK
          </span>
          <span>PUBLIC MARKET DATA ONLY — NOT FINANCIAL ADVICE</span>
        </div>
        <div className="mx-auto max-w-6xl px-4 pb-6 text-center font-mono text-xs text-muted-foreground sm:px-6">
          <span className="text-foreground/70">PRODUCED BY MOHAMMAD MAHDI SOLTANI KIYAN</span>
        </div>
      </footer>
    </div>
  );
}

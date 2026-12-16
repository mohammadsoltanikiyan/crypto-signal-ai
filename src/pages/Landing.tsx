// SignalDesk landing — produced by Mohammad Mahdi Soltani Kiyan
import { motion } from "framer-motion";
import {
  Activity,
  ArrowRight,
  BarChart3,
  BrainCircuit,
  Check,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Brand } from "@/components/Brand";

// The authenticated launch always enters the Node/PostgreSQL account flow.
// The public demo is a separate, explicit route.
const launchHref = "/dashboard";

const fadeUp = {
  initial: { opacity: 0, y: 24 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: "-80px" },
  transition: { duration: 0.5 },
};

function Logo() {
  return (
    <a href="/" aria-label="SignalDesk home">
      <Brand />
    </a>
  );
}

function TerminalMockup() {
  return (
    <div className="relative">
      <div
        aria-hidden
        className="absolute -inset-6 rounded-[2rem] bg-[radial-gradient(ellipse_60%_60%_at_50%_0%,rgba(198,166,107,0.14),transparent_70%)] blur-2xl"
      />
      <div className="relative overflow-hidden rounded-2xl border border-border/80 bg-card/90 shadow-2xl shadow-black/50">
        <div className="flex items-center justify-between border-b border-border/70 bg-secondary/40 px-4 py-3">
          <div className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full bg-gate-block/70" />
            <span className="size-2.5 rounded-full bg-gate-warn/70" />
            <span className="size-2.5 rounded-full bg-gate-pass/70" />
          </div>
          <span className="font-mono text-[11px] text-muted-foreground">signaldesk · scan.log</span>
          <span className="rounded-full border border-border bg-secondary/60 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            sample output
          </span>
        </div>
        <div className="space-y-3 p-5 font-mono text-xs leading-relaxed">
          <p className="text-muted-foreground">
            <span className="text-primary">$</span> scan --all --exchange binance
          </p>

          <div className="space-y-2 rounded-lg border border-border/60 bg-background/50 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-sans text-[13px] font-semibold tracking-tight text-foreground">BTC/USDT</span>
              <span className="text-muted-foreground">1h</span>
              <span className="rounded bg-gate-pass/15 px-1.5 py-0.5 text-[10px] font-semibold text-gate-pass">LONG</span>
              <span className="rounded border border-gate-pass/25 px-1.5 py-0.5 text-[10px] text-gate-pass">GATE PASS</span>
              <span className="ml-auto font-semibold text-foreground">+61.2</span>
            </div>
            <p className="text-[11px] text-muted-foreground">├ EMA stack bullish (9 › 21 › 50) · RSI 61 · MACD +14.2</p>
            <p className="text-[11px] text-muted-foreground">└ Volume 1.8× average · ATR 1.9% healthy · P(win) 68%</p>
          </div>

          <div className="space-y-2 rounded-lg border border-border/60 bg-background/50 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-sans text-[13px] font-semibold tracking-tight text-foreground">SOL/USDT</span>
              <span className="text-muted-foreground">15m</span>
              <span className="rounded bg-gate-warn/15 px-1.5 py-0.5 text-[10px] font-semibold text-gate-warn">LONG</span>
              <span className="rounded border border-gate-warn/25 px-1.5 py-0.5 text-[10px] text-gate-warn">GATE WARN</span>
              <span className="ml-auto font-semibold text-foreground">+33.7</span>
            </div>
            <p className="text-[11px] text-muted-foreground">└ ML gate warning — below 50% confidence · P(win) 44%</p>
          </div>

          <div className="space-y-2 rounded-lg border border-border/60 bg-background/50 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-sans text-[13px] font-semibold tracking-tight text-foreground">PEPE/USDT</span>
              <span className="text-muted-foreground">1h</span>
              <span className="rounded bg-gate-block/15 px-1.5 py-0.5 text-[10px] font-semibold text-gate-block">SHORT</span>
              <span className="rounded border border-gate-block/25 px-1.5 py-0.5 text-[10px] text-gate-block">GATE BLOCK</span>
              <span className="ml-auto font-semibold text-foreground">−48.9</span>
            </div>
            <p className="text-[11px] text-muted-foreground">└ ML gate BLOCK — signal suppressed · P(win) 29%</p>
          </div>

          <p className="pt-1 text-foreground">
            <span className="text-primary">$</span>{" "}
            <span className="ml-0.5 inline-block h-4 w-2 translate-y-0.5 animate-pulse rounded-[1px] bg-primary" />
          </p>
        </div>
      </div>
    </div>
  );
}

const features = [
  {
    icon: BarChart3,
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
    icon: Sparkles,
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

const trustPoints = ["5 exchanges", "4 timeframes", "2-minute cache", "Win/loss feedback loop"];

export default function Landing() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Nav */}
      <header className="sticky top-0 z-40 border-b border-border/60 bg-background/75 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Logo />
          <nav className="hidden items-center gap-1 md:flex">
            <Button variant="ghost" asChild className="text-sm text-muted-foreground hover:text-foreground">
              <a href="#platform">Platform</a>
            </Button>
            <Button variant="ghost" asChild className="text-sm text-muted-foreground hover:text-foreground">
              <a href="#how">How it works</a>
            </Button>
          </nav>
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" asChild className="hidden text-sm text-muted-foreground hover:text-foreground sm:inline-flex">
              <a href={launchHref}>Sign in</a>
            </Button>
            <Button asChild className="text-sm shadow-lg shadow-primary/20">
              <a href={launchHref}>
                Launch terminal <ArrowRight className="size-4" />
              </a>
            </Button>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-[680px] bg-[radial-gradient(ellipse_55%_50%_at_50%_0%,rgba(198,166,107,0.15),transparent_70%)]"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              "linear-gradient(to right, var(--foreground) 1px, transparent 1px), linear-gradient(to bottom, var(--foreground) 1px, transparent 1px)",
            backgroundSize: "52px 52px",
            maskImage: "radial-gradient(ellipse 80% 60% at 50% 0%, black 30%, transparent 100%)",
            WebkitMaskImage: "radial-gradient(ellipse 80% 60% at 50% 0%, black 30%, transparent 100%)",
          }}
        />
        <div className="relative mx-auto grid max-w-6xl gap-14 px-4 pb-24 pt-16 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:items-center lg:gap-12 lg:pt-24">
          <div>
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5 }}
            >
              <span className="inline-flex items-center gap-2 rounded-full border border-primary/25 bg-primary/10 px-3 py-1 text-[11px] font-medium uppercase tracking-[0.14em] text-primary">
                <Activity className="size-3.5" />
                Quantitative signal engine
              </span>
            </motion.div>
            <motion.h1
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.08 }}
              className="mt-5 text-balance text-4xl font-semibold leading-[1.06] tracking-tight sm:text-5xl lg:text-[3.4rem]"
            >
              Trading signals with a{" "}
              <span className="bg-gradient-to-r from-[#E2C894] via-[#C6A66B] to-[#A48853] bg-clip-text text-transparent">
                hard probability gate
              </span>
              .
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
              <Button size="lg" asChild className="gap-2 shadow-lg shadow-primary/20">
                <a href={launchHref}>
                  Open the terminal <ArrowRight className="size-4" />
                </a>
              </Button>
              <Button size="lg" variant="outline" asChild className="border-border/80 bg-card/50">
                <a href="#how">How the gate works</a>
              </Button>
            </motion.div>
            <motion.ul
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.5, delay: 0.4 }}
              className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground"
            >
              {trustPoints.map((p) => (
                <li key={p} className="flex items-center gap-1.5">
                  <Check className="size-3.5 text-gate-pass" />
                  {p}
                </li>
              ))}
            </motion.ul>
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
      <section id="platform" className="scroll-mt-16 border-y border-border/60 bg-card/30">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <motion.div {...fadeUp} className="max-w-2xl">
            <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-primary">Platform</p>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">
              An engine that refuses bad trades
            </h2>
            <p className="mt-3 leading-7 text-muted-foreground">
              Most signal tools show you everything. SignalDesk is built around
              suppression — the ML gate exists to keep low-conviction setups off your screen.
            </p>
          </motion.div>
          <div className="mt-12 grid gap-4 sm:grid-cols-2">
            {features.map((f, i) => (
              <motion.div
                key={f.title}
                {...fadeUp}
                transition={{ duration: 0.5, delay: i * 0.06 }}
                className="group relative rounded-2xl border border-border/70 bg-card/70 p-6 transition-all hover:-translate-y-0.5 hover:border-primary/30 hover:bg-card"
              >
                <span className="absolute right-6 top-6 font-mono text-[11px] text-muted-foreground/50">
                  0{i + 1}
                </span>
                <div className="mb-4 flex size-10 items-center justify-center rounded-lg border border-primary/15 bg-primary/10 text-primary">
                  <f.icon className="size-5" />
                </div>
                <h3 className="text-[15px] font-semibold tracking-tight">{f.title}</h3>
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
            <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-primary">Workflow</p>
            <h2 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">How it works</h2>
            <p className="mt-3 leading-7 text-muted-foreground">
              A tight loop: scan, trade, grade, adapt.
            </p>
          </motion.div>
          <div className="mt-12 grid gap-4 md:grid-cols-3">
            {steps.map((s, i) => (
              <motion.div
                key={s.n}
                {...fadeUp}
                transition={{ duration: 0.5, delay: i * 0.08 }}
                className="relative overflow-hidden rounded-2xl border border-border/70 bg-card/60 p-6"
              >
                <span className="font-mono text-xs font-semibold text-primary">{s.n}</span>
                <h3 className="mt-3 flex items-center gap-2 text-[15px] font-semibold tracking-tight">
                  {s.n === "02" && <SlidersHorizontal className="size-4 text-primary" />}
                  {s.title}
                </h3>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">{s.body}</p>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="px-4 pb-20 sm:px-6">
        <div className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl border border-primary/20 bg-gradient-to-b from-primary/15 via-card/40 to-transparent px-6 py-16 text-center">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-[radial-gradient(ellipse_50%_100%_at_50%_0%,rgba(198,166,107,0.2),transparent_70%)]"
          />
          <motion.h2
            {...fadeUp}
            className="relative mx-auto max-w-2xl text-balance text-3xl font-semibold tracking-tight sm:text-4xl"
          >
            Stop taking trades the gate would block.
          </motion.h2>
          <motion.p {...fadeUp} className="relative mx-auto mt-3 max-w-lg text-sm leading-6 text-muted-foreground">
            Open the terminal and see every metric that drives each signal.
          </motion.p>
          <motion.div {...fadeUp} className="relative mt-7">
            <Button size="lg" asChild className="gap-2 shadow-lg shadow-primary/25">
              <a href={launchHref}>
                Launch SignalDesk <ArrowRight className="size-4" />
              </a>
            </Button>
          </motion.div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-border/60">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-4 py-8 text-xs text-muted-foreground sm:flex-row sm:px-6">
          <Logo />
          <span>Public market data only — not financial advice</span>
        </div>
        <div className="mx-auto max-w-6xl px-4 pb-6 text-center text-[11px] text-muted-foreground/80 sm:px-6">
          Produced by Mohammad Mahdi Soltani Kiyan
        </div>
      </footer>
    </div>
  );
}

// SignalDesk landing — produced by Mohammad Mahdi Soltani Kiyan
import { motion, useReducedMotion } from "framer-motion";
import "./landing.css";

const principles = [
  {
    n: "I",
    title: "Scored, not guessed",
    body: "Trend, momentum, volatility and volume are weighed together, gated by market regime and data quality before a signal is ever shown.",
  },
  {
    n: "II",
    title: "Risk before reward",
    body: "Structure-based stops, a three-level target ladder, position sizing, drawdown guards and correlation limits come with every idea.",
  },
  {
    n: "III",
    title: "Proven on paper",
    body: "Simulated fills with slippage and funding. Walk-forward validation that publishes its failures. No live orders, ever.",
  },
];

const figures = [
  { value: "5", label: "Venues" },
  { value: "4", label: "Timeframes" },
  { value: "581", label: "Passing tests" },
  { value: "0", label: "Live orders" },
];

export default function Landing() {
  const reduce = useReducedMotion();
  const reveal = reduce
    ? {}
    : {
        initial: { opacity: 0, y: 20 },
        whileInView: { opacity: 1, y: 0 },
        viewport: { once: true, margin: "-60px" },
        transition: { duration: 0.6, ease: "easeOut" as const },
      };

  return (
    <div className="sd-landing">
      <header className="sd-nav">
        <div className="sd-wrap">
          <a href="/" className="sd-serif sd-brand">SignalDesk</a>
          <nav aria-label="Primary" className="sd-links">
            <a href="#principles" className="sd-hide-sm">Principles</a>
            <a href="#figures" className="sd-hide-sm">Figures</a>
            <a href="/auth">Sign in</a>
          </nav>
        </div>
      </header>

      <main className="sd-wrap">
        <section className="sd-hero">
          <motion.span className="sd-eyebrow" {...reveal}>Crypto signal terminal</motion.span>
          <motion.h1 className="sd-serif" {...reveal}>
            Quiet signals.<br />Honest edge.
          </motion.h1>
          <motion.p className="sd-lede" {...reveal}>
            Multi-factor scoring across five venues, a risk engine that sizes every idea, and paper
            trading to prove it first. When the edge is not there, we say so.
          </motion.p>
          <motion.div className="sd-row" {...reveal}>
            <a href="/auth" className="sd-btn sd-btn-solid">Request access</a>
            <a href="#principles" className="sd-btn sd-btn-line">Read the principles</a>
          </motion.div>
        </section>

        <section id="principles" className="sd-section">
          <div className="sd-grid">
            {principles.map((p) => (
              <motion.div key={p.n} className="sd-col" {...reveal}>
                <span className="sd-serif sd-num">{p.n}</span>
                <h2 className="sd-serif">{p.title}</h2>
                <p>{p.body}</p>
              </motion.div>
            ))}
          </div>
        </section>

        <section id="figures" className="sd-section">
          <div className="sd-figures">
            {figures.map((f) => (
              <motion.div key={f.label} className="sd-fig" {...reveal}>
                <b>{f.value}</b>
                <span>{f.label}</span>
              </motion.div>
            ))}
          </div>
        </section>

        <section id="access" className="sd-section sd-cta">
          <h2 className="sd-serif">Trade with a clearer mind.</h2>
          <p>Sign in and open your terminal. Public market data only. No API keys, no custody.</p>
          <a href="/auth" className="sd-btn sd-btn-solid">Open the terminal</a>
        </section>

        <footer className="sd-foot">
          <span>© SignalDesk. Signals are research, not financial advice.</span>
          <span>Produced by Mohammad Mahdi Soltani Kiyan</span>
        </footer>
      </main>
    </div>
  );
}

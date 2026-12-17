import { motion } from "framer-motion";

export default function NotFound() {
  return (
    <motion.main
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.5 }}
      className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background px-6 text-center"
    >
      <span className="text-[11px] uppercase tracking-[0.28em] text-primary">Error 404</span>
      <h1 className="font-display text-6xl font-normal tracking-tight sm:text-7xl">Nothing here.</h1>
      <p className="max-w-sm text-muted-foreground">The page you are looking for has moved or never existed.</p>
      <a
        href="/"
        className="mt-2 inline-flex min-h-11 items-center border border-border px-8 text-[12px] font-medium uppercase tracking-[0.16em] transition-colors hover:border-primary hover:text-primary"
      >
        Return home
      </a>
    </motion.main>
  );
}

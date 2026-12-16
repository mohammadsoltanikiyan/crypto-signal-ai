import { Brand } from "@/components/Brand";
import { Button } from "@/components/ui/button";
import { ArrowLeft } from "lucide-react";
import { motion } from "framer-motion";
import { useNavigate } from "react-router";

export default function NotFound() {
  const navigate = useNavigate();
  return (
    <motion.main
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.4 }}
      className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-background px-4 text-foreground"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-[480px] bg-[radial-gradient(ellipse_50%_55%_at_50%_0%,rgba(198,166,107,0.13),transparent_70%)]"
      />
      <div className="relative flex flex-col items-center text-center">
        <button onClick={() => navigate("/")} className="text-left">
          <Brand />
        </button>
        <p className="mt-10 font-mono text-xs font-medium uppercase tracking-[0.2em] text-primary">
          Error 404
        </p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">
          Page not found
        </h1>
        <p className="mt-3 max-w-sm text-sm leading-6 text-muted-foreground">
          This page does not exist. Go back to the terminal or the home page.
        </p>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          <Button
            onClick={() => navigate("/")}
            variant="outline"
            className="h-10 gap-2 rounded-lg border-border/70 bg-background/40 text-sm"
          >
            <ArrowLeft className="size-4" /> Home
          </Button>
          <Button
            onClick={() => navigate("/dashboard")}
            className="h-10 gap-2 rounded-lg text-sm shadow-lg shadow-primary/20"
          >
            Open terminal
          </Button>
        </div>
      </div>
    </motion.main>
  );
}

import '@vly-ai/integrations';
import { Toaster } from "@/components/ui/sonner";
import { StandaloneAccountPage, StandaloneAuthPage } from "@/pages/StandaloneAuth";
import { getMarketApiBaseUrl } from "@/lib/market-api";
import { VlyToolbar } from "../vly-toolbar-readonly.tsx";
import { InstrumentationProvider } from "@/instrumentation.tsx";
import { StrictMode, useEffect, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes, useLocation } from "react-router";
import "./index.css";
import "./types/global.d.ts";

// The Node.js + PostgreSQL API is the only authenticated application backend.
// Convex is intentionally not selected even if VITE_CONVEX_URL is still present
// in an old deployment environment; this prevents the old dashboard/auth path
// from silently taking precedence over the clean-start backend.
const apiBaseUrl = getMarketApiBaseUrl();

const Landing = lazy(() => import("./pages/Landing.tsx"));
const DemoTerminal = lazy(() => import("./pages/DemoTerminal.tsx"));
const NotFound = lazy(() => import("./pages/NotFound.tsx"));
const ResearchWorkbench = lazy(() => import("./pages/ResearchWorkbench.tsx"));

function RouteLoading() {
  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="animate-pulse text-muted-foreground">Loading...</div>
    </div>
  );
}

function BackendUnavailable() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6 text-foreground">
      <section className="max-w-lg rounded-2xl border border-border bg-card p-7">
        <h1 className="text-xl font-semibold">SignalDesk API is not configured</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          Sign-in and the authenticated workspace require VITE_SIGNALDESK_API_URL,
          a PostgreSQL database, and server-side email credentials. No Convex or
          demo account is used as a fallback. The public demo remains available separately.
        </p>
        <a href="/demo" className="mt-5 inline-flex text-sm font-medium text-primary underline-offset-4 hover:underline">
          Open public demo
        </a>
      </section>
    </main>
  );
}

function RouteSyncer() {
  const location = useLocation();
  useEffect(() => {
    window.parent.postMessage(
      { type: "iframe-route-change", path: location.pathname },
      "*",
    );
  }, [location.pathname]);

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      if (event.data?.type === "navigate") {
        if (event.data.direction === "back") window.history.back();
        if (event.data.direction === "forward") window.history.forward();
      }
    }
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  return null;
}

function RoutesTree() {
  return (
    <Suspense fallback={<RouteLoading />}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route
          path="/auth"
          element={apiBaseUrl ? <StandaloneAuthPage /> : <BackendUnavailable />}
        />
        <Route path="/demo" element={<DemoTerminal />} />
        <Route path="/research" element={apiBaseUrl ? <ResearchWorkbench /> : <BackendUnavailable />} />
        <Route
          path="/dashboard"
          element={apiBaseUrl ? <StandaloneAccountPage /> : <BackendUnavailable />}
        />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <VlyToolbar />
    <InstrumentationProvider>
      <BrowserRouter>
        <RouteSyncer />
        <RoutesTree />
      </BrowserRouter>
      <Toaster />
    </InstrumentationProvider>
  </StrictMode>,
);

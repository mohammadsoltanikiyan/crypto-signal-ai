import '@vly-ai/integrations';
import { Toaster } from "@/components/ui/sonner";
import { RequireAuth } from "@/components/RequireAuth";
import { StandaloneAccountPage, StandaloneAuthPage } from "@/pages/StandaloneAuth";
import { getMarketApiBaseUrl } from "@/lib/market-api";
import { VlyToolbar } from "../vly-toolbar-readonly.tsx";
import { InstrumentationProvider } from "@/instrumentation.tsx";
import { ConvexAuthProvider } from "@convex-dev/auth/react";
import { ConvexReactClient } from "convex/react";
import { StrictMode, useEffect, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router";
import "./index.css";
import "./types/global.d.ts";

// Lazy load route components for better code splitting
const Landing = lazy(() => import("./pages/Landing.tsx"));
const AuthPage = lazy(() => import("./pages/Auth.tsx"));
const Dashboard = lazy(() => import("./pages/Dashboard.tsx"));
const DemoTerminal = lazy(() => import("./pages/DemoTerminal.tsx"));
const NotFound = lazy(() => import("./pages/NotFound.tsx"));

// Simple loading fallback for route transitions
function RouteLoading() {
  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="animate-pulse text-muted-foreground">Loading...</div>
    </div>
  );
}

// Convex continues to power the full workspace during migration. Without it,
// the independent API can provide real auth while the public demo stays explicit.
const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
const convex = convexUrl ? new ConvexReactClient(convexUrl) : null;
const standaloneApiUrl = getMarketApiBaseUrl();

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

function BackendUnavailable() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6 text-foreground">
      <section className="max-w-lg rounded-2xl border border-border bg-card p-7">
        <h1 className="text-xl font-semibold">Authentication service is not configured</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          This route no longer substitutes a demo session for a real account. Configure
          VITE_SIGNALDESK_API_URL and the server-side PostgreSQL/email credentials to enable
          sign-in. The public demo remains available separately.
        </p>
        <a href="/demo" className="mt-5 inline-flex text-sm font-medium text-primary underline-offset-4 hover:underline">
          Open public demo
        </a>
      </section>
    </main>
  );
}

function RoutesTree() {
  return (
    <Suspense fallback={<RouteLoading />}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route
          path="/auth"
          element={
            convex ? (
              <AuthPage redirectAfterAuth="/dashboard" />
            ) : standaloneApiUrl ? (
              <StandaloneAuthPage />
            ) : (
              <BackendUnavailable />
            )
          }
        />
        <Route path="/demo" element={<DemoTerminal />} />
        <Route
          path="/dashboard"
          element={
            convex ? (
              <RequireAuth>
                <Dashboard />
              </RequireAuth>
            ) : standaloneApiUrl ? (
              <StandaloneAccountPage />
            ) : (
              <Navigate to="/auth" replace />
            )
          }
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
      {convex ? (
        <ConvexAuthProvider client={convex}>
          <BrowserRouter>
            <RouteSyncer />
            <RoutesTree />
          </BrowserRouter>
          <Toaster />
        </ConvexAuthProvider>
      ) : (
        <BrowserRouter>
          <RouteSyncer />
          <RoutesTree />
          <Toaster />
        </BrowserRouter>
      )}
    </InstrumentationProvider>
  </StrictMode>,
);

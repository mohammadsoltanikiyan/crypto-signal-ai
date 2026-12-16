import { useEffect, useState, type ReactNode } from "react";
import { AppHeader } from "./AppHeader";
import { AppSidebar } from "./AppSidebar";
import { sectionDef, type DeskSection } from "./sections";

interface AppShellProps {
  active: DeskSection;
  onSelect: (section: DeskSection) => void;
  variant: "demo" | "live";
  onHome: () => void;
  context?: ReactNode;
  actions?: ReactNode;
  sidebarFooter?: ReactNode;
  children: ReactNode;
}

/**
 * Application shell for the SignalDesk workspace: fixed sidebar on desktop,
 * slide-over navigation on smaller screens, sticky command header and a wide
 * main workspace that uses the available screen width.
 */
export function AppShell({
  active,
  onSelect,
  variant,
  onHome,
  context,
  actions,
  sidebarFooter,
  children,
}: AppShellProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const section = sectionDef(active);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileOpen]);

  const handleSelect = (next: DeskSection) => {
    onSelect(next);
    setMobileOpen(false);
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <a
        href="#main-workspace"
        className="sr-only z-[60] rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to workspace
      </a>

      {/* Desktop sidebar */}
      <div className="fixed inset-y-0 left-0 z-40 hidden w-60 border-r border-sidebar-border lg:block">
        <AppSidebar
          active={active}
          onSelect={handleSelect}
          variant={variant}
          onHome={onHome}
          footer={sidebarFooter}
        />
      </div>

      {/* Mobile navigation drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
            className="absolute inset-0 bg-black/65 backdrop-blur-[2px]"
          />
          <div className="absolute inset-y-0 left-0 w-[272px] max-w-[82vw] border-r border-sidebar-border shadow-2xl shadow-black/60">
            <AppSidebar
              active={active}
              onSelect={handleSelect}
              variant={variant}
              onHome={onHome}
              onClose={() => setMobileOpen(false)}
              footer={sidebarFooter}
            />
          </div>
        </div>
      )}

      <div className="flex min-h-screen flex-col lg:pl-60">
        <AppHeader section={section} onMenu={() => setMobileOpen(true)} context={context} actions={actions} />
        <main
          id="main-workspace"
          className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8"
        >
          {children}
        </main>
        <footer className="border-t border-border px-4 py-4 sm:px-6 lg:px-8">
          <p className="text-[10px] uppercase tracking-[0.14em] text-faint">
            SignalDesk · Public market data only · Paper trading only — no real orders · Not financial
            advice
          </p>
        </footer>
      </div>
    </div>
  );
}

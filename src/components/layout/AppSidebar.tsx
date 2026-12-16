import type { ReactNode } from "react";
import { Home, X } from "lucide-react";
import { Brand } from "@/components/Brand";
import { cn } from "@/lib/utils";
import { NAV_GROUPS, SECTIONS, type DeskSection } from "./sections";

interface AppSidebarProps {
  active: DeskSection;
  onSelect: (section: DeskSection) => void;
  variant: "demo" | "live";
  onHome: () => void;
  onClose?: () => void;
  footer?: ReactNode;
}

export function AppSidebar({ active, onSelect, variant, onHome, onClose, footer }: AppSidebarProps) {
  const byId = new Map(SECTIONS.map((s) => [s.id, s]));

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-sidebar text-sidebar-foreground">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-sidebar-border px-4">
        <button type="button" onClick={onHome} className="rounded-md text-left" aria-label="SignalDesk home">
          <Brand />
        </button>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation"
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground lg:hidden"
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      <nav aria-label="Workspace sections" className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="mb-5 last:mb-0">
            <p className="sd-label mb-1.5 px-2.5 text-faint">{group.label}</p>
            <ul className="space-y-0.5">
              {group.ids.map((id) => {
                const item = byId.get(id);
                if (!item) return null;
                const isActive = active === id;
                const Icon = item.icon;
                return (
                  <li key={id}>
                    <button
                      type="button"
                      onClick={() => onSelect(id)}
                      aria-current={isActive ? "page" : undefined}
                      className={cn(
                        "group relative flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] font-medium transition-colors",
                        isActive
                          ? "bg-primary/10 text-primary"
                          : "text-muted-foreground hover:bg-white/[0.04] hover:text-foreground",
                      )}
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "absolute inset-y-1.5 left-0 w-[2px] rounded-full bg-primary transition-opacity",
                          isActive ? "opacity-100" : "opacity-0",
                        )}
                      />
                      <Icon
                        className={cn(
                          "size-4 shrink-0",
                          isActive ? "text-primary" : "text-faint group-hover:text-muted-foreground",
                        )}
                        strokeWidth={1.8}
                      />
                      <span className="truncate">{item.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="shrink-0 border-t border-sidebar-border p-3">
        <div className="mb-2 flex items-center gap-2 rounded-md border border-sidebar-border bg-[#0d1114]/60 px-2.5 py-2">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              variant === "live" ? "bg-gate-pass" : "bg-gate-warn",
            )}
          />
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-foreground">
              {variant === "live" ? "Live · Convex backend" : "Demo · synthetic data"}
            </p>
            <p className="truncate text-[10px] text-faint">
              {variant === "live" ? "Account-scoped scans and ledger" : "Pure engine runs in your browser"}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onHome}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-[12px] text-muted-foreground transition-colors hover:bg-white/[0.04] hover:text-foreground"
        >
          <Home className="size-3.5" />
          Home page
        </button>
        {footer && <div className="mt-2 border-t border-sidebar-border pt-2">{footer}</div>}
      </div>
    </div>
  );
}

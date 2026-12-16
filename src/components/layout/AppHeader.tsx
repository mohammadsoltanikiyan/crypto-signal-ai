import type { ReactNode } from "react";
import { Menu } from "lucide-react";
import type { SectionDef } from "./sections";

interface AppHeaderProps {
  section: SectionDef;
  onMenu: () => void;
  context?: ReactNode;
  actions?: ReactNode;
}

export function AppHeader({ section, onMenu, context, actions }: AppHeaderProps) {
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-background/90 px-4 backdrop-blur-md sm:px-6 lg:px-8">
      <button
        type="button"
        onClick={onMenu}
        aria-label="Open navigation"
        className="flex size-9 items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:text-foreground lg:hidden"
      >
        <Menu className="size-4" />
      </button>

      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-[13px] font-medium text-foreground">
          <span className="hidden text-faint sm:inline">SignalDesk</span>
          <span className="hidden text-faint sm:inline" aria-hidden>
            /
          </span>
          <span className="truncate">{section.label}</span>
        </p>
      </div>

      <div className="flex items-center gap-2">
        {context && <div className="hidden items-center gap-2 md:flex">{context}</div>}
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}

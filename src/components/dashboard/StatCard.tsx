import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type StatTone = "default" | "gold" | "positive" | "negative" | "warning" | "info";

export interface StatCardProps {
  label: string;
  value: string;
  sub?: string;
  icon?: LucideIcon;
  tone?: StatTone;
}

const toneText: Record<StatTone, string> = {
  default: "text-foreground",
  gold: "text-primary",
  positive: "text-gate-pass",
  negative: "text-gate-block",
  warning: "text-gate-warn",
  info: "text-info",
};

const toneIcon: Record<StatTone, string> = {
  default: "border-border bg-secondary/60 text-muted-foreground",
  gold: "border-primary/25 bg-primary/10 text-primary",
  positive: "border-gate-pass/25 bg-gate-pass/10 text-gate-pass",
  negative: "border-gate-block/25 bg-gate-block/10 text-gate-block",
  warning: "border-gate-warn/25 bg-gate-warn/10 text-gate-warn",
  info: "border-info/25 bg-info/10 text-info",
};

export function StatCard({ label, value, sub, icon: Icon, tone = "default" }: StatCardProps) {
  return (
    <div className="sd-panel relative overflow-hidden px-4 py-3.5 sm:px-5 sm:py-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="sd-label">{label}</p>
          <p
            className={cn(
              "sd-num mt-1.5 text-[22px] font-semibold leading-tight tracking-tight sm:text-2xl",
              toneText[tone],
            )}
          >
            {value}
          </p>
          {sub && <p className="mt-1 text-[11px] leading-4 text-muted-foreground">{sub}</p>}
        </div>
        {Icon && (
          <span
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-md border",
              toneIcon[tone],
            )}
          >
            <Icon className="size-4" strokeWidth={1.8} />
          </span>
        )}
      </div>
    </div>
  );
}

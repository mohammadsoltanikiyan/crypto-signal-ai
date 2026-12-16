import { Radar } from "lucide-react";
import type { ReactNode } from "react";

export function BrandTile({ className = "size-8" }: { className?: string }) {
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-md border border-gold-hover/35 bg-gradient-to-b from-primary to-[#b08f55] text-primary-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] ${className}`}
    >
      <Radar className="size-4.5" strokeWidth={2} />
    </span>
  );
}

export function Brand({ trailing }: { trailing?: ReactNode }) {
  return (
    <span className="flex items-center gap-2.5">
      <BrandTile />
      <span className="text-[15px] font-semibold tracking-tight text-foreground">
        Signal<span className="text-primary">Desk</span>
      </span>
      {trailing}
    </span>
  );
}

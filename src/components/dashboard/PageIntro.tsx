import type { ReactNode } from "react";

interface PageIntroProps {
  kicker: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}

export function PageIntro({ kicker, title, description, actions }: PageIntroProps) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <p className="sd-label text-primary">{kicker}</p>
        <h1 className="mt-1.5 text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
          {title}
        </h1>
        {description && (
          <p className="mt-1.5 max-w-3xl text-[13px] leading-6 text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

import {
  Activity,
  BarChart3,
  BrainCircuit,
  Gauge,
  LayoutDashboard,
  Settings,
  ShieldAlert,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export type DeskSection =
  | "overview"
  | "terminal"
  | "signals"
  | "research"
  | "portfolio"
  | "risk"
  | "system"
  | "settings";

export interface SectionDef {
  id: DeskSection;
  label: string;
  title: string;
  icon: LucideIcon;
}

export const SECTIONS: SectionDef[] = [
  { id: "overview", label: "Overview", title: "Command overview", icon: LayoutDashboard },
  { id: "terminal", label: "Market Terminal", title: "Market terminal", icon: BarChart3 },
  { id: "signals", label: "Signals", title: "Signal ledger", icon: Activity },
  { id: "research", label: "Research & Intelligence", title: "Research & intelligence", icon: BrainCircuit },
  { id: "portfolio", label: "Portfolio / Paper Trading", title: "Paper portfolio", icon: Wallet },
  { id: "risk", label: "Risk & Performance", title: "Risk & performance", icon: ShieldAlert },
  { id: "system", label: "System Health", title: "System health", icon: Gauge },
  { id: "settings", label: "Settings", title: "Settings", icon: Settings },
];

export const NAV_GROUPS: { label: string; ids: DeskSection[] }[] = [
  { label: "Workspace", ids: ["overview", "terminal", "signals"] },
  { label: "Intelligence", ids: ["research", "portfolio", "risk"] },
  { label: "Operations", ids: ["system", "settings"] },
];

export function sectionDef(id: DeskSection): SectionDef {
  return SECTIONS.find((s) => s.id === id) ?? SECTIONS[0];
}

export function isDeskSection(value: string): value is DeskSection {
  return SECTIONS.some((s) => s.id === value);
}

import { useEffect, useState } from "react";
import { isDeskSection, type DeskSection } from "@/components/layout/sections";

function readHash(): DeskSection {
  const hash = typeof window === "undefined" ? "" : window.location.hash.replace(/^#/, "");
  return isDeskSection(hash) ? hash : "overview";
}

/**
 * Keeps the active dashboard view in the URL hash (e.g. /dashboard#terminal)
 * so a refresh or shared link opens the same workspace section.
 */
export function useDeskSection(): [DeskSection, (s: DeskSection) => void] {
  const [section, setSection] = useState<DeskSection>(readHash);

  useEffect(() => {
    const onHash = () => setSection(readHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const select = (next: DeskSection) => {
    setSection(next);
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${next}`);
    }
  };

  return [section, select];
}

import * as React from "react"

const MOBILE_BREAKPOINT = 768
const mql = typeof window !== "undefined"
  ? window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
  : null

function subscribe(onChange: () => void) {
  mql?.addEventListener("change", onChange)
  return () => mql?.removeEventListener("change", onChange)
}

export function useIsMobile() {
  // useSyncExternalStore subscribes to the media query without the
  // setState-in-effect pattern (cascading renders); SSR snapshot matches the
  // original hook's "undefined → false" behavior.
  return React.useSyncExternalStore(
    subscribe,
    () => mql?.matches ?? false,
    () => false,
  )
}

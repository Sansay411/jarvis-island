import { useSyncExternalStore } from "react";

export const easeOut = [0.22, 1, 0.36, 1] as const;
export const duration = { exit: 0.1, enter: 0.16 };

export const springs = {
  shell: { type: "spring", stiffness: 420, damping: 32, mass: 0.65 },
} as const;

export const instant = { duration: 0 } as const;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(notify: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}

function readReducedMotion() {
  return window.matchMedia(REDUCED_MOTION).matches;
}

export function useInterfaceReducedMotion(setting = false) {
  const osReduced = useSyncExternalStore(subscribeReducedMotion, readReducedMotion, () => false);
  return setting || osReduced;
}

import { useReducedMotion } from "motion/react";

export const easeOut = [0.22, 1, 0.36, 1] as const;
export const duration = { exit: 0.1, press: 0.12, enter: 0.18, panel: 0.22, reducedFade: 0.08 };

export const springs = {
  shell: { type: "spring", stiffness: 500, damping: 36, mass: 0.6 },
  control: { type: "spring", stiffness: 540, damping: 40, mass: 0.55 },
} as const;

export const instant = { duration: 0 } as const;

export function useInterfaceReducedMotion(setting = false) {
  const osReduced = useReducedMotion();
  return setting || Boolean(osReduced);
}

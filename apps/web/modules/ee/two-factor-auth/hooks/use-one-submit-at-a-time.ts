"use client";

import { useCallback, useRef } from "react";

/**
 * Starts a request only when none from this form is in flight. A mutation's `isPending` (and the disabled
 * button it drives) updates a render late, so two quick submits (Enter twice, Enter as a field auto-submits)
 * would both send. TanStack Query then keeps only the later call's callbacks: a confirmation that turned
 * 2FA on could lose its backup codes to a second one that was refused. `start` is handed the function to
 * call once its request settles.
 */
export const useOneSubmitAtATime = () => {
  const inFlight = useRef(false);
  return useCallback((start: (settled: () => void) => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    start(() => {
      inFlight.current = false;
    });
  }, []);
};

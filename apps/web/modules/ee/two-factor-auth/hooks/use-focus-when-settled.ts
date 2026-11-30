"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * Focus a field once its request has settled. A refused field is still disabled when the mutation's
 * `onError` runs, and a disabled input can't take focus, so the focus waits for the commit that turns
 * `isPending` off. Returns the function `onError` calls with the field to focus.
 */
export const useFocusWhenSettled = <TField extends string>(
  isPending: boolean,
  setFocus: (field: TField) => void
) => {
  const fieldToFocus = useRef<TField | null>(null);

  useEffect(() => {
    if (isPending || fieldToFocus.current === null) return;
    setFocus(fieldToFocus.current);
    fieldToFocus.current = null;
  }, [isPending, setFocus]);

  return useCallback((field: TField) => {
    fieldToFocus.current = field;
  }, []);
};

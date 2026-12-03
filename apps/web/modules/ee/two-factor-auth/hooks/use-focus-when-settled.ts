"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type TFocusRequest<TField> = { field: TField; id: number };

/**
 * Focus a field once its request has settled. A refused field is still disabled when the mutation's
 * `onError` runs, and a disabled input can't take focus, so the focus waits for a commit with `isPending`
 * off. The request is state, not a ref, so queuing it is itself a commit that runs the effect: a refusal
 * that settles before a pending render ever committed still gets its focus. Each request has an id, and
 * the effect remembers the last one it served, so a request is focused once. Returns the function
 * `onError` calls with the field to focus.
 */
export const useFocusWhenSettled = <TField extends string>(
  isPending: boolean,
  setFocus: (field: TField) => void
) => {
  const [request, setRequest] = useState<TFocusRequest<TField> | null>(null);
  const servedId = useRef(0);

  useEffect(() => {
    if (isPending || request === null || request.id === servedId.current) return;
    servedId.current = request.id;
    setFocus(request.field);
  }, [isPending, request, setFocus]);

  return useCallback((field: TField) => {
    setRequest((previous) => ({ field, id: (previous?.id ?? 0) + 1 }));
  }, []);
};

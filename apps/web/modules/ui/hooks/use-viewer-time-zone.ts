"use client";

import { useSyncExternalStore } from "react";

/** The zone the server renders times in, and the browser keeps while it hydrates that markup. */
export const TIME_ZONE_BEFORE_HYDRATION = "UTC";

const subscribeToNothing = () => () => {};

const getViewerTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const getServerSnapshot = () => TIME_ZONE_BEFORE_HYDRATION;

/**
 * The viewer's IANA time zone, for showing a stored instant in their local time.
 *
 * The server does not know it, so the server render and the hydration render both use
 * `TIME_ZONE_BEFORE_HYDRATION`, and React re-renders in the browser's zone straight after. Formatting
 * with the runtime's default zone instead prints different text on each side: React error #418
 * (ENG-7069).
 */
export const useViewerTimeZone = (): string =>
  useSyncExternalStore(subscribeToNothing, getViewerTimeZone, getServerSnapshot);

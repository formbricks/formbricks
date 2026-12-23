"use client";

import { timeSince } from "@/lib/time";
import { useIsHydrated } from "./use-is-hydrated";

const emptyLabel = () => "";

// Even a short delay can cross a rounding boundary. Leave relative labels empty on the
// server and during hydration, then format them against the viewer's clock.
export const useTimeSince = (): typeof timeSince => (useIsHydrated() ? timeSince : emptyLabel);

"use client";

import { useSyncExternalStore } from "react";
import { timeSince } from "@/lib/time";

const subscribeToNothing = () => () => {};
const getClientSnapshot = () => timeSince;
const emptyLabel = () => "";
const getServerSnapshot = () => emptyLabel;

// Even a short delay can cross a rounding boundary. Leave relative labels empty on the
// server and during hydration, then format them against the viewer's clock.
export const useTimeSince = (): typeof timeSince =>
  useSyncExternalStore(subscribeToNothing, getClientSnapshot, getServerSnapshot);

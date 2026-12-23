"use client";

import { useSyncExternalStore } from "react";

const subscribeToNothing = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

/** False on the server and during hydration, true immediately on client-side navigation. */
export const useIsHydrated = () =>
  useSyncExternalStore(subscribeToNothing, getClientSnapshot, getServerSnapshot);

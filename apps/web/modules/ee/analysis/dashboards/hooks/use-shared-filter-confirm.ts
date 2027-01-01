import { useCallback, useState } from "react";
import {
  rememberSkipSharedFilterConfirm,
  skipsSharedFilterConfirm,
} from "../lib/shared-filter-confirm-store";

/** A filter change that reaches everyone who opens the dashboard. */
export type TSharedFilterChange = "pin" | "lock" | "unshare" | "remove" | "change" | "setDefault";

type TPendingChange = { change: TSharedFilterChange; run: () => void | Promise<void> };

/** Runs a change that reaches everyone once it is confirmed, or at once where this browser no longer asks. */
export const useSharedFilterConfirm = () => {
  const [pending, setPending] = useState<TPendingChange | null>(null);
  const confirm = useCallback((change: TSharedFilterChange, run: TPendingChange["run"]) => {
    if (skipsSharedFilterConfirm()) void run();
    else setPending({ change, run });
  }, []);
  return {
    confirm,
    pendingChange: pending?.change ?? null,
    accept: (skipNextTime: boolean) => {
      if (skipNextTime) rememberSkipSharedFilterConfirm();
      setPending(null);
      void pending?.run();
    },
    cancel: () => setPending(null),
  };
};

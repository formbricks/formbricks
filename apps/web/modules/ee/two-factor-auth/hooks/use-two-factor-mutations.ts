"use client";

import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import {
  confirmTwoFactorEnrollment,
  removeTwoFactor,
  startTwoFactorEnrollment,
} from "@/modules/ee/two-factor-auth/lib/api-client";
import {
  type TTwoFactorStatus,
  answeredAt,
  updateTwoFactorStatus,
} from "@/modules/ee/two-factor-auth/lib/query";
import { getTwoFactorStatusChange } from "@/modules/ee/two-factor-auth/lib/two-factor-errors";

export const twoFactorMutationKeys = {
  all: ["two-factor"] as const,
  enrollment: () => [...twoFactorMutationKeys.all, "enrollment"] as const,
  confirmation: () => [...twoFactorMutationKeys.all, "confirmation"] as const,
  removal: () => [...twoFactorMutationKeys.all, "removal"] as const,
};

/**
 * The request and the cache writes every 2FA mutation shares: a success sets what it proves
 * (`onSuccessStatus`), and a failure sets what its banner proves (a 409 saying 2FA is already on, say), so
 * the settings switch follows the server without the dialogs touching it. Each write is stamped with when
 * the server answered (`answeredAt`), so a page read from before the change can't undo it, and an answer
 * from before a page read since writes nothing (`updateTwoFactorStatus`).
 */
const useTwoFactorRequest = <TBody, TData>(
  send: (body: TBody, observer: { onResponse: (response: Response) => void }) => Promise<TData>,
  onSuccessStatus: Partial<TTwoFactorStatus>
) => {
  const queryClient = useQueryClient();
  // When the server answered this mutation's latest request; `null` while it is on its way, or when none
  // answered (a network failure), and then the browser's clock stands in.
  const answered = useRef<number | null>(null);
  const stamp = () => answered.current ?? Date.now();
  return {
    mutationFn: (body: TBody) => {
      answered.current = null;
      return send(body, {
        onResponse: (response) => {
          answered.current = answeredAt(response);
        },
      });
    },
    onSuccess: () => updateTwoFactorStatus(queryClient, onSuccessStatus, stamp()),
    onError: (error: unknown) => {
      const change = getTwoFactorStatusChange(error);
      if (change) updateTwoFactorStatus(queryClient, change, stamp());
    },
  };
};

/**
 * One mutation per 2FA route, each writing what its answer proves into `twoFactorKeys.status()`.
 * `gcTime: 0` drops a finished mutation from the cache as soon as its dialog unmounts, so the setup secret
 * and the backup codes don't stay in memory after the dialog that showed them. `networkMode: "always"`
 * sends the request even when the browser reports no network: TanStack would otherwise pause it, and a
 * paused change counts as pending, which locks the dialog until the network returns.
 */
export const useStartTwoFactorEnrollment = () => {
  // A started setup stays pending on the server until a code confirms it.
  const request = useTwoFactorRequest(startTwoFactorEnrollment, { hasPendingSetup: true });
  return useMutation({
    mutationKey: twoFactorMutationKeys.enrollment(),
    gcTime: 0,
    networkMode: "always",
    ...request,
  });
};

export const useConfirmTwoFactorEnrollment = () => {
  const request = useTwoFactorRequest(confirmTwoFactorEnrollment, { enabled: true, hasPendingSetup: false });
  return useMutation({
    mutationKey: twoFactorMutationKeys.confirmation(),
    gcTime: 0,
    networkMode: "always",
    ...request,
  });
};

export const useRemoveTwoFactor = () => {
  // Turning 2FA off deletes its setup too.
  const request = useTwoFactorRequest(removeTwoFactor, { enabled: false, hasPendingSetup: false });
  return useMutation({
    mutationKey: twoFactorMutationKeys.removal(),
    gcTime: 0,
    networkMode: "always",
    ...request,
  });
};

/**
 * Whether a 2FA change is on its way. A dialog stays open until it answers: closing it while a
 * confirmation runs would turn 2FA on and lose the backup codes it answers with.
 */
export const useIsTwoFactorChangePending = () =>
  useIsMutating({ mutationKey: twoFactorMutationKeys.all }) > 0;

"use client";

import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  confirmTwoFactorEnrollment,
  removeTwoFactor,
  startTwoFactorEnrollment,
} from "@/modules/ee/two-factor-auth/lib/api-client";
import { type TTwoFactorStatus, updateTwoFactorStatus } from "@/modules/ee/two-factor-auth/lib/query";
import { getTwoFactorStatusChange } from "@/modules/ee/two-factor-auth/lib/two-factor-errors";

export const twoFactorMutationKeys = {
  all: ["two-factor"] as const,
  enrollment: () => [...twoFactorMutationKeys.all, "enrollment"] as const,
  confirmation: () => [...twoFactorMutationKeys.all, "confirmation"] as const,
  removal: () => [...twoFactorMutationKeys.all, "removal"] as const,
};

/**
 * The cache writes every 2FA mutation shares: a success sets what it proves (`onSuccessStatus`), and a
 * failure sets what its banner proves (a 409 saying 2FA is already on, say), so the settings switch follows
 * the server without the dialogs touching it.
 */
const useTwoFactorStatusUpdates = (onSuccessStatus: Partial<TTwoFactorStatus>) => {
  const queryClient = useQueryClient();
  return {
    onSuccess: () => updateTwoFactorStatus(queryClient, onSuccessStatus),
    onError: (error: unknown) => {
      const change = getTwoFactorStatusChange(error);
      if (change) updateTwoFactorStatus(queryClient, change);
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
  const statusUpdates = useTwoFactorStatusUpdates({ hasPendingSetup: true });
  return useMutation({
    mutationKey: twoFactorMutationKeys.enrollment(),
    mutationFn: startTwoFactorEnrollment,
    gcTime: 0,
    networkMode: "always",
    ...statusUpdates,
  });
};

export const useConfirmTwoFactorEnrollment = () => {
  const statusUpdates = useTwoFactorStatusUpdates({ enabled: true, hasPendingSetup: false });
  return useMutation({
    mutationKey: twoFactorMutationKeys.confirmation(),
    mutationFn: confirmTwoFactorEnrollment,
    gcTime: 0,
    networkMode: "always",
    ...statusUpdates,
  });
};

export const useRemoveTwoFactor = () => {
  // Turning 2FA off deletes its setup too.
  const statusUpdates = useTwoFactorStatusUpdates({ enabled: false, hasPendingSetup: false });
  return useMutation({
    mutationKey: twoFactorMutationKeys.removal(),
    mutationFn: removeTwoFactor,
    gcTime: 0,
    networkMode: "always",
    ...statusUpdates,
  });
};

/**
 * Whether a 2FA change is on its way. A dialog stays open until it answers: closing it while a
 * confirmation runs would turn 2FA on and lose the backup codes it answers with.
 */
export const useIsTwoFactorChangePending = () =>
  useIsMutating({ mutationKey: twoFactorMutationKeys.all }) > 0;

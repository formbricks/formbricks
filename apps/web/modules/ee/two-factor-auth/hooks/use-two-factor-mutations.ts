"use client";

import { useIsMutating, useMutation } from "@tanstack/react-query";
import {
  confirmTwoFactorEnrollment,
  removeTwoFactor,
  startTwoFactorEnrollment,
} from "@/modules/ee/two-factor-auth/lib/api-client";

export const twoFactorMutationKeys = {
  all: ["two-factor"] as const,
  enrollment: () => [...twoFactorMutationKeys.all, "enrollment"] as const,
  confirmation: () => [...twoFactorMutationKeys.all, "confirmation"] as const,
  removal: () => [...twoFactorMutationKeys.all, "removal"] as const,
};

/**
 * One mutation per 2FA route. The setting's on/off state comes from the page and follows each response.
 * `gcTime: 0` drops a finished mutation from the cache as soon as its dialog unmounts, so the setup secret
 * and the backup codes don't stay in memory after the dialog that showed them. `networkMode: "always"`
 * sends the request even when the browser reports no network: TanStack would otherwise pause it, and a
 * paused change counts as pending, which locks the dialog until the network returns.
 */
export const useStartTwoFactorEnrollment = () =>
  useMutation({
    mutationKey: twoFactorMutationKeys.enrollment(),
    mutationFn: startTwoFactorEnrollment,
    gcTime: 0,
    networkMode: "always",
  });

export const useConfirmTwoFactorEnrollment = () =>
  useMutation({
    mutationKey: twoFactorMutationKeys.confirmation(),
    mutationFn: confirmTwoFactorEnrollment,
    gcTime: 0,
    networkMode: "always",
  });

export const useRemoveTwoFactor = () =>
  useMutation({
    mutationKey: twoFactorMutationKeys.removal(),
    mutationFn: removeTwoFactor,
    gcTime: 0,
    networkMode: "always",
  });

/**
 * Whether a 2FA change is on its way. A dialog stays open until it answers: closing it while a
 * confirmation runs would turn 2FA on and lose the backup codes it answers with.
 */
export const useIsTwoFactorChangePending = () =>
  useIsMutating({ mutationKey: twoFactorMutationKeys.all }) > 0;

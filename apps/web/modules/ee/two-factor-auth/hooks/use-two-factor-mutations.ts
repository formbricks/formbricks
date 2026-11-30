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
 * One mutation per 2FA route. Nothing is cached: the setting's on/off state comes from the page and is
 * updated from each response, and the setup secret and backup codes must never sit in a query cache.
 */
export const useStartTwoFactorEnrollment = () =>
  useMutation({ mutationKey: twoFactorMutationKeys.enrollment(), mutationFn: startTwoFactorEnrollment });

export const useConfirmTwoFactorEnrollment = () =>
  useMutation({ mutationKey: twoFactorMutationKeys.confirmation(), mutationFn: confirmTwoFactorEnrollment });

export const useRemoveTwoFactor = () =>
  useMutation({ mutationKey: twoFactorMutationKeys.removal(), mutationFn: removeTwoFactor });

/**
 * Whether a 2FA change is on its way. A dialog stays open until it answers: closing it while a
 * confirmation runs would turn 2FA on and lose the backup codes it answers with.
 */
export const useIsTwoFactorChangePending = () =>
  useIsMutating({ mutationKey: twoFactorMutationKeys.all }) > 0;

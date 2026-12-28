import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";

/**
 * What a refused invite write says to the creator. A refused row names its reason in `invalid_params`
 * ("This external reference already has an invite on another Link"), which says more than the call's
 * summary ("One or more rows can't be made").
 */
export const getInviteErrorMessage = (error: unknown, fallbackMessage: string): string =>
  (error instanceof V3ApiError ? error.invalid_params?.[0]?.reason : undefined) ??
  getV3ApiErrorMessage(error, fallbackMessage);

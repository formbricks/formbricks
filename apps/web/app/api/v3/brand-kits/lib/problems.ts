import "server-only";
import { capCustomCssIssues, customCssErrorsToInvalidParams } from "@/app/api/v3/lib/custom-css";
import {
  problemBrandKitImagesPlanRequired,
  problemBrandKitsPlanRequired,
  problemConflict,
  problemCustomCssInvalid,
  problemCustomCssPlanRequired,
  problemForbidden,
  problemNotFound,
  problemUnprocessableContent,
} from "@/app/api/v3/lib/response";
import {
  BrandKitAvailabilityInUseError,
  BrandKitChangedError,
  BrandKitImageLocationError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitLimitReachedError,
  BrandKitNameRequiredError,
  BrandKitNameTakenError,
  BrandKitNotUsableError,
  BrandKitWorkspaceNotFoundError,
  BrandKitsPlanRequiredError,
  DefaultBrandKitOwnerChangedError,
} from "@/modules/brand-kits/lib/kit-errors";
import { BRAND_KIT_NAME_MAX_LENGTH } from "@/modules/brand-kits/types";
import { CustomCssInvalidError, CustomCssPlanRequiredError } from "@/modules/custom-css/lib/service";

/**
 * A Workspace or Organization default kit write whose `expectedUpdatedAt` no longer matches: 409 with the
 * same `details` as the kit PATCH's `brand_kit_changed`, so a client re-reads and retries. `null` for any
 * other error.
 */
export const defaultBrandKitOwnerChangedToProblem = (
  error: unknown,
  requestId: string,
  instance?: string
): Response | null => {
  if (!(error instanceof DefaultBrandKitOwnerChangedError)) return null;
  const currentUpdatedAt = error.currentUpdatedAt.toISOString();
  return problemConflict(
    requestId,
    `The ${error.owner} changed since it was last read; updatedAt is now ${currentUpdatedAt}. Re-read it and retry.`,
    instance,
    {
      code: "conflict",
      details: { expectedUpdatedAt: error.expectedUpdatedAt.toISOString(), currentUpdatedAt },
    }
  );
};

/**
 * A kit name over `BRAND_KIT_NAME_MAX_LENGTH` characters (trimmed, as it is stored): 422 naming the limit,
 * or `null` for a name within it or none. Every write that takes a name — the internal kit routes and v3
 * (and so MCP) create and patch — asks this before anything else.
 */
export const brandKitNameLimitProblem = (
  name: string | undefined,
  requestId: string,
  instance?: string
): Response | null => {
  if (name === undefined || name.trim().length <= BRAND_KIT_NAME_MAX_LENGTH) return null;
  const reason = `A brand kit name has at most ${BRAND_KIT_NAME_MAX_LENGTH} characters.`;
  return problemUnprocessableContent(requestId, reason, {
    instance,
    invalid_params: [{ name: "name", reason, code: "limit_exceeded" }],
  });
};

/**
 * A kit the caller named but can't use in the workspace (a survey's kit, a Workspace default kit), as v3
 * answers kits: 404 for an unknown kit or one of another organization, 403 for one not available there
 * (ENG-7661, as `requireV3BrandKitAccess` does). `null` for any other error.
 */
export const brandKitNotUsableToProblem = (
  error: unknown,
  requestId: string,
  instance?: string
): Response | null => {
  if (!(error instanceof BrandKitNotUsableError)) return null;
  return error.reason === "not_found"
    ? problemNotFound(requestId, "BrandKit", error.brandKitId, instance)
    : problemForbidden(requestId, error.message, instance);
};

/**
 * The kit service's rule errors as problems, shared by the internal kit routes and v3 (and so MCP).
 * `null` for anything else, including `BrandKitNotFoundError`: the internal routes answer it 403 (no
 * existence leak inside a path organization), v3 answers 404.
 */
export const brandKitErrorToProblem = (
  error: unknown,
  requestId: string,
  instance?: string
): Response | null => {
  if (error instanceof BrandKitNameRequiredError) {
    return problemUnprocessableContent(requestId, error.message, {
      instance,
      code: "brand_kit_name_required",
      invalid_params: [{ name: "name", reason: error.message, code: "missing_required_field" }],
    });
  }
  if (error instanceof BrandKitNameTakenError) {
    return problemConflict(requestId, error.message, instance, { code: "brand_kit_name_taken" });
  }
  if (error instanceof BrandKitsPlanRequiredError) {
    return problemBrandKitsPlanRequired(requestId, error.message, instance);
  }
  if (error instanceof BrandKitLimitReachedError) {
    return problemUnprocessableContent(requestId, error.message, {
      instance,
      code: "brand_kit_limit_reached",
      details: { count: error.count, limit: error.limit },
    });
  }
  if (error instanceof BrandKitImageLocationError) {
    return problemUnprocessableContent(requestId, error.message, {
      instance,
      code: "brand_kit_image_location",
      invalid_params: [{ name: error.field, reason: error.message, code: "invalid_reference" }],
    });
  }
  if (error instanceof BrandKitImagesPlanRequiredError) {
    return problemBrandKitImagesPlanRequired(requestId, error.message, instance);
  }
  if (error instanceof BrandKitChangedError) {
    const currentUpdatedAt = error.currentUpdatedAt.toISOString();
    return problemConflict(
      requestId,
      `The brand kit changed since it was last read; updatedAt is now ${currentUpdatedAt}. Re-read the kit and retry.`,
      instance,
      {
        code: "brand_kit_changed",
        details: { expectedUpdatedAt: error.expectedUpdatedAt.toISOString(), currentUpdatedAt },
      }
    );
  }
  if (error instanceof BrandKitInUseError) {
    return problemConflict(requestId, error.message, instance, {
      code: "brand_kit_in_use",
      details: error.usage,
    });
  }
  if (error instanceof BrandKitAvailabilityInUseError) {
    return problemConflict(requestId, error.message, instance, {
      code: "brand_kit_availability_in_use",
      details: error.usage,
    });
  }
  if (error instanceof BrandKitWorkspaceNotFoundError) {
    return problemUnprocessableContent(requestId, error.message, {
      instance,
      invalid_params: [
        { name: "availability.workspaceIds", reason: error.message, code: "invalid_reference" },
      ],
    });
  }
  if (error instanceof CustomCssPlanRequiredError) {
    return problemCustomCssPlanRequired(requestId, error.message, instance);
  }
  if (error instanceof CustomCssInvalidError) {
    return problemCustomCssInvalid(requestId, {
      invalid_params: customCssErrorsToInvalidParams(error.errors),
      errors: capCustomCssIssues(error.errors),
      instance,
    });
  }
  return null;
};

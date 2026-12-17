import { z } from "zod";
import { ZId } from "@formbricks/types/common";
import { withV3ApiWrapper } from "@/app/api/v3/lib/api-wrapper";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { problemForbidden, problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { assertBrandKitUsable } from "@/modules/brand-kits/lib/kit-use-check";
import { getBrandKitDeliveredCss } from "@/modules/brand-kits/lib/service";

const ZParams = z.object({ workspaceId: ZId, brandKitId: ZId }).strict();

/**
 * `GET /api/internal/workspaces/{workspaceId}/brand-kits/{brandKitId}/css`: the compiled CSS a kit delivers
 * to respondents, for the survey editor's preview of a kit picked but not saved yet. Only for a kit the
 * caller can use in the workspace (as the save checks); any other kit answers the same 403, so kit ids
 * can't be probed, as on the other internal kit routes. The CSS source stays on the server.
 */
export const GET = withV3ApiWrapper({
  auth: "session",
  schemas: { params: ZParams },
  handler: async ({ authentication, parsedInput, requestId, instance }) => {
    const actor = getV3AuthorizationActor(authentication);
    if (!actor) return problemUnauthorized(requestId, "Session required", instance);
    const { workspaceId, brandKitId } = parsedInput.params;
    try {
      await assertBrandKitUsable({ actor, brandKitId, workspaceId });
    } catch (error) {
      if (error instanceof BrandKitNotUsableError) return problemForbidden(requestId, undefined, instance);
      throw error;
    }
    return successResponse({ compiled: (await getBrandKitDeliveredCss(brandKitId)) ?? null }, { requestId });
  },
});

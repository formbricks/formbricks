import { logger } from "@formbricks/logger";
import { ZId } from "@formbricks/types/common";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { readSdkClient } from "@/app/api/v1/client/[workspaceId]/environment/lib/sdk-client";
import { responses } from "@/app/lib/api/response";
import { THandlerParams, withV1ApiWrapper } from "@/app/lib/api/with-api-logging";
import { resolveClientApiIds } from "@/lib/utils/resolve-client-id";
import { getTargetingList } from "./lib/targeting-list";

export const OPTIONS = async (): Promise<Response> => {
  return responses.successResponse({}, true, "public, s-maxage=3600, max-age=3600");
};

/**
 * The Targeting list (ADR 0072): what SDK Core reads on a 6.3+ server in place of `/environment`.
 * Only SDK Core asks for it, so the Old SDK rule (`forOldSdk`) never applies here.
 */
export const GET = withV1ApiWrapper({
  handler: async ({ req, props }: THandlerParams<{ params: Promise<{ workspaceId: string }> }>) => {
    const params = await props.params;

    try {
      const idParam = params.workspaceId.trim();
      if (!ZId.safeParse(idParam).success) {
        return { response: responses.badRequestResponse("Invalid ID format", undefined, true) };
      }

      // Accepts an environment id too, like every client route.
      const resolved = await resolveClientApiIds(idParam);
      if (!resolved) {
        return { response: responses.notFoundResponse("Workspace", idParam) };
      }
      const { workspaceId } = resolved;

      const { data } = await getTargetingList(workspaceId);

      // Samples traffic once a minute per URL behind the CDN, like the environment route's line.
      const sdkClient = readSdkClient(new URL(req.url).searchParams);
      if (sdkClient) logger.info({ workspaceId, ...sdkClient }, "SDK Core targeting request");
      const now = Date.now();

      return {
        response: responses.successResponse(
          {
            data,
            expiresAt: new Date(now + 1000 * 60 * 60),
            serverTime: new Date(now),
          },
          true,
          // Same as `/environment`: in step with the 60 s Redis cache.
          "public, s-maxage=60, max-age=60, stale-while-revalidate=60, stale-if-error=60"
        ),
      };
    } catch (err) {
      if (err instanceof ResourceNotFoundError) {
        return { response: responses.notFoundResponse(err.resourceType, err.resourceId) };
      }

      const error = err instanceof Error ? err : new Error(String(err));
      logger.error(
        { error, url: req.url, workspaceId: params.workspaceId },
        "Error in GET /api/v2/client/[workspaceId]/targeting"
      );
      return {
        response: responses.internalServerErrorResponse(
          "An error occurred while processing your request.",
          true
        ),
        error,
      };
    }
  },
});

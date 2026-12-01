import "server-only";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { getV3AuthorizationActor, requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  problemForbidden,
  problemUnauthorized,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { assertCanUseBrandKit } from "@/modules/brand-kits/lib/authorization";
import { setWorkspaceDefaultBrandKit } from "@/modules/brand-kits/lib/service";

/**
 * `GET` and `PATCH /api/v3/workspaces/{workspaceId}` (ENG-7670): a workspace's name, organization and
 * Workspace default kit, the kit its new surveys start with. Only `defaultBrandKitId` can be changed.
 */

export const ZV3WorkspaceParams = z.object({ workspaceId: z.cuid2() }).strict();

export const ZV3WorkspacePatchBody = z.object({ defaultBrandKitId: z.cuid2() }).strict();

export type TV3WorkspacePatchBody = z.infer<typeof ZV3WorkspacePatchBody>;

/** `WorkspaceResource` in the v3 spec. */
export type TV3WorkspaceResource = {
  id: string;
  name: string;
  organizationId: string;
  defaultBrandKitId: string;
};

type TContext = {
  authentication: TV3Authentication;
  workspaceId: string;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

const readWorkspace = async (workspaceId: string): Promise<TV3WorkspaceResource | null> =>
  prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, name: true, organizationId: true, defaultBrandKitId: true },
  });

const respond = async ({ workspaceId, requestId, instance }: TContext): Promise<Response> => {
  const workspace = await readWorkspace(workspaceId);
  // Deleted since the access check: the same 403 as any unreachable workspace.
  if (!workspace) return problemForbidden(requestId, undefined, instance);
  return successResponse(workspace, { requestId });
};

export async function getV3Workspace(context: TContext): Promise<Response> {
  const { authentication, workspaceId, requestId, instance } = context;
  try {
    const access = await requireV3WorkspaceAccess(authentication, workspaceId, "read", requestId, instance);
    if (access instanceof Response) return access;
    return await respond(context);
  } catch (error) {
    return mapV3ThrownError(error, {
      log: logger.withContext({ requestId, workspaceId }),
      requestId,
      instance,
      operation: "workspaces.get",
    });
  }
}

/**
 * Make a kit the Workspace default kit. The caller needs Manage access to the workspace (403 otherwise),
 * and the kit must be usable there — one of the organization's kits, available in this workspace
 * (ADR-0066). Any other kit is a 422 naming `defaultBrandKitId`. Existing surveys keep their kit.
 */
export async function patchV3Workspace({
  body,
  ...context
}: TContext & { body: TV3WorkspacePatchBody }): Promise<Response> {
  const { authentication, workspaceId, requestId, instance, auditLog } = context;
  const log = logger.withContext({ requestId, workspaceId });
  if (auditLog) auditLog.targetId = workspaceId;
  try {
    const access = await requireV3WorkspaceAccess(authentication, workspaceId, "manage", requestId, instance);
    if (access instanceof Response) return access;
    const actor = getV3AuthorizationActor(authentication);
    if (!actor) return problemUnauthorized(requestId, "Not authenticated", instance);

    try {
      await assertCanUseBrandKit({ actor, brandKitId: body.defaultBrandKitId, workspaceId });
    } catch (error) {
      if (!(error instanceof AuthorizationError) && !(error instanceof ResourceNotFoundError)) throw error;
      log.warn({ statusCode: 422, errorCode: error.name }, "Brand kit not usable in the workspace");
      return problemUnprocessableContent(requestId, "The brand kit is not available in this workspace.", {
        instance,
        invalid_params: [
          {
            name: "defaultBrandKitId",
            reason: "Not a brand kit available in this workspace",
            code: "invalid_reference",
          },
        ],
      });
    }

    const { organizationId, previousBrandKitId } = await setWorkspaceDefaultBrandKit(
      workspaceId,
      body.defaultBrandKitId
    );
    if (auditLog) {
      auditLog.organizationId = organizationId;
      auditLog.oldObject = { defaultBrandKitId: previousBrandKitId };
      auditLog.newObject = { defaultBrandKitId: body.defaultBrandKitId };
    }
    return await respond(context);
  } catch (error) {
    return mapV3ThrownError(error, { log, requestId, instance, operation: "workspaces.patch" });
  }
}

import "server-only";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import {
  brandKitNotUsableToProblem,
  defaultBrandKitOwnerChangedToProblem,
} from "@/app/api/v3/brand-kits/lib/problems";
import { getV3AuthorizationActor, requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemForbidden, problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { assertBrandKitUsable } from "@/modules/brand-kits/lib/kit-use-check";
import { setWorkspaceDefaultBrandKit } from "@/modules/brand-kits/lib/service";

/**
 * `GET` and `PATCH /api/v3/workspaces/{workspaceId}` (ENG-7670): a workspace's name, organization and
 * Workspace default kit, the kit its new surveys start with. Only `defaultBrandKitId` can be changed.
 */

export const ZV3WorkspaceParams = z.object({ workspaceId: z.cuid2() }).strict();

/**
 * `expectedUpdatedAt` is the workspace's `updatedAt` from the caller's last read: a workspace changed since
 * answers 409 and nothing is written (CODING_STANDARDS "API Design"). Omitted, the write applies to the
 * workspace as it is stored.
 */
export const ZV3WorkspacePatchBody = z
  .object({ defaultBrandKitId: z.cuid2(), expectedUpdatedAt: z.iso.datetime({ offset: true }).optional() })
  .strict();

export type TV3WorkspacePatchBody = z.infer<typeof ZV3WorkspacePatchBody>;

/** `WorkspaceResource` in the v3 spec. */
export type TV3WorkspaceResource = {
  id: string;
  name: string;
  organizationId: string;
  defaultBrandKitId: string;
  updatedAt: string;
};

type TContext = {
  authentication: TV3Authentication;
  workspaceId: string;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

const readWorkspace = async (workspaceId: string): Promise<TV3WorkspaceResource | null> => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, name: true, organizationId: true, defaultBrandKitId: true, updatedAt: true },
  });
  return workspace ? { ...workspace, updatedAt: workspace.updatedAt.toISOString() } : null;
};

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
 * (ADR-0068): an unknown kit or one of another organization is a 404, one not available here a 403, as
 * for the kit itself. Existing surveys keep their kit.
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

    await assertBrandKitUsable({ actor, brandKitId: body.defaultBrandKitId, workspaceId });

    const { organizationId, previousBrandKitId } = await setWorkspaceDefaultBrandKit(
      workspaceId,
      body.defaultBrandKitId,
      body.expectedUpdatedAt === undefined ? undefined : new Date(body.expectedUpdatedAt)
    );
    if (auditLog) {
      auditLog.organizationId = organizationId;
      auditLog.oldObject = { defaultBrandKitId: previousBrandKitId };
      auditLog.newObject = { defaultBrandKitId: body.defaultBrandKitId };
    }
    return await respond(context);
  } catch (error) {
    const kitProblem = brandKitNotUsableToProblem(error, requestId, instance);
    if (kitProblem) {
      log.warn({ statusCode: kitProblem.status }, "Brand kit not usable in the workspace");
      return kitProblem;
    }
    const changed = defaultBrandKitOwnerChangedToProblem(error, requestId, instance);
    if (changed) {
      log.warn({ statusCode: 409 }, "Workspace changed since the caller's read");
      return changed;
    }
    return mapV3ThrownError(error, { log, requestId, instance, operation: "workspaces.patch" });
  }
}

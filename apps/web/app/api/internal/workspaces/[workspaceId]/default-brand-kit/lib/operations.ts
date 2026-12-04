import "server-only";
import { forbidOnRefusal } from "@/app/api/internal/lib/refusal";
import type { TWorkspaceRequestContext } from "@/app/api/internal/lib/types";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { applyRateLimitOrRespond } from "@/app/api/v3/lib/operation-rate-limit";
import { problemUnauthorized, successResponse } from "@/app/api/v3/lib/response";
import { assertCanSetWorkspaceDefaultBrandKit } from "@/modules/brand-kits/lib/authorization";
import { setWorkspaceDefaultBrandKit } from "@/modules/brand-kits/lib/service";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { TWorkspaceDefaultBrandKitBody, TWorkspaceDefaultBrandKitResource } from "../schemas";

type TRequestContext = TWorkspaceRequestContext & { body: TWorkspaceDefaultBrandKitBody };

/**
 * `PUT /api/internal/workspaces/{workspaceId}/default-brand-kit`: make a kit the workspace's Workspace
 * default kit (ENG-7663), the kit its new surveys start with. Existing surveys keep their kit (ADR-0065).
 * The caller needs Manage access to the workspace and must be able to use the kit there
 * (`assertCanSetWorkspaceDefaultBrandKit`, ADR-0066). An unknown kit, a kit of another organization and a
 * kit not available in the workspace all answer the same 403.
 */
export async function setWorkspaceDefaultBrandKitOperation({
  authentication,
  workspaceId,
  body,
  requestId,
  instance,
  auditLog,
}: TRequestContext): Promise<Response> {
  if (auditLog) auditLog.targetId = workspaceId;

  const actor = getV3AuthorizationActor(authentication);
  if (actor?.type !== "user") return problemUnauthorized(requestId, "Session required", instance);

  const refused = await forbidOnRefusal(
    () => assertCanSetWorkspaceDefaultBrandKit({ actor, brandKitId: body.brandKitId, workspaceId }),
    requestId,
    instance
  );
  if (refused) return refused;

  const limited = await applyRateLimitOrRespond(rateLimitConfigs.actions.stateMutation, workspaceId, {
    requestId,
    instance,
  });
  if (limited) return limited;

  // Throws `ResourceNotFoundError` for a workspace deleted since the check: the wrapper's uniform 403.
  const { organizationId, previousBrandKitId } = await setWorkspaceDefaultBrandKit(
    workspaceId,
    body.brandKitId
  );
  if (auditLog) {
    auditLog.organizationId = organizationId;
    auditLog.oldObject = { defaultBrandKitId: previousBrandKitId };
    auditLog.newObject = { defaultBrandKitId: body.brandKitId };
  }

  const resource: TWorkspaceDefaultBrandKitResource = { workspaceId, defaultBrandKitId: body.brandKitId };
  return successResponse(resource, { requestId });
}

import "server-only";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { requireTopicDirectoryAccess } from "@/app/api/v3/taxonomy/lib/access";
import type { TTopicDirectoryParams } from "@/app/api/v3/taxonomy/lib/topic-operations";
import { can } from "@/lib/authorization";

export async function requireTopicDraftAccess(params: TTopicDirectoryParams) {
  const access = await requireTopicDirectoryAccess(params, "manage");
  if (!access.ok) return access;
  const actor = getV3AuthorizationActor(params.authentication);
  if (
    actor?.type !== "user" ||
    !(await can(actor, "organization.manage", { type: "organization", id: access.organizationId }))
  )
    return { ok: false, response: problemForbidden(params.requestId, undefined, params.instance) } as const;
  return { ...access, actorId: `user:${actor.id}` };
}

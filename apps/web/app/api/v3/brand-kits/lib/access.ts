import "server-only";
import { logger } from "@formbricks/logger";
import type { TAuthenticationApiKey } from "@formbricks/types/auth";
import { problemForbidden, problemNotFound, problemUnauthorized } from "@/app/api/v3/lib/response";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { type TAuthorizationActor, can } from "@/lib/authorization";
import { getBrandKitOrganizationId } from "@/modules/brand-kits/lib/kits";

/**
 * Who reaches brand kits through v3 (ENG-7670). The same people as the kit pages for signed-in users:
 * organization owners and managers (`organization.manage`, and the kit's own `brandKit.manage`,
 * ADR-0066), for reads as well as writes.
 *
 * `brand_kit#manage` admits users only, so an API key of the organization reaches kits through its
 * organization access instead: Access Control read lists and reads them (`organization.read_access`),
 * Access Control write manages them (`organization.manage_access`). A key never reaches another
 * organization's kits.
 *
 * Answers: 401 unauthenticated; 403 for an organization the caller can't manage kits in; for a kit by
 * id, 404 when it is unknown or of an organization the caller is not in, else 403.
 */
export type TV3BrandKitAccessLevel = "read" | "write";

export type TV3BrandKitAccess = {
  organizationId: string;
  actor: TAuthorizationActor;
  /** Who the custom CSS budget charges: the user or the key. */
  principal: string;
};

const API_KEY_ACTIONS = {
  read: "organization.read_access",
  write: "organization.manage_access",
} as const;

type TBaseParams = {
  authentication: TV3Authentication;
  level: TV3BrandKitAccessLevel;
  requestId: string;
  instance?: string;
};

const resolveActor = (
  authentication: TV3Authentication
): { actor: TAuthorizationActor; keyOrganizationId?: string } | null => {
  if (!authentication) return null;
  if ("user" in authentication && authentication.user?.id) {
    return { actor: { type: "user", id: authentication.user.id } };
  }
  const key = authentication as TAuthenticationApiKey;
  if (!key.apiKeyId) return null;
  return { actor: { type: "apiKey", id: key.apiKeyId }, keyOrganizationId: key.organizationId };
};

const canApiKey = (actor: TAuthorizationActor, organizationId: string, level: TV3BrandKitAccessLevel) =>
  can(actor, API_KEY_ACTIONS[level], { type: "organization", id: organizationId });

/** Kits of `organizationId` as a whole: list and create. */
export async function requireV3BrandKitsAccess({
  organizationId,
  ...params
}: TBaseParams & { organizationId: string }): Promise<Response | TV3BrandKitAccess> {
  const { authentication, level, requestId, instance } = params;
  const resolved = resolveActor(authentication);
  if (!resolved) return problemUnauthorized(requestId, "Not authenticated", instance);
  const { actor, keyOrganizationId } = resolved;
  const log = logger.withContext({ requestId, organizationId });

  const allowed =
    actor.type === "user"
      ? await can(actor, "organization.manage", { type: "organization", id: organizationId })
      : keyOrganizationId === organizationId && (await canApiKey(actor, organizationId, level));
  if (!allowed) {
    log.warn({ statusCode: 403, actorType: actor.type }, "Brand kit access refused");
    return problemForbidden(requestId, "You are not authorized to access this resource", instance);
  }
  return { organizationId, actor, principal: actor.id };
}

/** One kit by id: read, patch, delete. */
export async function requireV3BrandKitAccess({
  brandKitId,
  ...params
}: TBaseParams & { brandKitId: string }): Promise<Response | TV3BrandKitAccess> {
  const { authentication, level, requestId, instance } = params;
  const resolved = resolveActor(authentication);
  if (!resolved) return problemUnauthorized(requestId, "Not authenticated", instance);
  const { actor, keyOrganizationId } = resolved;
  const log = logger.withContext({ requestId, brandKitId });
  const notFound = () => problemNotFound(requestId, "BrandKit", brandKitId, instance);
  const forbidden = () =>
    problemForbidden(requestId, "You are not authorized to access this resource", instance);

  const organizationId = await getBrandKitOrganizationId(brandKitId);
  if (!organizationId) return notFound();

  if (actor.type === "apiKey") {
    if (keyOrganizationId !== organizationId) return notFound();
    if (!(await canApiKey(actor, organizationId, level))) {
      log.warn({ statusCode: 403 }, "API key may not reach this brand kit");
      return forbidden();
    }
    return { organizationId, actor, principal: actor.id };
  }

  if (await can(actor, "brandKit.manage", { type: "brandKit", id: brandKitId })) {
    return { organizationId, actor, principal: actor.id };
  }
  // A member of the kit's organization learns the kit exists; anyone else can't tell it from none.
  if (!(await can(actor, "organization.read", { type: "organization", id: organizationId }))) {
    return notFound();
  }
  log.warn({ statusCode: 403 }, "User may not manage this brand kit");
  return forbidden();
}

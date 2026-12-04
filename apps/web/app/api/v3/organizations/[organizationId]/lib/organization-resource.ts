import "server-only";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { requireV3BrandKitAccess, requireV3BrandKitsAccess } from "@/app/api/v3/brand-kits/lib/access";
import { defaultBrandKitOwnerChangedToProblem } from "@/app/api/v3/brand-kits/lib/problems";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import { problemForbidden, problemUnprocessableContent, successResponse } from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { getBrandKitOrganizationId, setOrganizationDefaultBrandKit } from "@/modules/brand-kits/lib/kits";

/**
 * `GET` and `PATCH /api/v3/organizations/{organizationId}` (ENG-7670): the organization's name and its
 * Organization default kit, the kit new workspaces start with. Only `defaultBrandKitId` can be changed,
 * by those who manage the organization's kits (owners and managers, or an API key with Access Control
 * write; see `brand-kits/lib/access.ts`). Reads need the same people's read access.
 */

export const ZV3OrganizationParams = z.object({ organizationId: z.cuid2() }).strict();

/**
 * `expectedUpdatedAt` is the organization's `updatedAt` from the caller's last read: an organization changed
 * since answers 409 and nothing is written (CODING_STANDARDS "API Design"). Omitted, the write applies to
 * the organization as it is stored.
 */
export const ZV3OrganizationPatchBody = z
  .object({ defaultBrandKitId: z.cuid2(), expectedUpdatedAt: z.iso.datetime({ offset: true }).optional() })
  .strict();

export type TV3OrganizationPatchBody = z.infer<typeof ZV3OrganizationPatchBody>;

/** `OrganizationResource` in the v3 spec. */
export type TV3OrganizationResource = {
  id: string;
  name: string;
  defaultBrandKitId: string | null;
  updatedAt: string;
};

type TContext = {
  authentication: TV3Authentication;
  organizationId: string;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

const respond = async ({ organizationId, requestId, instance }: TContext): Promise<Response> => {
  const organization = await prisma.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true, defaultBrandKitId: true, updatedAt: true },
  });
  if (!organization) return problemForbidden(requestId, undefined, instance);
  const resource: TV3OrganizationResource = {
    ...organization,
    updatedAt: organization.updatedAt.toISOString(),
  };
  return successResponse(resource, { requestId });
};

export async function getV3Organization(context: TContext): Promise<Response> {
  const { requestId, instance, organizationId } = context;
  try {
    const access = await requireV3BrandKitsAccess({ ...context, level: "read" });
    if (access instanceof Response) return access;
    return await respond(context);
  } catch (error) {
    return mapV3ThrownError(error, {
      log: logger.withContext({ requestId, organizationId }),
      requestId,
      instance,
      operation: "organizations.get",
    });
  }
}

/** Make one of the organization's kits its Organization default kit. It doesn't widen the kit's availability. */
export async function patchV3Organization({
  body,
  ...context
}: TContext & { body: TV3OrganizationPatchBody }): Promise<Response> {
  const { requestId, instance, organizationId, auditLog } = context;
  const log = logger.withContext({ requestId, organizationId });
  if (auditLog) {
    auditLog.organizationId = organizationId;
    auditLog.targetId = organizationId;
    auditLog.newObject = { defaultBrandKitId: body.defaultBrandKitId };
  }
  try {
    const access = await requireV3BrandKitsAccess({ ...context, level: "write" });
    if (access instanceof Response) return access;

    if ((await getBrandKitOrganizationId(body.defaultBrandKitId)) !== organizationId) {
      log.warn({ statusCode: 422 }, "Organization default kit is not one of its kits");
      return problemUnprocessableContent(requestId, "The brand kit is not one of this organization's kits.", {
        instance,
        invalid_params: [
          {
            name: "defaultBrandKitId",
            reason: "Not a brand kit of this organization",
            code: "invalid_reference",
          },
        ],
      });
    }
    // The kit's own manage decision (ADR-0066), as the kit pages ask it.
    const kitAccess = await requireV3BrandKitAccess({
      ...context,
      brandKitId: body.defaultBrandKitId,
      level: "write",
    });
    if (kitAccess instanceof Response) return kitAccess;

    const { previousBrandKitId } = await setOrganizationDefaultBrandKit(
      organizationId,
      body.defaultBrandKitId,
      body.expectedUpdatedAt === undefined ? undefined : new Date(body.expectedUpdatedAt)
    );
    if (auditLog) auditLog.oldObject = { defaultBrandKitId: previousBrandKitId };
    return await respond(context);
  } catch (error) {
    const changed = defaultBrandKitOwnerChangedToProblem(error, requestId, instance);
    if (changed) {
      log.warn({ statusCode: 409 }, "Organization changed since the caller's read");
      return changed;
    }
    return mapV3ThrownError(error, { log, requestId, instance, operation: "organizations.patch" });
  }
}

import "server-only";
import { brandKitErrorToProblem, brandKitNameLimitProblem } from "@/app/api/v3/brand-kits/lib/problems";
import {
  createdResponse,
  noContentResponse,
  problemForbidden,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { duplicateBrandKit } from "@/modules/brand-kits/lib/kit-duplicate";
import { BrandKitNotFoundError, BrandKitReplacementInvalidError } from "@/modules/brand-kits/lib/kit-errors";
import {
  createBrandKit,
  deleteBrandKit,
  getBrandKit,
  getBrandKitWorkspaces,
  listBrandKits,
  setOrganizationDefaultBrandKit,
  updateBrandKit,
} from "@/modules/brand-kits/lib/kits";
import { withPrecondition } from "@/modules/brand-kits/lib/precondition";
import { BRAND_KIT_IMAGE_MAX_SIZE_MB } from "@/modules/brand-kits/types";
import { getRemoveBrandingPermission } from "@/modules/ee/license-check/lib/utils";
import { isFeatureOn } from "@/modules/entitlements/lib/feature-access";
import { getSignedUrlForUpload } from "@/modules/storage/service";
import type {
  TBrandKitCreateBody,
  TBrandKitUpdateBody,
  TBrandKitUploadBody,
  TOrganizationDefaultBrandKitBody,
  TOrganizationDefaultBrandKitResource,
} from "../schemas";
import { serializeBrandKit, serializeBrandKitSummary, serializeBrandKitWorkspaceRow } from "../serializers";
import { requireBrandKitAccess, requireBrandKitsOrgAccess } from "./access";

type TRequestContext = {
  authentication: TV3Authentication;
  organizationId: string;
  requestId: string;
  instance?: string;
  auditLog?: TV3AuditLog;
};

const basePath = (organizationId: string) => `/api/internal/organizations/${organizationId}/brand-kits`;

/** Maps the kit service's rule errors to problems; anything else propagates as a 500. */
const toProblem = (error: unknown, requestId: string, instance?: string): Response => {
  const problem = brandKitErrorToProblem(error, requestId, instance);
  if (problem) return problem;
  if (error instanceof BrandKitNotFoundError) return problemForbidden(requestId, undefined, instance);
  throw error;
};

/** Every kit of the organization, with where it is the default and how many surveys use it. */
export async function listBrandKitsOperation(context: TRequestContext): Promise<Response> {
  const access = await requireBrandKitsOrgAccess(context);
  if (access instanceof Response) return access;
  const kits = await listBrandKits(access.organizationId);
  return successResponse(kits.map(serializeBrandKitSummary), { requestId: context.requestId });
}

/** A new kit. Every plan has one; another needs the plan (the `brand-kits` feature). */
export async function createBrandKitOperation({
  body,
  auditLog,
  ...context
}: TRequestContext & { body: TBrandKitCreateBody }): Promise<Response> {
  if (auditLog) auditLog.newObject = { ...body };
  const nameProblem = brandKitNameLimitProblem(body.name, context.requestId, context.instance);
  if (nameProblem) return nameProblem;
  const access = await requireBrandKitsOrgAccess(context);
  if (access instanceof Response) return access;
  if (auditLog) auditLog.organizationId = access.organizationId;

  let created: { id: string };
  try {
    created = await createBrandKit({
      organizationId: access.organizationId,
      name: body.name,
      isMultipleKitsAllowed: await isFeatureOn(access.organizationId, "brand-kits"),
    });
  } catch (error) {
    return toProblem(error, context.requestId, context.instance);
  }

  const kit = await getBrandKit(access.organizationId, created.id);
  if (auditLog) {
    auditLog.targetId = created.id;
    auditLog.newObject = { name: kit?.name ?? body.name };
  }
  // Deleted again before it could be read back: the same 403 as any kit the caller can't reach.
  if (!kit) return problemForbidden(context.requestId, undefined, context.instance);
  return createdResponse(serializeBrandKit(kit), {
    location: `${basePath(access.organizationId)}/${created.id}`,
    requestId: context.requestId,
  });
}

/**
 * A copy of a kit, named "Name (copy)", with its look, images and availability; default nowhere. The same
 * plan and limit rules as a new kit.
 */
export async function duplicateBrandKitOperation({
  brandKitId,
  auditLog,
  ...context
}: TRequestContext & { brandKitId: string }): Promise<Response> {
  const access = await requireBrandKitAccess({ ...context, brandKitId });
  if (access instanceof Response) return access;
  if (auditLog) auditLog.organizationId = access.organizationId;

  let created: { id: string };
  try {
    created = await duplicateBrandKit({
      organizationId: access.organizationId,
      brandKitId,
      isMultipleKitsAllowed: await isFeatureOn(access.organizationId, "brand-kits"),
    });
  } catch (error) {
    return toProblem(error, context.requestId, context.instance);
  }

  const kit = await getBrandKit(access.organizationId, created.id);
  if (auditLog) {
    auditLog.targetId = created.id;
    auditLog.newObject = { name: kit?.name, duplicatedFrom: brandKitId };
  }
  if (!kit) return problemForbidden(context.requestId, undefined, context.instance);
  return createdResponse(serializeBrandKit(kit), {
    location: `${basePath(access.organizationId)}/${created.id}`,
    requestId: context.requestId,
  });
}

export async function getBrandKitOperation({
  brandKitId,
  ...context
}: TRequestContext & { brandKitId: string }): Promise<Response> {
  const access = await requireBrandKitAccess({ ...context, brandKitId });
  if (access instanceof Response) return access;

  const kit = await getBrandKit(access.organizationId, brandKitId);
  if (!kit) return problemForbidden(context.requestId, undefined, context.instance);
  return successResponse(serializeBrandKit(kit), { requestId: context.requestId });
}

/**
 * Save the kit editor's Style tab, or rename. Applies to every survey using the kit at once and drops the
 * cached environment state of every workspace it reaches (see `updateBrandKit`). Answers the saved kit and
 * the CSS processor's warnings.
 */
export async function updateBrandKitOperation({
  brandKitId,
  body,
  auditLog,
  ...context
}: TRequestContext & { brandKitId: string; body: TBrandKitUpdateBody }): Promise<Response> {
  if (auditLog) {
    auditLog.targetId = brandKitId;
    auditLog.newObject = { ...body };
  }
  const nameProblem = brandKitNameLimitProblem(body.name, context.requestId, context.instance);
  if (nameProblem) return nameProblem;
  const access = await requireBrandKitAccess({ ...context, brandKitId });
  if (access instanceof Response) return access;
  if (auditLog) auditLog.organizationId = access.organizationId;

  let result: Awaited<ReturnType<typeof updateBrandKit>>;
  try {
    result = await updateBrandKit({
      organizationId: access.organizationId,
      brandKitId,
      ...withPrecondition(body),
      principal: access.userId,
      isRemoveBrandingAllowed: await getRemoveBrandingPermission(access.organizationId),
    });
  } catch (error) {
    return toProblem(error, context.requestId, context.instance);
  }

  if (auditLog) {
    auditLog.oldObject = result.previous;
    auditLog.newObject = {
      name: result.kit.name,
      styling: result.kit.styling,
      logo: result.kit.logo,
      customCss: result.kit.customCss,
      availability: result.kit.availability,
      availableWorkspaceIds: result.kit.availableWorkspaceIds,
      logoPlacement: result.kit.logoPlacement,
      faviconUrl: result.kit.faviconUrl,
      linkPreviewImageUrl: result.kit.linkPreviewImageUrl,
      email: result.kit.email,
    };
  }
  return successResponse(
    { kit: serializeBrandKit(result.kit), customCssWarnings: result.customCssWarnings },
    { requestId: context.requestId }
  );
}

/**
 * Every workspace of the organization for the kit editor's Settings tab (ENG-7666): whether the kit is
 * available there, its Workspace default kit and how many of its surveys use this kit.
 */
export async function listBrandKitWorkspacesOperation({
  brandKitId,
  ...context
}: TRequestContext & { brandKitId: string }): Promise<Response> {
  const access = await requireBrandKitAccess({ ...context, brandKitId });
  if (access instanceof Response) return access;
  try {
    const rows = await getBrandKitWorkspaces(access.organizationId, brandKitId);
    return successResponse(rows.map(serializeBrandKitWorkspaceRow), { requestId: context.requestId });
  } catch (error) {
    return toProblem(error, context.requestId, context.instance);
  }
}

/**
 * Make a kit the Organization default kit (ENG-7666), from the kit card's menu. The caller must manage
 * the kit (`brandKit.manage`); a kit of another organization answers the same 403. It doesn't widen the
 * kit's availability.
 */
export async function setOrganizationDefaultBrandKitOperation({
  body,
  auditLog,
  ...context
}: TRequestContext & { body: TOrganizationDefaultBrandKitBody }): Promise<Response> {
  if (auditLog) {
    auditLog.organizationId = context.organizationId;
    auditLog.targetId = context.organizationId;
    auditLog.newObject = { defaultBrandKitId: body.brandKitId };
  }
  const access = await requireBrandKitAccess({ ...context, brandKitId: body.brandKitId });
  if (access instanceof Response) return access;

  let previousBrandKitId: string | null;
  try {
    ({ previousBrandKitId } = await setOrganizationDefaultBrandKit(access.organizationId, body.brandKitId));
  } catch (error) {
    return toProblem(error, context.requestId, context.instance);
  }
  if (auditLog) auditLog.oldObject = { defaultBrandKitId: previousBrandKitId };

  const resource: TOrganizationDefaultBrandKitResource = {
    organizationId: access.organizationId,
    defaultBrandKitId: body.brandKitId,
  };
  return successResponse(resource, { requestId: context.requestId });
}

/**
 * Delete a kit. A kit in use answers 409 `brand_kit_in_use` with what uses it, unless a replacement kit is
 * given: its surveys and workspaces then switch to it, and an invalid replacement answers 422.
 */
export async function deleteBrandKitOperation({
  brandKitId,
  replacementBrandKitId,
  auditLog,
  ...context
}: TRequestContext & { brandKitId: string; replacementBrandKitId?: string }): Promise<Response> {
  if (auditLog) auditLog.targetId = brandKitId;
  const access = await requireBrandKitAccess({ ...context, brandKitId });
  if (access instanceof Response) return access;
  if (auditLog) auditLog.organizationId = access.organizationId;

  let deleted: Awaited<ReturnType<typeof deleteBrandKit>>;
  try {
    deleted = await deleteBrandKit(access.organizationId, brandKitId, replacementBrandKitId);
  } catch (error) {
    if (error instanceof BrandKitReplacementInvalidError) {
      return problemUnprocessableContent(context.requestId, error.message, {
        instance: context.instance,
        invalid_params: [{ name: "replacementBrandKitId", reason: error.message, code: "invalid_reference" }],
      });
    }
    return toProblem(error, context.requestId, context.instance);
  }
  const { replacement, ...kit } = deleted;
  if (auditLog) {
    auditLog.oldObject = kit;
    if (replacement) auditLog.newObject = { replacement };
  }
  return noContentResponse({ requestId: context.requestId });
}

/**
 * A signed upload for one of the kit's images, filed under the kit (`{brandKitId}/public/…`) so the file
 * goes with the kit (Decision 4), not with whichever workspace the editor was opened from.
 */
export async function uploadBrandKitImageOperation({
  brandKitId,
  body,
  ...context
}: TRequestContext & { brandKitId: string; body: TBrandKitUploadBody }): Promise<Response> {
  const access = await requireBrandKitAccess({ ...context, brandKitId });
  if (access instanceof Response) return access;

  const signed = await getSignedUrlForUpload(
    body.fileName,
    brandKitId,
    "public",
    BRAND_KIT_IMAGE_MAX_SIZE_MB * 1024 * 1024
  );
  if (!signed.ok) {
    return problemUnprocessableContent(context.requestId, "The image could not be prepared for upload", {
      instance: context.instance,
      invalid_params: [{ name: "fileName", reason: "The image could not be prepared for upload" }],
    });
  }
  return successResponse(signed.data, { requestId: context.requestId });
}

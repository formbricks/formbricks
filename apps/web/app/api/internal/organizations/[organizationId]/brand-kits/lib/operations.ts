import "server-only";
import { capCustomCssIssues, customCssErrorsToInvalidParams } from "@/app/api/v3/lib/custom-css";
import {
  createdResponse,
  noContentResponse,
  problemBrandKitImagesPlanRequired,
  problemBrandKitsPlanRequired,
  problemConflict,
  problemCustomCssInvalid,
  problemCustomCssPlanRequired,
  problemForbidden,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import {
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitNameRequiredError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitsPlanRequiredError,
} from "@/modules/brand-kits/lib/kit-errors";
import {
  createBrandKit,
  deleteBrandKit,
  getBrandKit,
  listBrandKits,
  updateBrandKit,
} from "@/modules/brand-kits/lib/kits";
import { CustomCssInvalidError, CustomCssPlanRequiredError } from "@/modules/custom-css/lib/service";
import {
  getMultipleBrandKitsPermission,
  getRemoveBrandingPermission,
} from "@/modules/ee/license-check/lib/utils";
import type { TBrandKitCreateBody, TBrandKitUpdateBody } from "../schemas";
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
    return problemBrandKitsPlanRequired(requestId, instance);
  }
  if (error instanceof BrandKitImagesPlanRequiredError) {
    return problemBrandKitImagesPlanRequired(requestId, error.message, instance);
  }
  if (error instanceof BrandKitInUseError) {
    return problemConflict(requestId, error.message, instance, {
      code: "brand_kit_in_use",
      details: error.usage,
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
  if (error instanceof BrandKitNotFoundError) {
    return problemForbidden(requestId, undefined, instance);
  }
  throw error;
};

/** Every kit of the organization, with where it is the default and how many surveys use it. */
export async function listBrandKitsOperation(context: TRequestContext): Promise<Response> {
  const access = await requireBrandKitsOrgAccess(context);
  if (access instanceof Response) return access;
  return successResponse(await listBrandKits(access.organizationId), { requestId: context.requestId });
}

/** A new kit. Every plan has one; another needs the plan (`getMultipleBrandKitsPermission`). */
export async function createBrandKitOperation({
  body,
  auditLog,
  ...context
}: TRequestContext & { body: TBrandKitCreateBody }): Promise<Response> {
  if (auditLog) auditLog.newObject = { ...body };
  const access = await requireBrandKitsOrgAccess(context);
  if (access instanceof Response) return access;
  if (auditLog) auditLog.organizationId = access.organizationId;

  let created: { id: string };
  try {
    created = await createBrandKit({
      organizationId: access.organizationId,
      name: body.name,
      isMultipleKitsAllowed: await getMultipleBrandKitsPermission(access.organizationId),
    });
  } catch (error) {
    return toProblem(error, context.requestId, context.instance);
  }

  const kit = await getBrandKit(access.organizationId, created.id);
  if (auditLog) {
    auditLog.targetId = created.id;
    auditLog.newObject = { name: kit?.name ?? body.name };
  }
  return createdResponse(kit, {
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
  return successResponse(kit, { requestId: context.requestId });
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
  const access = await requireBrandKitAccess({ ...context, brandKitId });
  if (access instanceof Response) return access;
  if (auditLog) auditLog.organizationId = access.organizationId;

  let result: Awaited<ReturnType<typeof updateBrandKit>>;
  try {
    result = await updateBrandKit({
      organizationId: access.organizationId,
      brandKitId,
      ...body,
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
      logoPlacement: result.kit.logoPlacement,
      faviconUrl: result.kit.faviconUrl,
      linkPreviewImageUrl: result.kit.linkPreviewImageUrl,
    };
  }
  return successResponse(
    { kit: result.kit, customCssWarnings: result.customCssWarnings },
    { requestId: context.requestId }
  );
}

/** Delete a kit nothing uses; a kit in use answers 409 `brand_kit_in_use` with what uses it. */
export async function deleteBrandKitOperation({
  brandKitId,
  auditLog,
  ...context
}: TRequestContext & { brandKitId: string }): Promise<Response> {
  if (auditLog) auditLog.targetId = brandKitId;
  const access = await requireBrandKitAccess({ ...context, brandKitId });
  if (access instanceof Response) return access;
  if (auditLog) auditLog.organizationId = access.organizationId;

  const kit = await getBrandKit(access.organizationId, brandKitId);
  try {
    await deleteBrandKit(access.organizationId, brandKitId);
  } catch (error) {
    return toProblem(error, context.requestId, context.instance);
  }
  if (auditLog && kit) auditLog.oldObject = { name: kit.name, styling: kit.styling, logo: kit.logo };
  return noContentResponse({ requestId: context.requestId });
}

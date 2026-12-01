import "server-only";
import { logger } from "@formbricks/logger";
import { capCustomCssIssues, customCssErrorsToInvalidParams } from "@/app/api/v3/lib/custom-css";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  createdResponse,
  noContentResponse,
  problemBrandKitImagesPlanRequired,
  problemBrandKitsPlanRequired,
  problemConflict,
  problemCustomCssInvalid,
  problemCustomCssPlanRequired,
  problemNotFound,
  problemUnprocessableContent,
  successResponse,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import type { TBrandKitMcpReach } from "@/modules/brand-kits/lib/authorization";
import {
  BrandKitAvailabilityInUseError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitNameRequiredError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitWorkspaceNotFoundError,
  BrandKitsPlanRequiredError,
} from "@/modules/brand-kits/lib/kit-errors";
import {
  countBrandKitSurveysInWorkspaces,
  createBrandKit,
  deleteBrandKit,
  getBrandKit,
  listBrandKitDetails,
  updateBrandKit,
} from "@/modules/brand-kits/lib/kits";
import { CustomCssInvalidError, CustomCssPlanRequiredError } from "@/modules/custom-css/lib/service";
import {
  getMultipleBrandKitsPermission,
  getRemoveBrandingPermission,
} from "@/modules/ee/license-check/lib/utils";
import { requireV3BrandKitAccess, requireV3BrandKitsAccess } from "./access";
import type { TV3BrandKitCreateBody, TV3BrandKitPatchBody } from "./schemas";
import { type TV3BrandKitResource, narrowV3BrandKitToWorkspaces, serializeV3BrandKit } from "./serializers";

/**
 * v3 Brand Kits (ENG-7670): thin adapters over the kit service the kit pages use (`kits.ts`), with the
 * same rules — the plan limit on more kits, the gated images and CSS, in-use refusals and cache
 * invalidation all live in the service. Every function answers a `Response` and never throws, so the MCP
 * tools (ENG-7674) can call them directly.
 */

type TContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

const kitPath = (brandKitId: string) => `/api/v3/brand-kits/${brandKitId}`;

/** Maps the kit service's rule errors to problems; anything else goes to `mapV3ThrownError`. */
const toProblem = (error: unknown, context: TContext, operation: string, brandKitId?: string): Response => {
  const { requestId, instance } = context;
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
  if (error instanceof BrandKitsPlanRequiredError) return problemBrandKitsPlanRequired(requestId, instance);
  if (error instanceof BrandKitImagesPlanRequiredError) {
    return problemBrandKitImagesPlanRequired(requestId, error.message, instance);
  }
  if (error instanceof BrandKitInUseError) {
    return problemConflict(requestId, error.message, instance, {
      code: "brand_kit_in_use",
      details: error.usage,
    });
  }
  if (error instanceof BrandKitAvailabilityInUseError) {
    return problemConflict(requestId, error.message, instance, {
      code: "brand_kit_availability_in_use",
      details: error.usage,
    });
  }
  if (error instanceof BrandKitWorkspaceNotFoundError) {
    return problemUnprocessableContent(requestId, error.message, {
      instance,
      invalid_params: [
        { name: "availability.workspaceIds", reason: error.message, code: "invalid_reference" },
      ],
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
    return problemNotFound(requestId, "BrandKit", brandKitId ?? null, instance);
  }
  return mapV3ThrownError(error, {
    log: logger.withContext({ requestId, brandKitId }),
    requestId,
    instance,
    operation,
  });
};

/**
 * Under an MCP grant limited to selected workspaces (ENG-7674): only the kits it reaches, each showing only
 * the workspaces and surveys of its workspaces. Anyone else gets the kits unchanged.
 */
const withinMcpReach = async (
  kits: TV3BrandKitResource[],
  reach: TBrandKitMcpReach | undefined
): Promise<TV3BrandKitResource[]> => {
  if (!reach) return kits;
  const reached = kits.filter((kit) => reach.brandKitIds.has(kit.id));
  const surveyCounts = await countBrandKitSurveysInWorkspaces(
    reached.map((kit) => kit.id),
    [...reach.workspaceIds]
  );
  return reached.map((kit) =>
    narrowV3BrandKitToWorkspaces(kit, reach.workspaceIds, surveyCounts.get(kit.id) ?? 0)
  );
};

/** `GET /api/v3/brand-kits?organizationId=…`: the organization's kits by name. */
export async function listV3BrandKits({
  organizationId,
  ...context
}: TContext & { organizationId: string }): Promise<Response> {
  try {
    const access = await requireV3BrandKitsAccess({ ...context, organizationId, level: "read" });
    if (access instanceof Response) return access;
    const kits = await listBrandKitDetails(access.organizationId);
    const resources = kits.map((kit) => serializeV3BrandKit(kit, access.organizationId));
    return successResponse(await withinMcpReach(resources, access.mcpReach), {
      requestId: context.requestId,
    });
  } catch (error) {
    return toProblem(error, context, "brandKits.list");
  }
}

/** `POST /api/v3/brand-kits`: every plan has one kit; another needs the plan (`brand_kits_plan_required`). */
export async function createV3BrandKit({
  body,
  ...context
}: TContext & { body: TV3BrandKitCreateBody }): Promise<Response> {
  const { auditLog } = context;
  if (auditLog) auditLog.newObject = { name: body.name };
  try {
    const access = await requireV3BrandKitsAccess({
      ...context,
      organizationId: body.organizationId,
      level: "write",
    });
    if (access instanceof Response) return access;
    if (auditLog) auditLog.organizationId = access.organizationId;

    const created = await createBrandKit({
      organizationId: access.organizationId,
      name: body.name,
      isMultipleKitsAllowed: await getMultipleBrandKitsPermission(access.organizationId),
    });
    if (auditLog) auditLog.targetId = created.id;

    const kit = await getBrandKit(access.organizationId, created.id);
    if (!kit) return problemNotFound(context.requestId, "BrandKit", created.id, context.instance);
    if (auditLog) auditLog.newObject = { name: kit.name };
    return createdResponse(serializeV3BrandKit(kit, access.organizationId), {
      location: kitPath(created.id),
      requestId: context.requestId,
    });
  } catch (error) {
    return toProblem(error, context, "brandKits.create");
  }
}

/** `GET /api/v3/brand-kits/{brandKitId}`. */
export async function getV3BrandKit({
  brandKitId,
  ...context
}: TContext & { brandKitId: string }): Promise<Response> {
  try {
    const access = await requireV3BrandKitAccess({ ...context, brandKitId, level: "read" });
    if (access instanceof Response) return access;
    const kit = await getBrandKit(access.organizationId, brandKitId);
    if (!kit) return problemNotFound(context.requestId, "BrandKit", brandKitId, context.instance);
    const [resource] = await withinMcpReach(
      [serializeV3BrandKit(kit, access.organizationId)],
      access.mcpReach
    );
    return successResponse(resource, { requestId: context.requestId });
  } catch (error) {
    return toProblem(error, context, "brandKits.get", brandKitId);
  }
}

/**
 * `PATCH /api/v3/brand-kits/{brandKitId}`: applies to every survey using the kit at once. Narrowing the
 * availability while removed workspaces still use the kit answers 409 `brand_kit_availability_in_use`
 * and saves nothing. CSS warnings come back as top-level `warnings`.
 */
export async function patchV3BrandKit({
  brandKitId,
  body,
  ...context
}: TContext & { brandKitId: string; body: TV3BrandKitPatchBody }): Promise<Response> {
  const { auditLog } = context;
  if (auditLog) {
    auditLog.targetId = brandKitId;
    auditLog.newObject = { ...body };
  }
  try {
    const access = await requireV3BrandKitAccess({ ...context, brandKitId, level: "write" });
    if (access instanceof Response) return access;
    if (auditLog) auditLog.organizationId = access.organizationId;

    const result = await updateBrandKit({
      organizationId: access.organizationId,
      brandKitId,
      ...body,
      principal: access.principal,
      isRemoveBrandingAllowed: await getRemoveBrandingPermission(access.organizationId),
    });

    const resource = serializeV3BrandKit(result.kit, access.organizationId);
    if (auditLog) {
      auditLog.oldObject = result.previous;
      const { surveyCount: _count, defaultForWorkspaces: _defaults, ...saved } = resource;
      auditLog.newObject = saved;
    }
    return successResponse(resource, {
      requestId: context.requestId,
      extensions: { warnings: result.customCssWarnings },
    });
  } catch (error) {
    return toProblem(error, context, "brandKits.patch", brandKitId);
  }
}

/**
 * `DELETE /api/v3/brand-kits/{brandKitId}`: only a kit nothing uses. A survey, a Workspace default kit or
 * the Organization default kit answers 409 `brand_kit_in_use` with what uses it; move them first.
 */
export async function deleteV3BrandKit({
  brandKitId,
  ...context
}: TContext & { brandKitId: string }): Promise<Response> {
  const { auditLog } = context;
  if (auditLog) auditLog.targetId = brandKitId;
  try {
    const access = await requireV3BrandKitAccess({ ...context, brandKitId, level: "write" });
    if (access instanceof Response) return access;
    if (auditLog) auditLog.organizationId = access.organizationId;

    const kit = await getBrandKit(access.organizationId, brandKitId);
    await deleteBrandKit(access.organizationId, brandKitId);
    if (auditLog && kit) auditLog.oldObject = { name: kit.name, styling: kit.styling, logo: kit.logo };
    return noContentResponse({ requestId: context.requestId });
  } catch (error) {
    return toProblem(error, context, "brandKits.delete", brandKitId);
  }
}

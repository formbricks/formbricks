import "server-only";
import { logger } from "@formbricks/logger";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { capCustomCssIssues, customCssErrorsToInvalidParams } from "@/app/api/v3/lib/custom-css";
import { getV3CustomCssPrincipal } from "@/app/api/v3/lib/custom-css-rate-limit";
import { mapV3ThrownError } from "@/app/api/v3/lib/errors";
import {
  type InvalidParam,
  problemBadGateway,
  problemConflict,
  problemCreativesNotEntitled,
  problemCustomCssInvalid,
  problemCustomCssPlanRequired,
  problemForbidden,
  problemUnprocessableContent,
} from "@/app/api/v3/lib/response";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import type { V3WorkspaceContext } from "@/app/api/v3/lib/workspace-context";
import { loggableError } from "@/lib/utils/loggable-error";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { assertBrandKitUsable } from "@/modules/brand-kits/lib/kit-use-check";
import { CustomCssInvalidError, CustomCssPlanRequiredError } from "@/modules/custom-css/lib/service";
import { getCreativesAccess } from "@/modules/ee/creatives/lib/access";
import { type TCreativesOperation, hasCreatives } from "@/modules/ee/creatives/lib/access-rules";
import {
  type TAuthorizedCreative,
  type TCreativeAccess,
  authorizeCreative,
  authorizeCreativeWorkspace,
} from "@/modules/ee/creatives/lib/authorization";
import type { TCreativeState } from "@/modules/ee/creatives/lib/creative";
import { CreativeChangedError, CreativeInvalidError } from "@/modules/ee/creatives/lib/creative-errors";
import { assertCreativeCustomCssWrite } from "@/modules/ee/creatives/lib/custom-css-write";
import { PopupUploadReadError } from "@/modules/ee/creatives/lib/popup-upload-type";
import { type TCreativeRecord, findCreativeRecord } from "@/modules/ee/creatives/lib/repository";
import type { TCreativeChange } from "@/modules/ee/creatives/lib/service";
import { type TV3CreativeResource, serializeV3Creative } from "./serializers";

/**
 * What every v3 creative operation (`operations.ts`) shares: its context, the access checks that run
 * first (the caller's workspace permission, then the instance's licence, ENG-6602), the audit record,
 * and how a refused write becomes its problem response.
 */

export type TOperationContext = {
  authentication: TV3Authentication;
  requestId: string;
  instance: string;
  auditLog?: TV3AuditLog;
};

export type TCreativeOperationParams = TOperationContext & { creativeId: string };

/** Where a creative's own Custom CSS sits in the body; processor errors are named after it. */
const CUSTOM_CSS_FIELD = "styling.theme.customCss";

/**
 * The plan gate and the processor for the creative's own CSS (ENG-3998), before anything is written.
 * Throws what `mapWriteError` turns into the 403 or 422.
 */
export const assertCustomCssWrite = (
  previous: TCreativeState | null,
  next: TCreativeState,
  organizationId: string,
  authentication: TV3Authentication
): Promise<void> =>
  assertCreativeCustomCssWrite({
    type: next.type,
    previous: previous?.styling.theme.customCss,
    next: next.styling.theme.customCss,
    organizationId,
    principal: getV3CustomCssPrincipal(authentication),
  });

export const creativeLocation = (creativeId: string): string => `/api/v3/creatives/${creativeId}`;

/**
 * The authorization half of "the kit is usable" (ADR-0068) for a kit a write gives a Pop-up, as survey
 * writes run it: the caller may write the workspace and the kit is available there in the graph. The
 * database half runs inside the write (`lockBrandKitsForUse`). Throws `BrandKitNotUsableError`.
 */
export const assertNewBrandKitUsable = async (
  authentication: TV3Authentication,
  workspaceId: string,
  brandKitId: string | null | undefined,
  storedBrandKitId: string | null
): Promise<void> => {
  if (!brandKitId || brandKitId === storedBrandKitId) return;
  await assertBrandKitUsable({ actor: getV3AuthorizationActor(authentication), brandKitId, workspaceId });
};

export const problemInvalidCreative = (
  requestId: string,
  instance: string,
  invalidParams: InvalidParam[]
): Response =>
  problemUnprocessableContent(requestId, "The creative failed validation", {
    invalid_params: invalidParams,
    instance,
  });

const problemCreativeChanged = (requestId: string, instance: string, error: CreativeChangedError) => {
  const currentUpdatedAt = error.currentUpdatedAt.toISOString();
  return problemConflict(
    requestId,
    `The creative changed since it was last read; updatedAt is now ${currentUpdatedAt}. Re-read the creative and retry.`,
    instance,
    { details: { expectedUpdatedAt: error.expectedUpdatedAt.toISOString(), currentUpdatedAt } }
  );
};

export const recordAudit = (
  auditLog: TV3AuditLog | undefined,
  organizationId: string,
  targetId: string,
  objects: { oldObject?: TV3CreativeResource; newObject?: TV3CreativeResource }
): void => {
  if (!auditLog) return;
  auditLog.organizationId = organizationId;
  auditLog.targetId = targetId;
  if (objects.oldObject !== undefined) auditLog.oldObject = objects.oldObject;
  if (objects.newObject !== undefined) auditLog.newObject = objects.newObject;
};

/** Audits a write to an existing creative as stored right before and after it; returns the result. */
export const auditChange = (
  auditLog: TV3AuditLog | undefined,
  organizationId: string,
  { before, after }: TCreativeChange,
  now: Date
): TV3CreativeResource => {
  const resource = serializeV3Creative(after, now);
  recordAudit(auditLog, organizationId, after.id, {
    oldObject: serializeV3Creative(before, now),
    newObject: resource,
  });
  return resource;
};

export const mapWriteError = (
  error: unknown,
  {
    log,
    requestId,
    instance,
    operation,
  }: { log: ReturnType<typeof logger.withContext>; requestId: string; instance: string; operation: string }
): Response => {
  if (error instanceof CreativeInvalidError) {
    log.warn({ statusCode: 422, invalidParams: error.invalidParams }, error.message);
    return problemInvalidCreative(requestId, instance, error.invalidParams);
  }
  if (error instanceof CreativeChangedError) {
    log.warn(
      {
        statusCode: 409,
        expectedUpdatedAt: error.expectedUpdatedAt.toISOString(),
        currentUpdatedAt: error.currentUpdatedAt.toISOString(),
      },
      "Creative precondition failed"
    );
    return problemCreativeChanged(requestId, instance, error);
  }
  if (error instanceof BrandKitNotUsableError) {
    log.warn({ statusCode: 422, reason: error.reason }, "Creative brand kit not usable");
    return problemInvalidCreative(requestId, instance, [
      {
        name: "styling.brandKitId",
        reason:
          error.reason === "not_found"
            ? "No brand kit with this id exists in the creative's organization."
            : "This brand kit isn't available in the creative's workspace, or you may not use it there.",
        code: "invalid_reference",
      },
    ]);
  }
  if (error instanceof CustomCssPlanRequiredError) {
    log.warn({ statusCode: 403 }, "Creative custom CSS needs the plan");
    return problemCustomCssPlanRequired(requestId, error.message, instance);
  }
  if (error instanceof CustomCssInvalidError) {
    log.warn({ statusCode: 422 }, "Creative custom CSS failed validation");
    return problemCustomCssInvalid(requestId, {
      invalid_params: customCssErrorsToInvalidParams(error.errors, CUSTOM_CSS_FIELD),
      errors: capCustomCssIssues(error.errors),
      instance,
    });
  }
  if (error instanceof PopupUploadReadError) {
    // A storage outage is a server fault, not the request's: v3 answers 502 for it (`problem-response.ts`).
    log.error(
      { ...loggableError(error), storageErrorCode: error.code, statusCode: 502 },
      "Creative uploads could not be read"
    );
    return problemBadGateway(
      requestId,
      "Storage could not be reached to check the Pop-up's images. Try again shortly.",
      instance
    );
  }
  return mapV3ThrownError(error, { log, requestId, instance, operation });
};

type TAuthorizeParams = Pick<TOperationContext, "authentication" | "requestId" | "instance">;

/** Reading creatives needs `read` on their workspace; everything else changes them and needs `readWrite`. */
const getMemberAccess = (operation: TCreativesOperation): TCreativeAccess =>
  operation === "list" || operation === "get" || operation === "stats" ? "read" : "readWrite";

/**
 * The licence gate (ENG-6602), applied once the caller's own access to the workspace is settled, so it
 * only ever speaks about a workspace the caller can see: without Creatives every operation is refused.
 */
const refuseUnentitledOperation = async (
  authorized: V3WorkspaceContext,
  operation: TCreativesOperation,
  { requestId, instance }: TAuthorizeParams
): Promise<Response | null> => {
  const access = await getCreativesAccess({
    organizationId: authorized.organizationId,
    workspaceId: authorized.workspaceId,
  });
  if (hasCreatives(access)) return null;

  logger.withContext({ requestId }).warn({ statusCode: 403, access, operation }, "Creatives not entitled");
  return problemCreativesNotEntitled(requestId, instance);
};

/** May the caller run `operation` on a workspace's creatives as a whole (list, create)? */
export const authorizeWorkspaceOperation = async (
  workspaceId: string,
  operation: TCreativesOperation,
  params: TAuthorizeParams
): Promise<Response | V3WorkspaceContext> => {
  const authorized = await authorizeCreativeWorkspace({
    ...params,
    workspaceId,
    access: getMemberAccess(operation),
  });
  if (authorized instanceof Response) return authorized;
  return (await refuseUnentitledOperation(authorized, operation, params)) ?? authorized;
};

/** May the caller run `operation` on one creative? The workspace is resolved from the creative. */
export const authorizeCreativeOperation = async (
  creativeId: string,
  operation: TCreativesOperation,
  params: TAuthorizeParams
): Promise<Response | TAuthorizedCreative> => {
  const authorized = await authorizeCreative({ ...params, creativeId, access: getMemberAccess(operation) });
  if (authorized instanceof Response) return authorized;
  return (await refuseUnentitledOperation(authorized, operation, params)) ?? authorized;
};

/**
 * Authorizes the caller for `operation` on one creative and loads it, scoped by
 * `{ creativeId, workspaceId }`. A creative deleted in between answers the same 403 as an unknown one.
 */
export const loadAuthorizedCreative = async (
  { creativeId, authentication, requestId, instance }: TCreativeOperationParams,
  operation: TCreativesOperation
): Promise<{ response: Response } | { record: TCreativeRecord; organizationId: string }> => {
  const authorized = await authorizeCreativeOperation(creativeId, operation, {
    authentication,
    requestId,
    instance,
  });
  if (authorized instanceof Response) return { response: authorized };

  const record = await findCreativeRecord(authorized.creativeId, authorized.workspaceId);
  if (!record) {
    return {
      response: problemForbidden(requestId, "You are not authorized to access this resource", instance),
    };
  }
  return { record, organizationId: authorized.organizationId };
};

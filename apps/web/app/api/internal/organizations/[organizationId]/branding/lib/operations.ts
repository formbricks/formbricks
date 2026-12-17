import "server-only";
import { requireOrgActionAccess } from "@/app/api/internal/lib/organization-access";
import { forbidOnRefusal } from "@/app/api/internal/lib/refusal";
import type { TOrganizationRequestContext } from "@/app/api/internal/lib/types";
import { applyRateLimitOrRespond } from "@/app/api/v3/lib/operation-rate-limit";
import { problemForbidden, successResponse } from "@/app/api/v3/lib/response";
import { capturePostHogEvent } from "@/lib/posthog";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import {
  getOrganizationBranding,
  updateOrganizationBranding,
} from "@/modules/ee/whitelabel/remove-branding/lib/organization";
import { assertBrandingChangeAllowed } from "@/modules/ee/whitelabel/remove-branding/lib/permission";
import type { TOrganizationBrandingPatchBody } from "../schemas";
import { serializeOrganizationBranding } from "../serializers";

type TRequestContext = TOrganizationRequestContext & { body: TOrganizationBrandingPatchBody };

/**
 * `PATCH /api/internal/organizations/{organizationId}/branding`: show or hide the Formbricks badge on the
 * organization's link and in-app surveys, and the "sent via Formbricks" line in its respondent emails. Owners and managers only, and only where the licence (or the
 * Cloud plan) includes removing branding — re-showing the badge included, as before.
 */
export async function updateOrganizationBrandingOperation({
  authentication,
  organizationId,
  body,
  requestId,
  instance,
  auditLog,
}: TRequestContext): Promise<Response> {
  // Name the target before anything can refuse, so a refusal's audit entry says what was attempted.
  if (auditLog) {
    auditLog.organizationId = organizationId;
    auditLog.targetId = organizationId;
  }

  const access = await requireOrgActionAccess({
    authentication,
    organizationId,
    action: "organization.manage",
    requestId,
    instance,
  });
  if (access instanceof Response) return access;

  const limited = await applyRateLimitOrRespond(rateLimitConfigs.actions.stateMutation, organizationId, {
    requestId,
    instance,
  });
  if (limited) return limited;

  // The licence gate (ENG-6840). An organization gone since it was authorized gets the same 403 as one the
  // caller can't see.
  const notLicensed = await forbidOnRefusal(
    () => assertBrandingChangeAllowed(organizationId, body),
    requestId,
    instance
  );
  if (notLicensed) return notLicensed;

  const oldBranding = await getOrganizationBranding(organizationId);
  if (!oldBranding) return problemForbidden(requestId, undefined, instance);
  const newBranding = await updateOrganizationBranding(organizationId, body);
  if (auditLog) {
    auditLog.oldObject = oldBranding;
    auditLog.newObject = newBranding;
  }

  const brandingRemoved = [
    { type: "link", wasShown: oldBranding.linkSurveyBranding, requested: body.linkSurveyBranding },
    { type: "in_app", wasShown: oldBranding.inAppSurveyBranding, requested: body.inAppSurveyBranding },
    { type: "email", wasShown: oldBranding.emailBranding, requested: body.emailBranding },
  ] as const;
  for (const { type, wasShown, requested } of brandingRemoved) {
    if (wasShown && requested === false) {
      capturePostHogEvent(
        access.userId,
        "remove_branding_enabled",
        { organization_id: organizationId, branding_type: type },
        { organizationId }
      );
    }
  }

  return successResponse(serializeOrganizationBranding(organizationId, newBranding), { requestId });
}

import type { V3ProblemCode } from "./problem-codes";
import { problemForbidden, problemResponse } from "./problem-response";

/**
 * An AI capability the caller cannot use: 503 when this deployment has no AI configured at all, 403 when
 * it is configured but not enabled for the organization.
 *
 * `title` is the HTTP reason phrase for the status, not a description of the cause. RFC 9457 §4.2.1
 * requires that of a problem whose `type` is absent (and therefore `about:blank`), which is every v3
 * problem. The cause is carried by `code`, which is what clients branch on anyway — see
 * `getAiErrorMessage` in `@/modules/survey/components/template-list/lib/ai-error-messages`.
 */
export function problemAIUnavailable(
  requestId: string,
  detail: string,
  code: V3ProblemCode,
  instance?: string
): Response {
  const isNotConfigured = code === "ai_instance_not_configured";

  return problemResponse(
    isNotConfigured ? 503 : 403,
    isNotConfigured ? "Service Unavailable" : "Forbidden",
    detail,
    requestId,
    { code, instance }
  );
}

/**
 * ENG-2949: adding or editing custom CSS needs the Scale plan on Formbricks Cloud. Independent of the
 * resource, so it reveals nothing about it; removing CSS never answers this.
 */
export function problemCustomCssPlanRequired(requestId: string, detail: string, instance?: string): Response {
  return problemResponse(403, "Forbidden", detail, requestId, {
    code: "custom_css_plan_required",
    instance,
  });
}

/**
 * ENG-6584: charts and dashboards need the Dashboards add-on on Formbricks Cloud or a license that
 * includes it. Checked after authorization, so it reveals nothing to a caller without access, and
 * independent of any one resource.
 */
export function problemDashboardsPlanRequired(requestId: string, instance?: string): Response {
  return problemResponse(
    403,
    "Forbidden",
    "Dashboards are not enabled for this organization. They require the Dashboards add-on or an Enterprise license that includes it — an organization owner can enable them from the organization's billing or license settings.",
    requestId,
    { code: "dashboards_plan_required", instance }
  );
}

/** The organization isn't entitled to Contacts (the enterprise Contacts, Attributes and Segments feature). */
export function problemContactsNotEntitled(requestId: string, instance?: string): Response {
  return problemForbidden(requestId, "The contacts feature is not enabled for this organization.", instance);
}

/** The organization isn't entitled to Workflows (a Cloud plan or a self-hosted license that includes them). */
export function problemWorkflowsNotEntitled(requestId: string, instance?: string): Response {
  return problemForbidden(requestId, "Workflows are not enabled for this organization", instance);
}

/**
 * ENG-6602: the organization doesn't have Creatives (its Cloud plan or the instance's license). In wind-down (the workspace still has
 * creatives) only reading them and taking them down stay allowed, and the detail says so; otherwise
 * every creatives operation answers this. Only ever answered after the caller's own access to the
 * workspace, so it reveals nothing about a workspace the caller can't see.
 */
export function problemCreativesNotEntitled(
  requestId: string,
  options: { windDown: boolean; instance?: string }
): Response {
  const detail = options.windDown
    ? "Creatives is not included in this instance's license: existing creatives can only be listed, read, paused, closed or deleted"
    : // Not "license": Formbricks Cloud has none; there Creatives come with the plan.
      "Creatives is not available on this instance";

  return problemResponse(403, "Forbidden", detail, requestId, {
    code: "creatives_not_entitled",
    instance: options.instance,
  });
}

/**
 * ENG-3282: survey visibility is not available here — the organization lacks the entitlement or the
 * deployment's readiness marker is unset (contract §5). Independent of the survey, so it reveals
 * nothing about it.
 */
export function problemVisibilityNotEnabled(requestId: string, instance?: string): Response {
  return problemResponse(
    403,
    "Forbidden",
    "Survey visibility is not enabled for this organization",
    requestId,
    {
      code: "visibility_not_enabled",
      instance,
    }
  );
}

/**
 * ENG-7473: Member attributes are part of Dashboard Access Control, so they need the plan that offers the
 * Dashboard Viewer role — Access Control and Dashboards (`getIsDashboardViewerRoleEnabled`). Checked after
 * authorization, so a caller without access never learns the organization's plan.
 */
export function problemMemberAttributesPlanRequired(requestId: string, instance?: string): Response {
  return problemResponse(
    403,
    "Forbidden",
    "Member attributes are not enabled for this organization. They need Access Control and Dashboards — an organization owner can enable them from the organization's billing or license settings.",
    requestId,
    { code: "member_attributes_plan_required", instance }
  );
}

/**
 * ENG-7476 / ENG-7483: Dashboard access settings (a Feedback Dataset's Dashboard Viewer access, a team's
 * dashboard limits) need what the Dashboard Viewer role needs: Access Control and Dashboards.
 */
export function problemDashboardAccessPlanRequired(requestId: string, instance?: string): Response {
  return problemResponse(
    403,
    "Forbidden",
    "Dashboard access settings are not enabled for this organization. They need Access Control and Dashboards — an organization owner can enable them from the organization's billing or license settings.",
    requestId,
    { code: "dashboard_access_plan_required", instance }
  );
}

/**
 * ENG-7662: a second brand kit needs Scale on Formbricks Cloud or an Enterprise licence self-hosted. Only
 * answered after the caller's own access to the organization, and independent of any one kit.
 */
export function problemBrandKitsPlanRequired(requestId: string, instance?: string): Response {
  return problemResponse(
    403,
    "Forbidden",
    "Every plan has one brand kit. More brand kits need the Scale plan on Formbricks Cloud or an Enterprise licence.",
    requestId,
    { code: "brand_kits_plan_required", instance }
  );
}

export function problemBrandKitImagesPlanRequired(
  requestId: string,
  detail: string,
  instance?: string
): Response {
  return problemResponse(403, "Forbidden", detail, requestId, {
    code: "brand_kit_images_plan_required",
    instance,
  });
}

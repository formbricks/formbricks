import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS, SAME_ORIGIN_REQUEST_HEADERS } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { TRateLimitConfig } from "@/modules/core/rate-limit/types/rate-limit";
import { PATCH } from "./route";

const mocks = vi.hoisted(() => ({
  can: vi.fn<typeof import("@/lib/authorization").can>(),
  getSession: vi.fn(),
  applyRateLimit: vi.fn<(config: TRateLimitConfig, identifier: string) => Promise<void>>(),
  queueAuditEvent: vi.fn(),
  capturePostHogEvent: vi.fn<typeof import("@/lib/posthog").capturePostHogEvent>(),
  getOrganization: vi.fn(),
  getRemoveBrandingPermission: vi.fn(),
  getOrganizationBranding: vi.fn(),
  updateOrganizationBranding: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/organization/service", () => ({ getOrganization: mocks.getOrganization }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getRemoveBrandingPermission: mocks.getRemoveBrandingPermission,
}));
vi.mock("@/modules/ee/whitelabel/remove-branding/lib/organization", () => ({
  getOrganizationBranding: mocks.getOrganizationBranding,
  updateOrganizationBranding: mocks.updateOrganizationBranding,
}));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    status: "failure",
  })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const USER_ID = "cluser1111111111111111111";
const ORG_ID = "clorg11111111111111111111";

const shown = { linkSurveyBranding: true, inAppSurveyBranding: true, emailBranding: true };

const patch = (body: unknown, { id = ORG_ID, headers = SAME_ORIGIN_REQUEST_HEADERS } = {}) =>
  PATCH(
    new NextRequest(`http://localhost/api/internal/organizations/${id}/branding`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ organizationId: id }) }
  );

const checkedActions = () => mocks.can.mock.calls.map(([, action, resource]) => [action, resource]);

/** The rate limits charged, by namespace and identifier, after the wrapper's own per-user one. */
const operationLimits = () =>
  mocks.applyRateLimit.mock.calls
    .filter(([config]) => config.namespace !== rateLimitConfigs.api.internal.namespace)
    .map(([config, identifier]) => [config.namespace, identifier]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getOrganization.mockResolvedValue({ id: ORG_ID });
  mocks.getRemoveBrandingPermission.mockResolvedValue(true);
  mocks.getOrganizationBranding.mockResolvedValue(shown);
  mocks.updateOrganizationBranding.mockImplementation((_id: string, body: object) =>
    Promise.resolve({
      ...shown,
      ...body,
    })
  );
});

describe("PATCH /api/internal/organizations/{organizationId}/branding", () => {
  test("lets an owner or manager hide link survey branding, and audits the change", async () => {
    const response = await patch({ linkSurveyBranding: false });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      organizationId: ORG_ID,
      linkSurveyBranding: false,
      inAppSurveyBranding: true,
      emailBranding: true,
    });
    expect(checkedActions()).toEqual([["organization.manage", { type: "organization", id: ORG_ID }]]);
    expect(operationLimits()).toEqual([[rateLimitConfigs.actions.stateMutation.namespace, ORG_ID]]);
    expect(mocks.getRemoveBrandingPermission).toHaveBeenCalledWith(ORG_ID);
    expect(mocks.updateOrganizationBranding).toHaveBeenCalledWith(ORG_ID, { linkSurveyBranding: false });
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "organization",
        status: "success",
        organizationId: ORG_ID,
        targetId: ORG_ID,
        oldObject: shown,
        newObject: { linkSurveyBranding: false, inAppSurveyBranding: true, emailBranding: true },
      })
    );
  });

  test("lets an owner or manager hide the Formbricks line in respondent emails (ENG-7912)", async () => {
    const response = await patch({ emailBranding: false });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      organizationId: ORG_ID,
      linkSurveyBranding: true,
      inAppSurveyBranding: true,
      emailBranding: false,
    });
    expect(mocks.updateOrganizationBranding).toHaveBeenCalledWith(ORG_ID, { emailBranding: false });
  });

  test("records removing the branding in PostHog, once per badge turned off", async () => {
    await patch({ linkSurveyBranding: false, inAppSurveyBranding: false, emailBranding: false });

    expect(
      mocks.capturePostHogEvent.mock.calls.map(([, event, props]) => [event, props?.branding_type])
    ).toEqual([
      ["remove_branding_enabled", "link"],
      ["remove_branding_enabled", "in_app"],
      ["remove_branding_enabled", "email"],
    ]);
    expect(mocks.capturePostHogEvent).toHaveBeenCalledWith(
      USER_ID,
      "remove_branding_enabled",
      { organization_id: ORG_ID, branding_type: "link" },
      { organizationId: ORG_ID }
    );
  });

  test("records nothing in PostHog when the badge is shown again", async () => {
    mocks.getOrganizationBranding.mockResolvedValue({ ...shown, inAppSurveyBranding: false });
    expect((await patch({ inAppSurveyBranding: true })).status).toBe(200);
    expect(mocks.capturePostHogEvent).not.toHaveBeenCalled();
  });

  test("refuses a caller who can't manage the organization with 403, before any budget or licence", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await patch({ linkSurveyBranding: false })).status).toBe(403);
    expect(mocks.updateOrganizationBranding).not.toHaveBeenCalled();
    expect(mocks.getRemoveBrandingPermission).not.toHaveBeenCalled();
    expect(operationLimits()).toEqual([]);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failure", organizationId: ORG_ID, targetId: ORG_ID })
    );
  });

  test.each([
    ["in-app branding", { inAppSurveyBranding: false }, "You are not allowed to remove in-app branding"],
    ["link branding", { linkSurveyBranding: false }, "You are not allowed to remove link survey branding"],
    [
      "both",
      { linkSurveyBranding: false, inAppSurveyBranding: false },
      "You are not allowed to remove in-app branding",
    ],
    [
      "re-showing the badge",
      { linkSurveyBranding: true },
      "You are not allowed to remove link survey branding",
    ],
    ["email branding", { emailBranding: false }, "You are not allowed to remove email branding"],
  ])("refuses %s without the licence, after authorizing the caller", async (_label, body, detail) => {
    mocks.getRemoveBrandingPermission.mockResolvedValue(false);

    const response = await patch(body);

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe(detail);
    expect(checkedActions()).toEqual([["organization.manage", { type: "organization", id: ORG_ID }]]);
    expect(mocks.updateOrganizationBranding).not.toHaveBeenCalled();
  });

  test.each([
    ["the licence is checked", () => mocks.getOrganization.mockResolvedValue(null)],
    ["the branding is read", () => mocks.getOrganizationBranding.mockResolvedValue(null)],
  ])("answers 403 when the organization is gone by the time %s", async (_label, arrange) => {
    arrange();
    expect((await patch({ linkSurveyBranding: false })).status).toBe(403);
    expect(mocks.updateOrganizationBranding).not.toHaveBeenCalled();
  });

  test("answers 429 once the organization's settings-write budget is spent, and changes nothing", async () => {
    mocks.applyRateLimit.mockImplementation((config: { namespace: string }) => {
      if (config.namespace === rateLimitConfigs.actions.stateMutation.namespace) {
        return Promise.reject(
          new TooManyRequestsError("Maximum number of requests reached. Please try again later.", 60)
        );
      }
      return Promise.resolve();
    });

    const response = await patch({ linkSurveyBranding: false });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(mocks.updateOrganizationBranding).not.toHaveBeenCalled();
  });

  test.each([
    ["no field", {}],
    ["a non-boolean value", { linkSurveyBranding: "no" }],
    ["a field this route never writes", { linkSurveyBranding: false, name: "Renamed" }],
  ])("answers 400 for %s", async (_label, body) => {
    expect((await patch(body)).status).toBe(400);
    expect(mocks.updateOrganizationBranding).not.toHaveBeenCalled();
  });

  test("answers 400 for a malformed organization id", async () => {
    expect((await patch({ linkSurveyBranding: false }, { id: "not a cuid" })).status).toBe(400);
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await patch({ linkSurveyBranding: false })).status).toBe(401);
    expect(mocks.updateOrganizationBranding).not.toHaveBeenCalled();
  });

  test("refuses a cross-site request (CSRF)", async () => {
    const response = await patch(
      { linkSurveyBranding: false },
      { headers: { "sec-fetch-site": "cross-site" } }
    );
    expect(response.status).toBe(403);
    expect(mocks.updateOrganizationBranding).not.toHaveBeenCalled();
  });

  test("answers 400 for an unknown path parameter, without writing", async () => {
    const response = await PATCH(
      new NextRequest(`http://localhost/api/internal/organizations/${ORG_ID}/branding`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
        body: JSON.stringify({ linkSurveyBranding: false }),
      }),
      { params: Promise.resolve({ organizationId: ORG_ID, extra: "x" }) }
    );
    expect(response.status).toBe(400);
    expect(mocks.updateOrganizationBranding).not.toHaveBeenCalled();
  });
});

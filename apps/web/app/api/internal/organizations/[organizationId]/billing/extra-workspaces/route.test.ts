import { beforeEach, describe, expect, test, vi } from "vitest";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import {
  INTENT_KEY,
  ORG_ID,
  STATE_MUTATION,
  USER_ID,
  billingOrganization,
  billingMocks as mocks,
  operationLimits,
  queuedAudit,
  resetBillingMocks,
  sendBillingRequest,
} from "../route-test.mock";
import { PUT } from "./route";

const support = vi.hoisted(() => () => import("../route-test.mock"));
const extra = vi.hoisted(() => ({
  getFeatureAccess: vi.fn(),
  getOrganizationWorkspacesCount: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/authorization", async () => (await support()).billingModules.authorization);
vi.mock("@/modules/auth/lib/session", async () => (await support()).billingModules.session);
vi.mock("@/app/api/v1/auth", async () => (await support()).billingModules.v1Auth);
vi.mock("@/modules/core/rate-limit/helpers", async () => (await support()).billingModules.rateLimitHelpers);
vi.mock("@/modules/ee/audit-logs/lib/handler", async () => (await support()).billingModules.auditHandler);
vi.mock("@/app/lib/api/with-api-logging", async () => (await support()).billingModules.apiLogging);
vi.mock("@formbricks/logger", async () => (await support()).billingModules.logger);
vi.mock("@/lib/organization/service", async () => (await support()).billingModules.organizationService);
vi.mock("@/lib/posthog", async () => (await support()).billingModules.posthog);
vi.mock("@/modules/ee/billing/lib/billing-lock", async () => (await support()).billingModules.billingLock);
vi.mock(
  "@/modules/ee/billing/lib/organization-billing",
  async () => (await support()).billingModules.organizationBilling
);
vi.mock("@/modules/entitlements/lib/feature-access", () => ({ getFeatureAccess: extra.getFeatureAccess }));
vi.mock("@/lib/workspace/service", () => ({
  getOrganizationWorkspacesCount: extra.getOrganizationWorkspacesCount,
}));

const send = (options: Parameters<typeof sendBillingRequest>[2] = {}) =>
  sendBillingRequest(PUT, "extra-workspaces", { method: "PUT", body: { quantity: 2 }, ...options });

beforeEach(() => {
  resetBillingMocks();
  mocks.getOrganization.mockResolvedValue(billingOrganization({ plan: "pro", catalog: "Q4_26" }));
  mocks.changeExtraWorkspaces.mockResolvedValue({ mode: "added", effectiveAt: null });
  extra.getFeatureAccess.mockResolvedValue("hidden");
  extra.getOrganizationWorkspacesCount.mockResolvedValue(2);
});

describe("PUT /api/internal/organizations/{organizationId}/billing/extra-workspaces", () => {
  test("sets the number under the billing lock with the intent's key, syncs, audits and answers the result", async () => {
    const response = await send();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ mode: "added", effectiveAt: null });
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "organization.manage", {
      type: "organization",
      id: ORG_ID,
    });
    expect(operationLimits()).toEqual([STATE_MUTATION]);
    expect(mocks.withOrganizationBillingLock).toHaveBeenCalledWith(
      ORG_ID,
      expect.any(Function),
      expect.anything()
    );
    expect(mocks.changeExtraWorkspaces).toHaveBeenCalledWith({
      organizationId: ORG_ID,
      customerId: "cus_1",
      quantity: 2,
      workspacesInUse: 2,
      idempotencyKey: `extra-workspaces:${ORG_ID}:${INTENT_KEY}`,
    });
    expect(mocks.syncOrganizationBillingFromStripe).toHaveBeenCalledWith(ORG_ID);
    expect(queuedAudit()).toMatchObject({
      action: "subscriptionAccessed",
      organizationId: ORG_ID,
      targetId: ORG_ID,
      status: "success",
      newObject: { extraWorkspaces: 2, mode: "added" },
    });
  });

  test("answers a lower number scheduled for the renewal", async () => {
    mocks.changeExtraWorkspaces.mockResolvedValue({
      mode: "scheduled",
      effectiveAt: "2026-01-01T00:00:00.000Z",
    });

    const response = await send({ body: { quantity: 0 } });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      mode: "scheduled",
      effectiveAt: "2026-01-01T00:00:00.000Z",
    });
  });

  test("refuses a customer on a contract: the contract sets the number", async () => {
    extra.getFeatureAccess.mockResolvedValue("on");

    const response = await send();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("extra_workspaces_not_available");
    expect(extra.getFeatureAccess).toHaveBeenCalledWith(ORG_ID, "contract");
    expect(mocks.changeExtraWorkspaces).not.toHaveBeenCalled();
  });

  test("refuses without a card on file", async () => {
    mocks.getOrganization.mockResolvedValue(
      billingOrganization({ plan: "pro", catalog: "Q4_26", hasPaymentMethod: false })
    );

    const response = await send();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("payment_method_required");
    expect(mocks.changeExtraWorkspaces).not.toHaveBeenCalled();
  });

  test("answers the billing service's refusal with its reason", async () => {
    mocks.changeExtraWorkspaces.mockRejectedValue(new OperationNotAllowedError("below_workspaces_in_use"));

    const response = await send({ body: { quantity: 0 } });

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("below_workspaces_in_use");
    expect(mocks.syncOrganizationBillingFromStripe).not.toHaveBeenCalled();
  });

  test.each([{ quantity: -1 }, { quantity: 1.5 }, { quantity: 101 }, { quantity: "2" }, {}])(
    "rejects a malformed body %j",
    async (body) => {
      expect((await send({ body })).status).toBe(400);
      expect(mocks.changeExtraWorkspaces).not.toHaveBeenCalled();
    }
  );

  test("requires an intent key", async () => {
    expect((await send({ intentKey: null })).status).toBe(400);
    expect(mocks.changeExtraWorkspaces).not.toHaveBeenCalled();
  });

  test("refuses a caller who is not an owner or manager", async () => {
    mocks.can.mockResolvedValue(false);
    expect((await send()).status).toBe(403);
    expect(mocks.changeExtraWorkspaces).not.toHaveBeenCalled();
  });

  test("answers 409 while another billing change holds the lock", async () => {
    mocks.withOrganizationBillingLock.mockResolvedValue({ ran: false });
    expect((await send()).status).toBe(409);
  });

  test("answers the uniform 403 for an organization without a Stripe customer", async () => {
    mocks.getOrganization.mockResolvedValue(billingOrganization({}, null));
    expect((await send()).status).toBe(403);
    expect(mocks.changeExtraWorkspaces).not.toHaveBeenCalled();
  });
});

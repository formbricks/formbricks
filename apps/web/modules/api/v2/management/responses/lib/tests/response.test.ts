import {
  organizationBilling,
  organizationId,
  response,
  responseFilter,
  responseInput,
  responseInputNotFinished,
  responseInputWithoutDisplay,
  responseInputWithoutTtc,
  workspaceId,
} from "./__mocks__/response.mock";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { err, ok } from "@formbricks/types/error-handlers";
import { MAX_RESPONSE_TTC } from "@formbricks/types/responses";
import { RESPONSE_COUNT_CAP } from "@/lib/response/count-cap";
import { getContactByUserId } from "@/modules/api/v2/management/responses/lib/contact";
import {
  getOrganizationBilling,
  getOrganizationIdFromWorkspaceId,
} from "@/modules/api/v2/management/responses/lib/organization";
import type { ApiErrorResponseV2 } from "@/modules/api/v2/types/api-error";
import {
  evaluateResponseQuotas,
  loadQuotaEvaluationContext,
} from "@/modules/ee/quotas/lib/evaluation-service";
import {
  type TCreateResponseContext,
  createResponse,
  createResponseWithQuotaEvaluation,
  getResponses,
  resolveCreateResponseContext,
} from "../response";

vi.mock("@/modules/api/v2/management/responses/lib/organization", () => ({
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getOrganizationBilling: vi.fn(),
}));

vi.mock("@/modules/api/v2/management/responses/lib/contact", () => ({
  getContactByUserId: vi.fn(),
}));

vi.mock("@/modules/ee/quotas/lib/evaluation-service", () => ({
  evaluateResponseQuotas: vi.fn(),
  loadQuotaEvaluationContext: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    response: {
      create: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
    },
    // createResponse checks that a caller-supplied displayId belongs to the survey before connecting it.
    display: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/lib/constants", async () => {
  const actual = await vi.importActual<typeof import("@/lib/constants")>("@/lib/constants");
  return {
    ...actual,
    IS_PRODUCTION: false,
    ENCRYPTION_KEY: "test",
  };
});

describe("Response Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: the display named by the fixtures belongs to the survey under test.
    vi.mocked(prisma.display.findUnique).mockResolvedValue({
      surveyId: responseInput.surveyId,
    } as never);
  });

  describe("createResponse", () => {
    // The reads `resolveCreateResponseContext` makes before the transaction, all succeeding.
    const resolvedContext: TCreateResponseContext = { contact: ok(null), organization: ok(organizationId) };
    const organizationNotFound: TCreateResponseContext["organization"] = err({
      type: "not_found",
      details: [{ field: "organization", issue: "not found" }],
    });
    const contactLookupFailed: TCreateResponseContext["contact"] = err({
      type: "internal_server_error",
      details: [{ field: "contact", issue: "DB error" }],
    });

    // Regression: displayId was connected with no ownership check, and Display<->Response is 1:1, so
    // naming another workspace's display moved it onto this response and corrupted that tenant's counts.
    test("reject a displayId that belongs to a different survey", async () => {
      vi.mocked(prisma.display.findUnique).mockResolvedValue({
        surveyId: "someothersurveyid00000000",
      } as never);

      const result = await createResponse(responseInput, resolvedContext);

      expect(result.ok).toBe(false);
      expect(prisma.response.create).not.toHaveBeenCalled();
    });

    test("reject a displayId that does not exist", async () => {
      vi.mocked(prisma.display.findUnique).mockResolvedValue(null);

      const result = await createResponse(responseInput, resolvedContext);

      expect(result.ok).toBe(false);
      expect(prisma.response.create).not.toHaveBeenCalled();
    });

    // The anti-enumeration property, not just the rejection: a foreign display and a nonexistent one
    // must be indistinguishable, or the endpoint confirms which display ids are real. Asserted as one
    // test comparing the two errors so a future edit cannot make only one of them more specific.
    test("report a foreign and a nonexistent displayId identically", async () => {
      vi.mocked(prisma.display.findUnique).mockResolvedValue({
        surveyId: "someothersurveyid00000000",
      } as never);
      const foreign = await createResponse(responseInput, resolvedContext);

      vi.mocked(prisma.display.findUnique).mockResolvedValue(null);
      const missing = await createResponse(responseInput, resolvedContext);

      expect(foreign.ok).toBe(false);
      expect(missing.ok).toBe(false);
      if (!foreign.ok && !missing.ok) {
        expect(foreign.error).toEqual({
          type: "not_found",
          details: [{ field: "display", issue: "not found" }],
        });
        expect(missing.error).toEqual(foreign.error);
      }
    });

    test.each([
      ["a full input", responseInput],
      ["initialTtc not finished", responseInputNotFinished],
      ["initialTtc not provided", responseInputWithoutTtc],
      ["display not provided", responseInputWithoutDisplay],
    ])("create a response successfully for %s", async (_label, input) => {
      vi.mocked(prisma.response.create).mockResolvedValue(response);

      const result = await createResponse(input, resolvedContext);

      expect(prisma.response.create).toHaveBeenCalled();
      expect(result).toEqual(ok(response));
    });

    // ENG-2874: v2 management stored whatever ttc a caller sent, so negative and absurd timings flowed
    // into summaries and exports. It now clamps each element to [0, MAX_RESPONSE_TTC] like v1 and v3.
    test("clamp each ttc element to [0, 24h] and total the clamped values on a finished response", async () => {
      vi.mocked(prisma.response.create).mockResolvedValue(response);

      await createResponse(
        { ...responseInput, finished: true, ttc: { q1: -5, q2: 10 ** 12, q3: 1500 } },
        resolvedContext
      );

      const stored = vi.mocked(prisma.response.create).mock.calls[0][0].data.ttc;
      expect({ ...(stored as object) }).toEqual({
        q1: 0,
        q2: MAX_RESPONSE_TTC,
        q3: 1500,
        _total: MAX_RESPONSE_TTC + 1500,
      });
    });

    test("clamp each ttc element on an unfinished response without adding a total", async () => {
      vi.mocked(prisma.response.create).mockResolvedValue(response);

      await createResponse(
        { ...responseInput, finished: false, ttc: { q1: -5, q2: 10 ** 12 } },
        resolvedContext
      );

      const stored = vi.mocked(prisma.response.create).mock.calls[0][0].data.ttc;
      expect({ ...(stored as object) }).toEqual({ q1: 0, q2: MAX_RESPONSE_TTC });
    });

    // `_total` is derived: summing a caller-supplied one would count it twice.
    test("ignore a caller-supplied _total and derive it from the clamped elements", async () => {
      vi.mocked(prisma.response.create).mockResolvedValue(response);

      await createResponse(
        { ...responseInput, finished: true, ttc: { q1: 1000, _total: 10 ** 12 } },
        resolvedContext
      );

      const stored = vi.mocked(prisma.response.create).mock.calls[0][0].data.ttc;
      expect({ ...(stored as object) }).toEqual({ q1: 1000, _total: 1000 });
    });

    test("link the resolved contact and snapshot its attributes", async () => {
      vi.mocked(prisma.response.create).mockResolvedValue(response);
      const contact = { id: "contactid0000000000000000", attributes: { userId: "user-1" } };

      await createResponse(responseInput, { ...resolvedContext, contact: ok(contact) });

      expect(prisma.response.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          contact: { connect: { id: contact.id } },
          contactAttributes: contact.attributes,
        }),
      });
    });

    // The reads happen before the transaction now, but their failures are still reported in the order
    // they always were: display, then contact, then organization.
    test("report a display failure ahead of contact and organization failures", async () => {
      vi.mocked(prisma.display.findUnique).mockResolvedValue(null);

      const result = await createResponse(responseInput, {
        contact: contactLookupFailed,
        organization: organizationNotFound,
      });

      expect(result).toEqual(err({ type: "not_found", details: [{ field: "display", issue: "not found" }] }));
    });

    test("report a contact failure ahead of an organization failure", async () => {
      const result = await createResponse(responseInput, {
        contact: contactLookupFailed,
        organization: organizationNotFound,
      });

      expect(result).toEqual(contactLookupFailed);
      expect(prisma.response.create).not.toHaveBeenCalled();
    });

    test("report an organization failure without creating", async () => {
      const result = await createResponse(responseInput, {
        ...resolvedContext,
        organization: organizationNotFound,
      });

      expect(result).toEqual(organizationNotFound);
      expect(prisma.response.create).not.toHaveBeenCalled();
    });

    test("return an internal_server_error error if prisma create fails", async () => {
      vi.mocked(prisma.response.create).mockRejectedValue(new Error("Internal server error"));

      const result = await createResponse(responseInput, resolvedContext);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.type).toEqual("internal_server_error");
      }
    });
  });

  describe("resolveCreateResponseContext", () => {
    const notFound: ApiErrorResponseV2 = {
      type: "not_found",
      details: [{ field: "organization", issue: "not found" }],
    };

    test("resolves the organization, and no contact without a userId", async () => {
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(ok(organizationId));
      vi.mocked(getOrganizationBilling).mockResolvedValue(ok(organizationBilling));

      await expect(resolveCreateResponseContext(workspaceId, undefined)).resolves.toEqual({
        contact: ok(null),
        organization: ok(organizationId),
      });
      expect(getContactByUserId).not.toHaveBeenCalled();
    });

    test("resolves the contact by userId when one is given", async () => {
      const contact = { id: "contactid0000000000000000", attributes: { userId: "user-1" } };
      vi.mocked(getContactByUserId).mockResolvedValue(ok(contact));
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(ok(organizationId));
      vi.mocked(getOrganizationBilling).mockResolvedValue(ok(organizationBilling));

      const context = await resolveCreateResponseContext(workspaceId, "user-1");

      expect(getContactByUserId).toHaveBeenCalledWith(workspaceId, "user-1");
      expect(context.contact).toEqual(ok(contact));
    });

    test("carries a missing organization as a failed result", async () => {
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(err(notFound));

      const context = await resolveCreateResponseContext(workspaceId, undefined);

      expect(context.organization).toEqual(err(notFound));
      expect(getOrganizationBilling).not.toHaveBeenCalled();
    });

    test("carries a missing billing row as a failed result", async () => {
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(ok(organizationId));
      vi.mocked(getOrganizationBilling).mockResolvedValue(err(notFound));

      const context = await resolveCreateResponseContext(workspaceId, undefined);

      expect(context.organization).toEqual(err(notFound));
    });
  });

  describe("createResponseWithQuotaEvaluation", () => {
    test("reads the quota definitions, organization and contact before opening the transaction", async () => {
      const quotaContext = { quotas: [], survey: { id: responseInput.surveyId } } as never;
      const contact = { id: "contactid0000000000000000", attributes: { userId: "user-1" } };
      vi.mocked(loadQuotaEvaluationContext).mockResolvedValue(quotaContext);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({ shouldEndSurvey: false });
      vi.mocked(prisma.$transaction).mockImplementation(async (cb: (tx: typeof prisma) => unknown) =>
        cb(prisma)
      );
      vi.mocked(prisma.response.create).mockResolvedValue(response);
      vi.mocked(getContactByUserId).mockResolvedValue(ok(contact));
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(ok(organizationId));
      vi.mocked(getOrganizationBilling).mockResolvedValue(ok(organizationBilling));

      const result = await createResponseWithQuotaEvaluation(workspaceId, {
        ...responseInput,
        userId: "user-1",
      });

      expect(result.ok).toBe(true);
      expect(loadQuotaEvaluationContext).toHaveBeenCalledWith(responseInput.surveyId);
      // ENG-3285 / ENG-3722: every root-client read happens before the transaction opens, so none of
      // them checks out a second connection while it holds the first.
      const transactionOpenedAt = vi.mocked(prisma.$transaction).mock.invocationCallOrder[0];
      for (const read of [
        loadQuotaEvaluationContext,
        getContactByUserId,
        getOrganizationIdFromWorkspaceId,
        getOrganizationBilling,
      ]) {
        expect(vi.mocked(read).mock.invocationCallOrder[0]).toBeLessThan(transactionOpenedAt);
      }
      expect(prisma.response.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ contact: { connect: { id: contact.id } } }),
      });
      // Evaluated against the survey of the row written, with the preloaded context.
      expect(evaluateResponseQuotas).toHaveBeenCalledWith(
        expect.objectContaining({ surveyId: response.surveyId, quotaContext })
      );
    });
  });

  describe("getResponses", () => {
    test("returns the page with a capped total that is exact below the cap", async () => {
      vi.mocked(prisma.response.findMany).mockResolvedValue([response]);
      vi.mocked(prisma.response.count).mockResolvedValue(1);

      const result = await getResponses([workspaceId], { ...responseFilter, skip: 20 });

      // The count takes the filter and the cap, never the page's offset.
      const [findManyArgs] = vi.mocked(prisma.response.findMany).mock.calls[0];
      expect(prisma.response.count).toHaveBeenCalledWith({
        where: findManyArgs?.where,
        take: RESPONSE_COUNT_CAP,
      });
      expect(result).toEqual({
        ok: true,
        data: {
          data: [response],
          meta: { total: 1, totalRelation: "eq", limit: responseFilter.limit, offset: 20 },
        },
      });
    });

    test("reports the total as a lower bound once the count reaches the cap", async () => {
      vi.mocked(prisma.response.findMany).mockResolvedValue([response]);
      vi.mocked(prisma.response.count).mockResolvedValue(RESPONSE_COUNT_CAP);

      const result = await getResponses([workspaceId], responseFilter);

      expect(result.ok && result.data.meta).toMatchObject({
        total: RESPONSE_COUNT_CAP,
        totalRelation: "gte",
      });
    });

    test("counts every match without a cap when precision is exact", async () => {
      vi.mocked(prisma.response.findMany).mockResolvedValue([response]);
      vi.mocked(prisma.response.count).mockResolvedValue(RESPONSE_COUNT_CAP + 5);

      const result = await getResponses([workspaceId], {
        ...responseFilter,
        surveyId: response.surveyId,
        precision: "exact",
      });

      const [countArgs] = vi.mocked(prisma.response.count).mock.calls[0];
      expect(countArgs).not.toHaveProperty("take");
      expect(result.ok && result.data.meta).toMatchObject({
        total: RESPONSE_COUNT_CAP + 5,
        totalRelation: "eq",
      });
    });

    test("return an internal_server_error error if prisma findMany fails", async () => {
      vi.mocked(prisma.response.findMany).mockRejectedValue(new Error("Internal server error"));
      vi.mocked(prisma.response.count).mockResolvedValue(0);

      const result = await getResponses([workspaceId], responseFilter);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "internal_server_error",
          details: [{ field: "responses", issue: "Internal server error" }],
        });
      }
    });

    test("return an internal_server_error error if prisma count fails", async () => {
      vi.mocked(prisma.response.findMany).mockResolvedValue([response]);
      vi.mocked(prisma.response.count).mockRejectedValue(new Error("Internal server error"));

      const result = await getResponses([workspaceId], responseFilter);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toEqual({
          type: "internal_server_error",
          details: [{ field: "responses", issue: "Internal server error" }],
        });
      }
    });
  });
});

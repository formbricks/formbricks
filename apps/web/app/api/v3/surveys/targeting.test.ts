import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import {
  DatabaseError,
  InvalidInputError,
  ResourceNotFoundError,
  TooManyRequestsError,
} from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { applyRateLimit } from "@/modules/core/rate-limit/helpers";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { getContactAttributeKeys } from "@/modules/ee/contacts/lib/contact-attribute-keys";
import {
  getWorkspaceContactDirectoryId,
  lockWorkspaceDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { assertActorCanTargetWithSegment } from "@/modules/ee/contacts/segments/lib/access";
import {
  getExistingWorkspaceSurveyIds,
  getSegments,
  isNestedByAnotherSegment,
} from "@/modules/ee/contacts/segments/lib/segments";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import {
  assertV3SurveySegmentTarget,
  detachV3SurveyToOwnSegment,
  lockV3SurveyOwnSegmentAttributeKeys,
  lockV3SurveySegmentTarget,
} from "./saved-segment-targeting";
import type { TV3SurveyTargetingFilters } from "./schemas";
import {
  V3SurveyTargetingChangedError,
  V3SurveyTargetingRateLimitedError,
  areV3SurveyTargetingFiltersEqual,
  assertV3OwnSegmentNotNestedElsewhere,
  assertV3SurveyTargetingFilterReferences,
  chargeV3SurveySegmentWrite,
  getV3SurveyTargetingChange,
  resolveV3ContactsEntitlement,
  setV3SurveySegmentFilters,
} from "./targeting";
import { collectV3TargetingAttributeKeys } from "./targeting-references";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    segment: {
      update: vi.fn(),
      findFirst: vi.fn(),
    },
  },
}));

vi.mock("@/modules/ee/contacts/lib/contact-directory", () => ({
  getWorkspaceContactDirectoryId: vi.fn(),
  lockWorkspaceDirectory: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/segments/lib/access", () => ({
  assertActorCanTargetWithSegment: vi.fn(),
}));

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn(),
}));

vi.mock("@/lib/organization/service", () => ({
  getOrganizationByWorkspaceId: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/lib/contact-attribute-keys", () => ({
  getContactAttributeKeys: vi.fn(),
}));

vi.mock("@/modules/ee/contacts/segments/lib/segments", () => ({
  ALL_SEGMENT_SURVEY_REFS: {},
  getSegments: vi.fn(),
  getExistingWorkspaceSurveyIds: vi.fn(),
  isNestedByAnotherSegment: vi.fn(),
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsContactsEnabled: vi.fn(),
}));

const EMPTY_FILTERS: TV3SurveyTargetingFilters = [];
type ResolvedOrganization = Awaited<ReturnType<typeof getOrganizationByWorkspaceId>>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("resolveV3ContactsEntitlement", () => {
  test("uses the supplied organizationId without a workspace lookup", async () => {
    vi.mocked(getIsContactsEnabled).mockResolvedValueOnce(true);

    const result = await resolveV3ContactsEntitlement("ws_1", "org_1");

    expect(result).toEqual({ resolvedOrganizationId: "org_1", isContactsEnabled: true });
    expect(getOrganizationByWorkspaceId).not.toHaveBeenCalled();
    expect(getIsContactsEnabled).toHaveBeenCalledWith("org_1");
  });

  test("resolves the organization from the workspace when no id is supplied", async () => {
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce({
      id: "org_2",
    } as unknown as ResolvedOrganization);
    vi.mocked(getIsContactsEnabled).mockResolvedValueOnce(false);

    const result = await resolveV3ContactsEntitlement("ws_2");

    expect(getOrganizationByWorkspaceId).toHaveBeenCalledWith("ws_2");
    expect(getIsContactsEnabled).toHaveBeenCalledWith("org_2");
    expect(result).toEqual({ resolvedOrganizationId: "org_2", isContactsEnabled: false });
  });

  test("returns a null org and disabled flag when the workspace has no organization", async () => {
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValueOnce(null);

    const result = await resolveV3ContactsEntitlement("ws_3");

    expect(result).toEqual({ resolvedOrganizationId: null, isContactsEnabled: false });
    expect(getIsContactsEnabled).not.toHaveBeenCalled();
  });
});

describe("areV3SurveyTargetingFiltersEqual", () => {
  test("treats null/undefined and an empty array as equal", () => {
    expect(areV3SurveyTargetingFiltersEqual(null, [])).toBe(true);
    expect(areV3SurveyTargetingFiltersEqual(undefined, [])).toBe(true);
    expect(areV3SurveyTargetingFiltersEqual([], null)).toBe(true);
  });

  test("compares arrays positionally", () => {
    const filters = [{ id: "1", connector: null }];
    expect(areV3SurveyTargetingFiltersEqual(filters, [{ id: "1", connector: null }])).toBe(true);
    expect(
      areV3SurveyTargetingFiltersEqual(filters, [
        { id: "1", connector: null },
        { id: "2", connector: "and" },
      ])
    ).toBe(false);
    expect(areV3SurveyTargetingFiltersEqual(filters, [{ id: "2", connector: null }])).toBe(false);
  });

  test("compares object keys order-independently", () => {
    expect(areV3SurveyTargetingFiltersEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    // different key count
    expect(areV3SurveyTargetingFiltersEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    // same key count, different key name (exercises the Object.hasOwn guard)
    expect(areV3SurveyTargetingFiltersEqual({ a: 1, b: 2 }, { a: 1, c: 2 })).toBe(false);
  });

  test("recurses into nested filter structures", () => {
    const left = [{ resource: { root: { type: "attribute", contactAttributeKey: "email" } } }];
    const reordered = [{ resource: { root: { contactAttributeKey: "email", type: "attribute" } } }];
    const changed = [{ resource: { root: { type: "attribute", contactAttributeKey: "plan" } } }];

    expect(areV3SurveyTargetingFiltersEqual(left, reordered)).toBe(true);
    expect(areV3SurveyTargetingFiltersEqual(left, changed)).toBe(false);
  });

  test("handles primitives and type mismatches", () => {
    expect(areV3SurveyTargetingFiltersEqual("same", "same")).toBe(true);
    expect(areV3SurveyTargetingFiltersEqual(1, 2)).toBe(false);
    expect(areV3SurveyTargetingFiltersEqual({ a: 1 }, [1])).toBe(false);
    expect(areV3SurveyTargetingFiltersEqual([1], { a: 1 })).toBe(false);
  });
});

describe("assertV3OwnSegmentNotNestedElsewhere (ENG-7269)", () => {
  test("refuses at targeting.filters when another segment nests the survey's segment", async () => {
    vi.mocked(isNestedByAnotherSegment).mockResolvedValueOnce(true);

    await expect(assertV3OwnSegmentNotNestedElsewhere("seg_1")).rejects.toMatchObject({
      invalidParams: [
        { name: "targeting.filters", reason: expect.stringContaining("used inside another segment") },
      ],
    });
  });

  test("passes when nothing nests it", async () => {
    vi.mocked(isNestedByAnotherSegment).mockResolvedValueOnce(false);

    await expect(assertV3OwnSegmentNotNestedElsewhere("seg_1")).resolves.toBeUndefined();
  });
});

describe("setV3SurveySegmentFilters", () => {
  const STORED = [{ id: "stored" }] as unknown as TV3SurveyTargetingFilters;
  const write = (segmentId: string) => ({
    segmentId,
    ownerSurveyId: "survey_1",
    workspaceId: "ws_1",
    filters: EMPTY_FILTERS,
    storedFilters: STORED,
  });
  const guardedWhere = (id: string) => ({
    id,
    workspaceId: "ws_1",
    isPrivate: true,
    surveys: { some: { id: "survey_1" }, every: { id: "survey_1" } },
    filters: { equals: STORED },
  });
  const notFound = () =>
    new Prisma.PrismaClientKnownRequestError("No record found", { code: "P2025", clientVersion: "test" });

  test("writes only the survey's own private segment of its workspace, while its stored filters hold (ENG-7269)", async () => {
    await setV3SurveySegmentFilters(write("seg_1"));

    expect(prisma.segment.update).toHaveBeenCalledWith({
      where: guardedWhere("seg_1"),
      data: { filters: EMPTY_FILTERS },
    });
  });

  test("writes through a provided transaction client instead of the shared prisma client", async () => {
    const tx = { segment: { update: vi.fn(), findFirst: vi.fn() } };

    await setV3SurveySegmentFilters(write("seg_2"), tx as unknown as Prisma.TransactionClient);

    expect(tx.segment.update).toHaveBeenCalledWith({
      where: guardedWhere("seg_2"),
      data: { filters: EMPTY_FILTERS },
    });
    expect(prisma.segment.update).not.toHaveBeenCalled();
  });

  test("answers a guard miss (filters changed, survey moved, or segment shared since the read) with V3SurveyTargetingChangedError: a re-read and retry rewrites or detaches (ENG-7746)", async () => {
    vi.mocked(prisma.segment.update).mockRejectedValueOnce(notFound());

    await expect(setV3SurveySegmentFilters(write("seg_3"))).rejects.toBeInstanceOf(
      V3SurveyTargetingChangedError
    );
    // No follow-up read to tell the cases apart: the re-read does.
    expect(prisma.segment.findFirst).not.toHaveBeenCalled();
  });

  test("maps other known Prisma errors to a DatabaseError", async () => {
    vi.mocked(prisma.segment.update).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("segment update failed", {
        code: "P2002",
        clientVersion: "test",
      })
    );

    await expect(setV3SurveySegmentFilters(write("seg_3"))).rejects.toThrow(DatabaseError);
  });

  test("rethrows non-Prisma errors unchanged", async () => {
    const unexpected = new Error("connection lost");
    vi.mocked(prisma.segment.update).mockRejectedValueOnce(unexpected);

    await expect(setV3SurveySegmentFilters(write("seg_4"))).rejects.toBe(unexpected);
  });
});

type TFilterTree = TV3SurveyTargetingFilters;

const leafNode = (id: string, root: Record<string, unknown>) => ({
  id,
  connector: null,
  resource: { id: `${id}_res`, root, qualifier: { operator: "equals" }, value: "x" },
});

const attributeFilterNode = (id: string, contactAttributeKey: string) =>
  leafNode(id, { type: "attribute", contactAttributeKey });
const personFilterNode = (id: string, personIdentifier: string) =>
  leafNode(id, { type: "person", personIdentifier });
const segmentFilterNode = (id: string, segmentId: string) => leafNode(id, { type: "segment", segmentId });
const deviceFilterNode = (id: string, value: unknown, deviceType: string = "phone") => ({
  id,
  connector: null,
  resource: {
    id: `${id}_res`,
    root: { type: "device", deviceType },
    qualifier: { operator: "equals" },
    value,
  },
});

const mockAttributeKeys = (keys: string[]): void => {
  vi.mocked(getContactAttributeKeys).mockResolvedValueOnce(
    keys.map((key) => ({ key })) as TContactAttributeKey[]
  );
};

const mockSegments = (ids: string[]): void => {
  vi.mocked(getSegments).mockResolvedValueOnce(
    ids.map((id) => ({ id, filters: [] })) as unknown as Awaited<ReturnType<typeof getSegments>>
  );
};

const surveyInteractionNode = (id: string, surveyScope: "any" | "specific", surveyIds: string[]) => ({
  id,
  connector: null,
  resource: {
    id: `${id}_res`,
    root: { type: "surveyInteraction" },
    qualifier: { operator: "haveSeen" },
    value: { surveyScope, surveyIds, within: { amount: 1, unit: "months" } },
  },
});

// The caller's visibility clause (ENG-3282); its content is the lookup's business, so any marker works.
const VISIBLE = { visibility: "workspace" } as const;

const mockSurveyRefs = (ids: string[]): void => {
  vi.mocked(getExistingWorkspaceSurveyIds).mockResolvedValueOnce(new Set(ids));
};

describe("assertV3SurveyTargetingFilterReferences", () => {
  test("performs no workspace lookup when filters need none", async () => {
    const validDeviceOnly = [deviceFilterNode("f1", "phone")] as unknown as TFilterTree;

    await expect(
      assertV3SurveyTargetingFilterReferences("ws_1", EMPTY_FILTERS, VISIBLE)
    ).resolves.toBeUndefined();
    await expect(
      assertV3SurveyTargetingFilterReferences("ws_1", validDeviceOnly, VISIBLE)
    ).resolves.toBeUndefined();
    expect(getContactAttributeKeys).not.toHaveBeenCalled();
    expect(getSegments).not.toHaveBeenCalled();
  });

  test("rejects a device filter whose value is not a known device, without any lookup", async () => {
    const filters = [deviceFilterNode("f1", "tablet")] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.value",
          reason: "Unsupported device 'tablet'; expected one of: phone, desktop",
          code: "invalid_reference",
          identifier: "tablet",
        },
      ],
    });
    expect(getContactAttributeKeys).not.toHaveBeenCalled();
    expect(getSegments).not.toHaveBeenCalled();
  });

  test("rejects a garbage root.deviceType even when value is a known device", async () => {
    const filters = [deviceFilterNode("f1", "phone", "tablet")] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.root.deviceType",
          reason: "Unsupported device 'tablet'; expected one of: phone, desktop",
          code: "invalid_reference",
          identifier: "tablet",
        },
      ],
    });
  });

  test("resolves when every referenced attribute key exists in the workspace", async () => {
    mockAttributeKeys(["plan", "role"]);
    const filters = [
      attributeFilterNode("f1", "plan"),
      attributeFilterNode("f2", "role"),
    ] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).resolves.toBeUndefined();
    expect(getContactAttributeKeys).toHaveBeenCalledWith("ws_1");
  });

  test("throws invalid_reference with the filter path for an unknown attribute key", async () => {
    mockAttributeKeys(["plan"]);
    const filters = [attributeFilterNode("f1", "made_up_key")] as unknown as TFilterTree;

    try {
      await assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE);
      throw new Error("expected assertion to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(V3SurveyReferenceValidationError);
      expect((error as V3SurveyReferenceValidationError).invalidParams).toEqual([
        {
          name: "targeting.filters.0.resource.root.contactAttributeKey",
          reason: "Contact attribute key 'made_up_key' was not found in this workspace",
          code: "invalid_reference",
          identifier: "made_up_key",
        },
      ]);
    }
  });

  test("recurses into nested filter groups and reports the nested path", async () => {
    mockAttributeKeys(["plan"]);
    const filters = [
      {
        id: "group1",
        connector: null,
        resource: [attributeFilterNode("f1", "unknown_nested")],
      },
    ] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.0.resource.root.contactAttributeKey",
          identifier: "unknown_nested",
          code: "invalid_reference",
        },
      ],
    });
  });

  test("validates a person 'userId' filter against the userId attribute key", async () => {
    mockAttributeKeys(["userId"]);
    const ok = [personFilterNode("f1", "userId")] as unknown as TFilterTree;
    await expect(assertV3SurveyTargetingFilterReferences("ws_1", ok, VISIBLE)).resolves.toBeUndefined();

    mockAttributeKeys([]);
    const missing = [personFilterNode("f1", "userId")] as unknown as TFilterTree;
    await expect(assertV3SurveyTargetingFilterReferences("ws_1", missing, VISIBLE)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.root.personIdentifier",
          identifier: "userId",
          code: "invalid_reference",
        },
      ],
    });
  });

  test("rejects an unsupported person identifier without any lookup", async () => {
    const filters = [personFilterNode("f1", "email")] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.root.personIdentifier",
          reason: "Unsupported person identifier 'email'; only 'userId' is supported",
          code: "invalid_reference",
          identifier: "email",
        },
      ],
    });
    expect(getContactAttributeKeys).not.toHaveBeenCalled();
    expect(getSegments).not.toHaveBeenCalled();
  });

  test("resolves a segment filter that references a workspace segment", async () => {
    mockSegments(["seg_known"]);
    const filters = [segmentFilterNode("f1", "seg_known")] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).resolves.toBeUndefined();
    // Reference validation needs every segment's id, and the result never reaches a browser.
    expect(getSegments).toHaveBeenCalledWith("ws_1", {});
  });

  // ENG-6870: a nested segment reads the surveys its own filters name.
  test("rejects a segment whose filters read a survey hidden from the caller", async () => {
    vi.mocked(getSegments).mockResolvedValueOnce([
      { id: "seg_known", filters: [surveyInteractionNode("n1", "specific", ["clrestrictedsurvey0000001"])] },
    ] as unknown as Awaited<ReturnType<typeof getSegments>>);
    vi.mocked(getExistingWorkspaceSurveyIds)
      .mockResolvedValueOnce(new Set(["clrestrictedsurvey0000001"]))
      .mockResolvedValueOnce(new Set());
    const filters = [segmentFilterNode("f1", "seg_known")] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.root.segmentId",
          reason: "Segment 'seg_known' filters on a survey you don't have access to",
          code: "invalid_reference",
          identifier: "seg_known",
        },
      ],
    });
    expect(getExistingWorkspaceSurveyIds).toHaveBeenCalledWith("ws_1", ["clrestrictedsurvey0000001"], {});
    expect(getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      "ws_1",
      ["clrestrictedsurvey0000001"],
      VISIBLE
    );
  });

  test("rejects a segment filter referencing an unknown or foreign segment", async () => {
    mockSegments(["seg_known"]);
    const filters = [segmentFilterNode("f1", "seg_other_workspace")] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.root.segmentId",
          reason: "Segment 'seg_other_workspace' was not found in this workspace",
          code: "invalid_reference",
          identifier: "seg_other_workspace",
        },
      ],
    });
  });

  test("rejects a segment filter nesting a survey's private segment (ENG-7269)", async () => {
    vi.mocked(getSegments).mockResolvedValueOnce([
      { id: "seg_private", isPrivate: true, filters: [] },
    ] as unknown as Awaited<ReturnType<typeof getSegments>>);
    const filters = [segmentFilterNode("f1", "seg_private")] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.root.segmentId",
          reason: "A segment filter can't use a survey's own targeting segment",
          code: "invalid_reference",
          identifier: "seg_private",
        },
      ],
    });
  });

  test("keeps a private segment the stored tree already names (ENG-7269)", async () => {
    vi.mocked(getSegments).mockResolvedValueOnce([
      { id: "seg_private", isPrivate: true, filters: [] },
    ] as unknown as Awaited<ReturnType<typeof getSegments>>);
    const filters = [segmentFilterNode("f1", "seg_private")] as unknown as TFilterTree;

    await expect(
      assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE, undefined, filters)
    ).resolves.toBeUndefined();
  });

  test("skips the survey lookup for an any-scope survey interaction filter", async () => {
    const filters = [surveyInteractionNode("f1", "any", [])] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).resolves.toBeUndefined();
    expect(getExistingWorkspaceSurveyIds).not.toHaveBeenCalled();
  });

  test("resolves a specific-scope survey interaction filter against workspace surveys", async () => {
    mockSurveyRefs(["survey_known"]);
    const filters = [surveyInteractionNode("f1", "specific", ["survey_known"])] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).resolves.toBeUndefined();
    // Validated by the exact referenced ids (unbounded), not the picker's recent-window list.
    expect(getExistingWorkspaceSurveyIds).toHaveBeenCalledWith("ws_1", ["survey_known"], VISIBLE);
  });

  test("checks survey references against the caller's visibility, so a hidden survey reads as unknown", async () => {
    // The lookup applies the clause; a restricted survey the caller cannot see is simply not returned.
    mockSurveyRefs([]);
    const filters = [
      surveyInteractionNode("f1", "specific", ["clrestrictedsurvey0000001"]),
    ] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).rejects.toMatchObject({
      invalidParams: [
        expect.objectContaining({ code: "invalid_reference", identifier: "clrestrictedsurvey0000001" }),
      ],
    });
    expect(getExistingWorkspaceSurveyIds).toHaveBeenCalledWith(
      "ws_1",
      ["clrestrictedsurvey0000001"],
      VISIBLE
    );
  });

  test("rejects a survey interaction filter referencing an unknown or foreign survey", async () => {
    mockSurveyRefs(["survey_known"]);
    const filters = [
      surveyInteractionNode("f1", "specific", ["survey_known", "survey_foreign"]),
    ] as unknown as TFilterTree;

    await expect(assertV3SurveyTargetingFilterReferences("ws_1", filters, VISIBLE)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.value.surveyIds.1",
          reason: "Survey 'survey_foreign' was not found in this workspace",
          code: "invalid_reference",
          identifier: "survey_foreign",
        },
      ],
    });
  });
});

describe("collectV3TargetingAttributeKeys", () => {
  test("names each attribute key once, nested groups and person filters on userId included", () => {
    const filters = [
      attributeFilterNode("a", "plan"),
      {
        id: "group",
        connector: "and",
        resource: [attributeFilterNode("b", "country"), attributeFilterNode("c", "plan")],
      },
      personFilterNode("d", "userId"),
      segmentFilterNode("e", "segment_1"),
      deviceFilterNode("f", "phone"),
      surveyInteractionNode("g", "specific", ["survey_1"]),
    ] as unknown as TFilterTree;

    expect(collectV3TargetingAttributeKeys(filters)).toEqual(["plan", "country", "userId"]);
  });

  test("names none for a survey shown to everyone", () => {
    expect(collectV3TargetingAttributeKeys(EMPTY_FILTERS)).toEqual([]);
  });
});

describe("getV3SurveyTargetingChange (ENG-7746)", () => {
  const survey = (segment: unknown) =>
    ({ id: "clsv1234567890123456789012", segment }) as unknown as Pick<TSurvey, "id" | "segment">;
  const SEGMENT = { id: "clsgshared0000000000000001", isPrivate: false, surveys: [], filters: [] };
  const OWN = {
    id: "clsgown0000000000000000001",
    isPrivate: true,
    surveys: ["clsv1234567890123456789012"],
    filters: [],
  };

  test("a segment other than the stored one is a segment change; the stored one is none", () => {
    expect(getV3SurveyTargetingChange(survey(SEGMENT), { segmentId: "clsgother00000000000000001" })).toEqual({
      kind: "segment",
      segmentId: "clsgother00000000000000001",
    });
    expect(getV3SurveyTargetingChange(survey(SEGMENT), { segmentId: SEGMENT.id })).toEqual({ kind: "none" });
    expect(getV3SurveyTargetingChange(survey(null), { segmentId: SEGMENT.id })).toEqual({
      kind: "segment",
      segmentId: SEGMENT.id,
    });
  });

  test("an explicit ID of the survey's own private segment is not a no-op: it goes through the saved-segment check", () => {
    expect(getV3SurveyTargetingChange(survey(OWN), { segmentId: OWN.id })).toEqual({
      kind: "segment",
      segmentId: OWN.id,
    });
    // The shared segment it already has still round-trips as no change.
    expect(getV3SurveyTargetingChange(survey(SEGMENT), { segmentId: SEGMENT.id })).toEqual({ kind: "none" });
  });

  test("on the survey's own segment, filters change only when they differ from the stored ones", () => {
    const filters = [{ id: "f" }] as unknown as TV3SurveyTargetingFilters;
    expect(getV3SurveyTargetingChange(survey(OWN), { filters })).toEqual({ kind: "filters", filters });
    expect(getV3SurveyTargetingChange(survey({ ...OWN, filters }), { filters })).toEqual({
      kind: "none",
    });
    expect(getV3SurveyTargetingChange(survey(OWN), undefined)).toEqual({ kind: "none" });
  });

  test("on a shared segment, any filters sent are a change, even the segment's own: they detach the survey", () => {
    const filters = [{ id: "f" }] as unknown as TV3SurveyTargetingFilters;
    expect(getV3SurveyTargetingChange(survey({ ...SEGMENT, filters }), { filters })).toEqual({
      kind: "filters",
      filters,
    });
    expect(getV3SurveyTargetingChange(survey(SEGMENT), { filters: [] })).toEqual({
      kind: "filters",
      filters: [],
    });
    // Leaving targeting out keeps the segment.
    expect(getV3SurveyTargetingChange(survey(SEGMENT), undefined)).toEqual({ kind: "none" });
  });
});

describe("assertV3SurveySegmentTarget (ENG-7746)", () => {
  const SEGMENT_ID = "clsgshared0000000000000001";
  const actor = { enforced: true, kind: "apiKey" } as const;
  const check = () => assertV3SurveySegmentTarget({ workspaceId: "ws_1", segmentId: SEGMENT_ID, actor });
  const storedSegment = (overrides: Record<string, unknown> = {}) => ({
    id: SEGMENT_ID,
    isPrivate: false,
    filters: [],
    surveys: [{ id: "survey_other" }],
    ...overrides,
  });

  beforeEach(() => {
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
    vi.mocked(prisma.segment.findFirst).mockResolvedValue(storedSegment() as never);
    vi.mocked(assertActorCanTargetWithSegment).mockResolvedValue(undefined);
  });

  test("accepts a shared segment of the workspace's directory, checked as the caller", async () => {
    await expect(check()).resolves.toEqual({ directoryId: "dir_1" });

    expect(prisma.segment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: SEGMENT_ID, directoryId: "dir_1" } })
    );
    expect(assertActorCanTargetWithSegment).toHaveBeenCalledWith(
      actor,
      { id: SEGMENT_ID, isPrivate: false, filters: [], surveys: ["survey_other"] },
      "ws_1",
      undefined
    );
  });

  test.each([
    [
      "the workspace has no directory",
      () => vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue(null),
    ],
    [
      "the segment is not in the directory",
      () => vi.mocked(prisma.segment.findFirst).mockResolvedValue(null),
    ],
    [
      "the segment is private to a survey the caller can't see",
      () =>
        vi
          .mocked(assertActorCanTargetWithSegment)
          .mockRejectedValue(new ResourceNotFoundError("segment", SEGMENT_ID)),
    ],
  ])("answers not found when %s", async (_label, arrange) => {
    arrange();

    await expect(check()).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.segmentId",
          code: "invalid_reference",
          identifier: SEGMENT_ID,
          reason: expect.stringContaining("was not found in this survey's contact directory"),
        },
      ],
    });
  });

  test("relays a filter that reads a survey the caller can't see", async () => {
    vi.mocked(assertActorCanTargetWithSegment).mockRejectedValue(
      new InvalidInputError("reads a hidden survey")
    );

    await expect(check()).rejects.toMatchObject({
      invalidParams: [
        { name: "targeting.segmentId", code: "invalid_reference", reason: "reads a hidden survey" },
      ],
    });
  });

  test("refuses a private segment: it is another survey's own targeting", async () => {
    vi.mocked(prisma.segment.findFirst).mockResolvedValue(storedSegment({ isPrivate: true }) as never);

    await expect(check()).rejects.toBeInstanceOf(V3SurveyReferenceValidationError);
    await expect(check()).rejects.toMatchObject({
      invalidParams: [{ name: "targeting.segmentId", reason: expect.stringContaining("shared segment") }],
    });
  });
});

describe("lockV3SurveySegmentTarget (ENG-7746)", () => {
  // Holding the rows (a delete waits, a filter edit after the checks is refused) is proven by
  // `lib/segment-targeting.integration.test.ts`; here, the refusals and the re-check's mapping.
  const actor = { enforced: true, kind: "apiKey" } as const;
  const target = {
    workspaceId: "ws_1",
    segmentId: "clsgshared0000000000000001",
    directoryId: "dir_1",
    actor,
  };

  test.each([
    ["the workspace moved to another directory", { id: "dir_2", matchingKey: "email" as const }, []],
    ["the segment was deleted or made private", { id: "dir_1", matchingKey: "email" as const }, []],
  ])("refuses the write when %s", async (_label, directory, rows) => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue(directory);
    const tx = { $queryRaw: vi.fn().mockResolvedValue(rows) };

    await expect(lockV3SurveySegmentTarget(tx as never, target)).rejects.toMatchObject({
      invalidParams: [{ name: "targeting.segmentId", code: "invalid_reference" }],
    });
    expect(assertActorCanTargetWithSegment).not.toHaveBeenCalled();
  });

  test("re-checks the caller's sight on the filters as locked, refusing as the checks refuse", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
    const tx = { $queryRaw: vi.fn().mockResolvedValue([{ id: target.segmentId, filters: [] }]) };
    vi.mocked(assertActorCanTargetWithSegment).mockRejectedValueOnce(
      new InvalidInputError("Segment filters reference a survey you don't have access to")
    );

    await expect(lockV3SurveySegmentTarget(tx as never, target)).rejects.toMatchObject({
      invalidParams: [{ name: "targeting.segmentId", code: "invalid_reference" }],
    });
    // The re-check runs through the transaction, so its reads take no second pool connection.
    expect(assertActorCanTargetWithSegment).toHaveBeenCalledWith(
      actor,
      { id: target.segmentId, isPrivate: false, filters: [], surveys: [] },
      "ws_1",
      tx
    );
  });

  test("answers a deadlock with a segment write as a targeting conflict", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
    const tx = { $queryRaw: vi.fn().mockRejectedValue(new Error("deadlock detected")) };

    await expect(lockV3SurveySegmentTarget(tx as never, target)).rejects.toBeInstanceOf(
      V3SurveyTargetingChangedError
    );
  });
});

describe("chargeV3SurveySegmentWrite (ENG-7746)", () => {
  test("spends the workspace's state-mutation budget, as the app's segment attach and reset do", async () => {
    await chargeV3SurveySegmentWrite("ws_1");

    expect(applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.stateMutation, "ws_1");
  });

  test("turns a spent budget into its own error, keeping the limiter's refusal", async () => {
    const refusal = new TooManyRequestsError("Maximum number of requests reached. Try again in 30s", 30);
    vi.mocked(applyRateLimit).mockRejectedValueOnce(refusal);

    const error = await chargeV3SurveySegmentWrite("ws_1").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(V3SurveyTargetingRateLimitedError);
    expect((error as V3SurveyTargetingRateLimitedError).refusal).toBe(refusal);
  });

  test("rethrows anything but the limiter's refusal", async () => {
    vi.mocked(applyRateLimit).mockRejectedValueOnce(new Error("valkey down"));

    await expect(chargeV3SurveySegmentWrite("ws_1")).rejects.toThrow("valkey down");
  });
});

describe("detachV3SurveyToOwnSegment (ENG-7746)", () => {
  const SURVEY_ID = "clsv1234567890123456789012";
  const OWN_ID = "clsgown0000000000000000001";
  const filters = [
    {
      id: "f",
      connector: null,
      resource: {
        id: "r",
        root: { type: "attribute", contactAttributeKey: "plan" },
        qualifier: { operator: "equals" },
        value: "pro",
      },
    },
  ] as unknown as TV3SurveyTargetingFilters;
  const detach = (tx: unknown, directoryId: string | null = "dir_1") =>
    detachV3SurveyToOwnSegment(tx as never, {
      surveyId: SURVEY_ID,
      workspaceId: "ws_1",
      directoryId,
      filters,
    });
  const makeTx = (existing: unknown, presentKeys: string[] = ["plan"]) => ({
    // The `FOR KEY SHARE` read of the directory's keys the filters name.
    $queryRaw: vi.fn().mockResolvedValue(presentKeys.map((key) => ({ key }))),
    segment: {
      findUnique: vi.fn().mockResolvedValue(existing),
      upsert: vi.fn().mockResolvedValue({ id: OWN_ID }),
    },
  });

  beforeEach(() => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
    vi.mocked(isNestedByAnotherSegment).mockResolvedValue(false);
  });

  test("holds the directory and gives the survey a new private segment with the filters, never connecting it", async () => {
    const tx = makeTx(null);

    await expect(detach(tx)).resolves.toBe(OWN_ID);

    expect(lockWorkspaceDirectory).toHaveBeenCalledWith(tx, "ws_1");
    expect(tx.segment.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { directoryId_title: { directoryId: "dir_1", title: SURVEY_ID } } })
    );
    expect(tx.segment.upsert).toHaveBeenCalledWith({
      where: {
        directoryId_title: { directoryId: "dir_1", title: SURVEY_ID },
        isPrivate: true,
        surveys: { every: { id: SURVEY_ID } },
      },
      create: {
        title: SURVEY_ID,
        isPrivate: true,
        filters,
        workspaceId: "ws_1",
        directoryId: "dir_1",
      },
      update: { filters },
      select: { id: true },
    });
    // The survey update connects it, under the survey's compare-and-set.
    expect(JSON.stringify(tx.segment.upsert.mock.calls[0][0])).not.toContain('"connect"');
  });

  test("holds the attribute keys the filters name before it writes the segment", async () => {
    const tx = makeTx(null);

    await detach(tx);

    const [sql, directoryId, keys] = tx.$queryRaw.mock.calls[0] as [readonly string[], unknown, unknown];
    expect(sql.join("?")).toContain("FOR KEY SHARE");
    expect([directoryId, keys]).toEqual(["dir_1", ["plan"]]);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.segment.upsert.mock.invocationCallOrder[0]
    );
  });

  test("refuses a key deleted since the checks as a 422 on its filter, writing nothing", async () => {
    const tx = makeTx(null, []);

    await expect(detach(tx)).rejects.toMatchObject({
      invalidParams: [
        {
          name: "targeting.filters.0.resource.root.contactAttributeKey",
          code: "invalid_reference",
          identifier: "plan",
        },
      ],
    });
    expect(tx.segment.upsert).not.toHaveBeenCalled();
  });

  test("keys the segment in the workspace while it has no directory", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue(null);
    const tx = makeTx(null);

    await detach(tx, null);

    // No directory has no keys to delete: nothing to hold.
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.segment.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workspaceId_title: { workspaceId: "ws_1", title: SURVEY_ID } }),
        create: expect.objectContaining({ directoryId: null }),
      })
    );
  });

  test.each([
    ["was unlinked from its directory", null],
    ["moved to another directory", { id: "dir_2", matchingKey: "email" as const }],
  ])(
    "refuses with 409, writing nothing, when the workspace %s since the filters were validated",
    async (_label, directory) => {
      vi.mocked(lockWorkspaceDirectory).mockResolvedValue(directory);
      const tx = makeTx(null);

      await expect(detach(tx)).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
      expect(tx.$queryRaw).not.toHaveBeenCalled();
      expect(tx.segment.upsert).not.toHaveBeenCalled();
    }
  );

  test("refuses with 409 when the workspace gained a directory since filters validated without one", async () => {
    const tx = makeTx(null);

    await expect(detach(tx, null)).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
    expect(tx.segment.upsert).not.toHaveBeenCalled();
  });

  test("reuses the survey's own private segment left from before, used by nothing else", async () => {
    const tx = makeTx({ id: OWN_ID, isPrivate: true, filters: [], surveys: [] });

    await expect(detach(tx)).resolves.toBe(OWN_ID);
    expect(isNestedByAnotherSegment).toHaveBeenCalledWith(OWN_ID, tx);
    expect(tx.segment.upsert).toHaveBeenCalled();
  });

  test.each([
    ["another survey uses it", { id: OWN_ID, isPrivate: true, filters: [], surveys: [{ id: "clsvother" }] }],
    ["it is a shared segment", { id: OWN_ID, isPrivate: false, filters: [], surveys: [] }],
  ])("refuses when the survey's own segment key is taken: %s", async (_label, existing) => {
    const tx = makeTx(existing);

    await expect(detach(tx)).rejects.toMatchObject({ invalidParams: [{ name: "targeting.filters" }] });
    expect(tx.segment.upsert).not.toHaveBeenCalled();
  });

  test("refuses new filters on a left-over private segment another segment nests (ENG-7269)", async () => {
    vi.mocked(isNestedByAnotherSegment).mockResolvedValue(true);
    const tx = makeTx({ id: OWN_ID, isPrivate: true, filters: [], surveys: [] });

    await expect(detach(tx)).rejects.toMatchObject({
      invalidParams: [{ name: "targeting.filters", reason: expect.stringContaining("another segment") }],
    });
    expect(tx.segment.upsert).not.toHaveBeenCalled();
  });

  test.each([
    ["P2002", "a concurrent detach created it first"],
    ["P2025", "another survey linked it since the read"],
  ])("answers a %s (%s) as a targeting conflict", async (code) => {
    const tx = makeTx(null);
    tx.segment.upsert.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("conflict", { code, clientVersion: "7" })
    );

    await expect(detach(tx)).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
  });
});

describe("lockV3SurveyOwnSegmentAttributeKeys (ENG-7746)", () => {
  const filters = [
    {
      id: "f",
      connector: null,
      resource: {
        id: "r",
        root: { type: "attribute", contactAttributeKey: "plan" },
        qualifier: { operator: "equals" },
        value: "pro",
      },
    },
  ] as unknown as TV3SurveyTargetingFilters;
  const lock = (tx: unknown, directoryId: string | null) =>
    lockV3SurveyOwnSegmentAttributeKeys(tx as never, {
      workspaceId: "ws_1",
      directoryId,
      filters,
      storedFilters: [],
    });

  test("holds the keys in the directory the filters were validated against", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
    const tx = { $queryRaw: vi.fn().mockResolvedValue([{ key: "plan" }]) };

    await expect(lock(tx, "dir_1")).resolves.toBeUndefined();
    expect(lockWorkspaceDirectory).toHaveBeenCalledWith(tx, "ws_1");
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  test("refuses with 409, holding no key, when the workspace was unlinked since the filters were validated", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue(null);
    const tx = { $queryRaw: vi.fn() };

    await expect(lock(tx, "dir_1")).rejects.toBeInstanceOf(V3SurveyTargetingChangedError);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  test("holds nothing and goes on for a workspace that had and has no directory", async () => {
    vi.mocked(lockWorkspaceDirectory).mockResolvedValue(null);
    const tx = { $queryRaw: vi.fn() };

    await expect(lock(tx, null)).resolves.toBeUndefined();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

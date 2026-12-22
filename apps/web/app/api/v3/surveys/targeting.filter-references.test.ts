import { EMPTY_FILTERS } from "./__mocks__/targeting-setup";
import { describe, expect, test, vi } from "vitest";
import type { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getContactAttributeKeys } from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { getExistingWorkspaceSurveyIds, getSegments } from "@/modules/ee/contacts/segments/lib/segments";
import { V3SurveyReferenceValidationError } from "./reference-validation";
import type { TV3SurveyTargetingFilters } from "./schemas";
import { assertV3SurveyTargetingFilterReferences, getV3SurveyTargetingChange } from "./targeting";
import { collectV3TargetingAttributeKeys } from "./targeting-references";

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

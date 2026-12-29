import { TEST_VISIBILITY, baseSurvey } from "./__mocks__/serializers-fixtures";
import { describe, expect, test } from "vitest";
import { surveyFlowFixture } from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TSurvey as TSurveyListRecord } from "@/modules/survey/list/types/surveys";
import { ZV3CreateSurveyBody, ZV3PatchSurveyBody } from "./schemas";
import {
  V3SurveyLanguageError,
  V3SurveyUnsupportedShapeError,
  serializeV3SurveyFullListItem,
  serializeV3SurveyListItem,
  serializeV3SurveyResource,
} from "./serializers";

describe("serializeV3SurveyResource", () => {
  test("resolves language-only selectors and emits configured language-only map keys", () => {
    const survey = {
      ...baseSurvey,
      languages: [
        {
          default: true,
          enabled: true,
          language: {
            id: "lang_1",
            code: "vi",
            alias: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      ],
      welcomeCard: {
        enabled: true,
        headline: { default: "Chào mừng" },
      },
    } as unknown as TSurvey;

    const resource = serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["vi"] });

    expect(resource.defaultLanguage).toBe("vi");
    expect(resource.languages).toEqual([{ code: "vi", default: true, enabled: true }]);
    expect(resource).toMatchObject({
      welcomeCard: { headline: { vi: "Chào mừng" } },
    });
  });

  test("resolves script-only selectors and emits configured script-only map keys", () => {
    const survey = {
      ...baseSurvey,
      languages: [
        {
          default: true,
          enabled: true,
          language: {
            id: "lang_1",
            code: "zh-Hans",
            alias: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      ],
      welcomeCard: {
        enabled: true,
        headline: { default: "欢迎" },
      },
    } as unknown as TSurvey;

    const resource = serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["zh_Hans"] });

    expect(resource.defaultLanguage).toBe("zh-Hans");
    expect(resource.languages).toEqual([{ code: "zh-Hans", default: true, enabled: true }]);
    expect(resource).toMatchObject({
      welcomeCard: { headline: { "zh-Hans": "欢迎" } },
    });
  });

  test("rejects ambiguous language-only selectors", () => {
    const survey = {
      ...baseSurvey,
      languages: [
        {
          default: true,
          enabled: true,
          language: {
            id: "lang_1",
            code: "en-US",
            alias: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        {
          default: false,
          enabled: true,
          language: {
            id: "lang_2",
            code: "en-GB",
            alias: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      ],
    } as unknown as TSurvey;

    expect(() => serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["en"] })).toThrow(
      "Language 'en' is ambiguous for this survey. Matching languages: en-US, en-GB"
    );
  });

  test("does not fallback full locale selectors to another configured region", () => {
    const survey = {
      ...baseSurvey,
      languages: [
        {
          default: true,
          enabled: true,
          language: {
            id: "lang_1",
            code: "pt-BR",
            alias: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
      ],
      welcomeCard: {
        enabled: true,
        headline: { default: "Boas-vindas" },
      },
    } as unknown as TSurvey;

    expect(() => serializeV3SurveyResource(survey, TEST_VISIBILITY, { lang: ["pt-PT"] })).toThrow(
      "Language 'pt-PT' is not configured for this survey"
    );
  });

  test("exposes the normalized locale code for unknown language errors", () => {
    let thrown: unknown;
    try {
      serializeV3SurveyResource(baseSurvey, TEST_VISIBILITY, { lang: ["ES_es"] });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(V3SurveyLanguageError);
    expect(thrown).toMatchObject({
      message: "Language 'es-ES' is not configured for this survey",
      normalizedCode: "es-ES",
    });
  });

  test("rejects legacy question-based survey shapes instead of returning an incomplete block resource", () => {
    const survey = {
      ...baseSurvey,
      questions: [{ id: "legacy_question", type: "openText", headline: { default: "Legacy question" } }],
      blocks: [],
    } as unknown as TSurvey;

    expect(() => serializeV3SurveyResource(survey, TEST_VISIBILITY)).toThrow(V3SurveyUnsupportedShapeError);
    expect(() => serializeV3SurveyResource(survey, TEST_VISIBILITY)).toThrow(
      "Legacy question-based surveys are not supported by the v3 survey management API"
    );
  });
});

describe("serializeV3SurveyListItem", () => {
  const baseListSurvey = {
    id: "survey_1",
    name: "Customer onboarding",
    workspaceId: "workspace_1",
    type: "link",
    status: "draft",
    publishOn: null,
    archivedAt: null,
    createdAt: new Date("2026-04-15T10:00:00.000Z"),
    updatedAt: new Date("2026-04-16T10:00:00.000Z"),
    responseCount: 0,
    completedResponseCount: 0,
    singleUse: null,
    visibility: "workspace",
    ownerId: null,
    owner: null,
    visibilityVersion: 0,
    visibilityProjectedVersion: 0,
    collaborators: { names: ["Mortgages"], total: 1 },
  } satisfies Omit<TSurveyListRecord, "creator">;

  test("allowlists nested creator fields", () => {
    const survey = {
      ...baseListSurvey,
      creator: {
        name: "Ada",
        email: "ada@example.com",
        id: "user_1",
      },
    } as unknown as TSurveyListRecord;

    expect(serializeV3SurveyListItem(survey, TEST_VISIBILITY).creator).toEqual({ name: "Ada" });
  });

  test("preserves null creator", () => {
    const survey = {
      ...baseListSurvey,
      creator: null,
    } satisfies TSurveyListRecord;

    expect(serializeV3SurveyListItem(survey, TEST_VISIBILITY).creator).toBeNull();
  });

  test("names collaborators on a restricted survey only, and never to an API key", () => {
    const enforced = { ...TEST_VISIBILITY, gates: { ...TEST_VISIBILITY.gates, ready: true } };
    const restricted = {
      ...baseListSurvey,
      creator: null,
      visibility: "restricted",
    } satisfies TSurveyListRecord;
    const collaboratorsFor = (survey: TSurveyListRecord, context: typeof enforced) =>
      serializeV3SurveyListItem(survey, context).collaborators;

    expect(collaboratorsFor(restricted, enforced)).toEqual({ names: ["Mortgages"], total: 1 });
    expect(collaboratorsFor({ ...restricted, visibility: "workspace" }, enforced)).toBeNull();
    expect(
      collaboratorsFor(restricted, {
        ...enforced,
        actorContext: { ...enforced.actorContext, kind: "apiKey" } as never,
      })
    ).toBeNull();
  });

  test("exposes the total and the completed response counts", () => {
    const survey = {
      ...baseListSurvey,
      responseCount: 7,
      completedResponseCount: 4,
      creator: null,
    } satisfies TSurveyListRecord;

    const serialized = serializeV3SurveyListItem(survey, TEST_VISIBILITY);

    expect(serialized.responseCount).toBe(7);
    expect(serialized.completedResponseCount).toBe(4);
  });
});

describe("serializeV3SurveyFullListItem (ENG-6861)", () => {
  const listRecord = {
    id: "survey_1",
    name: "Product Feedback (listed)",
    workspaceId: "workspace_1",
    type: "link",
    status: "draft",
    publishOn: new Date("2026-05-01T00:00:00.000Z"),
    archivedAt: null,
    createdAt: new Date("2026-04-21T10:00:00.000Z"),
    updatedAt: new Date("2026-04-21T10:30:00.000Z"),
    responseCount: 7,
    completedResponseCount: 4,
    singleUse: null,
    visibility: "workspace",
    ownerId: "user_owner",
    owner: { name: "Grace" },
    visibilityVersion: 0,
    visibilityProjectedVersion: 0,
    creator: { name: "Ada" },
  } as unknown as TSurveyListRecord;
  const { ownerName: _ownerName, ...visibilityContext } = TEST_VISIBILITY;
  const document = { ...baseSurvey, ownerId: "user_owner" } as TSurvey;

  test("is the summary item plus the single-survey resource, the document winning on shared fields", () => {
    const item = serializeV3SurveyFullListItem(
      listRecord,
      { survey: document, ownerName: "Grace" },
      visibilityContext
    );
    const resource = serializeV3SurveyResource(document, { ...visibilityContext, ownerName: "Grace" });

    expect(item).toEqual({
      ...serializeV3SurveyListItem(listRecord, visibilityContext),
      ...resource,
    });
    // Summary-only fields survive, and the document is the GET /surveys/{id} one, owner included.
    expect(item).toMatchObject({
      responseCount: 7,
      completedResponseCount: 4,
      creator: { name: "Ada" },
      publishOn: listRecord.publishOn,
      owner: { name: "Grace" },
      name: "Product Feedback",
      updatedAt: "2026-04-21T11:00:00.000Z",
      blocks: resource.blocks,
    });
  });

  test("takes the owner's name from the document read, not the page", () => {
    const item = serializeV3SurveyFullListItem(
      listRecord,
      { survey: { ...document, ownerId: "user_new" }, ownerName: "Linus" },
      visibilityContext
    );

    expect(item.owner).toEqual({ name: "Linus" });
  });

  test("refuses a legacy question-based survey like the single-survey read does", () => {
    const legacy = { ...document, questions: [{ id: "q1" }] } as unknown as TSurvey;
    expect(() =>
      serializeV3SurveyFullListItem(listRecord, { survey: legacy, ownerName: null }, visibilityContext)
    ).toThrow(V3SurveyUnsupportedShapeError);
  });
});

describe("show-if round-trip (ENG-6931)", () => {
  test("GET returns block and element show-if, and create and patch take it back unchanged", () => {
    const resource = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);
    const showIfs = (blocks: { showIf?: unknown; elements: { showIf?: unknown }[] }[]) =>
      blocks.flatMap((block) => [block.showIf, ...block.elements.map((element) => element.showIf)]);
    const stored = showIfs(surveyFlowFixture.blocks).filter(Boolean);

    expect(stored.length).toBeGreaterThanOrEqual(2);
    expect(showIfs(resource.blocks as never)).toEqual(showIfs(surveyFlowFixture.blocks));

    const body = {
      workspaceId: "clxx1234567890123456789012",
      name: resource.name,
      blocks: resource.blocks,
      endings: resource.endings,
      hiddenFields: resource.hiddenFields,
      variables: resource.variables,
    };
    const created = ZV3CreateSurveyBody.safeParse(body);
    expect(created.error?.issues ?? []).toEqual([]);
    expect(showIfs(created.data?.blocks ?? [])).toEqual(showIfs(surveyFlowFixture.blocks));

    const patched = ZV3PatchSurveyBody.safeParse({ blocks: resource.blocks });
    expect(patched.error?.issues ?? []).toEqual([]);
    expect(showIfs((patched.data?.blocks as never) ?? [])).toEqual(showIfs(surveyFlowFixture.blocks));
  });
});

describe("option show-if and Hidden round-trip (ENG-6937)", () => {
  test("GET returns option, row and column show-if and hidden, and create and patch take them back", () => {
    const resource = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);
    type TItem = { id: string; showIf?: unknown; hidden?: boolean };
    const optionStates = (blocks: { elements: Record<string, unknown>[] }[]) =>
      blocks.flatMap((block) =>
        block.elements.flatMap((element) =>
          ["choices", "rows", "columns"].flatMap((key) =>
            Array.isArray(element[key])
              ? (element[key] as TItem[]).map((item) => ({
                  id: item.id,
                  showIf: item.showIf,
                  hidden: item.hidden,
                }))
              : []
          )
        )
      );
    const stored = optionStates(surveyFlowFixture.blocks);

    expect(stored.some((item) => item.showIf)).toBe(true);
    expect(stored.some((item) => item.hidden)).toBe(true);
    expect(optionStates(resource.blocks as never)).toEqual(stored);

    const body = {
      workspaceId: "clxx1234567890123456789012",
      name: resource.name,
      blocks: resource.blocks,
      endings: resource.endings,
      hiddenFields: resource.hiddenFields,
      variables: resource.variables,
    };
    const created = ZV3CreateSurveyBody.safeParse(body);
    expect(created.error?.issues ?? []).toEqual([]);
    expect(optionStates((created.data?.blocks as never) ?? [])).toEqual(stored);

    const patched = ZV3PatchSurveyBody.safeParse({ blocks: resource.blocks });
    expect(patched.error?.issues ?? []).toEqual([]);
    expect(optionStates((patched.data?.blocks as never) ?? [])).toEqual(stored);
  });
});

describe("copied options round-trip (ENG-6938)", () => {
  const links = (blocks: { elements: Record<string, unknown>[] }[]) =>
    blocks.flatMap((block) =>
      block.elements.flatMap((element) =>
        typeof element.optionsCopiedFrom === "string" ? [[element.id, element.optionsCopiedFrom]] : []
      )
    );

  test("GET returns optionsCopiedFrom, and create and patch take it back", () => {
    const resource = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);

    expect(links(resource.blocks as never)).toEqual([["recommend", "services"]]);

    const body = {
      workspaceId: "clxx1234567890123456789012",
      name: resource.name,
      blocks: resource.blocks,
      endings: resource.endings,
      hiddenFields: resource.hiddenFields,
      variables: resource.variables,
    };
    const created = ZV3CreateSurveyBody.safeParse(body);
    expect(created.error?.issues ?? []).toEqual([]);
    expect(links((created.data?.blocks as never) ?? [])).toEqual([["recommend", "services"]]);

    const patched = ZV3PatchSurveyBody.safeParse({ blocks: resource.blocks });
    expect(patched.error?.issues ?? []).toEqual([]);
    expect(links((patched.data?.blocks as never) ?? [])).toEqual([["recommend", "services"]]);
  });

  test("optionsCopiedFrom must be an element id string", () => {
    const resource = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);
    const blocks = structuredClone(resource.blocks) as unknown as { elements: Record<string, unknown>[] }[];
    blocks[5].elements[12].optionsCopiedFrom = 42;

    const patched = ZV3PatchSurveyBody.safeParse({ blocks });
    expect(patched.error?.issues.map((issue) => issue.path.join("."))).toContain(
      "blocks.5.elements.12.optionsCopiedFrom"
    );
  });
});

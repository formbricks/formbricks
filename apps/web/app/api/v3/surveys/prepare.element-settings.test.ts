import { TEST_VISIBILITY, rawCreateBody, survey } from "./__mocks__/prepare-setup";
import { describe, expect, test } from "vitest";
import {
  SURVEY_FLOW_FIXTURE_IDS,
  surveyFlowFixture,
} from "@formbricks/types/surveys/test-fixtures/survey-flow-fixture";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { prepareV3SurveyCreateInput, prepareV3SurveyPatchInput } from "./prepare";
import { serializeV3SurveyResource } from "./serializers";

describe("Mark as low quality on the v3 survey document (ENG-6933)", () => {
  const {
    visibility: _visibility,
    owner: _owner,
    access: _access,
    ...resource
  } = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);
  const lowQualityRule = { blockIdx: 2, ruleIdx: 1 };

  const withAction = (action: Record<string, unknown>, at: "block" | "start") => {
    const body = structuredClone(resource) as unknown as {
      blocks: { logic: { actions: unknown[] }[] }[];
      startLogic: { actions: unknown[] }[];
    };
    if (at === "block") body.blocks[lowQualityRule.blockIdx].logic[lowQualityRule.ruleIdx].actions = [action];
    else body.startLogic[0].actions = [action];
    return prepareV3SurveyPatchInput(surveyFlowFixture, body);
  };

  test("GET returns the action, and its output patches back unchanged", () => {
    const blocks = resource.blocks as unknown as { logic: { id: string; actions: unknown[] }[] }[];
    const rule = blocks[lowQualityRule.blockIdx].logic[lowQualityRule.ruleIdx];
    expect(rule.id).toBe(SURVEY_FLOW_FIXTURE_IDS.lowQuality.rule);
    expect(rule.actions).toEqual([
      { id: SURVEY_FLOW_FIXTURE_IDS.lowQuality.action, objective: "markLowQuality" },
      // ENG-7437: the fixture's rule also pre-selects a bundle, which round-trips the same way.
      {
        id: SURVEY_FLOW_FIXTURE_IDS.lowQuality.preselectAction,
        objective: "preselectAnswer",
        target: "bundle",
        value: { type: "choices", choiceIds: ["netflix_prime"] },
      },
    ]);

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, resource);

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([]);
    if (!preparation.ok) return;
    expect(preparation.document.blocks[lowQualityRule.blockIdx].logic).toEqual(
      surveyFlowFixture.blocks[lowQualityRule.blockIdx].logic
    );
  });

  test("takes nothing but its id and objective", () => {
    const preparation = withAction(
      { id: SURVEY_FLOW_FIXTURE_IDS.lowQuality.action, objective: "markLowQuality", target: "x" },
      "block"
    );

    expect(preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.name)).toEqual([
      "blocks.2.logic.1.actions.0.target",
    ]);
  });

  test("is accepted before the first question, and patches back unchanged (ENG-6952)", () => {
    const action = { id: "clact923456789012345678901", objective: "markLowQuality" };
    const preparation = withAction(action, "start");

    expect(preparation.ok ? [] : preparation.validation.invalidParams).toEqual([]);
    if (!preparation.ok) return;
    expect(preparation.document.startLogic?.[0].actions).toEqual([action]);
  });

  test("takes nothing but its id and objective before the first question either", () => {
    const preparation = withAction(
      { id: "clact923456789012345678901", objective: "markLowQuality", target: "x" },
      "start"
    );

    expect(preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.name)).toEqual([
      "startLogic.0.actions.0.target",
    ]);
  });
});

describe("Pre-select answer on the v3 survey document (ENG-7437)", () => {
  const {
    visibility: _visibility,
    owner: _owner,
    access: _access,
    ...resource
  } = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);
  // The Heavy users block (index 2) comes before "fav", which is in the Overall block (index 4).
  const rule = { blockIdx: 2, ruleIdx: 1 };

  const withAction = (action: Record<string, unknown>, at: "block" | "start") => {
    const body = structuredClone(resource) as unknown as {
      blocks: { logic: { actions: unknown[] }[] }[];
      startLogic: { actions: unknown[] }[];
    };
    if (at === "block") body.blocks[rule.blockIdx].logic[rule.ruleIdx].actions = [action];
    else body.startLogic[0].actions = [action];
    return prepareV3SurveyPatchInput(surveyFlowFixture, body);
  };
  const preselect = (value: Record<string, unknown>, target = "fav") => ({
    id: "clact923456789012345678901",
    objective: "preselectAnswer",
    target,
    value,
  });
  const invalidNames = (preparation: ReturnType<typeof withAction>) =>
    preparation.ok ? [] : preparation.validation.invalidParams.map((param) => param.name);

  test("is accepted in a block rule and before the first question, and patches back unchanged", () => {
    const action = preselect({ type: "choices", choiceIds: ["prime"] });

    for (const at of ["block", "start"] as const) {
      const preparation = withAction(action, at);
      expect(invalidNames(preparation)).toEqual([]);
      if (!preparation.ok) return;
      const actions =
        at === "block"
          ? preparation.document.blocks[rule.blockIdx].logic?.[rule.ruleIdx].actions
          : preparation.document.startLogic?.[0].actions;
      expect(actions).toEqual([action]);
    }
  });

  test("refuses keys its value has no use for", () => {
    expect(
      invalidNames(withAction(preselect({ type: "static", value: "x", label: "y" }, "email"), "block"))
    ).toEqual(["blocks.2.logic.1.actions.0.value.label"]);
  });

  test("refuses an answer that doesn't fit the question, naming the action's value", () => {
    expect(
      invalidNames(withAction(preselect({ type: "choices", choiceIds: ["netflix", "prime"] }), "block"))
    ).toEqual(["blocks.2.logic.1.actions.0.value"]);
    expect(invalidNames(withAction(preselect({ type: "static", value: "lots" }, "hours"), "start"))).toEqual([
      "startLogic.0.actions.0.value",
    ]);
  });

  test("refuses a question in an earlier block and one that doesn't exist, naming the target", () => {
    expect(
      invalidNames(withAction(preselect({ type: "choices", choiceIds: ["netflix"] }, "services"), "block"))
    ).toEqual(["blocks.2.logic.1.actions.0.target"]);
    expect(invalidNames(withAction(preselect({ type: "static", value: "x" }, "gone"), "block"))).toEqual([
      "blocks.2.logic.1.actions.0.target",
    ]);
  });

  test("reports a question that doesn't exist as a dangling reference in a start rule too", () => {
    for (const at of ["block", "start"] as const) {
      const preparation = withAction(preselect({ type: "static", value: "x" }, "gone"), at);
      const params = preparation.ok ? [] : preparation.validation.invalidParams;
      expect(params).toEqual([
        expect.objectContaining({
          code: "dangling_reference",
          referenceType: "element",
          identifier: "gone",
          missingId: "gone",
        }),
      ]);
    }
  });
});

describe("Maximum ranked on the v3 survey document (ENG-7428)", () => {
  const rankingBody = (rules: { id: string; type: string; params: Record<string, unknown> }[]) => ({
    ...rawCreateBody,
    languages: [],
    blocks: [
      {
        id: "clbk1234567890123456789012",
        name: "Main Block",
        elements: [
          {
            id: "brands",
            type: "ranking",
            headline: { "en-US": "Rank up to three brands" },
            required: true,
            choices: ["Almarai", "Nadec", "Baladna", "Activia"].map((label, index) => ({
              id: `choice_${String(index)}`,
              label: { "en-US": label },
            })),
            validation: { logic: "and", rules },
          },
        ],
      },
    ],
  });

  test("creates a ranking with Minimum ranked 1 and Maximum ranked 3, and reads them back", () => {
    const rules = [
      { id: "min", type: "minRanked", params: { min: 1 } },
      { id: "max", type: "maxRanked", params: { max: 3 } },
    ];
    const preparation = prepareV3SurveyCreateInput(rankingBody(rules));

    expect(preparation.ok).toBe(true);
    if (!preparation.ok) return;
    const element = preparation.document.blocks[0].elements[0] as { validation?: { rules: unknown[] } };
    expect(element.validation?.rules).toEqual(rules);

    const stored = structuredClone(surveyFlowFixture);
    const ranking = stored.blocks
      .flatMap((block) => block.elements)
      .find((candidate) => candidate.id === "brand_rank") as { validation?: unknown };
    ranking.validation = { logic: "and", rules: [{ id: "max", type: "maxRanked", params: { max: 2 } }] };
    const resource = serializeV3SurveyResource(stored, TEST_VISIBILITY);
    const read = (resource.blocks as unknown as TSurvey["blocks"])
      .flatMap((block) => block.elements)
      .find((candidate) => candidate.id === "brand_rank") as { validation?: unknown };
    expect(read.validation).toEqual({
      logic: "and",
      rules: [{ id: "max", type: "maxRanked", params: { max: 2 } }],
    });
  });

  test("a PATCH, the path the block routes and MCP share, refuses Maximum ranked with Rank all", () => {
    const {
      visibility: _visibility,
      owner: _owner,
      access: _access,
      ...resource
    } = serializeV3SurveyResource(surveyFlowFixture, TEST_VISIBILITY);
    const blocks = structuredClone(resource.blocks) as unknown as TSurvey["blocks"];
    const blockIndex = blocks.findIndex((block) => block.elements.some((el) => el.id === "brand_rank"));
    const elementIndex = blocks[blockIndex].elements.findIndex((el) => el.id === "brand_rank");
    (blocks[blockIndex].elements[elementIndex] as { validation?: unknown }).validation = {
      logic: "and",
      rules: [
        { id: "all", type: "rankAll", params: {} },
        { id: "max", type: "maxRanked", params: { max: 2 } },
      ],
    };

    const preparation = prepareV3SurveyPatchInput(surveyFlowFixture, { ...resource, blocks });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams).toContainEqual({
      name: `blocks.${String(blockIndex)}.elements.${String(elementIndex)}.validation.rules.1.params.max`,
      reason: "Maximum options ranked cannot be combined with Rank all options",
    });
  });

  test.each([
    [
      "with Rank all",
      [
        { id: "all", type: "rankAll", params: {} },
        { id: "max", type: "maxRanked", params: { max: 3 } },
      ],
    ],
    [
      "below Minimum ranked",
      [
        { id: "min", type: "minRanked", params: { min: 3 } },
        { id: "max", type: "maxRanked", params: { max: 2 } },
      ],
    ],
    [
      "above the number of options",
      [
        { id: "x", type: "minRanked", params: { min: 1 } },
        { id: "max", type: "maxRanked", params: { max: 5 } },
      ],
    ],
  ])("refuses Maximum ranked %s, naming the rule", (_name, rules) => {
    const preparation = prepareV3SurveyCreateInput(rankingBody(rules));

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams.map((param) => param.name)).toContain(
      "blocks.0.elements.0.validation.rules.1.params.max"
    );
  });
});

describe("prepareV3SurveyPatchInput with CTA button URLs (ENG-2586)", () => {
  const storedCtaSurvey = (buttonUrl: string): TSurvey =>
    ({
      ...survey,
      languages: survey.languages.filter((language) => language.default),
      blocks: [
        {
          id: "clbk1234567890123456789012",
          name: "Main Block",
          elements: [
            {
              id: "cta1",
              type: "cta",
              headline: { default: "Continue" },
              required: false,
              buttonExternal: true,
              buttonUrl,
              ctaButtonLabel: { default: "Open" },
            },
          ],
        },
      ],
    }) as unknown as TSurvey;

  const ctaPatch = (buttonUrl: string) => ({
    blocks: [
      {
        id: "clbk1234567890123456789012",
        name: "Main Block",
        elements: [
          {
            id: "cta1",
            type: "cta",
            headline: { "en-US": "Continue" },
            required: false,
            buttonExternal: true,
            buttonUrl,
            ctaButtonLabel: { "en-US": "Open" },
          },
        ],
      },
    ],
  });

  test.each([
    "https://example.com",
    "http://example.com/docs",
    "mailto:support@example.com",
    "tel:+123456789",
  ])("accepts a patch setting the formatted CTA buttonUrl %s", (buttonUrl) => {
    const preparation = prepareV3SurveyPatchInput(
      storedCtaSurvey("https://example.com"),
      ctaPatch(buttonUrl)
    );

    expect(preparation.ok).toBe(true);
  });

  test.each([
    ["https://google", "URL must be a valid web address, like https://example.com"],
    ["mailto:not-an-email", "mailto: link must include a valid email address"],
    ["tel:call-us", "tel: link must include a valid phone number"],
  ])("refuses a patch introducing a malformed CTA buttonUrl %s", (buttonUrl, reason) => {
    const preparation = prepareV3SurveyPatchInput(
      storedCtaSurvey("https://example.com"),
      ctaPatch(buttonUrl)
    );

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("request");
    expect(preparation.validation.invalidParams).toEqual([
      expect.objectContaining({ name: "blocks.0.elements.0.buttonUrl", reason }),
    ]);
  });

  test("still requires a URL when a patch sets buttonExternal without one", () => {
    const { buttonUrl: _buttonUrl, ...withoutUrl } = ctaPatch("https://example.com").blocks[0].elements[0];
    const preparation = prepareV3SurveyPatchInput(storedCtaSurvey("https://example.com"), {
      blocks: [{ ...ctaPatch("https://example.com").blocks[0], elements: [withoutUrl] }],
    });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "blocks.0.elements.0.buttonUrl",
          reason: "Button URL is required when external button is enabled",
        }),
      ])
    );
  });

  test("accepts a rename that leaves a stored malformed CTA buttonUrl untouched (ENG-3975)", () => {
    const preparation = prepareV3SurveyPatchInput(storedCtaSurvey("tel:call-us"), { name: "Renamed" });

    expect(preparation.ok).toBe(true);
  });

  describe("when the patch moves the element carrying a stored malformed CTA buttonUrl", () => {
    const openTextBlock = {
      id: "clbk0000000000000000000000",
      name: "Intro Block",
      elements: [{ id: "intro1", type: "openText", headline: { default: "Intro" }, required: false }],
    };
    const storedTwoBlockSurvey = (): TSurvey => {
      const stored = storedCtaSurvey("tel:call-us");
      return { ...stored, blocks: [openTextBlock, ...stored.blocks] } as unknown as TSurvey;
    };
    const patchOpenTextBlock = {
      ...openTextBlock,
      elements: [{ ...openTextBlock.elements[0], headline: { "en-US": "Intro" } }],
    };

    test("accepts a reorder that leaves the URL untouched", () => {
      const preparation = prepareV3SurveyPatchInput(storedTwoBlockSurvey(), {
        blocks: [...ctaPatch("tel:call-us").blocks, patchOpenTextBlock],
      });

      expect(preparation.ok).toBe(true);
    });

    test("accepts removing an earlier block, which shifts the URL's index", () => {
      const preparation = prepareV3SurveyPatchInput(storedTwoBlockSurvey(), ctaPatch("tel:call-us"));

      expect(preparation.ok).toBe(true);
    });

    test("still refuses a moved element whose URL the patch changed to another malformed one", () => {
      const preparation = prepareV3SurveyPatchInput(storedTwoBlockSurvey(), {
        blocks: [...ctaPatch("tel:call-them").blocks, patchOpenTextBlock],
      });

      expect(preparation.ok).toBe(false);
      if (preparation.ok) return;
      expect(preparation.origin).toBe("request");
      expect(preparation.validation.invalidParams).toEqual([
        expect.objectContaining({ name: "blocks.0.elements.0.buttonUrl" }),
      ]);
    });

    test("still refuses a different element landing on the old index with a malformed URL", () => {
      const [ctaBlock] = ctaPatch("tel:call-us").blocks;
      const preparation = prepareV3SurveyPatchInput(storedTwoBlockSurvey(), {
        blocks: [patchOpenTextBlock, { ...ctaBlock, elements: [{ ...ctaBlock.elements[0], id: "cta2" }] }],
      });

      expect(preparation.ok).toBe(false);
      if (preparation.ok) return;
      expect(preparation.origin).toBe("request");
      expect(preparation.validation.invalidParams).toEqual([
        expect.objectContaining({ name: "blocks.1.elements.0.buttonUrl" }),
      ]);
    });
  });

  test("refuses publishing a draft with a stored malformed CTA buttonUrl", () => {
    const preparation = prepareV3SurveyPatchInput(storedCtaSurvey("tel:call-us"), { status: "inProgress" });

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.origin).toBe("storedSurvey");
    expect(preparation.validation.invalidParams).toEqual([
      expect.objectContaining({
        name: "blocks.0.elements.0.buttonUrl",
        reason: "tel: link must include a valid phone number",
      }),
    ]);
  });
});

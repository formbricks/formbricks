import { survey } from "./__mocks__/prepare-setup";
import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { prepareV3SurveyPatchInput } from "./prepare";

describe("prepareV3SurveyPatchInput with cyclic block logic (ENG-3946)", () => {
  type TKey = "rate" | "why" | "pick";
  const ids: Record<TKey, string> = {
    rate: "clbkrate000000000000000000",
    why: "clbkwhy0000000000000000000",
    pick: "clbkpick000000000000000000",
  };
  const names: Record<TKey, string> = { rate: "Rate", why: "Why", pick: "Pick" };

  const jumpLogic = (from: TKey, to: TKey) => ({
    id: `cllogic${from}${to}`.padEnd(26, "0"),
    conditions: {
      id: `clgroup${from}${to}`.padEnd(26, "0"),
      connector: "and",
      conditions: [
        {
          id: `clcond${from}${to}`.padEnd(26, "0"),
          leftOperand: { type: "element", value: `q_${from}` },
          operator: "isSubmitted",
        },
      ],
    },
    actions: [{ id: `clact${from}${to}`.padEnd(26, "0"), objective: "jumpToBlock", target: ids[to] }],
  });

  // `Rate` jumps to `Pick` unless told otherwise. Stored as Rate → Why → Pick that is a plain skip; move
  // `Rate` after `Pick` and the jump points back at a block whose next step is `Rate` again — a loop.
  const buildBlocks = (
    localeKey: "default" | "en-US",
    order: TKey[],
    jumps: Partial<Record<TKey, TKey>> = { rate: "pick" }
  ) =>
    order.map((key) => {
      const target = jumps[key];
      return {
        id: ids[key],
        name: names[key],
        elements: [
          {
            id: `q_${key}`,
            type: "openText",
            headline: { [localeKey]: names[key], "de-DE": `${names[key]} (de)` },
            required: false,
          },
        ],
        ...(target ? { logic: [jumpLogic(key, target)] } : {}),
      };
    });

  const storedSurvey = (order: TKey[], jumps?: Partial<Record<TKey, TKey>>) =>
    ({ ...survey, blocks: buildBlocks("default", order, jumps) }) as unknown as TSurvey;

  const loopParam = (index: number, key: TKey) => ({
    name: `blocks.${String(index)}.logic`,
    reason: `Conditional Logic: Cyclic logic detected in block ${String(index + 1)} (${names[key]}).`,
  });

  test("rejects a reorder that turns a forward jump into a loop, naming only the blocks on it", () => {
    const preparation = prepareV3SurveyPatchInput(storedSurvey(["rate", "why", "pick"]), {
      blocks: buildBlocks("en-US", ["why", "pick", "rate"]),
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.origin).toBe("request");
      // `Why` only leads into the loop, so it is not reported.
      expect(preparation.validation.invalidParams).toEqual([loopParam(1, "pick"), loopParam(2, "rate")]);
    }
  });

  test("keeps a survey that already loops patchable, and accepts the patch that breaks the loop", () => {
    const looping = storedSurvey(["why", "pick", "rate"]);

    expect(prepareV3SurveyPatchInput(looping, { name: "Renamed" }).ok).toBe(true);
    expect(
      prepareV3SurveyPatchInput(looping, { blocks: buildBlocks("en-US", ["rate", "why", "pick"]) }).ok
    ).toBe(true);
  });

  test("accepts moving a block in front of an existing loop — it leads in, it is not on it", () => {
    const preparation = prepareV3SurveyPatchInput(storedSurvey(["pick", "rate", "why"]), {
      blocks: buildBlocks("en-US", ["why", "pick", "rate"]),
    });

    expect(preparation.ok).toBe(true);
  });

  test("rejects a new loop between blocks that already loop", () => {
    // Pick → Why → Rate → Pick already loops; a Pick → Rate jump is a second loop over the same blocks.
    const preparation = prepareV3SurveyPatchInput(storedSurvey(["pick", "why", "rate"]), {
      blocks: buildBlocks("en-US", ["pick", "why", "rate"], { rate: "pick", pick: "rate" }),
    });

    expect(preparation.ok).toBe(false);
    if (!preparation.ok) {
      expect(preparation.validation.invalidParams).toEqual([loopParam(0, "pick")]);
    }
  });
});

describe("prepareV3SurveyPatchInput with a semantically invalid stored survey", () => {
  // ENG-3070 / ENG-3975. The stored survey parses fine but fails the semantic pass: `de-DE` is
  // configured and the headline has no German. A patch that leaves that issue as it was is accepted,
  // one that adds a new issue is refused, and one that repairs it is accepted.
  const storedInvalidSurvey = {
    ...survey,
    blocks: [
      {
        id: "clbk1234567890123456789012",
        name: "Main Block",
        elements: [
          {
            id: "satisfaction",
            type: "openText",
            headline: { "en-US": "What should we improve?" },
            required: true,
          },
        ],
      },
    ],
  } as unknown as TSurvey;

  test("accepts a rename that leaves the pre-existing issue as it was", () => {
    // ENG-3975: refusing this blocked the survey list's Rename on any survey with a stored issue.
    const result = prepareV3SurveyPatchInput(storedInvalidSurvey, { name: "Renamed" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.document.name).toBe("Renamed");
    expect(result.document.blocks).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "clbk1234567890123456789012" })])
    );
  });

  test("blames the request when it adds a new problem beside a pre-existing one", () => {
    // The rule is "one new issue makes the whole response the caller's". Every other request-blamed case
    // starts from a stored survey that validates clean and never reaches that comparison.
    const result = prepareV3SurveyPatchInput(storedInvalidSurvey, {
      endings: [{ id: "clend12345678901234567890", type: "endScreen", headline: { "en-US": "Bye" } }],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.origin).toBe("request");
    expect(result.validation.invalidParams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "blocks.0.elements.0.headline" }),
        expect.objectContaining({ name: "endings.0.headline" }),
      ])
    );
  });

  describe("when the patch only moves the item that carries the stored issue (ENG-2586)", () => {
    const welcomeEnding = {
      id: "clend00000000000000000000",
      type: "endScreen",
      headline: { "en-US": "Thanks", "de-DE": "Danke" },
    };
    // Missing its German headline: a stored issue at `endings.1.headline`.
    const untranslatedEnding = {
      id: "clend11111111111111111111",
      type: "endScreen",
      headline: { "en-US": "Bye" },
    };
    const translatedBlock = {
      id: "clbk0000000000000000000000",
      name: "Intro",
      buttonLabel: { "en-US": "Next", "de-DE": "Weiter" },
      elements: [
        {
          id: "intro",
          type: "openText",
          headline: { "en-US": "Intro", "de-DE": "Einleitung" },
          required: false,
        },
      ],
    };
    const storedWithEndings = {
      ...storedInvalidSurvey,
      endings: [welcomeEnding, untranslatedEnding],
    } as unknown as TSurvey;

    test("accepts removing an earlier ending, which shifts the stored issue's index", () => {
      const result = prepareV3SurveyPatchInput(storedWithEndings, { endings: [untranslatedEnding] });

      expect(result.ok).toBe(true);
    });

    test("refuses a different ending landing on the old index with the same problem", () => {
      const result = prepareV3SurveyPatchInput(storedWithEndings, {
        endings: [welcomeEnding, { ...untranslatedEnding, id: "clend22222222222222222222" }],
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.origin).toBe("request");
      expect(result.validation.invalidParams).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "endings.1.headline" })])
      );
    });

    test("refuses a new copy of an id the stored survey already duplicates", () => {
      // Every copy of a duplicated id shares one location key, so each stored occurrence may excuse at
      // most one patched one.
      const storedDuplicated = {
        ...storedInvalidSurvey,
        endings: [welcomeEnding, welcomeEnding],
      } as unknown as TSurvey;

      const result = prepareV3SurveyPatchInput(storedDuplicated, {
        endings: [welcomeEnding, welcomeEnding, welcomeEnding],
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.origin).toBe("request");
      expect(result.validation.invalidParams).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: "duplicate_identifier" })])
      );
    });

    describe("with duplicated choice ids, which the patch path does not refuse", () => {
      const choiceBlock = (labels: Record<string, string>[]) => ({
        id: "clbk3333333333333333333333",
        name: "Choices",
        elements: [
          {
            id: "pick",
            type: "multipleChoiceSingle",
            headline: { "en-US": "Pick", "de-DE": "Wähle" },
            required: false,
            choices: [
              { id: "other", label: { "en-US": "No", "de-DE": "Nein" } },
              ...labels.map((label) => ({ id: "dup", label })),
            ],
          },
        ],
      });
      const untranslated = { "en-US": "Yes" };
      const storedWithChoice = {
        ...storedInvalidSurvey,
        blocks: [
          ...(storedInvalidSurvey as unknown as { blocks: unknown[] }).blocks,
          choiceBlock([untranslated]),
        ],
      } as unknown as TSurvey;

      test("refuses new copies of a stored choice issue beyond the one stored", () => {
        const stored = storedWithChoice as unknown as { blocks: unknown[] };
        const result = prepareV3SurveyPatchInput(storedWithChoice, {
          blocks: [stored.blocks[0], choiceBlock([untranslated, untranslated, untranslated])],
        });

        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.origin).toBe("request");
      });
    });

    describe("on a block field", () => {
      // Missing its German button label: a stored issue on the block itself, not on an element.
      const untranslatedBlock = {
        id: "clbk1111111111111111111111",
        name: "Outro",
        buttonLabel: { "en-US": "Next" },
        elements: [
          {
            id: "outro",
            type: "openText",
            headline: { "en-US": "Outro", "de-DE": "Schluss" },
            required: false,
          },
        ],
      };
      const storedWithBlocks = {
        ...storedInvalidSurvey,
        blocks: [translatedBlock, untranslatedBlock],
      } as unknown as TSurvey;

      test("the stored survey reports the block-level issue", () => {
        const result = prepareV3SurveyPatchInput(storedWithBlocks, { status: "inProgress" });

        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.validation.invalidParams).toEqual(
          expect.arrayContaining([expect.objectContaining({ name: "blocks.1.buttonLabel" })])
        );
      });

      test("accepts removing an earlier block, which shifts the stored issue's index", () => {
        const result = prepareV3SurveyPatchInput(storedWithBlocks, { blocks: [untranslatedBlock] });

        expect(result.ok).toBe(true);
      });

      test("refuses a different block landing on the old index with the same problem", () => {
        const result = prepareV3SurveyPatchInput(storedWithBlocks, {
          blocks: [
            translatedBlock,
            {
              ...untranslatedBlock,
              id: "clbk2222222222222222222222",
              elements: [{ ...untranslatedBlock.elements[0], id: "outro2" }],
            },
          ],
        });

        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.origin).toBe("request");
        expect(result.validation.invalidParams).toEqual(
          expect.arrayContaining([expect.objectContaining({ name: "blocks.1.buttonLabel" })])
        );
      });
    });

    test("accepts inserting a block before the element that carries the stored issue", () => {
      const stored = storedInvalidSurvey as unknown as { blocks: unknown[] };
      const result = prepareV3SurveyPatchInput(storedInvalidSurvey, {
        blocks: [translatedBlock, ...stored.blocks],
      });

      expect(result.ok).toBe(true);
    });
  });

  test("refuses to publish a draft whose enabled language has blank text (ENG-7037)", () => {
    const blankGerman = {
      ...storedInvalidSurvey,
      blocks: [
        {
          ...(storedInvalidSurvey.blocks[0] as object),
          elements: [
            {
              id: "satisfaction",
              type: "openText",
              headline: { "en-US": "What should we improve?", "de-DE": "" },
              required: true,
            },
          ],
        },
      ],
    } as unknown as TSurvey;

    const result = prepareV3SurveyPatchInput(blankGerman, { status: "inProgress" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.validation.invalidParams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "blocks.0.elements.0.headline",
          code: "missing_translation",
          identifier: "de-DE",
        }),
      ])
    );
  });

  test("accepts a patch that repairs the offending field", () => {
    const result = prepareV3SurveyPatchInput(storedInvalidSurvey, {
      blocks: [
        {
          id: "clbk1234567890123456789012",
          name: "Main Block",
          elements: [
            {
              id: "satisfaction",
              type: "openText",
              headline: { "en-US": "What should we improve?", "de-DE": "Was sollen wir verbessern?" },
              required: true,
            },
          ],
        },
      ],
    });

    // The whole point of the restructure: sending corrected values has to actually work. Judging the
    // stored document on its own makes this impossible, because the patch is never reached.
    expect(result.ok).toBe(true);
  });

  test("refuses replacing the offending element with another that has the same issue", () => {
    // Same path, code and identifier as the stored issue, but a different value: a new problem, not
    // the old one left alone.
    const result = prepareV3SurveyPatchInput(storedInvalidSurvey, {
      blocks: [
        {
          id: "clbk1234567890123456789012",
          name: "Main Block",
          elements: [
            {
              id: "satisfaction",
              type: "openText",
              headline: { "en-US": "How satisfied are you?" },
              required: true,
            },
          ],
        },
      ],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.origin).toBe("request");
    expect(result.validation.invalidParams).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "blocks.0.elements.0.headline" })])
    );
  });

  test("refuses publishing a draft that still has the issue", () => {
    // The editor checks a draft in full before it goes live; leniency for untouched issues must not
    // become a way around that.
    const result = prepareV3SurveyPatchInput(storedInvalidSurvey, { status: "inProgress" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.origin).toBe("storedSurvey");
  });

  test("accepts a status change on a survey that is already live", () => {
    const result = prepareV3SurveyPatchInput(
      { ...storedInvalidSurvey, status: "inProgress" },
      {
        status: "paused",
      }
    );

    expect(result.ok).toBe(true);
  });
});

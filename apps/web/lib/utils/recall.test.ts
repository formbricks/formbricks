import { describe, expect, test, vi } from "vitest";
import { mergeReservedValues } from "@formbricks/types/embedded-data-resolver";
import { TResponseData, TResponseVariables } from "@formbricks/types/responses";
import { TSurvey, TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { WORKFLOW_VARIABLE_SOURCES } from "@formbricks/workflows";
import { structuredClone } from "@/lib/pollyfills/structuredClone";
import {
  RECALL_MAX_INSERTED_LENGTH,
  RECALL_TRUNCATION_MARKER,
  createRecallTokenPattern,
  extractCompleteRecallIds,
  extractFallbackValue,
  extractIds,
  fallbacks,
  findRecallInfoById,
  getElementsWithEmptyFallbackValue,
  getFallbackValues,
  getRecallItemDisplayLabel,
  getRecallItemLabel,
  getRecallItems,
  headlineToRecall,
  parseRecallInfo,
  parseRecallInfoIntoHtml,
  recallToHeadline,
  replaceHeadlineRecall,
  replaceRecallInfoWithUnderline,
  replaceRecallTokens,
} from "./recall";

// Mock dependencies
vi.mock("@/lib/i18n/utils", () => ({
  getLocalizedValue: (obj: Record<string, string> | undefined, lang: string) => {
    if (typeof obj === "string") return obj;
    if (!obj) return "";
    return obj[lang] || obj["default"] || "";
  },
}));

vi.mock("@/lib/pollyfills/structuredClone", () => ({
  structuredClone: vi.fn(<T>(obj: T): T => JSON.parse(JSON.stringify(obj)) as T),
}));

vi.mock("@/lib/utils/date-display", () => ({
  formatStoredDateForDisplay: vi.fn((value: string, format: string | undefined, locale: string) => {
    if (value === "2023-01-01") {
      return `formatted-${locale}-${format ?? "iso"}`;
    }

    if (value === "01-02-2023" && format === "M-d-y") {
      return `legacy-${locale}-${format}`;
    }

    return null;
  }),
}));

/**
 * One Embedded Data definition as the readers see it: joined from the tables and inlined onto the
 * survey at load. ENG-2628 made this the only thing `recall.ts` resolves a token against, in the
 * editor as well as everywhere else, so the fixtures below declare fields as rows rather than as the
 * legacy `variables` / `hiddenFields` columns.
 */
const embeddedField = (
  storageKey: string,
  name: string,
  source: "computed" | "ingested",
  dataType: "string" | "number" = "string"
) => ({
  field: { name, source, dataType, defaultValue: null, locked: false, key: null },
  link: { storageKey },
});

describe("recall utility functions", () => {
  describe("getRecallItemDisplayLabel", () => {
    test("keeps the Create survey invite outputs distinct in the Send email picker", () => {
      const outputs: TSurveyRecallItem[] = [
        { type: "variable", id: "steps.invite.surveyInviteLink", label: "Survey invite link · Invite B" },
        { type: "variable", id: "steps.invite.surveyInviteId", label: "Survey invite ID · Invite B" },
        { type: "variable", id: "steps.invite.isNewInvite", label: "Is new invite · Invite B" },
      ];

      expect(outputs.map(getRecallItemDisplayLabel)).toEqual([
        "Survey invite link · Invite B",
        "Survey invite ID · Invite B",
        "Is new invite · Invite B",
      ]);
    });

    test("still shortens a survey variable in the middle", () => {
      expect(
        getRecallItemDisplayLabel({ type: "variable", id: "score", label: "0123456789 middle 9876543210" })
      ).toBe("0123456789...9876543210");
    });
  });

  describe("extractIds", () => {
    test("extracts multiple IDs from a string with multiple recall patterns", () => {
      const text = "This has #recall:id1 and #recall:id2 and #recall:id3";
      const result = extractIds(text);
      expect(result).toEqual(["id1", "id2", "id3"]);
    });

    test("returns empty array when no IDs are found", () => {
      const text = "This has no recall patterns";
      const result = extractIds(text);
      expect(result).toEqual([]);
    });

    test("handles mixed content correctly", () => {
      const text = "Text #recall:id1 more text #recall:id2";
      const result = extractIds(text);
      expect(result).toEqual(["id1", "id2"]);
    });
  });

  describe("createRecallTokenPattern", () => {
    test("splits a text at its complete tokens, workflow Variable paths included", () => {
      const text = "Hi #recall:q1/fallback:a# from #recall:payload.customer.tier/fallback:# #recall:open";
      const pattern = createRecallTokenPattern();

      expect(text.match(pattern)).toEqual([
        "#recall:q1/fallback:a#",
        "#recall:payload.customer.tier/fallback:#",
      ]);
      expect(text.split(pattern)).toEqual(["Hi ", " from ", " #recall:open"]);
    });
  });

  describe("replaceRecallTokens", () => {
    test("hands the replacer the id, the fallback and the token as written", () => {
      expect(
        replaceRecallTokens("Hi #recall:q1/fallback:there# and #recall:open", (id, fallback, token) => {
          return `<${id}|${fallback}|${token}>`;
        })
      ).toBe("Hi <q1|there|#recall:q1/fallback:there#> and #recall:open");
    });

    test("does not rescan what it inserted, so a later token completes nothing", () => {
      // One pass: the `#recall:b/fallback:y#` is matched first, and the `___` it becomes does not turn
      // the text around it into a complete token.
      expect(replaceRecallTokens("#recall:a#recall:b/fallback:y#/fallback:z#", () => "___")).toBe(
        "#recall:a___/fallback:z#"
      );
    });
  });

  describe("extractCompleteRecallIds", () => {
    test("extracts the ids of complete recall tokens", () => {
      const text = "Text #recall:id1/fallback:a# and #recall:id2/fallback:#";
      expect(extractCompleteRecallIds(text)).toEqual(["id1", "id2"]);
    });

    test("ignores a token whose closing # was deleted, while extractIds still matches it", () => {
      const text = "Hi #recall:q1/fallback:there welcome";
      expect(extractIds(text)).toEqual(["q1"]);
      expect(extractCompleteRecallIds(text)).toEqual([]);
    });

    test("ignores a token with no fallback tail", () => {
      expect(extractCompleteRecallIds("Hi #recall:q1 welcome")).toEqual([]);
    });

    test("returns empty array when there is no recall token at all", () => {
      expect(extractCompleteRecallIds("plain text")).toEqual([]);
    });
  });

  describe("extractFallbackValue", () => {
    test("extracts fallback value correctly", () => {
      const text = "Text #recall:id1/fallback:defaultValue# more text";
      const result = extractFallbackValue(text);
      expect(result).toBe("defaultValue");
    });

    test("returns empty string when no fallback value is found", () => {
      const text = "Text with no fallback";
      const result = extractFallbackValue(text);
      expect(result).toBe("");
    });

    test("handles empty fallback value", () => {
      const text = "Text #recall:id1/fallback:# more text";
      const result = extractFallbackValue(text);
      expect(result).toBe("");
    });
  });

  describe("workflow Variable paths (ENG-7165)", () => {
    const text =
      "Hi #recall:payload.customer.name/fallback:there# from #recall:steps.http-1.body.id/fallback:#";

    test("a token holding a payload, steps or response path is one recall id", () => {
      expect(extractIds(text)).toEqual(["payload.customer.name", "steps.http-1.body.id"]);
      expect(extractCompleteRecallIds(text)).toEqual(["payload.customer.name", "steps.http-1.body.id"]);
      expect(getFallbackValues(text)).toEqual({
        "payload.customer.name": "there",
        "steps.http-1.body.id": "",
      });
    });

    test("every Variable source of the workflows package is a recall id, so its chips render", () => {
      for (const source of WORKFLOW_VARIABLE_SOURCES) {
        expect(extractCompleteRecallIds(`#recall:${source}.a.b/fallback:#`)).toEqual([`${source}.a.b`]);
      }
    });

    test("other dotted ids are not paths, so survey recall reads them as before", () => {
      expect(extractIds("#recall:q1.x/fallback:a#")).toEqual(["q1"]);
      expect(extractCompleteRecallIds("#recall:q1.x/fallback:a#")).toEqual([]);
      expect(extractIds("#recall:payload/fallback:a#")).toEqual(["payload"]);
    });

    test("parseRecallInfo uses the fallback for a path, since a response has no such answer", () => {
      expect(parseRecallInfo("Hi #recall:payload.name/fallback:there#", { name: "Ana" })).toBe("Hi there");
    });
  });

  describe("findRecallInfoById", () => {
    test("finds recall info by ID", () => {
      const text = "Text #recall:id1/fallback:value1# and #recall:id2/fallback:value2#";
      const result = findRecallInfoById(text, "id2");
      expect(result).toBe("#recall:id2/fallback:value2#");
    });

    test("returns null when ID is not found", () => {
      const text = "Text #recall:id1/fallback:value1#";
      const result = findRecallInfoById(text, "id2");
      expect(result).toBeNull();
    });
  });

  describe("recallToHeadline", () => {
    test("converts recall pattern to headline format without slash", () => {
      const headline = { en: "How do you like #recall:product/fallback:ournbspproduct#?" };
      const survey = {
        id: "test-survey",
        blocks: [{ id: "b1", elements: [{ id: "product", headline: { en: "Product Question" } }] }],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as Parameters<typeof recallToHeadline>[1];

      const result = recallToHeadline(headline, survey, false, "en");
      expect(result.en).toBe("How do you like @Product Question?");
    });

    test("converts recall pattern to headline format with slash", () => {
      const headline = { en: "Rate #recall:product/fallback:ournbspproduct#" };
      const survey = {
        id: "test-survey",
        blocks: [{ id: "b1", elements: [{ id: "product", headline: { en: "Product Question" } }] }],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as Parameters<typeof recallToHeadline>[1];

      const result = recallToHeadline(headline, survey, true, "en");
      expect(result.en).toBe("Rate /Product Question\\");
    });

    test("handles hidden fields in recall", () => {
      const headline = { en: "Your email is #recall:email/fallback:notnbspprovided#" };
      const survey: TSurvey = {
        id: "test-survey",
        blocks: [],
        embeddedFields: [embeddedField("email", "email", "ingested")],
      } as unknown as TSurvey;

      const result = recallToHeadline(headline, survey, false, "en");
      expect(result.en).toBe("Your email is @email");
    });

    test("handles variables in recall", () => {
      const headline = { en: "Your plan is #recall:plan/fallback:unknown#" };
      const survey: TSurvey = {
        id: "test-survey",
        blocks: [],
        embeddedFields: [embeddedField("plan", "Subscription Plan", "computed")],
      } as unknown as TSurvey;

      const result = recallToHeadline(headline, survey, false, "en");
      expect(result.en).toBe("Your plan is @Subscription Plan");
    });

    test("returns unchanged headline when no recall pattern is found", () => {
      const headline = { en: "Regular headline with no recall" };
      const survey = {} as TSurvey;

      const result = recallToHeadline(headline, survey, false, "en");
      expect(result).toEqual(headline);
    });

    test("handles nested recall patterns", () => {
      const headline = {
        en: "This is #recall:inner/fallback:fallback2#",
      };
      const survey = {
        id: "test-survey",
        blocks: [{ id: "b1", elements: [{ id: "inner", headline: { en: "Inner with @outer" } }] }],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as Parameters<typeof recallToHeadline>[1];

      const result = recallToHeadline(headline, survey, false, "en");
      expect(result.en).toBe("This is @Inner with @outer");
    });

    // ENG-7858: a recalled question whose own headline holds an incomplete token (`#recall:` with no
    // `<id>/fallback:<x>#` tail, e.g. a token broken by one keystroke). Before the fix the call never
    // returned.
    describe("a recalled headline whose text could read as a token (ENG-7858)", () => {
      const surveyWith = (recalledHeadline: string) =>
        ({
          id: "test-survey",
          blocks: [
            {
              id: "b1",
              elements: [
                { id: "aaa", headline: { en: "Hi #recall:bbb/fallback:x# there" } },
                { id: "bbb", headline: { en: recalledHeadline } },
              ],
            },
          ],
          hiddenFields: { fieldIds: [] },
          variables: [],
        }) as unknown as Parameters<typeof recallToHeadline>[1];
      const headline = { en: "Hi #recall:bbb/fallback:x# there" };

      test.each([
        ["a bare token", "Name #recall:", "Hi @Name #recall: there"],
        ["a token with no fallback tail", "Name #recall:ccc", "Hi @Name #recall:ccc there"],
        [
          "a token with an unclosed fallback",
          "Name #recall:ccc/fallback:x",
          "Hi @Name #recall:ccc/fallback:x there",
        ],
      ])("returns, leaving %s as typed", (_label, recalledHeadline, expected) => {
        expect(recallToHeadline(headline, surveyWith(recalledHeadline), false, "en").en).toBe(expected);
      });

      test("blanks the complete tokens and leaves the incomplete one, with a slash too", () => {
        const survey = surveyWith("A #recall:ccc/fallback:y# B #recall:");

        expect(recallToHeadline(headline, survey, false, "en").en).toBe("Hi @A ___ B #recall: there");
        expect(recallToHeadline(headline, survey, true, "en").en).toBe("Hi /A ___ B #recall:\\ there");
      });

      test("control: a recalled headline with a complete nested token still blanks it", () => {
        const survey = surveyWith("Name #recall:ccc/fallback:y#");

        expect(recallToHeadline(headline, survey, false, "en").en).toBe("Hi @Name ___ there");
      });

      // An unclosed fallback in the label must not pair with a `#` later in the headline and swallow
      // the text, and the recall after it, up to there.
      test("leaves an unclosed fallback as typed when the headline has a later #", () => {
        const survey = {
          id: "test-survey",
          blocks: [
            {
              id: "b1",
              elements: [
                { id: "bbb", headline: { en: "Name #recall:ccc/fallback:y" } },
                { id: "ddd", headline: { en: "Email" } },
              ],
            },
          ],
        } as unknown as Parameters<typeof recallToHeadline>[1];
        const text = "Hi #recall:bbb/fallback:x# and #recall:ddd/fallback:q# end";

        expect(recallToHeadline({ en: text }, survey, false, "en").en).toBe(
          "Hi @Name #recall:ccc/fallback:y and @Email end"
        );
      });

      // What is inserted is never scanned again. A rescan would pair this label's unclosed tail with
      // each `#` that follows, one full pass per `#`.
      test("does not rescan an inserted label", () => {
        const survey = surveyWith("Name #recall:bbb/fallback:");
        const tail = "#".repeat(50_000);

        expect(recallToHeadline({ en: `#recall:bbb/fallback:x#${tail}` }, survey, false, "en").en).toBe(
          `@Name #recall:bbb/fallback:${tail}`
        );
      });

      // A replacement string reads `$&`, `` $` ``, `$'` and `$$` as patterns: `$&` put the token back
      // for the loop to find again, the others rendered the wrong text. A label goes in as written.
      test.each(["$&", "Cost $& total", "a $` b", "a $' b", "$$"])(
        "inserts a recalled headline of %s literally",
        (recalledHeadline) => {
          expect(recallToHeadline(headline, surveyWith(recalledHeadline), false, "en").en).toBe(
            `Hi @${recalledHeadline} there`
          );
        }
      );
    });
  });

  describe("replaceRecallInfoWithUnderline", () => {
    test("replaces recall info with underline", () => {
      const text = "This is a #recall:id1/fallback:default# example";
      const result = replaceRecallInfoWithUnderline(text);
      expect(result).toBe("This is a ___ example");
    });

    test("replaces multiple recall infos with underlines", () => {
      const text = "This #recall:id1/fallback:v1# has #recall:id2/fallback:v2# multiple recalls";
      const result = replaceRecallInfoWithUnderline(text);
      expect(result).toBe("This ___ has ___ multiple recalls");
    });

    test("returns unchanged text when no recall info is present", () => {
      const text = "This has no recall info";
      const result = replaceRecallInfoWithUnderline(text);
      expect(result).toBe(text);
    });

    // ENG-7858: before the fix the call never returned when a token did not complete.
    test.each([
      ["a bare token", "Name #recall:", "Name #recall:"],
      ["a token with no fallback tail", "Name #recall:abc", "Name #recall:abc"],
      [
        "a complete token before an incomplete one",
        "A #recall:id1/fallback:v# B #recall:",
        "A ___ B #recall:",
      ],
      [
        "an incomplete token before a complete one",
        "A #recall: B #recall:id1/fallback:v#",
        "A #recall: B ___",
      ],
    ])("returns for %s, blanking only the complete tokens", (_label, text, expected) => {
      expect(replaceRecallInfoWithUnderline(text)).toBe(expected);
    });

    // One pass: a `___` that completes a token with the text around it is not blanked again.
    test("does not rescan what it inserted", () => {
      expect(replaceRecallInfoWithUnderline("#recall:a#recall:b/fallback:y#/fallback:z#")).toBe(
        "#recall:a___/fallback:z#"
      );
    });
  });

  describe("getElementsWithEmptyFallbackValue", () => {
    const buildSurvey = (
      elements: { id: string; headline: Record<string, string>; subheader?: Record<string, string> }[]
    ) =>
      ({ blocks: [{ id: "b1", elements }] }) as unknown as Parameters<
        typeof getElementsWithEmptyFallbackValue
      >[0];

    test("lists every question with an empty fallback, not just the first", () => {
      const survey = buildSurvey([
        { id: "q1", headline: { en: "One #recall:id1/fallback:# empty" } },
        { id: "q2", headline: { en: "Fine #recall:id1/fallback:default# here" } },
        { id: "q3", headline: { en: "Three #recall:id2/fallback:# empty" } },
      ]);

      expect(getElementsWithEmptyFallbackValue(survey, "en").map((element) => element.id)).toEqual([
        "q1",
        "q3",
      ]);
    });

    test("finds an empty fallback in a subheader", () => {
      const survey = buildSurvey([
        {
          id: "q1",
          headline: { en: "Normal question" },
          subheader: { en: "Sub #recall:id1/fallback:# empty" },
        },
      ]);

      expect(getElementsWithEmptyFallbackValue(survey, "en").map((element) => element.id)).toEqual(["q1"]);
    });

    test("returns nothing when every fallback is filled in", () => {
      const survey = buildSurvey([{ id: "q1", headline: { en: "Q #recall:id1/fallback:default# valid" } }]);

      expect(getElementsWithEmptyFallbackValue(survey, "en")).toEqual([]);
    });
  });

  describe("replaceHeadlineRecall", () => {
    test("processes all questions in a survey", () => {
      const survey: TSurvey = {
        blocks: [
          {
            id: "b1",
            elements: [
              {
                id: "q1",
                headline: { en: "Question with #recall:id1/fallback:default#" },
              },
              {
                id: "q2",
                headline: { en: "Another with #recall:id2/fallback:other#" },
              },
            ],
          },
        ],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      vi.mocked(structuredClone).mockImplementation((obj) => JSON.parse(JSON.stringify(obj)));

      const result = replaceHeadlineRecall(survey, "en");

      // Verify recallToHeadline was called for each question
      expect(result).not.toBe(survey); // Should be a clone
      expect(result.blocks[0].elements[0].headline).not.toEqual(survey.blocks[0].elements[0].headline);
      expect(result.blocks[0].elements[1].headline).not.toEqual(survey.blocks[0].elements[1].headline);
    });

    // ENG-7858: the whole-survey pass. Before the fix it never returned.
    test("returns for a survey whose recalled headline holds an incomplete token", () => {
      const survey = {
        blocks: [
          {
            id: "b1",
            elements: [
              { id: "aaa", headline: { en: "Hi #recall:bbb/fallback:x# there" } },
              { id: "bbb", headline: { en: "Name #recall:" } },
            ],
          },
        ],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      const result = replaceHeadlineRecall(survey, "en");

      expect(result.blocks[0].elements.map((element) => element.headline.en)).toEqual([
        "Hi @Name #recall: there",
        "Name #recall:",
      ]);
    });
  });

  describe("getRecallItems", () => {
    test("has no label for an id the survey doesn't know", () => {
      const survey = {
        blocks: [{ id: "b1", elements: [{ id: "id1", headline: { en: "Question One" } }] }],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      expect(getRecallItemLabel("unknown", survey, "en")).toBeUndefined();
      expect(getRecallItems("Hi #recall:unknown/fallback:x#", survey, "en")).toEqual([]);
    });

    test("extracts recall items from text", () => {
      const text = "Text with #recall:id1/fallback:val1# and #recall:id2/fallback:val2#";
      const survey: TSurvey = {
        blocks: [
          {
            id: "b1",
            elements: [
              { id: "id1", headline: { en: "Question One" } },
              { id: "id2", headline: { en: "Question Two" } },
            ],
          },
        ],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      const result = getRecallItems(text, survey, "en");

      expect(result).toHaveLength(2);
      expect(result[0].id).toBe("id1");
      expect(result[0].label).toBe("Question One");
      expect(result[0].type).toBe("element");
      expect(result[1].id).toBe("id2");
      expect(result[1].label).toBe("Question Two");
      expect(result[1].type).toBe("element");
    });

    test("handles hidden fields in recall items", () => {
      const text = "Text with #recall:hidden1/fallback:val1#";
      const survey: TSurvey = {
        blocks: [],
        embeddedFields: [embeddedField("hidden1", "hidden1", "ingested")],
      } as unknown as TSurvey;

      const result = getRecallItems(text, survey, "en");

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("hidden1");
      expect(result[0].type).toBe("hiddenField");
    });

    test("handles variables in recall items", () => {
      const text = "Text with #recall:var1/fallback:val1#";
      const survey: TSurvey = {
        blocks: [],
        embeddedFields: [embeddedField("var1", "Variable One", "computed")],
      } as unknown as TSurvey;

      const result = getRecallItems(text, survey, "en");

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("var1");
      expect(result[0].label).toBe("Variable One");
      expect(result[0].type).toBe("variable");
    });

    test("returns empty array when no recall items are found", () => {
      const text = "Text with no recall items";
      const survey: TSurvey = {} as TSurvey;

      const result = getRecallItems(text, survey, "en");
      expect(result).toEqual([]);
    });

    // ENG-2931: a half-deleted token must not yield a recall item. `recallToHeadline` leaves it as
    // raw text, so an item here is one whose `@Label` the editor can never find in the rendered
    // text — the precondition for RecallWrapper's unbounded update loop.
    test("ignores a token whose closing # was deleted", () => {
      const survey: TSurvey = {
        blocks: [{ id: "b1", elements: [{ id: "q1", headline: { en: "Name" } }] }],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      const broken = "Hi #recall:q1/fallback:there welcome";
      expect(recallToHeadline({ en: broken }, survey, false, "en").en).toBe(broken);
      expect(getRecallItems(broken, survey, "en")).toEqual([]);

      // Control: the intact token still resolves, and still renders as @Name.
      const intact = "Hi #recall:q1/fallback:there# welcome";
      expect(recallToHeadline({ en: intact }, survey, false, "en").en).toBe("Hi @Name welcome");
      expect(getRecallItems(intact, survey, "en")).toHaveLength(1);
    });

    // ENG-7858: the label of a recalled headline that holds an incomplete token is built by
    // `replaceRecallInfoWithUnderline`, which never returned before the fix.
    test("labels a recalled headline that holds an incomplete token, leaving it as typed", () => {
      const survey: TSurvey = {
        blocks: [{ id: "b1", elements: [{ id: "q1", headline: { en: "Name #recall:" } }] }],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;
      const text = "Hi #recall:q1/fallback:there# welcome";

      expect(getRecallItems(text, survey, "en")).toEqual([
        { id: "q1", label: "Name #recall:", type: "element" },
      ]);
      // The rendered text carries `@` and the same label, so the editor keeps the item.
      expect(recallToHeadline({ en: text }, survey, false, "en").en).toBe("Hi @Name #recall: welcome");
    });

    // ENG-7858: `___` inserted where an incomplete token stood can complete it (`#recall:a` + `___` +
    // `/fallback:z#`). The one-pass label keeps that text as typed, and the editor's chip has to be
    // built from the label as resolved: parsing it again would look up an id (`a___`) nobody declared
    // and drop the chip.
    test("keeps the label as printed when blanking a nested token makes it token-shaped", () => {
      const survey: TSurvey = {
        blocks: [
          {
            id: "b1",
            elements: [
              { id: "a", headline: { en: "First" } },
              { id: "b", headline: { en: "Second" } },
              { id: "q1", headline: { en: "#recall:a#recall:b/fallback:y#/fallback:z#" } },
            ],
          },
        ],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;
      const text = "Hi #recall:q1/fallback:there#";

      const [item] = getRecallItems(text, survey, "en");
      expect(item.label).toBe("#recall:a___/fallback:z#");
      // The editor prints `@` and exactly this label, so its chip lines up with the rendered text.
      expect(recallToHeadline({ en: text }, survey, false, "en").en).toBe(`Hi @${item.label}`);
    });

    test("ignores a token that has lost its fallback tail but keeps a later complete one", () => {
      const survey: TSurvey = {
        blocks: [
          {
            id: "b1",
            elements: [
              { id: "q1", headline: { en: "Name" } },
              { id: "q2", headline: { en: "City" } },
            ],
          },
        ],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      const result = getRecallItems("Hi #recall:q1 from #recall:q2/fallback:x#", survey, "en");
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe("q2");
    });
  });

  /**
   * ENG-1837: a recall token's label and type come from the survey's Embedded Data definitions
   * instead of `hiddenFields.fieldIds` and `variables`. ENG-2628: from the ROWS, the one read every
   * other reader makes — the editor's cards write them now, so the picker that puts `@label` into
   * the text and these functions that read it back see the same list again. The precedence
   * (ingested → element → computed) is load-bearing and unchanged.
   */
  describe("recall items resolve through the survey's Embedded Data rows", () => {
    test("labels a token from the rows, ignoring what the legacy columns still say", () => {
      // The columns are the survey's last-saved projection and are re-derived from the rows on every
      // write. A reader that took a name from them would show the author something the survey no
      // longer declares.
      const survey = {
        blocks: [],
        hiddenFields: { fieldIds: ["hidden1"] },
        variables: [{ id: "var1", name: "Stale Column Name", type: "text", value: "" }],
        embeddedFields: [
          embeddedField("var1", "Renamed Variable", "computed"),
          embeddedField("hidden1", "hidden1", "ingested"),
        ],
      } as unknown as TSurvey;

      const result = getRecallItems(
        "Text with #recall:var1/fallback:a# and #recall:hidden1/fallback:b#",
        survey,
        "en"
      );

      expect(result).toEqual([
        { id: "var1", label: "Renamed Variable", type: "variable" },
        { id: "hidden1", label: "hidden1", type: "hiddenField" },
      ]);
    });

    test("leaves a token the rows do not declare unclassified", () => {
      // The legacy column still lists `hidden2`; the rows do not, so the survey does not declare it.
      // An unclassified token is dropped and the editor renders the raw `#recall:…#` tag — which is
      // the correct outcome for a field that is not there.
      const survey = {
        blocks: [],
        hiddenFields: { fieldIds: ["hidden1", "hidden2"] },
        variables: [],
        embeddedFields: [embeddedField("hidden1", "hidden1", "ingested")],
      } as unknown as TSurvey;

      expect(getRecallItems("Text with #recall:hidden2/fallback:b#", survey, "en")).toEqual([]);
    });

    test("a storage key that also matches an element id still resolves as a hidden field", () => {
      const survey = {
        blocks: [{ id: "b1", elements: [{ id: "shared", headline: { en: "Question headline" } }] }],
        embeddedFields: [embeddedField("shared", "shared", "ingested")],
      } as unknown as TSurvey;

      const result = getRecallItems("Text with #recall:shared/fallback:x#", survey, "en");

      expect(result).toEqual([{ id: "shared", label: "shared", type: "hiddenField" }]);
    });

    test("an element wins over a computed field on a colliding key", () => {
      const survey = {
        blocks: [{ id: "b1", elements: [{ id: "shared", headline: { en: "Question headline" } }] }],
        embeddedFields: [embeddedField("shared", "Variable One", "computed")],
      } as unknown as TSurvey;

      const result = getRecallItems("Text with #recall:shared/fallback:x#", survey, "en");

      expect(result).toEqual([{ id: "shared", label: "Question headline", type: "element" }]);
    });
  });

  describe("reserved fields in recall (ENG-1840)", () => {
    test("a reserved token is labelled and typed, not left as a raw tag", () => {
      // `getRecallItems` drops any id it cannot label, and the editor then renders the untouched
      // `#recall:country/fallback:x#` as literal text. This is the test that catches that.
      const survey = {
        blocks: [],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      const result = getRecallItems("You are in #recall:country/fallback:your-country#", survey, "en");

      expect(result).toEqual([{ id: "country", label: "Country", type: "reserved" }]);
      expect(result[0].label).not.toContain("#recall:");
    });

    test("a declared field of the same name shadows the reserved entry", () => {
      // The grandfather rule, label side: a survey that already declares `country` keeps showing its
      // own field, so the author never sees two identically-named rows.
      const survey = {
        blocks: [],
        embeddedFields: [embeddedField("country", "country", "ingested")],
      } as unknown as TSurvey;

      const result = getRecallItems("You are in #recall:country/fallback:x#", survey, "en");

      expect(result).toEqual([{ id: "country", label: "country", type: "hiddenField" }]);
    });

    test("an unknown reserved-looking name stays unresolved", () => {
      const survey = {
        blocks: [],
        hiddenFields: { fieldIds: [] },
        variables: [],
      } as unknown as TSurvey;

      expect(getRecallItems("#recall:notACatalogEntry/fallback:x#", survey, "en")).toEqual([]);
    });
  });

  describe("the grandfather rule at value-resolution time (ENG-1840)", () => {
    // These exercise `mergeReservedValues` — the one expression the guarantee rests on. Flip the two
    // spreads there and the second test goes red:
    //   pnpm --filter=@formbricks/web test lib/utils/recall.test.ts
    const reserved = { country: "DE", url: "https://app.test/s/abc" };

    test("a reserved token resolves from the projected value", () => {
      const result = parseRecallInfo(
        "You are in #recall:country/fallback:your-country#",
        mergeReservedValues(reserved, {})
      );

      expect(result).toBe("You are in DE");
    });

    test("a survey declaring its own `country` resolves from response.data instead", () => {
      const responseData: TResponseData = { country: "Declared answer" };

      const result = parseRecallInfo(
        "You are in #recall:country/fallback:your-country#",
        mergeReservedValues(reserved, responseData)
      );

      expect(result).toBe("You are in Declared answer");
      expect(result).not.toContain("DE");
    });

    test("shadowing is per-key: other reserved values still resolve", () => {
      const result = parseRecallInfo(
        "#recall:country/fallback:a# at #recall:url/fallback:b#",
        mergeReservedValues(reserved, { country: "Declared answer" })
      );

      expect(result).toBe("Declared answer at https://app.test/s/abc");
    });

    test("a declared field that is present but empty still wins", () => {
      // The respondent left the declared hidden field blank. That is an answer, and it must not fall
      // back to reserved metadata just because the string is empty.
      const result = parseRecallInfo(
        "You are in #recall:country/fallback:your-country#",
        mergeReservedValues(reserved, { country: "" })
      );

      // Asserted exactly, not as "does not contain DE": that weaker form also passes on an empty
      // string or an unrendered raw token, neither of which would prove the declared field won.
      expect(result).toBe("You are in your-country");
    });

    test("A DECLARED FIELD WITH NO VALUE AT ALL still owns its name (ENG-2538)", () => {
      // The bug this ticket exists for, at the layer it was visible from. Every test above passes a
      // key that *exists* — the asymmetry that hid it through review, unit tests and E2E. An optional
      // hidden field the respondent never filled has no key at all, so the spread had nothing to lose
      // to and the reserved value survived into respondent-facing copy.
      //
      // The fix is upstream of this call: `buildServerEmbeddedValues` / the renderer's projection now
      // drop an entry the survey declares, so the map handed here has no `url` key. Simulated by
      // omitting it, which is exactly what those functions now produce.
      const withoutDeclaredUrl = { country: "DE" };

      const result = parseRecallInfo(
        "url=#recall:url/fallback:FALLBACK-HIT#",
        mergeReservedValues(withoutDeclaredUrl, {})
      );

      expect(result).toBe("url=FALLBACK-HIT");
      expect(result).not.toContain("app.test");
    });
  });

  describe("getFallbackValues", () => {
    test("extracts fallback values from text", () => {
      const text = "Text #recall:id1/fallback:value1# and #recall:id2/fallback:value2#";
      const result = getFallbackValues(text);

      expect(result).toEqual({
        id1: "value1",
        id2: "value2",
      });
    });

    test("returns empty object when no fallback values are found", () => {
      const text = "Text with no fallback values";
      const result = getFallbackValues(text);
      expect(result).toEqual({});
    });
  });

  describe("headlineToRecall", () => {
    // A replacement string would read `$&` in the fallback as the matched `@Label`.
    test("stores a fallback holding $ patterns as typed", () => {
      const recallItems: TSurveyRecallItem[] = [{ id: "q1", label: "Name", type: "element" }];

      expect(headlineToRecall("Hi @Name", recallItems, { q1: "$& $$" })).toBe(
        "Hi #recall:q1/fallback:$& $$#"
      );
    });

    test("transforms headlines to recall info", () => {
      const text = "What do you think of @Product?";
      const recallItems: TSurveyRecallItem[] = [{ id: "product", label: "Product", type: "element" }];
      const fallbacks: fallbacks = {
        product: "our product",
      };

      const result = headlineToRecall(text, recallItems, fallbacks);
      expect(result).toBe("What do you think of #recall:product/fallback:our product#?");
    });

    test("transforms multiple headlines", () => {
      const text = "Rate @Product made by @Company";
      const recallItems: TSurveyRecallItem[] = [
        { id: "product", label: "Product", type: "element" },
        { id: "company", label: "Company", type: "element" },
      ];
      const fallbacks: fallbacks = {
        product: "our product",
        company: "our company",
      };

      const result = headlineToRecall(text, recallItems, fallbacks);
      expect(result).toBe(
        "Rate #recall:product/fallback:our product# made by #recall:company/fallback:our company#"
      );
    });
  });

  describe("parseRecallInfo", () => {
    // ENG-7933: an answer is data, inserted as typed and never read as a token. Before the fix an answer
    // that recalled its own question was substituted forever. The case that fails fast comes first: a
    // regression of the others hangs the file instead of failing.
    test.each([
      [
        "recalls another answer",
        { q1: "#recall:q2/fallback:#", q2: "secret" },
        "Thanks #recall:q2/fallback:#!",
      ],
      ["recalls its own question", { q1: "#recall:q1/fallback:#" }, "Thanks #recall:q1/fallback:#!"],
      [
        "holds the same token twice",
        { q1: "#recall:q1/fallback:##recall:q1/fallback:#" },
        "Thanks #recall:q1/fallback:##recall:q1/fallback:#!",
      ],
    ])("inserts an answer that %s as typed", (_label, responseData, expected) => {
      expect(parseRecallInfo("Thanks #recall:q1/fallback:there#!", responseData)).toBe(expected);
    });

    test("inserts a token-shaped answer as typed with a slash and escaped", () => {
      const text = "Thanks #recall:q1/fallback:there#!";
      const responseData = { q1: "#recall:q1/fallback:#" };

      expect(parseRecallInfo(text, responseData, undefined, true)).toBe("Thanks #/#recall:q1/fallback:#\\#!");
      expect(
        parseRecallInfo(text, { q1: "<b>#recall:q1/fallback:#</b>" }, {}, false, "en-US", undefined, true)
      ).toBe("Thanks &lt;b&gt;#recall:q1/fallback:#&lt;/b&gt;!");
    });

    test("replaces recall info with response data", () => {
      const text = "Your answer was #recall:q1/fallback:not-provided#";
      const responseData: TResponseData = {
        q1: "Yes definitely",
      };

      const result = parseRecallInfo(text, responseData);
      expect(result).toBe("Your answer was Yes definitely");
    });

    test("uses fallback when response data is missing", () => {
      const text = "Your answer was #recall:q1/fallback:notnbspprovided#";
      const responseData: TResponseData = {
        q2: "Some other answer",
      };

      const result = parseRecallInfo(text, responseData);
      expect(result).toBe("Your answer was not provided");
    });

    test("formats date values", () => {
      const text = "You joined on #recall:joinDate/fallback:an-unknown-date#";
      const responseData: TResponseData = {
        joinDate: "2023-01-01",
      };

      const result = parseRecallInfo(text, responseData);
      expect(result).toBe("You joined on formatted-en-US-iso");
    });

    test("formats legacy date values using the provided locale and stored format", () => {
      const text = "You joined on #recall:joinDate/fallback:an-unknown-date#";
      const responseData: TResponseData = {
        joinDate: "01-02-2023",
      };

      const result = parseRecallInfo(text, responseData, undefined, false, "fr-FR", {
        joinDate: "M-d-y",
      });

      expect(result).toBe("You joined on legacy-fr-FR-M-d-y");
    });

    test("formats array values as comma-separated list", () => {
      const text = "Your selections: #recall:preferences/fallback:none#";
      const responseData: TResponseData = {
        preferences: ["Option A", "Option B", "Option C"],
      };

      const result = parseRecallInfo(text, responseData);
      expect(result).toBe("Your selections: Option A, Option B, Option C");
    });

    test("uses variables when available", () => {
      const text = "Welcome back, #recall:username/fallback:user#";
      const variables: TResponseVariables = {
        username: "John Doe",
      };

      const result = parseRecallInfo(text, {}, variables);
      expect(result).toBe("Welcome back, John Doe");
    });

    test("prioritizes variables over response data", () => {
      const text = "Your email is #recall:email/fallback:no-email#";
      const responseData: TResponseData = {
        email: "response@example.com",
      };
      const variables: TResponseVariables = {
        email: "variable@example.com",
      };

      const result = parseRecallInfo(text, responseData, variables);
      expect(result).toBe("Your email is variable@example.com");
    });

    test("handles withSlash parameter", () => {
      const text = "Your name is #recall:name/fallback:anonymous#";
      const variables: TResponseVariables = {
        name: "John Doe",
      };

      const result = parseRecallInfo(text, {}, variables, true);
      expect(result).toBe("Your name is #/John Doe\\#");
    });

    test("handles 'nbsp' in fallback values", () => {
      const text = "Default spacing: #recall:space/fallback:nonnbspbreaking#";

      const result = parseRecallInfo(text);
      expect(result).toBe("Default spacing: non breaking");
    });
  });
});

describe("parseRecallInfo — escapeValues", () => {
  const recall = (id: string) => `#recall:${id}/fallback:none#`;

  // Regression: the recalled value is a respondent's answer, i.e. data, and must never become markup.
  // Sanitizing the combined string afterwards cannot help — an allowlist that legitimately permits
  // `<a href>` in the survey author's body passes an anchor spliced in from an answer just the same.
  test("escapes HTML in a substituted response value when asked to", () => {
    const result = parseRecallInfo(
      `Hi ${recall("q1")}`,
      { q1: '<a href="https://evil.tld">Action required</a>' },
      undefined,
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).not.toContain("<a href");
    expect(result).toContain("&lt;a href=&quot;https://evil.tld&quot;&gt;");
  });

  test("escapes the ampersand first so escaping cannot be undone", () => {
    const result = parseRecallInfo(
      recall("q1"),
      { q1: "&lt;script&gt;alert(1)&lt;/script&gt;" },
      undefined,
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).toBe("&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;");
  });

  // Matrix and address answers arrive as records, which would coerce to "[object Object]" if handed
  // straight to String().
  test("stringifies a record-shaped answer by joining its filled entries", () => {
    const result = parseRecallInfo(
      recall("q1"),
      { q1: { "Row 1": "Yes", "Row 2": "", "Row 3": "No" } },
      undefined,
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).toBe("Yes, No");
  });

  test("escapes a record-shaped answer's entries too", () => {
    const result = parseRecallInfo(
      recall("q1"),
      { q1: { street: "<script>alert(1)</script>" } },
      undefined,
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("leaves the author's surrounding markup untouched", () => {
    const result = parseRecallInfo(
      `<p>Thanks <b>${recall("q1")}</b></p>`,
      { q1: "Ada" },
      undefined,
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).toBe("<p>Thanks <b>Ada</b></p>");
  });

  // Default stays off: the React callers escape for themselves, so escaping here would double-escape.
  test("does not escape by default", () => {
    const result = parseRecallInfo(recall("q1"), { q1: "5 > 3 & rising" });

    expect(result).toBe("5 > 3 & rising");
  });

  // Regression: stringifyRecallValue used to run only inside the escapeValues branch, so the default
  // path cast a record-shaped answer straight to string and rendered "[object Object]". Every caller
  // outside the follow-up-email flow takes that default. Raised by CodeRabbit on #8681.
  test("stringifies a record-shaped answer on the default (unescaped) path", () => {
    const result = parseRecallInfo(recall("q1"), { q1: { "Row 1": "Yes", "Row 2": "No" } });

    expect(result).not.toContain("[object Object]");
    expect(result).toContain("Yes");
    expect(result).toContain("No");
  });

  test("stringifies a record-shaped answer identically whether or not values are escaped", () => {
    const data = { q1: { "Row 1": "Yes" } };

    const plain = parseRecallInfo(recall("q1"), data);
    const escaped = parseRecallInfo(recall("q1"), data, undefined, false, undefined, undefined, true);

    expect(plain).toBe(escaped);
  });
});

describe("parseRecallInfo output budget (ENG-7940)", () => {
  const token = "#recall:q1/fallback:x#";
  const max = RECALL_MAX_INSERTED_LENGTH;

  test("a value at the budget goes in whole, one past it is cut and marked", () => {
    expect(parseRecallInfo(token, { q1: "a".repeat(max) })).toBe("a".repeat(max));
    expect(parseRecallInfo(token, { q1: "a".repeat(max + 1) })).toBe(
      `${"a".repeat(max)}${RECALL_TRUNCATION_MARKER}`
    );
  });

  test("tokens past the budget get the marker alone, so the output stays bounded however many recall it", () => {
    const answer = "a".repeat(60_000);
    const result = parseRecallInfo(`${token} ${token} ${token}`, { q1: answer });

    expect(result).toBe(
      `${answer} ${"a".repeat(max - answer.length)}${RECALL_TRUNCATION_MARKER} ${RECALL_TRUNCATION_MARKER}`
    );
  });

  test("a 1 MiB answer of quotes recalled 50 times in an escaped email body stays within the budget", () => {
    // The ENG-7940 payload: escaping makes each `"` six characters, so this was 300M characters to sanitize.
    const result = parseRecallInfo(
      token.repeat(50),
      { q1: '"'.repeat(1024 * 1024) },
      {},
      false,
      "en-US",
      undefined,
      true
    );

    expect(result.length).toBeLessThanOrEqual(max + 50 * RECALL_TRUNCATION_MARKER.length);
    expect(result.startsWith("&quot;".repeat(10))).toBe(true);
  });

  test("once the budget is spent, later tokens are the marker without their value being read again", () => {
    // A list answer is joined anew on every read; thousands of tokens over a long one were a long stall.
    const answer = Array.from({ length: max }, () => "a");
    const join = vi.spyOn(Array.prototype, "join");

    const result = parseRecallInfo(token.repeat(1000), { q1: answer });
    const joins = join.mock.calls.length;
    join.mockRestore();

    expect(result.endsWith(RECALL_TRUNCATION_MARKER.repeat(999))).toBe(true);
    expect(joins).toBeLessThan(10);
  });

  test("an unescaped value keeps a `&` near the cut: only escaped text has entities to protect", () => {
    expect(parseRecallInfo(token, { q1: `${"a".repeat(max - 3)}&bcdef` })).toBe(
      `${"a".repeat(max - 3)}&bc${RECALL_TRUNCATION_MARKER}`
    );
  });

  test("an escaped value is never cut inside an entity", () => {
    // 99,998 plain characters leave two for the `&quot;` that follows: it must go whole or not at all.
    const result = parseRecallInfo(
      token,
      { q1: `${"a".repeat(max - 2)}"tail` },
      {},
      false,
      "en-US",
      undefined,
      true
    );

    expect(result).toBe(`${"a".repeat(max - 2)}${RECALL_TRUNCATION_MARKER}`);
  });

  test("a cut never splits a surrogate pair", () => {
    const result = parseRecallInfo(token, { q1: `${"a".repeat(max - 1)}😀tail` });

    expect(result).toBe(`${"a".repeat(max - 1)}${RECALL_TRUNCATION_MARKER}`);
  });

  test("a cut with only a few characters left keeps all of them", () => {
    const result = parseRecallInfo(`#recall:q1/fallback:x##recall:q2/fallback:x#`, {
      q1: "a".repeat(max - 3),
      q2: "bcdefg",
    });

    expect(result).toBe(`${"a".repeat(max - 3)}bcd${RECALL_TRUNCATION_MARKER}`);
  });

  test("a short value recalled many times is inserted every time, slash-wrapped values included", () => {
    expect(parseRecallInfo(`${token}-${token}`, { q1: "Ana" })).toBe("Ana-Ana");
    expect(parseRecallInfo(`${token}-${token}`, { q1: "Ana" }, {}, true)).toBe(String.raw`#/Ana\#-#/Ana\#`);
  });

  test("parseRecallInfoIntoHtml escapes and says whether a value was cut, not whether the budget is full", () => {
    expect(parseRecallInfoIntoHtml(token, { q1: "<b>" }, {}, "en-US")).toEqual({
      html: "&lt;b&gt;",
      truncated: false,
    });
    // Filling the budget exactly cuts nothing.
    expect(parseRecallInfoIntoHtml(token, { q1: "a".repeat(max) }, {}, "en-US").truncated).toBe(false);
    expect(parseRecallInfoIntoHtml(token, { q1: "a".repeat(max + 1) }, {}, "en-US").truncated).toBe(true);
    expect(
      parseRecallInfoIntoHtml(`${token}${token}`, { q1: "a".repeat(max / 2) }, {}, "en-US").truncated
    ).toBe(false);
    // A budget filled exactly cuts nothing, and an empty value after it stays empty.
    expect(
      parseRecallInfoIntoHtml(
        "#recall:q1/fallback:##recall:q2/fallback:#",
        { q1: "a".repeat(max) },
        {},
        "en-US"
      )
    ).toEqual({ html: "a".repeat(max), truncated: false });
    // A value after a full budget is cut even though no earlier value crossed it.
    expect(
      parseRecallInfoIntoHtml(`${token}#recall:q2/fallback:x#`, { q1: "a".repeat(max), q2: "b" }, {}, "en-US")
        .truncated
    ).toBe(true);
  });

  test("each token still takes its own fallback when the answer is missing", () => {
    expect(parseRecallInfo("#recall:q1/fallback:one# #recall:q1/fallback:two#", {})).toBe("one two");
  });
});

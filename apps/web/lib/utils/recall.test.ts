import { embeddedField } from "./__mocks__/recall-setup";
import { describe, expect, test, vi } from "vitest";
import { TSurvey } from "@formbricks/types/surveys/types";
import { WORKFLOW_VARIABLE_SOURCES } from "@formbricks/workflows";
import { structuredClone } from "@/lib/pollyfills/structuredClone";
import {
  createRecallTokenPattern,
  extractCompleteRecallIds,
  extractFallbackValue,
  extractIds,
  findRecallInfoById,
  getElementsWithEmptyFallbackValue,
  getFallbackValues,
  parseRecallInfo,
  recallToHeadline,
  replaceHeadlineRecall,
  replaceRecallInfoWithUnderline,
  replaceRecallTokens,
} from "./recall";

describe("recall utility functions", () => {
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

    test("one dot names a form field, so the token is read whole; more dots are no path", () => {
      expect(extractIds("#recall:q1.x/fallback:a#")).toEqual(["q1.x"]);
      expect(extractCompleteRecallIds("#recall:q1.x/fallback:a#")).toEqual(["q1.x"]);
      expect(extractCompleteRecallIds("#recall:q1.x.y/fallback:a#")).toEqual([]);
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
});

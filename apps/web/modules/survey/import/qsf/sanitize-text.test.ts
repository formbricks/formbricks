import { countYields } from "./__mocks__/count-yields";
import { describe, expect, test } from "vitest";
import { loadQsfFixture } from "./__fixtures__/load-fixture";
import { readQsf } from "./read-qsf";
import { sanitizeQsfTexts } from "./sanitize-text";

describe("sanitizeQsfTexts", () => {
  test("sanitizes every text in every language, with one report line per question and code", async () => {
    const survey = readQsf(loadQsfFixture("rich-text.qsf"));

    const result = await sanitizeQsfTexts(survey, new AbortController().signal);

    const qid1 = survey.questions.get("QID1");
    expect(result.byKey.get(qid1?.textKey ?? "")?.get("en-US")).toBe("<p>What is your <b>name</b>?</p>");
    expect(result.plainDefault.get(qid1?.textKey ?? "")).toBe("What is your name?");
    expect(result.issues).toEqual(
      expect.arrayContaining([
        { code: "image_dropped", severity: "warning", questionTag: "Q1", questionRef: "QID1" },
        { code: "script_dropped", severity: "warning", questionTag: "Q1", questionRef: "QID1" },
        { code: "script_dropped", severity: "warning", questionTag: "Q_hello", questionRef: "QID2" },
        { code: "markup_escaped", severity: "warning", questionTag: "Q3", questionRef: "QID3" },
        { code: "text_too_long", severity: "warning", questionTag: "Q6", questionRef: "QID6" },
        // The end message's image: about the ending, not a question.
        { code: "image_dropped", severity: "warning", params: { subject: "ending" } },
      ])
    );
    // Formatting is reported once for the whole survey.
    expect(result.issues.filter((issue) => issue.code === "formatting_dropped")).toEqual([
      { code: "formatting_dropped", severity: "info" },
    ]);
  });

  test("keeps every language of a text", async () => {
    const survey = readQsf(loadQsfFixture("multilang-en-de.qsf"));

    const result = await sanitizeQsfTexts(survey, new AbortController().signal);

    const qid1 = survey.questions.get("QID1");
    expect(Object.fromEntries(result.byKey.get(qid1?.textKey ?? "") ?? [])).toEqual({
      "en-US": "How satisfied are you?",
      "de-DE": "Wie zufrieden sind Sie?",
    });
  });

  test("stops when the import is aborted", async () => {
    const survey = readQsf(loadQsfFixture("large-150.qsf"));
    const controller = new AbortController();
    controller.abort();
    await expect(countYields(() => sanitizeQsfTexts(survey, controller.signal))).rejects.toThrow(
      "This operation was aborted"
    );
  });

  test(
    "yields to the event loop instead of holding it for a costly survey",
    { timeout: 30_000 },
    async () => {
      const survey = readQsf(loadQsfFixture("large-150.qsf"));
      // Every text of the survey, choices included, 60 tags long: about 600 small texts, over half a
      // second of sanitizing in all, which must not run as one block.
      for (const text of survey.texts.values()) {
        text.byLanguage.set(survey.defaultLanguage, "<span>x</span>".repeat(30));
      }

      const { yields } = await countYields(() => sanitizeQsfTexts(survey, new AbortController().signal));
      expect(yields).toBe(survey.texts.size);
    }
  );
});

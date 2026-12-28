import { bl, fl, minimalQsf, readError, sq } from "./__mocks__/read-qsf-fixtures";
import { describe, expect, test } from "vitest";
import { SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION } from "../limits";
import { loadQsfFixture } from "./__fixtures__/load-fixture";
import { QSF_MAX_LANGUAGE_KEYS_PER_QUESTION } from "./limits";
import { readQsf } from "./read-qsf";

describe("readQsf", () => {
  test("reads questions in flow order, one page per page break", () => {
    const survey = readQsf(loadQsfFixture("logic-skip-display-branch.qsf"));

    expect(survey.pages.map((page) => page.questionRefs)).toEqual([
      ["QID1", "QID2"],
      ["QID3"],
      ["QID4"],
      ["QID5", "QID6"],
    ]);
    expect([...survey.questions.values()].map((question) => question.position)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(survey.embeddedDataNames).toEqual(["region"]);
  });

  test("follows the flow, not the block list, and reports questions the flow never shows", () => {
    const survey = readQsf(loadQsfFixture("pages-and-blocks.qsf"));

    // Block B comes first in the flow; the trashed question is not worth a line, the orphan is.
    expect(survey.pages.map((page) => page.questionRefs)).toEqual([["QID3"], ["QID1"], ["QID2"]]);
    expect(survey.issues).toEqual([
      {
        code: "question_skipped",
        severity: "info",
        questionTag: "Q5",
        questionRef: "QID5",
        params: { cause: "not_in_flow" },
      },
    ]);
    // The randomizer becomes a rule on the first page it shuffles.
    expect(survey.pages[1].logic).toEqual([{ kind: "randomizer", conditions: [] }]);
  });

  test("compacts display, skip and branch logic to refs, choice keys and operators", () => {
    const survey = readQsf(loadQsfFixture("logic-skip-display-branch.qsf"));
    const qid1 = survey.questions.get("QID1");
    const qid3 = survey.questions.get("QID3");

    expect(qid1?.logic).toEqual([
      {
        kind: "skip",
        conditions: [{ questionRef: "QID1", choiceKey: qid1?.choices[1].key, operator: "Selected" }],
        destination: "end_of_survey",
      },
    ]);
    expect(survey.questions.get("QID4")?.logic).toEqual([
      { kind: "display", conditions: [{ field: "region", operator: "EqualTo", value: "DE" }] },
    ]);
    // A branch is read before the question it tests, and still gets that question's choice key.
    expect(survey.pages[2].logic).toEqual([
      {
        kind: "branch",
        conditions: [{ questionRef: "QID3", choiceKey: qid3?.choices[0].key, operator: "Selected" }],
      },
    ]);
  });

  test("reads choices in ChoiceOrder, with text entry and exclusive flags", () => {
    const survey = readQsf(loadQsfFixture("simple.qsf"));
    const qid1 = survey.questions.get("QID1");
    const qid5 = survey.questions.get("QID5");

    expect(qid1?.choices.map((choice) => survey.texts.get(choice.key)?.byLanguage.get("en-US"))).toEqual([
      "Search engine",
      "A friend",
      "Other",
    ]);
    expect(qid1?.choices.map((choice) => choice.textEntry)).toEqual([false, false, true]);
    expect(qid1?.forceResponse).toBe("ON");
    expect(qid5?.choices.at(-1)?.exclusive).toBe(true);
    expect(qid5?.randomized).toBe(true);
    expect(survey.endMessageKey).not.toBeNull();
  });

  test("reads the legacy block payload, an object keyed by index", () => {
    const survey = readQsf(loadQsfFixture("legacy-object-payload.qsf"));

    expect(survey.defaultLanguage).toBe("de-DE");
    expect(survey.pages.map((page) => page.questionRefs)).toEqual([["QID1", "QID2"]]);
  });

  test("normalizes languages, keeps translations by text key and reports the unknown ones once", () => {
    const survey = readQsf(loadQsfFixture("labels-and-languages.qsf"));
    const qid1 = survey.questions.get("QID1");

    expect(survey.defaultLanguage).toBe("en-US");
    expect(survey.languages).toEqual(["de-DE", "zh-Hans-CN", "zh-Hant-TW"]);
    expect(survey.texts.get(qid1?.textKey ?? "")?.byLanguage.get("zh-Hans-CN")).toBe("您更喜欢哪种饮料？");
    expect(survey.texts.get(qid1?.choices[0].key ?? "")?.byLanguage.get("de-DE")).toBe("Tee");
    expect(survey.issues).toEqual([
      { code: "language_skipped", severity: "warning", params: { code: "XX" } },
    ]);
  });

  test("reports each malformed language key once across questions without quoting it", () => {
    const survey = readQsf(
      minimalQsf([
        sq("QID1", { Language: { "invalid key": {}, "<script>": {} } }),
        sq("QID2", { Language: { "invalid key": {} } }),
        bl(["QID1", "QID2"]),
        fl(),
      ])
    );

    expect(survey.issues).toEqual([
      { code: "language_skipped", severity: "warning" },
      { code: "language_skipped", severity: "warning" },
    ]);
  });

  test("keeps the languages in the order the file first declares them, not sorted", () => {
    const survey = readQsf(
      minimalQsf([
        sq("QID1", { Language: { FR: { QuestionText: "Q" }, DE: { QuestionText: "F" } } }),
        sq("QID2", { Language: { AR: { QuestionText: "S" }, DE: { QuestionText: "F" } } }),
        bl(["QID1", "QID2"]),
        fl(),
      ])
    );

    expect(survey.languages).toEqual(["fr-FR", "de-DE", "ar-EG"]);
  });

  test("keeps Spanish LATAM (`ES`) and Spanish EU (`ES-ES`) apart, each with its own text", () => {
    const survey = readQsf(
      minimalQsf([
        sq("QID1", {
          QuestionType: "MC",
          Selector: "SAVR",
          Choices: { "1": { Display: "Yes" } },
          Language: {
            ES: { QuestionText: "¿Qué tal, che?", Choices: { "1": { Display: "Dale" } } },
            "ES-ES": { QuestionText: "¿Qué tal, tío?", Choices: { "1": { Display: "Vale" } } },
          },
        }),
        bl(["QID1"]),
        fl(),
      ])
    );
    const qid1 = survey.questions.get("QID1");
    const textIn = (key: string | undefined, language: string) =>
      survey.texts.get(key ?? "")?.byLanguage.get(language);

    expect(survey.languages).toEqual(["es-419", "es-ES"]);
    expect(textIn(qid1?.textKey, "es-419")).toBe("¿Qué tal, che?");
    expect(textIn(qid1?.textKey, "es-ES")).toBe("¿Qué tal, tío?");
    expect(textIn(qid1?.choices[0].key, "es-419")).toBe("Dale");
    expect(textIn(qid1?.choices[0].key, "es-ES")).toBe("Vale");
    expect(survey.issues).toEqual([]);
  });

  test("keeps the first of two codes that normalize to one language and reports the other once", () => {
    const survey = readQsf(
      minimalQsf([
        sq("QID1", { Language: { "ES-419": { QuestionText: "Primero" }, ES: { QuestionText: "Segundo" } } }),
        sq("QID2", {
          Language: { ES: { QuestionText: "Otro" }, "es-419": { QuestionText: "Mismo código" } },
        }),
        sq("QID3", { Language: { "EN-US": { QuestionText: "Not the default" }, de: { QuestionText: "A" } } }),
        sq("QID4", { Language: { " DE": { QuestionText: "B" } } }),
        bl(["QID1", "QID2", "QID3", "QID4"]),
        fl(),
      ])
    );
    const textOf = (ref: string, language: string) =>
      survey.texts.get(survey.questions.get(ref)?.textKey ?? "")?.byLanguage.get(language);

    expect(survey.languages).toEqual(["es-419", "de-DE"]);
    expect(textOf("QID1", "es-419")).toBe("Primero");
    // `es-419` is the spelling of `ES-419`, the code that holds the language: the same code.
    expect(textOf("QID2", "es-419")).toBe("Mismo código");
    // ` DE` is a spelling of `de`, not a second German.
    expect(textOf("QID4", "de-DE")).toBe("B");
    // `ES` once, and `EN-US`, which normalizes to the default language `EN` holds.
    expect(survey.issues).toEqual([
      {
        code: "language_skipped",
        severity: "warning",
        params: { code: "ES", cause: "duplicate_language", language: "es-419" },
      },
      {
        code: "language_skipped",
        severity: "warning",
        params: { code: "EN-US", cause: "duplicate_language", language: "en-US" },
      },
    ]);
  });

  test("falls back to en-US for a default language Formbricks does not know, and says so", () => {
    const survey = readQsf(minimalQsf([sq("QID1"), bl(["QID1"]), fl()], { SurveyLanguage: "KLINGON" }));

    expect(survey.defaultLanguage).toBe("en-US");
    expect(survey.issues).toContainEqual({
      code: "language_skipped",
      severity: "warning",
      params: { fallback: "en-US" },
    });
  });

  test("collects embedded data names from the flow and from piped text, once each", () => {
    const survey = readQsf(loadQsfFixture("embedded-data.qsf"));

    expect(survey.embeddedDataNames).toEqual(["firstName", "Store-Name", "userId", "plan tier"]);
  });

  test("keeps the first 200 embedded data names and reports the rest, instead of refusing the file", () => {
    const fields = Array.from({ length: 205 }, (_, index) => ({ Field: `field_${index + 1}` }));
    const survey = readQsf(
      minimalQsf([
        sq("QID1", { QuestionText: "Hi ${e://Field/piped_extra}" }),
        bl(["QID1"]),
        fl([
          { Type: "EmbeddedData", EmbeddedData: fields },
          { Type: "Block", ID: "BL_1" },
        ]),
      ])
    );

    expect(survey.embeddedDataNames).toHaveLength(200);
    expect(survey.embeddedDataNames.at(-1)).toBe("field_200");
    expect(survey.issues).toContainEqual({
      code: "field_dropped",
      severity: "warning",
      params: { count: 6 },
    });
  });

  test("reads a language once per question, however many keys spell it: the first one wins", () => {
    const choices = Object.fromEntries(
      Array.from({ length: SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION }, (_, i) => [
        String(i + 1),
        { Display: `C${i}` },
      ])
    );
    // At the per-question cap, every key a variant of German, each with every choice translated.
    const language = Object.fromEntries(
      Array.from({ length: QSF_MAX_LANGUAGE_KEYS_PER_QUESTION }, (_, i) => [
        `${" ".repeat(i)}${i % 2 === 0 ? "DE" : "de"}`,
        {
          QuestionText: `Frage ${i}`,
          Choices: Object.fromEntries(Object.keys(choices).map((id) => [id, { Display: `Wahl ${i}` }])),
        },
      ])
    );

    const survey = readQsf(
      minimalQsf([
        sq("QID1", { QuestionType: "MC", Choices: choices, Language: language }),
        bl(["QID1"]),
        fl(),
      ])
    );

    expect(survey.languages).toEqual(["de-DE"]);
    const question = survey.questions.get("QID1");
    expect(survey.texts.get(question?.textKey ?? "")?.byLanguage.get("de-DE")).toBe("Frage 0");
    expect(survey.texts.get(question?.choices[0].key ?? "")?.byLanguage.get("de-DE")).toBe("Wahl 0");
  });

  test("ignores a message library reference as the end message", () => {
    const survey = readQsf(
      minimalQsf([sq("QID1"), bl(["QID1"]), fl(), { Element: "SO", Payload: { EOSMessage: "MS_abc123" } }])
    );

    expect(survey.endMessageKey).toBeNull();
  });

  describe("codes every refusal, so the dialog can tell an unreadable file from one past a limit", () => {
    const flowOf = (depth: number): unknown => {
      let nested: unknown = { Type: "Block", ID: "BL_1" };
      for (let level = 0; level < depth; level++) nested = { Type: "Group", Flow: [nested] };
      return nested;
    };

    test.each([
      ["not a Qualtrics export", { name: "Just JSON" }],
      ["two block lists", minimalQsf([sq("QID1"), bl(["QID1"]), bl(["QID1"]), fl()])],
      ["two flows", minimalQsf([sq("QID1"), bl(["QID1"]), fl(), fl()])],
      [
        "two option sets",
        minimalQsf([
          sq("QID1"),
          bl(["QID1"]),
          fl(),
          { Element: "SO", Payload: {} },
          { Element: "SO", Payload: {} },
        ]),
      ],
      ["two questions with one id", minimalQsf([sq("QID1"), sq("QID1"), bl(["QID1"]), fl()])],
      ["no question in the flow", minimalQsf([sq("QID1"), bl(["QID1"]), fl([])])],
    ])("%s: qsf_not_recognized", (_case, qsf) => {
      const { invalidParams } = readError(qsf);

      expect(invalidParams.length).toBeGreaterThan(0);
      expect(invalidParams.every((param) => param.code === "qsf_not_recognized")).toBe(true);
    });

    test.each([
      ["flow_depth", minimalQsf([sq("QID1"), bl(["QID1"]), fl([flowOf(65)])])],
      ["questions", loadQsfFixture("over-limit.qsf")],
      [
        "languages",
        minimalQsf([
          sq("QID1", {
            Language: Object.fromEntries(
              ["AR", "BG", "CS", "DA", "DE", "EL", "ES", "ET", "FI", "FR", "HE", "HI", "HR", "HU"].flatMap(
                (code) =>
                  ["", "-AT", "-CH", "-BE"].map((region) => [`${code}${region}`, { QuestionText: "x" }])
              )
            ),
          }),
          bl(["QID1"]),
          fl(),
        ]),
      ],
      [
        "flow_nodes",
        minimalQsf([
          sq("QID1"),
          bl(["QID1"]),
          fl([{ Type: "Group", Flow: Array.from({ length: 2_001 }, () => ({ Type: "EndSurvey" })) }]),
        ]),
      ],
    ])("past the %s limit: qsf_limit_exceeded, naming it", (limit, qsf) => {
      const error = readError(qsf);
      expect(error.invalidParams).toEqual([
        expect.objectContaining({ code: "qsf_limit_exceeded", identifier: limit }),
      ]);
      // It is a Qualtrics export, so the refusal doesn't say it isn't one.
      expect(error.message).toBe("The file is past one of the import's limits.");
    });
  });
});

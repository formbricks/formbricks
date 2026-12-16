import { describe, expect, test } from "vitest";
import { SurveyImportInputError } from "../core/errors";
import { OBJECT_MEMBER_NAMES } from "../core/id-registry";
import { SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION, SURVEY_IMPORT_MAX_TEXT_CHARS } from "../limits";
import { loadQsfFixture } from "./__fixtures__/load-fixture";
import { buildRecodedQsf } from "./__fixtures__/question-codes";
import { normalizeQualtricsLanguageCode } from "./language-codes";
import {
  QSF_MAX_BLOCKS,
  QSF_MAX_EMBEDDED_DATA_FIELDS,
  QSF_MAX_LANGUAGE_KEYS,
  QSF_MAX_LANGUAGE_KEYS_PER_QUESTION,
  QSF_MAX_MARKUP_TEXTS,
  QSF_MAX_TEXTS,
} from "./limits";
import { readQsf } from "./read-qsf";

const readError = (qsf: Record<string, unknown>): SurveyImportInputError => {
  try {
    readQsf(qsf);
  } catch (error) {
    if (error instanceof SurveyImportInputError) return error;
    throw error;
  }
  throw new Error("readQsf did not refuse the file");
};

const minimalQsf = (elements: unknown[], entry: Record<string, unknown> = {}) => ({
  SurveyEntry: { SurveyName: "Minimal", SurveyLanguage: "EN", ...entry },
  SurveyElements: elements,
});

const sq = (qid: string, payload: Record<string, unknown> = {}) => ({
  Element: "SQ",
  PrimaryAttribute: qid,
  Payload: { QuestionText: `Text of ${qid}`, QuestionType: "TE", Selector: "SL", ...payload },
});

const bl = (refs: string[]) => ({
  Element: "BL",
  Payload: [
    {
      ID: "BL_1",
      Type: "Default",
      BlockElements: refs.map((ref) => ({ Type: "Question", QuestionID: ref })),
    },
  ],
});

const fl = (flow: unknown[] = [{ Type: "Block", ID: "BL_1" }]) => ({
  Element: "FL",
  Payload: { Flow: flow },
});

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

  describe("refuses a file it cannot read with a 422 naming where", () => {
    test("anything that is not a Qualtrics export", () => {
      expect(readError(loadQsfFixture("not-a-qsf.json")).invalidParams.map((param) => param.name)).toEqual([
        "file.SurveyEntry",
        "file.SurveyElements",
      ]);
    });

    test("an export with no question in its flow", () => {
      expect(readError(minimalQsf([sq("QID1"), bl(["QID1"]), fl([])])).invalidParams).toEqual([
        {
          name: "file.SurveyElements",
          reason: "The survey has no questions in its survey flow",
          code: "qsf_not_recognized",
        },
      ]);
    });

    test("a flow nested deeper than 64 levels, without recursing into it", () => {
      expect(readError(loadQsfFixture("deep-flow.qsf")).invalidParams[0]).toEqual({
        name: "file.SurveyElements.2.Payload.Flow",
        reason: "The survey flow is nested deeper than 64 levels",
        code: "qsf_limit_exceeded",
        identifier: "flow_depth",
      });
    });

    test("more questions than the import takes", () => {
      expect(readError(loadQsfFixture("over-limit.qsf")).invalidParams[0].reason).toContain(
        "more than 200 questions"
      );
    });

    test("more choices on one question than the import takes", () => {
      const choices = Object.fromEntries(
        Array.from({ length: SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION + 1 }, (_, i) => [
          String(i + 1),
          { Display: `C${i}` },
        ])
      );
      const error = readError(
        minimalQsf([sq("QID1", { QuestionType: "MC", Choices: choices }), bl(["QID1"]), fl()])
      );

      expect(error.invalidParams[0]).toEqual({
        name: "file.SurveyElements.0.Payload.Choices",
        reason: `A question has more than ${SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION} choices`,
        code: "qsf_limit_exceeded",
        identifier: "options",
      });
    });

    test("more languages than a survey can have", () => {
      const codes = ["AR", "BG", "CS", "DA", "DE", "EL", "ES", "ET", "FI", "FR", "HE", "HI", "HR", "HU"];
      const regions = ["", "-AT", "-CH", "-BE"];
      const language = Object.fromEntries(
        codes.flatMap((code) => regions.map((region) => [`${code}${region}`, { QuestionText: "x" }]))
      );
      const error = readError(minimalQsf([sq("QID1", { Language: language }), bl(["QID1"]), fl()]));

      expect(error.invalidParams[0].reason).toContain("more than 50 languages");
    });

    test("more Language keys on one question than an export has, counted before any is read", () => {
      const language = Object.fromEntries(
        Array.from({ length: QSF_MAX_LANGUAGE_KEYS_PER_QUESTION + 1 }, (_, i) => [
          `${" ".repeat(i)}DE`,
          { QuestionText: "x" },
        ])
      );

      expect(
        readError(minimalQsf([sq("QID1", { Language: language }), bl(["QID1"]), fl()])).invalidParams
      ).toEqual([
        {
          name: "file.SurveyElements.0.Payload.Language",
          reason: `A question has more than ${QSF_MAX_LANGUAGE_KEYS_PER_QUESTION} translations`,
          code: "qsf_limit_exceeded",
          identifier: "language_keys",
        },
      ]);
    });

    test("more Language keys in the whole file than an export has", () => {
      const perQuestion = 60;
      const count = Math.ceil(QSF_MAX_LANGUAGE_KEYS / perQuestion) + 1;
      const refs = Array.from({ length: count }, (_, i) => `QID${i + 1}`);
      const language = Object.fromEntries(
        Array.from({ length: perQuestion }, (_, i) => [`${" ".repeat(i)}DE`, { QuestionText: "x" }])
      );

      const error = readError(
        minimalQsf([...refs.map((ref) => sq(ref, { Language: language })), bl(refs), fl()])
      );

      expect(error.invalidParams[0]).toEqual({
        name: "file.SurveyElements",
        reason: `The survey has more than ${QSF_MAX_LANGUAGE_KEYS} translations`,
        code: "qsf_limit_exceeded",
        identifier: "language_keys",
      });
    });

    test("more blocks than a survey has", () => {
      const blocks = Object.fromEntries(
        Array.from({ length: QSF_MAX_BLOCKS + 1 }, (_, i) => [
          String(i),
          { ID: `BL_${i}`, BlockElements: [] },
        ])
      );

      expect(
        readError(minimalQsf([sq("QID1"), { Element: "BL", Payload: blocks }, fl()])).invalidParams[0]
      ).toEqual({
        name: "file.SurveyElements.1.Payload",
        reason: `The survey has more than ${QSF_MAX_BLOCKS} blocks`,
        code: "qsf_limit_exceeded",
        identifier: "blocks",
      });
    });

    test("more block entries than a survey's questions and page breaks", () => {
      const pageBreaks = Array.from({ length: 1_000 }, () => ({ Type: "Page Break" }));
      const blocks = Array.from({ length: 11 }, (_, i) => ({ ID: `BL_${i}`, BlockElements: pageBreaks }));

      expect(
        readError(minimalQsf([sq("QID1"), { Element: "BL", Payload: blocks }, fl()])).invalidParams[0].reason
      ).toContain("more than 10000 questions and page breaks");
    });

    test("more embedded data fields in the flow than any survey sets", () => {
      const fields = Array.from({ length: 1_000 }, (_, i) => ({ Field: "same" + String(i % 3) }));
      const flow = [
        ...Array.from({ length: QSF_MAX_EMBEDDED_DATA_FIELDS / 1_000 + 1 }, () => ({
          Type: "EmbeddedData",
          EmbeddedData: fields,
        })),
        { Type: "Block", ID: "BL_1" },
      ];

      expect(readError(minimalQsf([sq("QID1"), bl(["QID1"]), fl(flow)])).invalidParams[0]).toEqual({
        name: "file.SurveyElements",
        reason: `The survey has more than ${QSF_MAX_EMBEDDED_DATA_FIELDS} embedded data fields`,
        code: "qsf_limit_exceeded",
        identifier: "embedded_data",
      });
    });

    test("more embedded data names piped into texts than any survey has", () => {
      // Spread over questions, each text under the length the reader scans.
      const perText = 2_000;
      const count = Math.ceil((QSF_MAX_EMBEDDED_DATA_FIELDS + 1) / perText);
      const refs = Array.from({ length: count }, (_, i) => `QID${i + 1}`);
      const text = (question: number) =>
        Array.from({ length: perText }, (_, i) => `\${e://Field/f${question}_${i}}`).join(" ");

      expect(
        readError(minimalQsf([...refs.map((ref, i) => sq(ref, { QuestionText: text(i) })), bl(refs), fl()]))
          .invalidParams[0].reason
      ).toContain("embedded data fields");
    });

    test("never scans a text past the length the sanitizer takes for piped text", () => {
      const text = `\${e://Field/hidden_in_a_long_text} ${"x".repeat(SURVEY_IMPORT_MAX_TEXT_CHARS)}`;

      const survey = readQsf(minimalQsf([sq("QID1", { QuestionText: text }), bl(["QID1"]), fl()]));

      expect(survey.embeddedDataNames).toEqual([]);
    });

    describe("more texts across all languages than the import sanitizes", () => {
      // Distinct survey languages, as Qualtrics codes, from what the reader itself makes of them.
      const codes = ["AR", "BG", "CS", "DA", "DE", "EL", "ES", "ET", "FI", "FR", "HE", "HI", "HR", "HU"];
      const translationCodes = (count: number): string[] => {
        const seen = new Map<string, string>();
        for (const region of ["", "-AT", "-CH", "-BE", "-US", "-GB"]) {
          for (const code of codes) {
            const normalized = normalizeQualtricsLanguageCode(`${code}${region}`);
            if (normalized && normalized !== "en-US" && !seen.has(normalized))
              seen.set(normalized, code + region);
          }
        }
        const found = [...seen.values()].slice(0, count);
        if (found.length < count) throw new Error("not enough distinct languages");
        return found;
      };

      /**
       * Questions with `optionCounts[i]` options each, every text translated into `languages`, in
       * `blocks` blocks. `markup` wraps every question text, option and block name in markup.
       */
      const build = (shape: {
        optionCounts: number[];
        languages: number;
        blocks: number;
        markup?: boolean;
        endMessage?: string;
      }) => {
        const wrap = (text: string) => (shape.markup ? `<b>${text}</b>` : text);
        const languages = translationCodes(shape.languages);
        const questions = shape.optionCounts.map((count, q) => {
          const ids = Array.from({ length: count }, (_, i) => String(i + 1));
          const choices = Object.fromEntries(ids.map((id) => [id, { Display: wrap(`Q${q} C${id}`) }]));
          const language = Object.fromEntries(
            languages.map((code) => [code, { QuestionText: wrap(`${code} ${q}`), Choices: choices }])
          );
          return sq(`QID${q + 1}`, {
            QuestionText: wrap(`Question ${q}`),
            QuestionType: "MC",
            Choices: choices,
            Language: language,
          });
        });
        const refs = questions.map((_, q) => `QID${q + 1}`);
        const blocks = Array.from({ length: shape.blocks }, (_, b) => ({
          ID: `BL_${b}`,
          Description: wrap(`Block ${b}`),
          BlockElements: refs
            .filter((_, q) => q % shape.blocks === b)
            .map((ref) => ({ Type: "Question", QuestionID: ref })),
        }));
        return minimalQsf([
          ...questions,
          { Element: "BL", Payload: blocks },
          fl(blocks.map((block) => ({ Type: "Block", ID: block.ID }))),
          ...(shape.endMessage ? [{ Element: "SO", Payload: { EOSMessage: shape.endMessage } }] : []),
        ]);
      };
      const countTexts = (survey: ReturnType<typeof readQsf>) =>
        [...survey.texts.values()].reduce((count, text) => count + text.byLanguage.size, 0);
      const refused = (cap: number, kind: string) => [
        {
          name: "file.SurveyElements",
          reason: `The survey has more than ${cap} ${kind} across its languages`,
          code: "qsf_limit_exceeded",
          identifier: kind === "texts" ? "texts" : "formatted_texts",
        },
      ];

      test("reads a large plain survey in 40 languages: plain texts cost the sanitizer no parse", () => {
        // 150 questions of 8 options in 40 languages: 54,000 texts, past the formatted-text limit.
        const survey = readQsf(build({ optionCounts: Array(150).fill(8), languages: 39, blocks: 30 }));

        expect(survey.languages).toHaveLength(39);
        expect(countTexts(survey)).toBe(150 * 9 * 40 + 30);
        expect(countTexts(survey)).toBeGreaterThan(QSF_MAX_MARKUP_TEXTS);
      });

      test("refuses the same survey with markup in every text", () => {
        expect(
          readError(build({ optionCounts: Array(150).fill(8), languages: 39, blocks: 30, markup: true }))
            .invalidParams
        ).toEqual(refused(QSF_MAX_MARKUP_TEXTS, "formatted texts"));
      });

      // 10 formatted block names, and 10 languages of formatted questions whose text and options make
      // 4,999 texts a language: 10 + 10 × 4,999 = 50,000 formatted texts, exactly the limit.
      const atMarkupLimit = {
        optionCounts: [...Array(24).fill(199), 198],
        languages: 9,
        blocks: 10,
        markup: true,
      };

      test("reads a survey at the formatted-text limit, and one plain text more", () => {
        const survey = readQsf(build({ ...atMarkupLimit, endMessage: "Thanks" }));

        expect(countTexts(survey)).toBe(QSF_MAX_MARKUP_TEXTS + 1);
      });

      test("refuses one formatted text past it", () => {
        expect(readError(build({ ...atMarkupLimit, endMessage: "<p>Thanks</p>" })).invalidParams).toEqual(
          refused(QSF_MAX_MARKUP_TEXTS, "formatted texts")
        );
      });

      // 50 block names, and 50 languages of 200 questions whose text and options make 3,999 texts a
      // language: 50 + 50 × 3,999 = 200,000 texts, exactly the limit.
      const atTextLimit = { optionCounts: [...Array(199).fill(19), 18], languages: 49, blocks: 50 };

      test("reads a survey at the limit on texts of any kind", () => {
        expect(countTexts(readQsf(build(atTextLimit)))).toBe(QSF_MAX_TEXTS);
      });

      test("refuses one text past it", () => {
        expect(readError(build({ ...atTextLimit, endMessage: "Thanks" })).invalidParams).toEqual(
          refused(QSF_MAX_TEXTS, "texts")
        );
      });
    });

    test.each([
      ["two block lists", [sq("QID1"), bl(["QID1"]), bl(["QID1"]), fl()], "file.SurveyElements.2"],
      ["two flows", [sq("QID1"), bl(["QID1"]), fl(), fl()], "file.SurveyElements.3"],
      ["two questions with one id", [sq("QID1"), sq("QID1"), bl(["QID1"]), fl()], "file.SurveyElements.1"],
    ])("%s", (_case, elements, name) => {
      expect(readError(minimalQsf(elements)).invalidParams[0].name).toBe(name);
    });
  });

  describe("a file naming things after Object.prototype members", () => {
    test("is read without polluting Object.prototype, and refuses the names it cannot use", () => {
      const before = Object.getOwnPropertyNames(Object.prototype).sort();
      const qsf = loadQsfFixture("pollution.qsf");

      const survey = readQsf(qsf);

      expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(before);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();

      // `__proto__` and `constructor` as question ids are refused with a line each.
      expect([...survey.questions.keys()]).toEqual(["QID1", "QID2", "QID3", "QID4"]);
      expect(survey.issues.filter((issue) => issue.code === "question_skipped")).toHaveLength(2);
      // So are the two choice ids, while the real choices keep their order.
      const qid1 = survey.questions.get("QID1");
      expect(qid1?.choices.map((choice) => survey.texts.get(choice.key)?.byLanguage.get("en-US"))).toEqual([
        "Yes",
        "No",
      ]);
      expect(survey.issues.filter((issue) => issue.code === "choice_dropped")).toHaveLength(2);
      // And the language codes: no translation is kept under them, the real one is.
      expect(survey.languages).toEqual(["de-DE"]);
      expect(survey.issues).toContainEqual({ code: "language_skipped", severity: "warning" });
    });

    test("never turns one into a text key or a language", () => {
      const survey = readQsf(loadQsfFixture("pollution.qsf"));
      const keys = [...survey.texts.keys()];
      const languages = [survey.defaultLanguage, ...survey.languages];

      for (const name of [...keys, ...languages]) {
        expect(OBJECT_MEMBER_NAMES.has(name.toLowerCase())).toBe(false);
      }
      expect(keys.every((key) => /^[tcabs]\d+$/.test(key))).toBe(true);
    });
  });
});

describe("readQsf: RecodeValues (ENG-8078)", () => {
  test("reads each option's recode by its Qualtrics id: a matrix's scale points, any other question's choices", () => {
    const survey = readQsf(JSON.parse(JSON.stringify(buildRecodedQsf())) as Record<string, unknown>);
    const recodes = (ref: string, list: "choices" | "answers") =>
      survey.questions.get(ref)?.[list].map((option) => option.recode);

    // Ids 1, 2, 4, 5, 6: keyed by id, so the gap does not shift any value.
    expect(recodes("QID1", "choices")).toEqual(["1", "2", "4", "-99", "99"]);
    expect(recodes("QID4", "answers")).toEqual(["5", "3", "1"]);
    expect(recodes("QID4", "choices")).toEqual([undefined, undefined]);
  });

  test("reads only the file's own recodes, cut short, and none that is blank or not a string or a number", () => {
    const qsf = buildRecodedQsf();
    const elements = qsf.SurveyElements as { Payload?: Record<string, unknown> }[];
    const payload = elements[0].Payload as Record<string, unknown>;
    payload.RecodeValues = { "1": { nested: true }, "2": 7, "4": "x".repeat(500), "5": "  " };

    const survey = readQsf(JSON.parse(JSON.stringify(qsf)) as Record<string, unknown>);

    expect(survey.questions.get("QID1")?.choices.map((option) => option.recode)).toEqual([
      undefined,
      "7",
      "x".repeat(64),
      undefined,
      undefined,
    ]);
  });
});

import { describe, expect, test } from "vitest";
import { describeFieldProblemTarget, getFieldProblemTarget, readSurveyOfFile } from "./field-problem-target";

// Sentinel ids: a user must never see these outside the technical details.
const QUESTION_ID = "clquestionsentinel000001";
const OPTION_ID = "cloptionsentinel00000001";

const survey = () => ({
  defaultLanguage: "en-US",
  blocks: [
    {
      elements: [
        { id: "intro", type: "openText", headline: { "en-US": "Your name?", "de-DE": "Dein Name?" } },
      ],
    },
    {
      elements: [
        // The headline the user removed from the file.
        { id: QUESTION_ID, type: "multipleChoiceMulti", choices: [] },
        {
          id: "upd_pick",
          type: "multipleChoiceSingle",
          headline: { "en-US": "<p>Pick a <b>plan</b></p>", "de-DE": "<p>Wähle einen <b>Plan</b></p>" },
          choices: [
            { id: "p_basic", label: { "en-US": "Basic", "de-DE": "Basis" } },
            { id: OPTION_ID, label: { "en-US": "Free" } },
          ],
        },
      ],
    },
  ],
});

describe("getFieldProblemTarget", () => {
  test("names a question with no headline by its position across blocks", () => {
    expect(getFieldProblemTarget("file.survey.blocks.1.elements.0.headline", survey(), "de-DE")).toEqual({
      question: { text: null, position: 2 },
      option: null,
    });
  });

  test("names an option and its question by their text in the user's language, without markup", () => {
    expect(
      getFieldProblemTarget("survey.blocks.1.elements.1.choices.0.label.de-DE", survey(), "de-DE")
    ).toEqual({
      question: { text: "Wähle einen Plan", position: 3 },
      option: { text: "Basis", position: 1 },
    });
  });

  test("falls back to the survey's default language when the user's has no text", () => {
    expect(getFieldProblemTarget("survey.blocks.1.elements.1.choices.1.label", survey(), "de-DE")).toEqual({
      question: { text: "Wähle einen Plan", position: 3 },
      option: { text: "Free", position: 2 },
    });
  });

  test("matches the user's language by its base when the survey's code differs in region", () => {
    expect(getFieldProblemTarget("survey.blocks.0.elements.0", survey(), "de")).toEqual({
      question: { text: "Dein Name?", position: 1 },
      option: null,
    });
  });

  test("names nothing for a path outside the questions, a missing question, or no survey", () => {
    expect(getFieldProblemTarget("survey.endings.0.headline", survey(), "en-US")).toBeNull();
    expect(getFieldProblemTarget("survey.blocks.5.elements.0.headline", survey(), "en-US")).toBeNull();
    expect(getFieldProblemTarget("survey.blocks.0.elements.0.headline", null, "en-US")).toBeNull();
    expect(getFieldProblemTarget("R5 (en-US)", survey(), "en-US")).toBeNull();
  });

  test("names the question alone when the option index is past its list", () => {
    expect(getFieldProblemTarget("survey.blocks.1.elements.1.choices.9.label", survey(), "en-US")).toEqual({
      question: { text: "Pick a plan", position: 3 },
      option: null,
    });
  });
});

// A German UI: every key renders as `de:<key>` with its interpolations, so a test can tell a translated
// string from the server's English.
const t = (key: string, options?: Record<string, unknown>) =>
  options ? `de:${key.split(".").at(-1)} ${JSON.stringify(options)}` : `de:${key}`;

describe("describeFieldProblemTarget", () => {
  test("names a question without text by its number, never by the id the server's reason carries", () => {
    const shown = describeFieldProblemTarget(
      "file.survey.blocks.1.elements.0.headline",
      survey(),
      "de-DE",
      t
    );
    expect(shown).toBe('de:question_numbered {"position":2}');
    expect(shown).not.toContain(QUESTION_ID);
  });

  test("names a published option and its question by their text in the user's language", () => {
    const shown = describeFieldProblemTarget(
      "survey.blocks.1.elements.1.choices.0.label.en-US",
      survey(),
      "de-DE",
      t
    );
    expect(shown).toBe('de:question_named {"text":"Wähle einen Plan"} › de:option_named {"text":"Basis"}');
  });

  test("names an option without text by its position", () => {
    const withBlankOption = {
      defaultLanguage: "en-US",
      blocks: [
        {
          elements: [
            {
              id: "upd_pick",
              headline: { "de-DE": "Wähle einen Plan" },
              choices: [{ id: OPTION_ID, label: { "en-US": " " } }],
            },
          ],
        },
      ],
    };
    expect(
      describeFieldProblemTarget("survey.blocks.0.elements.0.choices.0.label", withBlankOption, "de-DE", t)
    ).toBe('de:question_named {"text":"Wähle einen Plan"} › de:option_numbered {"position":1}');
  });

  test("names an Excel export's refusal by the sheet row it was renamed to", () => {
    expect(describeFieldProblemTarget("R5 (en-US)", survey(), "de-DE", t)).toBe('de:row_n {"n":5} (en-US)');
    expect(describeFieldProblemTarget("R12", null, "de-DE", t)).toBe('de:row_n {"n":12}');
  });

  test("names nothing where the path leads to no question, so the dialog shows only what is wrong", () => {
    expect(describeFieldProblemTarget("file.survey.whatever", survey(), "de-DE", t)).toBeNull();
    expect(describeFieldProblemTarget("file.survey.blocks.0.elements.0", undefined, "de-DE", t)).toBeNull();
  });
});

describe("readSurveyOfFile", () => {
  test("reads the survey of a Formbricks file", async () => {
    const file = new File([JSON.stringify({ formbricks: {}, survey: survey() })], "survey.json");
    await expect(readSurveyOfFile(file)).resolves.toEqual(survey());
  });

  test("reads no survey from a file that is not JSON, has none, or is past the import's size cap", async () => {
    await expect(readSurveyOfFile(new File(["{broken"], "survey.json"))).resolves.toBeNull();
    await expect(readSurveyOfFile(new File(['{"survey":[]}'], "survey.json"))).resolves.toBeNull();
    // A file with a survey, so only the cap can make the read come back empty.
    const huge = new File(['{"survey":{}}'], "survey.json");
    Object.defineProperty(huge, "size", { value: 15 * 1024 * 1024 + 1 });
    await expect(readSurveyOfFile(huge)).resolves.toBeNull();
  });
});

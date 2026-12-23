import { normalizeQualtricsLanguageCode } from "../language-codes";

/**
 * A hostile file: one question with 200 choices and 200 answers, and `variants` `Language` keys that
 * all spell German — `de`, `DE`, ` de`, `\tDe`, … — each with an empty translation of both lists. Case
 * and whitespace variants normalize to one language, so the language cap never fired on them, and
 * every key used to be checked against every choice and answer: ~9 s at 390,000 keys.
 *
 * The `Language` object comes back behind a Proxy that counts how the reader reaches it: `ownKeys`, one
 * listing of its keys, and `get`, one read of a key's value. It has no `getOwnPropertyDescriptor`
 * trap, so the enumerability check `Object.keys` makes on each key, and `Object.hasOwn`, are not
 * counted: those are V8 listing the keys, not the reader reading them.
 */
function buildLanguageVariantsQsf(variants: number) {
  const options = Object.fromEntries(
    Array.from({ length: 200 }, (_, i) => [String(i + 1), { Display: `Option ${i + 1}` }])
  );
  const language: Record<string, unknown> = {};
  const spellings = ["de", "dE", "De", "DE"];
  const space = [" ", "\t", "\n", "\r"];
  for (let index = 0; index * spellings.length < variants; index++) {
    // `index` in base 4, written in whitespace, before each spelling: every key distinct.
    let prefix = "";
    for (let rest = index; rest > 0; rest = Math.floor(rest / 4)) prefix += space[rest % 4];
    for (const spelling of spellings) language[`${prefix}${spelling}`] = { Choices: {}, Answers: {} };
  }
  const reads = { ownKeys: 0, get: 0 };
  const countedLanguage = new Proxy(language, {
    ownKeys: (target) => {
      reads.ownKeys += 1;
      return Reflect.ownKeys(target);
    },
    get: (target, key, receiver): unknown => {
      reads.get += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  const qsf = {
    SurveyEntry: { SurveyName: "Variants", SurveyLanguage: "EN" },
    SurveyElements: [
      {
        Element: "SQ",
        PrimaryAttribute: "QID1",
        Payload: {
          QuestionText: "Rate each",
          QuestionType: "Matrix",
          Selector: "Likert",
          Choices: options,
          Answers: options,
          Language: countedLanguage,
        },
      },
      { Element: "BL", Payload: [{ ID: "BL_1", BlockElements: [{ Type: "Question", QuestionID: "QID1" }] }] },
      { Element: "FL", Payload: { Flow: [{ Type: "Block", ID: "BL_1" }] } },
    ],
  };
  return { qsf, reads, countedLanguage, firstKey: spellings[0] };
}

/** 49 Qualtrics codes for distinct survey languages, from what the reader makes of them. */
const translationCodes = (): string[] => {
  const seen = new Map<string, string>();
  for (const region of ["", "-AT", "-CH", "-BE", "-US", "-GB"]) {
    for (const code of ["AR", "BG", "CS", "DA", "DE", "EL", "ES", "ET", "FI", "FR", "HE", "HI", "HR", "HU"]) {
      const normalized = normalizeQualtricsLanguageCode(`${code}${region}`);
      if (normalized && normalized !== "en-US" && !seen.has(normalized))
        seen.set(normalized, `${code}${region}`);
    }
  }
  return [...seen.values()].slice(0, 49);
};

/** `questions` multiple choice questions of `options` options, on pages of 10, in `languages`. */
const buildQsf = (shape: { questions: number; options: number; languages: string[]; textChars: number }) => {
  const pad = "x".repeat(shape.textChars);
  const refs = Array.from({ length: shape.questions }, (_, q) => `QID${q + 1}`);
  const elements = refs.map((ref, q) => {
    const choices = Object.fromEntries(
      Array.from({ length: shape.options }, (_, i) => [String(i + 1), { Display: `Option ${i + 1} of ${q}` }])
    );
    const language = Object.fromEntries(
      shape.languages.map((code) => [
        code,
        { QuestionText: `${code} question ${q} ${pad}`, Choices: choices },
      ])
    );
    return {
      Element: "SQ",
      PrimaryAttribute: ref,
      Payload: {
        QuestionText: `Question ${q} ${pad}`,
        DataExportTag: `Q${q + 1}`,
        QuestionType: "MC",
        Selector: "SAVR",
        Choices: choices,
        Language: language,
      },
    };
  });
  const blocks = Array.from({ length: Math.ceil(shape.questions / 10) }, (_, b) => ({
    ID: `BL_${b}`,
    Description: `Block ${b}`,
    BlockElements: refs.slice(b * 10, b * 10 + 10).map((ref) => ({ Type: "Question", QuestionID: ref })),
  }));
  return {
    SurveyEntry: { SurveyName: "Large", SurveyLanguage: "EN" },
    SurveyElements: [
      ...elements,
      { Element: "BL", Payload: blocks },
      { Element: "FL", Payload: { Flow: blocks.map((block) => ({ Type: "Block", ID: block.ID })) } },
    ],
  };
};

export { buildLanguageVariantsQsf, translationCodes, buildQsf };

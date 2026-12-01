import { docx, p } from "./docx-builders";
import type { TRecordedDocumentPlan } from "./recorded-plans";

/**
 * A Word questionnaire of eight questions, three of which the import cannot map (ENG-7429): `Q4` asks for
 * a drawing and `B4` for a click on a picture, which the AI skips, and `Q7`'s plan is still wrong on the
 * retry. Each paragraph is one line of the file, `P1` to `P9`; `P1` is the title.
 */
export const SKIPPED_QUESTIONS_PARAGRAPHS = [
  "Store visit questionnaire",
  "Q1. How often do you visit our store?",
  "Q2. What did you buy today?",
  "Q3. How did you hear about us?",
  "Q4. Please draw the route you took through the store on the floor plan below.",
  "Q5. What could we do better?",
  "B4) Click on the shelf where you first looked for your product.",
  "Q7. Pick the picture that best matches your mood today.",
  "Q8. Anything else you would like to tell us?",
] as const;

export const skippedQuestionsDocx = (): Uint8Array<ArrayBuffer> =>
  docx({ body: SKIPPED_QUESTIONS_PARAGRAPHS.map((text) => p(text)).join("") });

/** An open question on paragraph `n`, its headline the text after the paragraph's label. */
const openText = (n: number, headline: string) => ({
  ref: `P${n}`,
  kind: "openText",
  idCell: null,
  sectionCell: null,
  required: false,
  headline: [{ language: "en-US", cell: `P${n}`, text: headline }],
  subheader: [],
  options: [],
  columns: [],
  lowerLabel: [],
  upperLabel: [],
  dropdown: false,
  inputType: "text",
  scale: null,
  range: null,
  format: null,
  rules: [],
  logicNotes: [],
});

/**
 * What the model answers for the file: five open questions, `Q4` and `B4` skipped, and `Q7` planned as a
 * kind a document import cannot build, on the first call and on the retry.
 */
export const SKIPPED_QUESTIONS_PLAN: TRecordedDocumentPlan = {
  defaultLanguage: "en-US",
  languages: ["en-US"],
  titleCell: "P1",
  questions: [
    openText(2, "How often do you visit our store?"),
    openText(3, "What did you buy today?"),
    openText(4, "How did you hear about us?"),
    openText(6, "What could we do better?"),
    { ...openText(8, "Pick the picture that best matches your mood today."), kind: "pictureSelection" },
    openText(9, "Anything else you would like to tell us?"),
  ],
  skipped: [
    { ref: "P5", reason: "Formbricks has no drawing question." },
    { ref: "P7", reason: "Formbricks has no heat map question." },
  ],
};

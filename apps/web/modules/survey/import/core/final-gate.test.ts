import { describe, expect, test, vi } from "vitest";
import { getV3SurveyCreateInputInvalidParamsForDocument } from "@/app/api/v3/surveys/create-input";
import { prepareV3SurveyCreateInput } from "@/app/api/v3/surveys/prepare";
import type { TSurveyImportDraft } from "./draft";
import { checkImportDraft, checkImportDraftInSlices, elementsAtFault } from "./final-gate";

const draft = (elements: unknown[], extra: Partial<TSurveyImportDraft> = {}): TSurveyImportDraft =>
  ({
    workspaceId: "clxx1234567890123456789012",
    name: "Draft",
    type: "link",
    status: "draft",
    defaultLanguage: "en-US",
    languages: [{ code: "en-US", default: true, enabled: true }],
    blocks: [{ id: "clblock000000000000000001", name: "Block 1", elements }],
    endings: [],
    hiddenFields: { enabled: false, fieldIds: [] },
    ...extra,
  }) as TSurveyImportDraft;

const openText = (id: string, headline: string) => ({
  id,
  type: "openText",
  headline: { "en-US": headline },
  required: false,
  isDraft: true,
  inputType: "text",
  longAnswer: false,
  charLimit: { enabled: false },
});

const translatedDraft = (firstLabel: Record<string, string>) =>
  draft(
    [
      {
        id: "q1",
        type: "multipleChoiceSingle",
        headline: { "en-US": "Pick", "fr-FR": "Choisir" },
        required: false,
        isDraft: true,
        choices: [
          { id: "a", label: firstLabel },
          { id: "b", label: { "en-US": "Blue", "fr-FR": "Bleu" } },
        ],
        shuffleOption: "none",
        displayType: "list",
      },
    ],
    {
      languages: [
        { code: "en-US", default: true, enabled: true },
        { code: "fr-FR", default: false, enabled: true },
      ],
    }
  );

describe("checkImportDraft", () => {
  test("accepts a draft the create accepts", () => {
    expect(checkImportDraft(draft([openText("q1", "Hello")]))).toEqual([]);
  });

  test("accepts an empty choice translation in an enabled language on an import draft", async () => {
    const document = translatedDraft({ "en-US": "Red", "fr-FR": "" });

    expect(checkImportDraft(document)).toEqual([]);
    expect(await checkImportDraftInSlices(document, () => Promise.resolve())).toEqual([]);
  });

  test("still requires default text, locale keys and unique translated choices", () => {
    expect(checkImportDraft(translatedDraft({ "en-US": "", "fr-FR": "Rouge" }))).toMatchObject([
      { name: "blocks.0.elements.0.choices.0" },
    ]);
    expect(checkImportDraft(translatedDraft({ "en-US": "Red" }))).toMatchObject([
      { code: "missing_translation" },
    ]);
    expect(checkImportDraft(translatedDraft({ "en-US": "Red", "fr-FR": "Bleu" }))).toMatchObject([
      { name: "blocks.0.elements.0.choices" },
    ]);
  });

  test("keeps the regular v3 create check strict for the same draft", () => {
    const result = prepareV3SurveyCreateInput(translatedDraft({ "en-US": "Red", "fr-FR": "" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(getV3SurveyCreateInputInvalidParamsForDocument(result.document)).toMatchObject([
      { name: "blocks.0.elements.0.choices.0" },
    ]);
  });

  test("refuses duplicate choice labels, which the create's preparation alone lets through", () => {
    const document = draft([
      {
        id: "q1",
        type: "multipleChoiceSingle",
        headline: { "en-US": "Pick" },
        required: false,
        isDraft: true,
        choices: [
          { id: "a", label: { "en-US": "N/A" } },
          { id: "b", label: { "en-US": "N/A" } },
        ],
        shuffleOption: "none",
        displayType: "list",
      },
    ]);

    // What the create runs first passes; its later write-schema check would answer 422.
    expect(prepareV3SurveyCreateInput(document).ok).toBe(true);
    expect(checkImportDraft(document).map((param) => param.name)).toEqual(["blocks.0.elements.0.choices"]);
  });

  test("refuses a forward recall, which the create checks in skip mode", () => {
    const document = draft([openText("q1", "You said #recall:q2/fallback:...#"), openText("q2", "Second")]);

    expect(prepareV3SurveyCreateInput(document).ok).toBe(true);
    expect(checkImportDraft(document)).toEqual([
      expect.objectContaining({
        name: expect.stringMatching(/^blocks\.0\.elements\.0\./),
        code: "misordered_reference",
      }),
    ]);
  });

  test("refuses an empty headline, as the survey service does", () => {
    expect(checkImportDraft(draft([openText("q1", " ")])).length).toBeGreaterThan(0);
  });
});

describe("elementsAtFault", () => {
  test("maps each problem to its element", () => {
    expect(
      elementsAtFault([
        { name: "blocks.0.elements.1.choices", reason: "r" },
        { name: "blocks.2.elements.0", reason: "r" },
      ])
    ).toEqual([
      [0, 1],
      [2, 0],
    ]);
  });

  test("gives up when a problem is not about one element", () => {
    expect(
      elementsAtFault([
        { name: "blocks.0.elements.1.choices", reason: "r" },
        { name: "endings.0.label", reason: "r" },
      ])
    ).toBeNull();
    expect(elementsAtFault([{ name: "blocks.0.logic", reason: "r" }])).toBeNull();
  });
});

describe("checkImportDraftInSlices", () => {
  test("runs the same three checks, yielding between them", async () => {
    const between = vi.fn().mockResolvedValue(undefined);
    const document = draft([openText("q1", "Hello #recall:q2/fallback:...#"), openText("q2", "Later")]);

    expect(await checkImportDraftInSlices(draft([openText("q1", "Hello")]), between)).toEqual([]);
    expect(between).toHaveBeenCalledTimes(2);
    expect(await checkImportDraftInSlices(document, () => Promise.resolve())).toEqual(
      checkImportDraft(document)
    );
    expect(checkImportDraft(document)).not.toEqual([]);
  });
});

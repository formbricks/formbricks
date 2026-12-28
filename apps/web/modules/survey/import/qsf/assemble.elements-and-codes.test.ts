import { WORKSPACE_ID, assembleFixture, element, elements } from "./__mocks__/assemble-fixtures";
import { describe, expect, test } from "vitest";
import { validateSurveyCodes } from "@formbricks/types/surveys/codes";
import { callsOf } from "@/lib/__fixtures__/work";
import { checkImportDraft } from "../core/final-gate";
import type { TSurveyImportPipelineIssue } from "../core/report";
import { TAGGED_EXPORT_TAGS, buildRecodedQsf, buildTaggedQsf } from "./__fixtures__/question-codes";
import { recordedGenerate } from "./__fixtures__/recorded-plans";
import { planQsfImport } from "./ai-plan";
import { assembleQsfDraft, buildHiddenFields } from "./assemble";
import type { TQsfCheckedPlan } from "./plan-checks";
import type { TQsfQuestion } from "./qsf-model";
import { readQsf } from "./read-qsf";
import { sanitizeQsfTexts } from "./sanitize-text";

describe("assembleQsfDraft: Address", () => {
  test("builds an address form from the fields the plan maps, every other field hidden", async () => {
    const { document } = await assembleFixture("matrix-slider-ranking.qsf", {
      editPlan: (plan) => {
        // QID8 is a FORM question; mapped as an address, its first field is the city.
        const form = plan.questions.get("QID8");
        if (!form) throw new Error("QID8 is not planned");
        plan.questions.set("QID8", {
          ...form,
          type: "address",
          contactFields: [{ field: "city", key: form.contactFields[0].key }],
        });
      },
    });

    expect(element(document, "Q8")).toMatchObject({
      type: "address",
      city: { show: true, placeholder: { "en-US": "First name" } },
      addressLine1: { show: false, required: false, placeholder: { "en-US": "" } },
      country: { show: false },
    });
    expect(element(document, "Q8")).not.toHaveProperty("firstName");
    expect(checkImportDraft(document)).toEqual([]);
  });
});

describe("assembleQsfDraft: Form fields", () => {
  const FORM_FIELDS = [
    { key: "c11", inputType: "text" as const },
    { key: "c12", inputType: "url" as const },
  ];
  const asForm = (plan: TQsfCheckedPlan) => {
    const form = plan.questions.get("QID8");
    if (!form) throw new Error("QID8 is not planned");
    plan.questions.set("QID8", {
      ...form,
      type: "formFields",
      required: true,
      contactFields: [],
      formFields: FORM_FIELDS,
    });
  };

  test("builds one field per box, with its label, input type and the question's required setting", async () => {
    const { document } = await assembleFixture("matrix-slider-ranking.qsf", { editPlan: asForm });
    const form = element(document, "Q8");

    expect(form).toMatchObject({
      type: "formFields",
      fields: [
        { label: { "en-US": "First name" }, inputType: "text", required: true, code: "q8_1" },
        { label: { "en-US": "Last name" }, inputType: "url", required: true, code: "q8_2" },
      ],
    });
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("turns a pipe to one box of the form into a recall of that field, and drops one naming none", async () => {
    const { document, issues } = await assembleFixture("matrix-slider-ranking.qsf", {
      editPlan: asForm,
      editSurvey: (survey) => {
        const page = survey.pages.find(({ questionRefs }) => questionRefs.includes("QID8"));
        const form = survey.questions.get("QID8");
        if (!page || !form) throw new Error("QID8");
        // The form first, on a page of its own, so every other question comes later.
        page.questionRefs = page.questionRefs.filter((ref) => ref !== "QID8");
        survey.pages.unshift({ ...page, id: "p0", questionRefs: ["QID8"], logic: [] });
        form.pageId = "p0";
        const next = survey.questions.get(survey.pages[1].questionRefs[0]);
        const text = next && survey.texts.get(next.textKey);
        text?.byLanguage.set(
          "en-US",
          "Hi ${q://QID8/ChoiceTextEntryValue/2}, about ${q://QID8/ChoiceTextEntryValue}"
        );
      },
    });
    const form = element(document, "Q8");
    if (form.type !== "formFields") throw new Error("type");

    expect(document.blocks[1].elements[0].headline["en-US"]).toContain(
      `Hi #recall:${form.id}.${form.fields[1].id}/fallback:...#, about`
    );
    expect(issues).toContainEqual(
      expect.objectContaining({ code: "piped_text_removed", params: { count: 1 } })
    );
    expect(checkImportDraft(document)).toEqual([]);
  });
});

describe("assembleQsfDraft: Signature", () => {
  test("builds a Signature element that allows typing, required as Qualtrics forced it", async () => {
    const { document, issues } = await assembleFixture("signature.qsf");

    expect(element(document, "Q1")).toEqual({
      id: expect.any(String),
      type: "signature",
      code: "q1",
      headline: { "en-US": "Sign to confirm you accept the terms" },
      required: true,
      isDraft: true,
      allowTypedSignature: true,
    });
    expect(element(document, "Q2")).toMatchObject({ type: "signature", required: false });
    expect(issues.filter((issue) => issue.code === "question_skipped")).toEqual([]);
    expect(checkImportDraft(document)).toEqual([]);
  });
});

describe("buildHiddenFields", () => {
  const isSafeFieldId = (id: string) => /^[a-z][a-z0-9_]{0,63}$/.test(id);

  test("renames eleven long names sharing their first 56 characters, without spinning", () => {
    // Each is over 64 characters, so each is renamed from the same 56-character stem; the eleventh
    // needs `_field_10`, which used to make every candidate too long to accept.
    const names = Array.from({ length: 11 }, (_, index) => `${"a".repeat(56)}_${"x".repeat(10)}${index}`);
    let built: ReturnType<typeof buildHiddenFields> | undefined;
    const cuts = callsOf(String.prototype, "slice", () => {
      built = buildHiddenFields(names);
    });
    const { fieldIds = [], issues = [] } = built ?? {};

    // Each candidate cuts the stem once, and a name tries at most one more than the ids already taken.
    expect(cuts.length).toBeGreaterThan(names.length);
    expect(cuts.length).toBeLessThanOrEqual(names.length ** 2);
    expect(fieldIds.slice(0, 3)).toEqual([
      "a".repeat(56),
      `${"a".repeat(56)}_field`,
      `${"a".repeat(56)}_field_2`,
    ]);
    expect(fieldIds[10]).toBe(`${"a".repeat(55)}_field_10`);
    expect(new Set(fieldIds).size).toBe(11);
    expect(fieldIds.every(isSafeFieldId)).toBe(true);
    expect(issues).toHaveLength(11);
  });

  test("gives two hundred colliding names distinct, valid ids, checking each candidate once", () => {
    const names = Array.from({ length: 200 }, (_, index) => `${"Б".repeat(3)}${"b".repeat(70)}${index}`);
    let built: ReturnType<typeof buildHiddenFields> | undefined;
    const folded = callsOf(String.prototype, "toLowerCase", () => {
      built = buildHiddenFields(names);
    });
    const { fieldIds = [], idByName = new Map<string, string>() } = built ?? {};

    // About 200² / 2 candidates, each folded a few times. Compared with every id taken instead of looked up,
    // each would be folded up to 200 times.
    expect(folded.length).toBeGreaterThan(names.length);
    expect(folded.length).toBeLessThan(10 * names.length ** 2);
    expect(new Set(fieldIds.map((id) => id.toLowerCase())).size).toBe(200);
    expect(fieldIds.every(isSafeFieldId)).toBe(true);
    expect(names.every((name) => idByName.has(name))).toBe(true);
  });

  test("falls back to numbered field ids for names with nothing safe in them", () => {
    const { fieldIds } = buildHiddenFields(["Ωμέγα", "Привет", "field_2"]);

    expect(fieldIds).toEqual(["field_1", "field_2", "field_2_field"]);
  });
});

describe("assembleQsfDraft: question and answer codes from the file (ENG-8078)", () => {
  const PLAN_DEFAULTS = {
    choicesFrom: null,
    columnsFrom: null,
    contactFields: [],
    excludedKeys: [],
    format: null,
    inputType: null,
    labelKey: null,
    logicNotes: [],
    noneChoiceKey: null,
    otherChoiceKey: null,
    range: null,
    required: false,
    rowsFrom: null,
    scale: null,
  };

  /** What a model would plan for each question of the synthetic exports. */
  const planned = (question: TQsfQuestion): Record<string, unknown> => {
    switch (question.selector) {
      case "SAVR":
      case "MAVR":
        return {
          type: question.selector === "SAVR" ? "multipleChoiceSingle" : "multipleChoiceMulti",
          choicesFrom: "choices",
          otherChoiceKey: question.choices.find((choice) => choice.textEntry)?.key ?? null,
        };
      case "DND":
        return { type: "ranking", choicesFrom: "choices" };
      case "Likert":
        return { type: "matrix", rowsFrom: "choices", columnsFrom: "answers" };
      case "NPS":
        return { type: "nps" };
      default:
        return { type: "openText", inputType: "text" };
    }
  };

  const assembleBuilt = async (qsf: Record<string, unknown>) => {
    const survey = readQsf(JSON.parse(JSON.stringify(qsf)) as Record<string, unknown>);
    const texts = await sanitizeQsfTexts(survey, new AbortController().signal);
    const recorded = {
      questions: [...survey.questions.values()].map((question) => ({
        ...PLAN_DEFAULTS,
        ref: question.ref,
        ...planned(question),
      })),
      skipped: [],
      pages: [],
    };
    const { plan } = await planQsfImport({
      survey,
      texts,
      generate: recordedGenerate(recorded),
      signal: new AbortController().signal,
      deadline: performance.now() + 120_000,
    });
    const assembly = await assembleQsfDraft({
      survey,
      texts,
      plan,
      workspaceId: WORKSPACE_ID,
      name: "Codes (imported)",
      allowExternalUrls: false,
    });
    expect(checkImportDraft(assembly.document)).toEqual([]);
    return assembly;
  };

  const notKept = (issues: TSurveyImportPipelineIssue[]) =>
    issues.filter((issue) => issue.code === "code_not_kept");
  const codesOf = (options: unknown) => (options as { code?: string }[]).map((option) => option.code);

  test("export tags Q1, Q1a … Q1f, Q2 … Q8 become codes q1, q1a … q8; no Question ID is a tag", async () => {
    const { document, issues } = await assembleBuilt(buildTaggedQsf());

    const imported = elements(document);
    expect(imported.map((draft) => draft.code)).toEqual(TAGGED_EXPORT_TAGS.map((tag) => tag.toLowerCase()));
    const tags = new Set(TAGGED_EXPORT_TAGS.map((tag) => tag.toLowerCase()));
    expect(imported.filter((draft) => tags.has(draft.id.toLowerCase()))).toEqual([]);
    expect(notKept(issues)).toEqual([]);
  });

  test("removing Q1e and moving every later code down one still passes the code checks", async () => {
    const { document } = await assembleBuilt(buildTaggedQsf());

    const blocks = document.blocks.map((block) => {
      const kept = block.elements.filter((draft) => draft.code !== "q1e");
      // q1f takes q1e, q2 takes q1f, q3 takes q2, …: the codes in file order, one place earlier.
      return {
        ...block,
        elements: kept.map((draft, index) => ({ ...draft, code: TAGGED_EXPORT_TAGS[index].toLowerCase() })),
      };
    });
    expect(blocks[0].elements.map((draft) => draft.code)).toEqual(
      TAGGED_EXPORT_TAGS.slice(0, -1).map((tag) => tag.toLowerCase())
    );
    expect(validateSurveyCodes({ blocks })).toEqual([]);

    // With the tags as Question IDs, as imports gave them before, the same move is refused.
    const tagIds = blocks.map((block) => ({
      ...block,
      elements: block.elements.map((draft, index) => ({
        ...draft,
        id: TAGGED_EXPORT_TAGS.filter((tag) => tag !== "Q1e")[index],
      })),
    }));
    expect(validateSurveyCodes({ blocks: tagIds }).map((issue) => issue.kind)).toContain(
      "clashes_question_id"
    );
  });

  test("RecodeValues become answer codes; a -99 and a repeated value fall back and are reported", async () => {
    const { document, issues } = await assembleBuilt(buildRecodedQsf());
    const [single, multi, ranking, matrix, nps] = elements(document);

    if (single.type !== "multipleChoiceSingle" || multi.type !== "multipleChoiceMulti")
      throw new Error("types");
    if (ranking.type !== "ranking" || matrix.type !== "matrix") throw new Error("types");
    // Ids 1, 2, 4, 5 and Other: the gap does not matter, the Other keeps its 99, -99 gets the next number.
    expect(single.choices.map((choice) => [choice.id === "other", choice.code])).toEqual([
      [false, "1"],
      [false, "2"],
      [false, "4"],
      [false, "100"],
      [true, "99"],
    ]);
    expect(codesOf(multi.choices)).toEqual(["a", "7", "8"]);
    expect(codesOf(ranking.choices)).toEqual(["10", "20", "30"]);
    // A matrix's recodes are its scale points'; its statements keep the default codes.
    expect(codesOf(matrix.columns)).toEqual(["5", "3", "1"]);
    expect(codesOf(matrix.rows)).toEqual(["1", "2"]);
    expect(nps.type).toBe("nps");
    expect(elements(document).map((draft) => draft.code)).toEqual(["q1", "q2", "q3", "q4", "q5"]);

    expect(notKept(issues)).toEqual([
      {
        code: "code_not_kept",
        severity: "warning",
        questionTag: "Q1",
        questionRef: "QID1",
        params: { values: "-99", codes: "100" },
      },
      {
        code: "code_not_kept",
        severity: "warning",
        questionTag: "Q2",
        questionRef: "QID2",
        params: { values: "7", codes: "8" },
      },
    ]);
  });

  test("an export tag the file sets to the question's own QID is still its label", async () => {
    const { document, issues } = await assembleBuilt(buildTaggedQsf(["Q1", "QID2"]));

    expect(elements(document).map((draft) => draft.code)).toEqual(["q1", "qid2"]);
    expect(notKept(issues)).toEqual([]);
  });

  test("a repeated tag keeps its code on the first question; the second falls back and is reported", async () => {
    const { document, issues } = await assembleBuilt(buildTaggedQsf(["Q1", "q1", "Q2"]));

    expect(elements(document).map((draft) => draft.code)).toEqual(["q1", "q3", "q2"]);
    expect(notKept(issues)).toEqual([
      expect.objectContaining({ questionTag: "q1", params: { label: "q1", code: "q3", cause: "taken" } }),
    ]);
  });

  test("a tag that cleans into no valid code falls back and is reported; a question with no tag is not", async () => {
    const { document, issues } = await assembleBuilt(buildTaggedQsf(["Q1.a", "1. Age", "", "Q2 - b"]));

    // `q1_a` and `q2_b` are no `q<n>`, so the defaults start at q1.
    expect(elements(document).map((draft) => draft.code)).toEqual(["q1_a", "q1", "q2", "q2_b"]);
    expect(notKept(issues)).toEqual([
      expect.objectContaining({
        questionTag: "1. Age",
        params: { label: "1. Age", code: "q1", cause: "invalid" },
      }),
    ]);
  });

  test("a tag equal to an embedded data field's name falls back and is reported", async () => {
    const { document, issues } = await assembleBuilt(buildTaggedQsf(["Q1", "Region"], ["region"]));

    expect(document.hiddenFields.fieldIds).toEqual(["region"]);
    expect(elements(document).map((draft) => draft.code)).toEqual(["q1", "q2"]);
    expect(notKept(issues)).toEqual([
      expect.objectContaining({ params: { label: "Region", code: "q2", cause: "taken" } }),
    ]);
  });
});

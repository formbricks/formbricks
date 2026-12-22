import { describe, expect, test } from "vitest";
import { validateSurveyCodes } from "@formbricks/types/surveys/codes";
import { callsOf } from "@/lib/__fixtures__/work";
import deDE from "@/locales/de-DE.json";
import { disambiguateLabels } from "../core/choice-labels";
import type { TSurveyImportDraftElement } from "../core/draft";
import { checkImportDraft } from "../core/final-gate";
import { isObjectMemberName } from "../core/id-registry";
import type { TSurveyImportPipelineIssue } from "../core/report";
import { loadQsfFixture } from "./__fixtures__/load-fixture";
import { TAGGED_EXPORT_TAGS, buildRecodedQsf, buildTaggedQsf } from "./__fixtures__/question-codes";
import { loadRecordedPlan, recordedGenerate } from "./__fixtures__/recorded-plans";
import { planQsfImport } from "./ai-plan";
import { assembleQsfDraft, buildHiddenFields } from "./assemble";
import type { TQsfCheckedPlan } from "./plan-checks";
import type { TQsfQuestion, TQsfSurvey } from "./qsf-model";
import { readQsf } from "./read-qsf";
import { sanitizeQsfTexts } from "./sanitize-text";

const WORKSPACE_ID = "clxx1234567890123456789012";

const assembleFixture = async (
  fixture: string,
  options: {
    allowExternalUrls?: boolean;
    excludedRefs?: Set<string>;
    editSurvey?: (survey: TQsfSurvey) => void;
    editPlan?: (plan: TQsfCheckedPlan) => void;
  } = {}
) => {
  const survey = readQsf(loadQsfFixture(fixture));
  options.editSurvey?.(survey);
  const texts = await sanitizeQsfTexts(survey, new AbortController().signal);
  const { plan } = await planQsfImport({
    survey,
    texts,
    generate: recordedGenerate(loadRecordedPlan(fixture)),
    signal: new AbortController().signal,
    deadline: performance.now() + 120_000,
  });
  options.editPlan?.(plan);
  const assembly = await assembleQsfDraft({
    survey,
    texts,
    plan,
    workspaceId: WORKSPACE_ID,
    // The pipeline names the draft in the user's language; English here.
    name: `${survey.name} (imported)`,
    allowExternalUrls: options.allowExternalUrls ?? true,
    excludedRefs: options.excludedRefs,
  });
  return { survey, ...assembly };
};

const elements = (document: { blocks: { elements: TSurveyImportDraftElement[] }[] }) =>
  document.blocks.flatMap((block) => block.elements);

/** An element by its export tag, which its question code is, lowercased (ADR 0106): ids are random. */
const element = (document: { blocks: { elements: TSurveyImportDraftElement[] }[] }, tag: string) => {
  const found = elements(document).find((candidate) => candidate.code === tag.toLowerCase());
  if (!found) throw new Error(`No element coded ${tag}`);
  return found;
};

describe("assembleQsfDraft", () => {
  test("builds the locale-keyed draft the create takes, codes from export tags and ids random", async () => {
    const { document } = await assembleFixture("simple.qsf");

    expect(document).toMatchObject({
      workspaceId: WORKSPACE_ID,
      name: "Customer feedback (imported)",
      type: "link",
      status: "draft",
      defaultLanguage: "en-US",
      languages: [{ code: "en-US", default: true, enabled: true }],
    });
    expect(elements(document).map((draft) => [draft.code, draft.type, draft.isDraft])).toEqual([
      ["q1", "multipleChoiceSingle", true],
      ["q2", "nps", true],
      ["q3", "openText", true],
      ["q4", "openText", true],
      ["q5", "multipleChoiceMulti", true],
    ]);
    expect(elements(document).every((draft) => /^[a-z0-9]{24,}$/.test(draft.id))).toBe(true);
    expect(element(document, "Q1").headline).toEqual({ "en-US": "How did you hear about us?" });
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("gives the other and none options their fixed ids, last, and generates every other id", async () => {
    const { document } = await assembleFixture("simple.qsf");
    const q1 = element(document, "Q1");
    const q5 = element(document, "Q5");

    if (q1.type !== "multipleChoiceSingle" || q5.type !== "multipleChoiceMulti") throw new Error("types");
    expect(q1.choices.map((choice) => choice.id).at(-1)).toBe("other");
    expect(q5.choices.map((choice) => choice.id).at(-1)).toBe("none");
    // Randomized in Qualtrics, with a special choice that has to stay last.
    expect(q5.shuffleOption).toBe("exceptLast");
    const generated = [...q1.choices, ...q5.choices].filter(
      (choice) => !["other", "none"].includes(choice.id)
    );
    expect(generated.every((choice) => /^[a-z0-9]{24,}$/.test(choice.id))).toBe(true);
  });

  test("codes every imported question and answer option (ENG-6782)", async () => {
    const { document } = await assembleFixture("simple.qsf");
    const imported = elements(document);
    expect(imported.map((draft) => (draft as { code?: string }).code)).toEqual(
      imported.map((_, index) => `q${index + 1}`)
    );
    const q1 = element(document, "Q1");
    if (q1.type !== "multipleChoiceSingle") throw new Error("type");
    expect(q1.choices.map((choice) => (choice as { code?: string }).code)).toEqual(
      q1.choices.map((_, index) => String(index + 1))
    );
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("gives a file with no end message the editor's default ending, and says so", async () => {
    const { document, issues } = await assembleFixture("pages-and-blocks.qsf");

    expect(document.endings).toEqual([
      {
        id: expect.any(String),
        type: "endScreen",
        headline: { "en-US": "Thank you!" },
        subheader: { "en-US": "We appreciate your feedback." },
      },
    ]);
    expect(issues).toContainEqual({ code: "ending_added", severity: "info", params: { subject: "ending" } });
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("writes the default ending in each language Formbricks has strings for", async () => {
    const { document, issues } = await assembleFixture("multilang-en-de.qsf");

    expect(document.endings).toMatchObject([
      {
        headline: { "en-US": "Thank you!", "de-DE": deDE.templates.default_ending_card_headline },
        subheader: {
          "en-US": "We appreciate your feedback.",
          "de-DE": deDE.templates.default_ending_card_subheader,
        },
      },
    ]);
    expect(document.languages.every((language) => language.enabled)).toBe(true);
    expect(issues.some((issue) => issue.code === "translation_missing")).toBe(false);
  });

  test("shows the default language's ending where Formbricks has no strings, and never counts it missing", async () => {
    const withLanguage = (code: string) =>
      assembleFixture("pages-and-blocks.qsf", { editSurvey: (survey) => survey.languages.push(code) });
    const missingIn = (issues: TSurveyImportPipelineIssue[]) =>
      Number(issues.find((issue) => issue.code === "translation_missing")?.params?.count);
    const norwegian = await withLanguage("nb-NO");
    const austrian = await withLanguage("de-AT");

    expect(norwegian.document.endings).toMatchObject([
      {
        headline: { "en-US": "Thank you!", "nb-NO": "Thank you!" },
        subheader: { "nb-NO": "We appreciate your feedback." },
      },
    ]);
    expect(norwegian.issues).toContainEqual({
      code: "ending_not_translated",
      severity: "warning",
      params: { subject: "ending", languages: "nb-NO" },
    });
    // Only the file's own texts count as missing, in both languages alike.
    expect(missingIn(norwegian.issues)).toBe(missingIn(austrian.issues));
  });

  test("keeps a fully translated language on when the file's end message has no translation", async () => {
    // Qualtrics exports never hold the end message's translations, even in a fully translated survey.
    const { document, issues } = await assembleFixture("multilang-en-de.qsf", {
      editSurvey: (survey) => {
        survey.texts.set("s99", {
          format: "rich",
          questionRef: null,
          byLanguage: new Map([["en-US", "Thanks for taking part!"]]),
        });
        survey.endMessageKey = "s99";
      },
    });

    expect(document.languages.every((language) => language.enabled)).toBe(true);
    expect(document.endings).toMatchObject([
      {
        type: "endScreen",
        headline: {
          "en-US": "Thanks for taking part!",
          "de-DE": deDE.templates.default_ending_card_headline,
        },
      },
    ]);
    expect(issues.map((issue) => issue.code)).toEqual(["ending_not_translated"]);
  });

  test("copies every language, leaving a missing translation empty and its language turned off", async () => {
    const { document, issues } = await assembleFixture("labels-and-languages.qsf");
    const q2 = element(document, "Q2");

    expect(document.languages.map((language) => language.code)).toEqual([
      "en-US",
      "de-DE",
      "zh-Hans-CN",
      "zh-Hant-TW",
    ]);
    expect(q2.headline["en-US"]).toBe("Rate each drink");
    expect(q2.headline["zh-Hant-TW"]).toBe("");
    expect(document.languages.find((language) => language.code === "en-US")?.enabled).toBe(true);
    expect(document.languages.find((language) => language.code === "zh-Hant-TW")?.enabled).toBe(false);
    expect(issues).toContainEqual({
      code: "translation_missing",
      severity: "warning",
      params: { language: "zh-Hant-TW", count: 7 },
    });
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("names the options the AI left out", async () => {
    const { issues } = await assembleFixture("labels-and-languages.qsf", {
      editPlan: (plan) => {
        const q1 = plan.questions.get("QID1");
        // Its two "N/A" choices, the way a plan that left them out would list them.
        if (q1) q1.leftOut = q1.choices.filter((_, index) => index % 2 === 1).map((choice) => choice.key);
      },
    });

    expect(issues).toContainEqual({
      code: "options_left_out",
      severity: "warning",
      questionTag: "Q1",
      questionRef: "QID1",
      params: { count: 2, options: "N/A, N/A" },
    });
  });

  test("numbers duplicate labels per language, so the survey service accepts them", async () => {
    const { document, issues } = await assembleFixture("labels-and-languages.qsf");
    const q1 = element(document, "Q1");

    if (q1.type !== "multipleChoiceSingle") throw new Error("type");
    expect(q1.choices.map((choice) => choice.label["en-US"])).toEqual(["Tea", "N/A", "Coffee", "N/A (2)"]);
    expect(q1.choices.map((choice) => choice.label["de-DE"])).toEqual([
      "Tee",
      "k. A.",
      "Kaffee",
      "k. A. (2)",
    ]);
    // Distinct in Chinese already: left alone.
    expect(q1.choices.map((choice) => choice.label["zh-Hans-CN"])).toEqual(["茶", "不适用", "咖啡", "无"]);
    expect(issues).toContainEqual({
      code: "choice_label_renamed",
      severity: "info",
      questionTag: "Q1",
      questionRef: "QID1",
    });
  });

  test("numbers a duplicate past any label already taken, until every label is unique", () => {
    const items = ["N/A", "N/A", "N/A (2)", "N/A"].map((text, index) => ({
      id: String(index),
      label: { "en-US": text },
    }));
    const languages = [
      {
        language: {
          id: "en",
          code: "en-US",
          alias: null,
          workspaceId: WORKSPACE_ID,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
        default: true,
        enabled: true,
      },
    ];

    expect(disambiguateLabels(items, ["en-US"], languages)).toBe(true);
    const labels = items.map((item) => item.label["en-US"]);
    expect(labels).toEqual(["N/A", "N/A (3)", "N/A (2)", "N/A (4)"]);
    expect(new Set(labels).size).toBe(labels.length);
  });

  test("leaves a missing translation empty rather than numbering it as a repeat", () => {
    const items = ["X", "X", "", ""].map((german, index) => ({
      id: String(index),
      label: { "en-US": `Option ${index}`, "de-DE": german },
    }));
    const languages = ["en-US", "de-DE"].map((code, index) => ({
      language: {
        id: code,
        code,
        alias: null,
        workspaceId: WORKSPACE_ID,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      },
      default: index === 0,
      enabled: true,
    }));

    expect(disambiguateLabels(items, ["en-US", "de-DE"], languages)).toBe(true);
    expect(items.map((item) => item.label["de-DE"])).toEqual(["X", "X (2)", "", ""]);
  });

  test("numbers two hundred repeats of one label in linear time", () => {
    const items = Array.from({ length: 200 }, (_, index) => ({
      id: String(index),
      label: { "en-US": index % 2 === 0 ? "Same" : `Same (${index + 2})` },
    }));
    const languages = [
      {
        language: {
          id: "en",
          code: "en-US",
          alias: null,
          workspaceId: WORKSPACE_ID,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
        default: true,
        enabled: true,
      },
    ];

    const lookups = callsOf(Set.prototype, "has", () => {
      expect(disambiguateLabels(items, ["en-US"], languages)).toBe(true);
    });

    // One lookup per label, and under two per label to find the numbers. Starting every search over at
    // `(2)` took over ten thousand.
    expect(lookups.length).toBeGreaterThanOrEqual(items.length);
    expect(lookups.length).toBeLessThanOrEqual(3 * items.length);
    const labels = items.map((item) => item.label["en-US"]);
    expect(new Set(labels).size).toBe(200);
  });

  test("pipes earlier answers and hidden fields in as recall, and removes what has no equivalent", async () => {
    const { document, issues } = await assembleFixture("rich-text.qsf");

    expect(element(document, "Q_hello").headline["en-US"]).toContain(
      `#recall:${element(document, "Q1").id}/fallback:...#`
    );
    // QID4 is later than QID3 and in the same block: removed, as is the `lm://` pipe. The recall token
    // the file wrote itself is broken up.
    expect(element(document, "Q3").headline["en-US"]).toBe(
      "\uFF1Cimg src=x onerror=alert(1)> is what you typed, # recall:QID1/fallback:x#"
    );
    expect(element(document, "Q4").headline["en-US"]).toBe(
      "Hello #recall:userid_field/fallback:...#, how are you?"
    );
    expect(issues).toContainEqual({
      code: "piped_text_removed",
      severity: "warning",
      questionTag: "Q3",
      questionRef: "QID3",
      params: { count: 2 },
    });
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("stands the export tag in for a headline left empty, and says so", async () => {
    const { document, issues } = await assembleFixture("rich-text.qsf");

    expect(element(document, "Q_image_only").headline).toEqual({ "en-US": "Q_image_only" });
    expect(issues).toContainEqual({
      code: "headline_fallback",
      severity: "warning",
      questionTag: "Q_image_only",
      questionRef: "QID5",
    });
  });

  test("keeps the redirect only when the organization may use external URLs", async () => {
    const allowed = await assembleFixture("rich-text.qsf", { allowExternalUrls: true });
    const refused = await assembleFixture("rich-text.qsf", { allowExternalUrls: false });

    expect(allowed.document.endings).toEqual([
      {
        id: expect.any(String),
        type: "redirectToUrl",
        url: "https://example.com/thanks",
        label: "example.com",
      },
    ]);
    // Without it, the message stands in, and the user is told the link went.
    expect(refused.document.endings).toEqual([
      { id: expect.any(String), type: "endScreen", headline: { "en-US": "<p>Thanks for taking part!</p>" } },
    ]);
    expect(refused.issues).toContainEqual({ code: "external_url_removed", severity: "warning" });
    expect(checkImportDraft(refused.document)).toEqual([]);
  });

  test("renames embedded data names Formbricks refuses, and recalls them under the new name", async () => {
    const { document, issues } = await assembleFixture("embedded-data.qsf");

    expect(document.hiddenFields).toEqual({
      enabled: true,
      fieldIds: ["firstname", "store_name", "userid_field", "plan_tier"],
    });
    expect(issues).toContainEqual({
      code: "field_renamed",
      severity: "warning",
      params: { from: "userId", to: "userid_field" },
    });
    expect(element(document, "Q1").headline["en-US"]).toBe(
      "Hello #recall:firstname/fallback:...#, how was your visit to #recall:store_name/fallback:...#?"
    );
  });

  test("never hands out an Object.prototype name as an element id, question code or hidden field id", async () => {
    const before = Object.getOwnPropertyNames(Object.prototype).sort();

    const { document, issues } = await assembleFixture("pollution.qsf");

    const ids = [
      ...elements(document).flatMap((draft) => [draft.id, draft.code ?? ""]),
      ...document.hiddenFields.fieldIds,
    ];
    expect(ids.filter((id) => isObjectMemberName(id))).toEqual([]);
    // `__proto__` cleans to `proto`, which the embedded data field `__proto__`, renamed, already took; the rest are refused.
    expect(
      issues
        .filter((issue) => issue.code === "code_not_kept")
        .map((issue) => [issue.questionTag, issue.params?.cause, issue.params?.code, issue.params?.count])
    ).toEqual([
      [undefined, "invalid", "q1", 3],
      ["__proto__", "taken", "q2", undefined],
    ]);
    expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(before);
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("reports one line per logic rule: the AI can neither hide a rule nor add one", async () => {
    const { issues } = await assembleFixture("logic-skip-display-branch.qsf", {
      editPlan: (plan) => {
        // No note for QID2's rule, and an invented one on QID5, which has none.
        const qid2 = plan.questions.get("QID2");
        const qid5 = plan.questions.get("QID5");
        if (qid2) qid2.notes = [];
        if (qid5) qid5.notes = ["Invented rule"];
      },
    });

    const lines = issues.filter((issue) => issue.code === "logic_not_imported");
    // Page p3's branch is reported with its page, on the page's first question.
    expect(lines.map((issue) => issue.questionTag)).toEqual(["Q1", "Q2", "Q3", "Q4", "Q4", "Q6"]);
    expect(lines.find((issue) => issue.questionTag === "Q2")?.params).toBeUndefined();
    expect(JSON.stringify(lines)).not.toContain("Invented rule");
  });

  test("still reports a page's rules when none of its questions was imported", async () => {
    const { issues } = await assembleFixture("logic-skip-display-branch.qsf", {
      // QID4 is page p3's only question, behind the EU branch.
      editPlan: (plan) => plan.questions.delete("QID4"),
    });

    const lines = issues.filter((issue) => issue.code === "logic_not_imported");
    expect(lines.map((issue) => issue.questionTag)).toEqual(["Q1", "Q2", "Q3", "Q6", undefined]);
    expect(lines.at(-1)).toEqual({
      code: "logic_not_imported",
      severity: "warning",
      params: {
        description: "Shown only to respondents who chose 'EU' for 'Which region are you in?'.",
        block: "Compliance",
      },
    });
  });

  test("leaves out questions the final gate refused", async () => {
    const { document, elementRefs } = await assembleFixture("simple.qsf", {
      excludedRefs: new Set(["QID2"]),
    });

    expect(elements(document).map((draft) => draft.code)).toEqual(["q1", "q3", "q4", "q5"]);
    expect(elementRefs).toEqual([["QID1", "QID3", "QID4", "QID5"]]);
  });

  test("builds a CTA without a button, and every element with only the keys its type allows", async () => {
    const { document } = await assembleFixture("matrix-slider-ranking.qsf");

    // A CTA takes no code.
    expect(elements(document).find((draft) => draft.type === "cta")).toEqual({
      id: expect.any(String),
      type: "cta",
      headline: { "en-US": "<p>Welcome to the <em>advanced</em> section.</p><ul><li>Item</li></ul>" },
      required: false,
      isDraft: true,
      buttonExternal: false,
    });
    expect(element(document, "Q8")).toMatchObject({
      type: "contactInfo",
      firstName: { show: true, placeholder: { "en-US": "First name" } },
      email: { show: false, placeholder: { "en-US": "" } },
    });
    expect(checkImportDraft(document)).toEqual([]);
  });
});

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

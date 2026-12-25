import {
  BILINGUAL,
  type TChoice,
  WORKSPACE_ID,
  assemble,
  blockOf,
  conditionsOf,
  elementByCode,
  elementsOf,
  entry,
  issueCodes,
  languagesOf,
  logicIssues,
  option,
  rule,
  text,
  yesNo,
} from "./__mocks__/assemble-fixtures";
import { describe, expect, test } from "vitest";
import { checkImportDraft } from "../core/final-gate";
import { SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION } from "../limits";
import type { TDocumentPlannedOption } from "./plan-checks";

describe("assembleDocumentDraft: texts", () => {
  test("copies every text in every language as the checked plan holds it, and the draft passes the create's checks", async () => {
    const { document, issues } = await assemble(
      [
        entry("R2", {
          kind: "multipleChoiceSingle",
          label: "Q1",
          headline: text("Which day did you visit?", "An welchem Tag waren Sie da?"),
          subheader: text("Pick one.", "Wählen Sie einen."),
          options: [option("Monday", { german: "Montag" }), option("Tuesday", { german: "Dienstag" })],
        }),
      ],
      { languages: BILINGUAL }
    );

    const element = elementByCode(document, "Q1");
    expect(element.headline).toEqual({
      "en-US": "Which day did you visit?",
      "de-DE": "An welchem Tag waren Sie da?",
    });
    expect(element.subheader).toEqual({ "en-US": "Pick one.", "de-DE": "Wählen Sie einen." });
    expect((element.choices as TChoice[]).map((choice) => choice.label)).toEqual([
      { "en-US": "Monday", "de-DE": "Montag" },
      { "en-US": "Tuesday", "de-DE": "Dienstag" },
    ]);
    expect(document.languages).toEqual([
      { code: "en-US", default: true, enabled: true },
      { code: "de-DE", default: false, enabled: true },
    ]);
    expect(document).toMatchObject({
      name: "Visitor survey",
      workspaceId: WORKSPACE_ID,
      defaultLanguage: "en-US",
      type: "link",
      status: "draft",
    });
    expect(issueCodes(issues)).not.toContain("translation_missing");
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("a text missing in a language leaves it empty, turns the language off and counts it", async () => {
    const { document, issues } = await assemble(
      [
        entry("R2", { headline: text("How old are you?", "Wie alt sind Sie?") }),
        entry("R3", { headline: text("Anything else?") }),
        entry("R4", { headline: text("Your name?") }),
      ],
      { languages: BILINGUAL }
    );

    expect(elementsOf(document)[1].headline).toEqual({ "en-US": "Anything else?", "de-DE": "" });
    expect(document.languages).toEqual([
      { code: "en-US", default: true, enabled: true },
      { code: "de-DE", default: false, enabled: false },
    ]);
    expect(issues).toContainEqual({
      code: "translation_missing",
      severity: "warning",
      params: { language: "de-DE", count: 2 },
    });
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("keeps a translation supplied only for a question's subheader", async () => {
    const { document } = await assemble(
      [entry("R1", { subheader: new Map([["de-DE", "Mehrere Antworten möglich"]]) })],
      { languages: BILINGUAL }
    );

    expect(elementsOf(document)[0].subheader).toEqual({ "en-US": "", "de-DE": "Mehrere Antworten möglich" });
  });

  test("keeps at most the languages a survey can hold", async () => {
    const codes = Array.from({ length: 52 }, (_, index) => `x${index}`);
    const headline = new Map(codes.map((code) => [code, `Question in ${code}`]));
    const { document } = await assemble([entry("R2", { headline })], { languages: languagesOf(...codes) });

    expect(document.languages).toHaveLength(50);
    expect(document.languages.at(-1)?.code).toBe("x49");
  });

  test("reports a question whose cell could not be split, by its label", async () => {
    const { issues } = await assemble([entry("R2", { label: "Q1", unsplitCell: "B2" })]);

    expect(issues).toContainEqual({
      code: "text_not_split",
      severity: "warning",
      questionTag: "Q1",
      questionRef: "R2",
      params: { cell: "B2" },
    });
  });

  test("a script in a cell is dropped like any imported text's, reported by the question's label", async () => {
    const { document, issues } = await assemble([
      entry("R2", { label: "Q1", headline: text("Your name?<script>alert(1)</script>") }),
      entry("R3", { headline: text("Your age?<script>alert(2)</script>") }),
    ]);

    expect(elementsOf(document).map((element) => element.headline)).toEqual([
      { "en-US": "Your name?" },
      { "en-US": "Your age?" },
    ]);
    expect(issues.filter((issue) => issue.code === "script_dropped")).toEqual([
      { code: "script_dropped", severity: "warning", questionTag: "Q1", questionRef: "R2" },
      { code: "script_dropped", severity: "warning", questionTag: "R3", questionRef: "R3" },
    ]);
  });
});

describe("assembleDocumentDraft: elements", () => {
  test("each planned kind becomes its Formbricks element", async () => {
    const scale = { lowerLabel: text("Poor"), upperLabel: text("Excellent") };
    const { document } = await assemble([
      entry("R1", { label: "open", inputType: "email" }),
      entry("R2", { label: "long", inputType: "text" }),
      yesNo("R3", "single", { dropdown: true }),
      entry("R4", {
        kind: "multipleChoiceMulti",
        label: "multi",
        options: [option("Email"), option("SMS")],
      }),
      entry("R5", { kind: "ranking", label: "rank", options: [option("Price"), option("Speed")] }),
      entry("R6", {
        kind: "matrix",
        label: "grid",
        options: [option("Staff")],
        columns: [option("Poor"), option("Good")],
      }),
      entry("R7", { kind: "nps", label: "nps", ...scale }),
      entry("R8", { kind: "rating", label: "stars", scale: "star", range: 7, ...scale }),
      entry("R9", { kind: "csat", label: "csat", scale: "smiley", range: null }),
      entry("R10", { kind: "ces", label: "ces", range: 7 }),
      entry("R11", { kind: "date", label: "when", format: "y-M-d" }),
      entry("R12", { kind: "fileUpload", label: "file" }),
      entry("R13", { kind: "consent", label: "agree", subheader: text("I agree to the terms.") }),
      entry("R14", { kind: "consent", label: "agree2", headline: text("I agree.") }),
      entry("R15", { kind: "cta", label: "note" }),
    ]);

    const byCode = new Map(elementsOf(document).map((element) => [element.code, element]));
    expect(byCode.get("open")).toMatchObject({ type: "openText", inputType: "email", longAnswer: false });
    expect(byCode.get("long")).toMatchObject({ type: "openText", inputType: "text", longAnswer: true });
    expect(byCode.get("single")).toMatchObject({ type: "multipleChoiceSingle", displayType: "dropdown" });
    expect(byCode.get("multi")).toMatchObject({ type: "multipleChoiceMulti", displayType: "list" });
    expect(byCode.get("rank")).toMatchObject({ type: "ranking", shuffleOption: "none" });
    expect(byCode.get("grid")).toMatchObject({
      type: "matrix",
      rows: [{ label: { "en-US": "Staff" } }],
      columns: [{ label: { "en-US": "Poor" } }, { label: { "en-US": "Good" } }],
    });
    expect(byCode.get("nps")).toMatchObject({
      type: "nps",
      lowerLabel: { "en-US": "Poor" },
      upperLabel: { "en-US": "Excellent" },
    });
    expect(byCode.get("stars")).toMatchObject({ type: "rating", scale: "star", range: 7 });
    // A scale with no range planned gets five points.
    expect(byCode.get("csat")).toMatchObject({ type: "csat", scale: "smiley", range: 5 });
    expect(byCode.get("csat")).not.toHaveProperty("lowerLabel");
    expect(byCode.get("ces")).toMatchObject({ type: "ces", range: 7 });
    expect(byCode.get("when")).toMatchObject({ type: "date", format: "y-M-d" });
    expect(byCode.get("file")).toMatchObject({ type: "fileUpload", allowMultipleFiles: false });
    // The text to agree to is the checkbox's label, not a description above it as well.
    expect(byCode.get("agree")).toMatchObject({
      type: "consent",
      label: { "en-US": "I agree to the terms." },
    });
    expect(byCode.get("agree")).not.toHaveProperty("subheader");
    expect(byCode.get("agree2")).toMatchObject({ type: "consent", label: { "en-US": "I agree." } });
    // A CTA takes no code, so it is found by its type.
    expect(elementsOf(document).find((element) => element.type === "cta")).toMatchObject({
      buttonExternal: false,
    });
    expect(elementsOf(document).find((element) => element.type === "cta")).not.toHaveProperty("code");
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("a consent entry with its checkbox text keeps it as the label in every language, with no warning", async () => {
    const { document, issues } = await assemble(
      [
        entry("R12", {
          kind: "consent",
          label: "terms",
          headline: text(
            "Do you agree to the terms and conditions?",
            "Stimmen Sie den Allgemeinen Geschäftsbedingungen zu?"
          ),
          subheader: text("I agree", "Ich stimme zu"),
        }),
      ],
      { languages: BILINGUAL }
    );

    expect(elementByCode(document, "terms")).toMatchObject({
      type: "consent",
      label: { "en-US": "I agree", "de-DE": "Ich stimme zu" },
    });
    expect(issueCodes(issues)).not.toContain("consent_label_from_headline");
  });

  test("a consent entry with no checkbox text keeps the question, labelled with its text, and warns to check it", async () => {
    const headline = text(
      "Do you agree to the terms and conditions?",
      "Stimmen Sie den Allgemeinen Geschäftsbedingungen zu?"
    );
    const { document, issues } = await assemble(
      [entry("R12", { kind: "consent", label: "terms", headline, subheader: null })],
      { languages: BILINGUAL }
    );

    // The draft stays editable: the question is kept, its text standing in for the label.
    expect(elementByCode(document, "terms")).toMatchObject({
      type: "consent",
      headline: Object.fromEntries(headline),
      label: Object.fromEntries(headline),
    });
    expect(issues.filter((issue) => issue.code === "consent_label_from_headline")).toEqual([
      { code: "consent_label_from_headline", severity: "warning", questionTag: "terms", questionRef: "R12" },
    ]);
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("an address or contact form shows the fields the file lists, labelled with its texts", async () => {
    const field = (english: string, name: TDocumentPlannedOption["field"]) => ({
      ...option(english),
      field: name,
    });
    const { document } = await assemble([
      entry("R1", {
        kind: "address",
        label: "addr",
        required: true,
        options: [field("Street", "addressLine1"), field("Town", "city")],
      }),
      entry("R2", { kind: "contactInfo", label: "contact", options: [field("E-mail", "email")] }),
    ]);

    expect(elementByCode(document, "addr")).toMatchObject({
      type: "address",
      addressLine1: { show: true, required: true, placeholder: { "en-US": "Street" } },
      city: { show: true, required: true, placeholder: { "en-US": "Town" } },
      country: { show: false, required: false, placeholder: { "en-US": "" } },
    });
    expect(elementByCode(document, "contact")).toMatchObject({
      type: "contactInfo",
      email: { show: true, required: false, placeholder: { "en-US": "E-mail" } },
      firstName: { show: false },
    });
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("a form of the file's own fields keeps every label, with the input type each names", async () => {
    const field = (english: string, german: string, name: TDocumentPlannedOption["field"]) => ({
      ...option(english, { german }),
      field: name,
    });
    const { document } = await assemble(
      [
        entry("R1", {
          kind: "formFields",
          label: "org",
          required: true,
          headline: text("Your organization", "Ihre Organisation"),
          options: [
            field("Organization name", "Name der Organisation", "text"),
            field("Website", "Webseite", "url"),
            // Not an input type: a text field.
            field("City", "Stadt", "city"),
          ],
        }),
      ],
      { languages: BILINGUAL }
    );

    expect(elementByCode(document, "org")).toMatchObject({
      type: "formFields",
      fields: [
        {
          label: { "en-US": "Organization name", "de-DE": "Name der Organisation" },
          inputType: "text",
          required: true,
          code: "org_1",
        },
        { label: { "en-US": "Website" }, inputType: "url", code: "org_2" },
        { label: { "en-US": "City" }, inputType: "text", code: "org_3" },
      ],
    });
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("a form of more than 20 fields keeps the first 20 and names the rest in the report", async () => {
    const options = Array.from({ length: 20 }, (_, index) => option(`Field ${String(index + 1)}`));
    options.push(option("Field 21", { german: "Feld 21" }));
    const { document, issues } = await assemble(
      [entry("R1", { kind: "formFields", label: "long", options })],
      { languages: BILINGUAL }
    );
    expect(document.languages.map(({ code }) => code)).toEqual(["en-US"]);
    const form = elementByCode(document, "long");

    expect(form?.type === "formFields" && form.fields).toHaveLength(20);
    expect(issues).toContainEqual(
      expect.objectContaining({ code: "options_left_out", params: { count: 1, options: "Field 21" } })
    );
  });

  test("keeps a question's required flag, codes elements by the file's IDs, else by default, ids random", async () => {
    const { document, elementRefs, issues } = await assemble([
      entry("R2", { label: "VIS01", required: true }),
      entry("R3"),
      entry("R4", { label: "VIS01" }),
    ]);

    const elements = elementsOf(document);
    expect(elements.map((element) => element.required)).toEqual([true, false, false]);
    expect(elements.map((element) => element.code)).toEqual(["vis01", "q1", "q2"]);
    expect(elements.every((element) => /^[a-z0-9]{24,}$/.test(element.id))).toBe(true);
    expect(new Set(elements.map((element) => element.id)).size).toBe(3);
    expect(elementRefs.flat()).toEqual(["R2", "R3", "R4"]);
    // The second VIS01 falls back and says so; R3 has no label of the file's, so no line.
    expect(issues.filter((issue) => issue.code === "code_not_kept")).toEqual([
      {
        code: "code_not_kept",
        severity: "warning",
        questionTag: "VIS01",
        questionRef: "R4",
        params: { label: "VIS01", code: "q2", cause: "taken" },
      },
    ]);
    expect(checkImportDraft(document)).toEqual([]);
  });

  test("puts an 'Other' choice last under its fixed id, and routing still finds it by its place in the file", async () => {
    const { document, issues } = await assemble([
      entry("R2", {
        kind: "multipleChoiceSingle",
        label: "Q1",
        options: [option("Other", { isOther: true, code: "9" }), option("Red"), option("Blue")],
      }),
      entry("R3", { label: "Q2", rules: [rule({ question: "Q1", values: ["9"], target: "Q3" })] }),
      entry("R4", { label: "Q3" }),
    ]);

    const choices = elementByCode(document, "Q1").choices as TChoice[];
    expect(choices.map((choice) => [choice.id === "other", choice.label["en-US"]])).toEqual([
      [false, "Red"],
      [false, "Blue"],
      [true, "Other"],
    ]);
    const logic = blockOf(document, "Q2").block.logic ?? [];
    expect(conditionsOf(document)(logic[0])).toEqual([["q1", "equals", "other"]]);
    expect(logicIssues(issues)).toEqual([["Q2", "logic_imported"]]);
  });

  test("ranks keep no 'Other', and a choice question keeps at most the options one question takes", async () => {
    const many = Array.from({ length: SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION + 5 }, (_, index) =>
      option(`Option ${index + 1}`)
    );
    const { document } = await assemble([
      entry("R2", { kind: "multipleChoiceMulti", label: "many", options: many }),
      entry("R3", {
        kind: "ranking",
        label: "rank",
        options: [option("Other", { isOther: true }), option("Price")],
      }),
    ]);

    expect(elementByCode(document, "many").choices).toHaveLength(SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION);
    expect((elementByCode(document, "rank").choices as TChoice[]).map((choice) => choice.id)).not.toContain(
      "other"
    );
  });

  test("makes two choices with one label distinct, and says so", async () => {
    const { document, issues } = await assemble([
      entry("R2", { kind: "multipleChoiceSingle", label: "Q1", options: [option("Yes"), option("Yes")] }),
    ]);

    const labels = (elementByCode(document, "Q1").choices as TChoice[]).map(
      (choice) => choice.label["en-US"]
    );
    expect(new Set(labels).size).toBe(2);
    expect(issues).toContainEqual({
      code: "choice_label_renamed",
      severity: "info",
      questionTag: "Q1",
      questionRef: "R2",
    });
  });

  test("leaves out the entries the final gate refused", async () => {
    const { document, elementRefs } = await assemble(
      [entry("R2", { label: "Q1" }), entry("R3", { label: "Q2" })],
      { excludedRefs: new Set(["R2"]) }
    );

    expect(elementsOf(document).map((element) => element.code)).toEqual(["q2"]);
    expect(elementRefs).toEqual([["R3"]]);
  });
});

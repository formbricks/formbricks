import { describe, expect, test } from "vitest";
import { fillMissingSurveyDocumentIds } from "./generated-ids";
import { getV3SurveyPrecedenceInvalidParams, validateV3SurveyReferences } from "./reference-validation";
import { ZV3CreateSurveyBody, formatV3ZodInvalidParams } from "./schemas";

const text = (value: string) => ({ "en-US": value });

const orgField = { id: "org", label: text("Organization name"), required: true };
const emailField = {
  id: "email",
  label: text("Email"),
  placeholder: text("you@example.org"),
  inputType: "email",
  code: "contact_email",
  validation: {
    logic: "or",
    rules: [{ id: "rule1", type: "maxLength", params: { max: 80 } }],
  },
};

const condition = (meta?: Record<string, string>, operator = "isSubmitted") => ({
  id: "clgrp123456789012345678901",
  connector: "and",
  conditions: [
    {
      id: "clcon123456789012345678901",
      leftOperand: { type: "element", value: "details", ...(meta ? { meta } : {}) },
      operator,
    },
  ],
});

const body = ({
  fields = [orgField, emailField],
  headline = "Thanks!",
  showIf,
  formLast = false,
}: { fields?: unknown[]; headline?: string; showIf?: unknown; formLast?: boolean } = {}) => {
  const form = {
    id: "clbk1234567890123456789012",
    name: "Form",
    elements: [
      { id: "details", type: "formFields", headline: text("Your organization"), required: false, fields },
    ],
  };
  const next = {
    id: "clbk1234567890123456789013",
    name: "Next",
    elements: [
      {
        id: "more",
        type: "openText",
        headline: text(headline),
        required: false,
        ...(showIf ? { showIf } : {}),
      },
    ],
  };
  return {
    workspaceId: "clxx1234567890123456789012",
    name: "Grant report",
    blocks: formLast ? [next, form] : [form, next],
  };
};

const parse = (options?: Parameters<typeof body>[0]) => ZV3CreateSurveyBody.parse(body(options));

const invalidParams = (options?: Parameters<typeof body>[0]) => {
  const result = ZV3CreateSurveyBody.safeParse(body(options));
  return result.success ? [] : formatV3ZodInvalidParams(result.error, "data");
};

describe("a formFields element in a survey document", () => {
  test("is accepted, with its translatable texts in the internal form and its defaults filled", () => {
    const [element] = parse().blocks[0].elements;

    expect(element).toMatchObject({
      type: "formFields",
      fields: [
        { id: "org", label: { default: "Organization name" }, required: true, inputType: "text" },
        {
          id: "email",
          label: { default: "Email" },
          placeholder: { default: "you@example.org" },
          required: false,
          inputType: "email",
          code: "contact_email",
          validation: emailField.validation,
        },
      ],
    });
  });

  test("names an unknown key of a field by its exact path", () => {
    expect(invalidParams({ fields: [{ ...orgField, type: "text" }] })).toContainEqual(
      expect.objectContaining({ name: "blocks.0.elements.0.fields.0.type", code: "unsupported_field" })
    );
  });

  test("names a label that isn't a translated text", () => {
    expect(
      invalidParams({ fields: [{ ...orgField, label: "Organization name" }] }).map(({ name }) => name)
    ).toContain("blocks.0.elements.0.fields.0.label");
  });

  test("refuses more fields than a form holds", () => {
    const fields = Array.from({ length: 21 }, (_, index) => ({ ...orgField, id: `f${String(index)}` }));
    expect(invalidParams({ fields }).map(({ name }) => name)).toContain("blocks.0.elements.0.fields");
  });

  test("names a rule type no field knows, with the rules a field takes", () => {
    const [issue] = invalidParams({
      fields: [{ ...orgField, validation: { rules: [{ id: "r", type: "maxWords", params: { max: 3 } }] } }],
    });
    expect(issue.name).toBe("blocks.0.elements.0.fields.0.validation.rules.0.type");
    expect(issue.reason).toContain("maxLength");
  });
});

describe("references to one form field", () => {
  test("accepts a condition on a field and a recall of a field", () => {
    const survey = parse({
      headline: "What does #recall:details.org/fallback:your+org# do?",
      showIf: condition({ fieldId: "org" }),
    });

    expect(validateV3SurveyReferences(survey).invalidParams).toEqual([]);
  });

  test("names a condition on a field the form doesn't have", () => {
    expect(
      validateV3SurveyReferences(parse({ showIf: condition({ fieldId: "gone" }) })).invalidParams
    ).toContainEqual(
      expect.objectContaining({
        name: "blocks.1.elements.0.showIf.conditions.0.leftOperand.meta.fieldId",
        code: "dangling_reference",
        missingId: "gone",
      })
    );
  });

  test("names a recall of a field the form doesn't have", () => {
    expect(
      validateV3SurveyReferences(parse({ headline: "Hi #recall:details.gone/fallback:there#" })).invalidParams
    ).toContainEqual(expect.objectContaining({ code: "dangling_reference", missingId: "details.gone" }));
  });

  test("judges the position of a recalled field by its form", () => {
    const survey = parse({ headline: "Hi #recall:details.org/fallback:there#", formLast: true });

    expect(getV3SurveyPrecedenceInvalidParams(survey)).toHaveLength(1);
    expect(getV3SurveyPrecedenceInvalidParams(parse({ headline: survey.name }))).toEqual([]);
  });
});

describe("generated ids of form fields", () => {
  const withoutIds = {
    blocks: [
      {
        elements: [
          {
            type: "formFields",
            fields: [{ validation: { rules: [{ type: "minLength" }] } }, { id: "kept" }],
          },
        ],
      },
    ],
  };
  const fieldsOf = (document: unknown) =>
    (document as { blocks: { elements: { fields: { id?: string }[] }[] }[] }).blocks[0].elements[0].fields;

  test("a new document gets field and rule ids, and keeps the ones it sent", () => {
    const fields = fieldsOf(fillMissingSurveyDocumentIds(withoutIds, "new", () => "gen"));

    expect(fields).toEqual([
      { id: "gen", validation: { rules: [{ id: "gen", type: "minLength" }] } },
      { id: "kept" },
    ]);
  });

  test("a patched document keeps a field without id as sent, because the id keys its answers", () => {
    const fields = fieldsOf(fillMissingSurveyDocumentIds(withoutIds, "existing", () => "gen"));

    expect(fields[0]).toEqual({ validation: { rules: [{ id: "gen", type: "minLength" }] } });
  });
});

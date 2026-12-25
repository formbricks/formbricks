import { describe, expect, test } from "vitest";
import {
  NOW,
  type TResponse,
  type TSurvey,
  createMapping,
  mockTenantId,
  transformResponseToFeedbackRecords,
} from "./transform-test-fixtures";

const survey = {
  id: "survey-1",
  name: "Signup",
  blocks: [
    {
      elements: [
        {
          id: "form",
          type: "formFields",
          headline: { default: "About you" },
          fields: [
            { id: "company", label: { default: "Company", de: "Firma" }, inputType: "text" },
            { id: "seats", label: { default: "Seats" }, inputType: "number" },
          ],
        },
      ],
    },
  ],
} as unknown as TSurvey;

const recordsFor = (elementIds: string[], form: unknown, customFieldLabel?: string) =>
  transformResponseToFeedbackRecords(
    {
      id: "resp-1",
      createdAt: NOW,
      data: { form },
      language: "default",
      contact: null,
    } as unknown as TResponse,
    survey,
    elementIds.map((elementId) =>
      createMapping({ elementId, hubFieldType: "text", ...(customFieldLabel ? { customFieldLabel } : {}) })
    ),
    mockTenantId
  );

describe("transformResponseToFeedbackRecords: form fields", () => {
  test("a mapped field is a text record of its own, grouped under its question", () => {
    const records = recordsFor(["form.company", "form.seats"], { company: "Acme", seats: "12" });
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      field_id: "form.company",
      field_type: "text",
      field_label: "Company",
      field_group_id: "form",
      field_group_label: "About you",
      value_text: "Acme",
      metadata: { question_type: "formFields", answer_origin: "open_text" },
    });
    expect(records[1]).toMatchObject({ field_id: "form.seats", field_type: "text", value_text: "12" });
  });

  test("a custom label wins over the field's own", () => {
    expect(recordsFor(["form.company"], { company: "Acme" }, "Employer")[0].field_label).toBe("Employer");
  });

  test("only mapped, filled fields that still exist are sent", () => {
    const answer = { company: "Acme" };
    expect(recordsFor([], answer)).toEqual([]);
    expect(recordsFor(["form.seats"], answer)).toEqual([]);
    expect(recordsFor(["form.gone"], { gone: "x" })).toEqual([]);
    expect(recordsFor(["form"], answer)).toEqual([]);
  });
});

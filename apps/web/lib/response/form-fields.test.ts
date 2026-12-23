import { describe, expect, test } from "vitest";
import type { TSurveyElement, TSurveyFormFieldsElement } from "@formbricks/types/surveys/elements";
import {
  findFormFieldByPath,
  formatFormAnswer,
  getFormFieldColumnName,
  getFormFieldDisplayCode,
  getFormFieldLabel,
} from "./form-fields";

const form = {
  id: "form",
  type: "formFields",
  code: "q5",
  headline: { default: "About you" },
  required: false,
  fields: [
    {
      id: "company",
      code: "firm",
      label: { default: "<b>Company</b>", de: "Firma" },
      required: true,
      inputType: "text",
    },
    { id: "seats", label: { default: "Seats", de: "" }, required: false, inputType: "number" },
  ],
} as unknown as TSurveyFormFieldsElement;

describe("getFormFieldLabel", () => {
  test("is plain text in the asked language, else in the default one, else the field id", () => {
    expect(getFormFieldLabel(form.fields[0])).toBe("Company");
    expect(getFormFieldLabel(form.fields[0], "de")).toBe("Firma");
    expect(getFormFieldLabel(form.fields[1], "de")).toBe("Seats");
    expect(getFormFieldLabel({ id: "blank", label: { default: "" } })).toBe("blank");
  });
});

describe("getFormFieldColumnName", () => {
  test("is the field code, or the default code while the field has none", () => {
    expect(getFormFieldColumnName(form, 0)).toBe("firm");
    expect(getFormFieldColumnName(form, 1)).toBe("q5_2");
    expect(getFormFieldColumnName({ ...form, code: undefined }, 1)).toBe("form_2");
  });
});

describe("getFormFieldDisplayCode", () => {
  const withCode = (code: string) => ({ ...form, fields: [{ ...form.fields[0], code }] });

  test("reads a default code with a dot", () => {
    expect(getFormFieldDisplayCode(withCode("q5_1"), 0)).toBe("q5.1");
    expect(getFormFieldDisplayCode(form, 1)).toBe("q5.2");
  });

  test("leaves a code the author typed as it is", () => {
    for (const code of ["firm", "org_name", "q5_name", "q50_1"]) {
      expect(getFormFieldDisplayCode(withCode(code), 0)).toBe(code);
    }
  });
});

describe("findFormFieldByPath", () => {
  const elements = [form, { id: "text", type: "openText" }] as unknown as TSurveyElement[];

  test("finds the field, and nothing for an element id, a deleted field or another question type", () => {
    expect(findFormFieldByPath(elements, "form.seats")?.field.id).toBe("seats");
    expect(findFormFieldByPath(elements, "form")).toBeNull();
    expect(findFormFieldByPath(elements, "form.gone")).toBeNull();
    expect(findFormFieldByPath(elements, "text.seats")).toBeNull();
  });
});

describe("formatFormAnswer", () => {
  test("lists the filled fields in form order, whatever order the answer holds them in", () => {
    const answer = { seats: "12", company: "Acme" };
    expect(formatFormAnswer(form, answer)).toBe("Company: Acme\nSeats: 12");
    expect(formatFormAnswer(form, answer, "de")).toBe("Firma: Acme\nSeats: 12");
  });

  test("leaves out empty fields and answers that are no form answer", () => {
    expect(formatFormAnswer(form, { company: "Acme" })).toBe("Company: Acme");
    expect(formatFormAnswer(form, undefined)).toBe("");
    expect(formatFormAnswer(form, "text")).toBe("");
  });
});

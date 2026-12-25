import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getPrefillValue } from "./index";

const survey = {
  id: "survey",
  blocks: [
    {
      id: "block",
      elements: [
        {
          id: "form",
          type: TSurveyElementTypeEnum.FormFields,
          code: "q1",
          required: true,
          fields: [
            { id: "name", code: "q1_1", inputType: "text", required: true },
            { id: "email", code: "q1_2", inputType: "email", required: false },
            { id: "seats", code: "q1_3", inputType: "number", required: false },
            { id: "lang", code: "lang", inputType: "text", required: false },
          ],
        },
      ],
    },
  ],
} as unknown as TSurvey;

const prefill = (query: string) => getPrefillValue(survey, new URLSearchParams(query), "default");

describe("prefilling a form", () => {
  test("a field is filled by its path or its field code, and the fields add up to one answer", () => {
    expect(prefill("form.name=Ada&q1_2=ada@example.com")).toEqual({
      form: { name: "Ada", email: "ada@example.com" },
    });
  });

  test("the path wins over the field code, whatever comes first", () => {
    expect(prefill("form.name=Ada&q1_1=Grace")).toEqual({ form: { name: "Ada" } });
    expect(prefill("q1_1=Grace&form.name=Ada")).toEqual({ form: { name: "Ada" } });
  });

  test("a number field takes a number only", () => {
    expect(prefill("form.seats=42")).toEqual({ form: { seats: "42" } });
    expect(prefill("form.seats=10-50")).toBeUndefined();
  });

  test("an empty value, an unknown field, the whole form and a system parameter fill nothing", () => {
    expect(prefill("form.name=%20&form.gone=x&form=Ada&q1=Ada&lang=de")).toBeUndefined();
  });
});

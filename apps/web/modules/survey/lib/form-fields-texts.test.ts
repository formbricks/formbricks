import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { extractIds, parseRecallInfo, recallToHeadline } from "@/lib/utils/recall";
import { canonicalLocator, locatorOf } from "@/modules/survey/translations-excel/locator";
import { walkSurveyTexts } from "./survey-texts";

const survey = {
  id: "survey",
  welcomeCard: { enabled: false },
  endings: [],
  languages: [],
  hiddenFields: { enabled: true, fieldIds: [] },
  variables: [],
  embeddedFields: [],
  blocks: [
    {
      id: "block",
      name: "Block 1",
      elements: [
        {
          id: "form",
          type: TSurveyElementTypeEnum.FormFields,
          headline: { default: "Your account" },
          required: false,
          fields: [
            {
              id: "name",
              label: { default: "Name", de: "Name" },
              placeholder: { default: "Ada", de: "Ada" },
              required: false,
              inputType: "text",
            },
            { id: "email", label: { default: "Email", de: "E-Mail" }, required: false, inputType: "email" },
          ],
        },
      ],
    },
  ],
} as unknown as TSurvey;

describe("a form's texts", () => {
  const formTexts = walkSurveyTexts(survey).filter(({ key }) => key.includes(".field."));

  test("each field's label and placeholder is translated by the field's id", () => {
    expect(formTexts.map(({ key }) => key)).toEqual([
      "element.form.field.name.label",
      "element.form.field.name.placeholder",
      "element.form.field.email.label",
    ]);
    expect(formTexts[2].value).toEqual({ default: "Email", de: "E-Mail" });
  });

  test("the translation file addresses a field and reads its own address back", () => {
    const locator = locatorOf(formTexts[2]);
    expect(locator).toBe("survey > elements[form] > fields[email] > label");
    expect(canonicalLocator(locator)).toBe(locator);
  });
});

describe("recalling one field of a form", () => {
  const token = "#recall:form.name/fallback:there#";

  test("the token is read whole and shows the field's label in the editor", () => {
    expect(extractIds(`Hi ${token}`)).toEqual(["form.name"]);
    expect(recallToHeadline({ default: `Hi ${token}` }, survey, false, "default").default).toBe("Hi @Name");
  });

  test("the answer of that field is filled in, its fallback when it was left empty", () => {
    expect(parseRecallInfo(`Hi ${token}`, { form: { name: "Ada" } })).toBe("Hi Ada");
    expect(parseRecallInfo(`Hi ${token}`, { form: { email: "ada@example.com" } })).toBe("Hi there");
    expect(parseRecallInfo(`Hi ${token}`, {})).toBe("Hi there");
  });
});

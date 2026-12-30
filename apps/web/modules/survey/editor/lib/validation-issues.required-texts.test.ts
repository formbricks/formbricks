import { block, buildSurvey, t } from "./__mocks__/validation-issues-setup";
import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  extractTranslatableStrings,
  setTranslationAtPathMutable,
} from "@/modules/survey/multi-language-surveys/lib/utils";
import { getSchemaIssues } from "./validation-issues";

const text = (value: string) => ({ default: value, de: `${value} (de)` });
const choices = ["a", "b"].map((id) => ({ id, label: text(id) }));
const question = (id: string, type: string, rest: Record<string, unknown> = {}) => ({
  id,
  type,
  headline: text(`<p>${id}</p>`),
  required: false,
  ...rest,
});
const subField = (name: string, show: boolean) => ({ show, required: false, placeholder: text(name) });
const scale = { scale: "number", lowerLabel: text("Low"), upperLabel: text("High") };

/** A valid, fully translated survey with every kind of text the Translations dialog lists. */
const survey = buildSurvey(
  [
    {
      ...block([
        question("open", "openText", {
          subheader: text("<p>Hint</p>"),
          imageUrl: "https://example.com/a.png",
          imageAltText: text("Photo"),
          placeholder: text("Type here"),
          inputType: "text",
          charLimit: { enabled: false },
        }),
      ]),
      buttonLabel: text("Next"),
      backButtonLabel: text("Back"),
    },
    block([
      question("choice", "multipleChoiceSingle", {
        shuffleOption: "none",
        choices: [...choices, { id: "other", label: text("Other") }],
        otherOptionPlaceholder: text("Specify"),
      }),
    ]),
    block([question("consent", "consent", { label: text("I agree") })]),
    block([question("nps", "nps", { lowerLabel: text("Low"), upperLabel: text("High") })]),
    block([question("rating", "rating", { ...scale, range: 5 })]),
    block([
      question("link", "cta", {
        buttonExternal: true,
        buttonUrl: "https://example.com",
        ctaButtonLabel: text("Open"),
      }),
    ]),
    block([question("plain", "cta", { buttonExternal: false, ctaButtonLabel: text("Open") })]),
    block([question("date", "date", { format: "M-d-y", html: text("<p>Pick</p>") })]),
    block([question("matrix", "matrix", { rows: choices, columns: choices, shuffleOption: "none" })]),
    block([
      question("address", "address", {
        addressLine1: subField("Street", true),
        addressLine2: subField("Extra", false),
        city: subField("City", true),
        state: subField("State", false),
        zip: subField("Zip", true),
        country: subField("Country", false),
      }),
    ]),
    block([
      question("contact", "contactInfo", {
        firstName: subField("First", true),
        lastName: subField("Last", false),
        email: subField("Email", true),
        phone: subField("Phone", false),
        company: subField("Company", false),
      }),
    ]),
  ].map((entry, index) => ({ ...entry, id: `cl9dsxhzt0000qz0h5z6z6${String(index).padStart(3, "0")}` })),
  {
    welcomeCard: {
      enabled: true,
      headline: text("<p>Welcome</p>"),
      subheader: text("<p>Intro</p>"),
      buttonLabel: text("Start"),
      timeToFinish: false,
      showResponseCount: false,
    },
    endings: [
      {
        id: "cl9dsxhzt0000qz0h5z6z6zend",
        type: "endScreen",
        headline: text("<p>Thanks</p>"),
        subheader: text("<p>Bye</p>"),
        buttonLabel: text("Home"),
        buttonLink: "https://example.com",
      },
    ],
  }
);

const without = (paths: readonly string[]): TSurvey => {
  const next = structuredClone(survey);
  paths.forEach((path) => setTranslationAtPathMutable(next, path, "de", ""));
  return next;
};
const texts = extractTranslatableStrings(survey, t);

describe("texts a translation may leave empty", () => {
  test("the survey is valid while every text is translated", () => {
    expect(getSchemaIssues(survey, t, "en-US")).toEqual([]);
  });

  test.each(texts.map(({ path, isRequired }) => [path, isRequired] as const))(
    "%s is marked as the save check treats it (required: %s)",
    (path, isRequired) => {
      expect(getSchemaIssues(without([path]), t, "en-US").length > 0).toBe(isRequired);
    }
  );

  test("Save names the number of missing texts the Language tab shows, optional ones included", () => {
    const missing = [
      "blocks.0.elements.0.headline",
      "blocks.0.buttonLabel",
      "blocks.3.elements.0.lowerLabel",
    ];
    const [issue] = getSchemaIssues(without(missing), t, "en-US");
    expect(issue).toMatchObject({ tab: "language", languageCode: "de" });
    expect(issue.message).toContain('"count":3');
  });
});

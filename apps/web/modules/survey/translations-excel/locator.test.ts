import { describe, expect, test } from "vitest";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import { walkSurveyTexts } from "@/modules/survey/lib/survey-texts";
import { canonicalLocator, indexSurveyTextsByLocator, isRichTextLocator, locatorOf } from "./locator";

const SURVEY = EVERY_TEXT_SURVEY;
const textOf = (key: string) => {
  const text = walkSurveyTexts(SURVEY).find((candidate) => candidate.key === key);
  if (!text) throw new Error(`No text ${key}`);
  return text;
};

describe("translations locator", () => {
  test("rejects an unknown field instead of writing an incomplete locator", () => {
    const text = textOf("element.open.headline");
    const field = { kind: "section" } as unknown as typeof text.field;
    expect(() => locatorOf({ ...text, field })).toThrow("Unhandled survey text field");
  });

  test("names every kind of text by the ids that hold it, in survey order", () => {
    expect(locatorOf(textOf("welcomeCard.headline"))).toBe("survey > welcomeCard > headline");
    expect(locatorOf(textOf("block.block-1.buttonLabel"))).toBe("survey > blocks[block-1] > buttonLabel");
    expect(locatorOf(textOf("element.open.headline"))).toBe("survey > elements[open] > headline");
    expect(locatorOf(textOf("element.single.choice.no.label"))).toBe(
      "survey > elements[single] > choices[no] > label"
    );
    expect(locatorOf(textOf("element.pictures.choice.mug-a.imageAltText"))).toBe(
      "survey > elements[pictures] > choices[mug-a] > imageAltText"
    );
    expect(locatorOf(textOf("element.matrix.row.row-price.label"))).toBe(
      "survey > elements[matrix] > rows[row-price] > label"
    );
    expect(locatorOf(textOf("element.address.addressLine1.placeholder"))).toBe(
      "survey > elements[address] > addressLine1 > placeholder"
    );
    expect(locatorOf(textOf("element.single.otherOptionPlaceholder"))).toBe(
      "survey > elements[single] > otherOptionPlaceholder"
    );
    expect(locatorOf(textOf("ending.ending-thanks.headline"))).toBe(
      "survey > endings[ending-thanks] > headline"
    );
  });

  test("canonicalises whitespace and accepts the locator exactly as exported", () => {
    const locator = "survey > elements[single] > choices[no] > label";

    expect(canonicalLocator(locator)).toBe(locator);
    expect(canonicalLocator("survey>elements[single]>choices[no]>label")).toBe(locator);
    expect(canonicalLocator("  survey >  elements[single]  >  choices[no] > label  ")).toBe(locator);
    expect(canonicalLocator("survey > elements[single] > choices[no] > label > extra")).toBeNull();
  });

  test("refuses a locator that is not built from the grammar", () => {
    expect(canonicalLocator("")).toBeNull();
    expect(canonicalLocator("elements[single] > choices[no] > label")).toBeNull();
    expect(canonicalLocator("survey > elements > choices[no] > label")).toBeNull();
    expect(canonicalLocator("survey > welcomeCard[no] > headline")).toBeNull();
    expect(canonicalLocator("survey > elements[single] > headline")).toBe(
      "survey > elements[single] > headline"
    );
    expect(canonicalLocator("survey > elements[single] > choices[no] > label > extra")).toBeNull();
  });

  test("round-trips an option id that holds a segment character", () => {
    const text = textOf("element.single.choice.no.label");
    const bracketed = {
      ...text,
      field: { kind: "choice" as const, choiceId: "]", index: 0, property: "label" as const },
    };
    const locator = locatorOf(bracketed);

    expect(locator).toBe("survey > elements[single] > choices[%5D] > label");
    expect(canonicalLocator(locator)).toBe(locator);
    expect(canonicalLocator("survey > elements[%5D] > headline")).toBe("survey > elements[%5D] > headline");
  });

  test("keeps an id exactly as decoded, whitespace and empty included", () => {
    expect(canonicalLocator("survey > elements[single] > choices[%20] > label")).toBe(
      "survey > elements[single] > choices[%20] > label"
    );
    expect(canonicalLocator("survey > elements[single] > choices[] > label")).toBe(
      "survey > elements[single] > choices[] > label"
    );

    const text = textOf("element.single.choice.no.label");
    const space = {
      ...text,
      field: { kind: "choice" as const, choiceId: " ", index: 0, property: "label" as const },
    };
    expect(canonicalLocator(locatorOf(space))).toBe("survey > elements[single] > choices[%20] > label");
  });

  test("refuses a malformed escape in an id", () => {
    expect(canonicalLocator("survey > elements[single] > choices[%E0%A4%A] > label")).toBeNull();
  });

  test("indexes every walked text once, and leaves an ambiguous locator out", () => {
    const index = indexSurveyTextsByLocator(SURVEY);

    expect(index.byLocator.size).toBe(walkSurveyTexts(SURVEY).length);
    expect(index.duplicates.size).toBe(0);
    expect(index.byLocator.get("survey > elements[open] > headline")?.key).toBe("element.open.headline");
  });

  test("keeps a locator two texts share out of the index", () => {
    const survey = structuredClone(SURVEY);
    const firstBlock = survey.blocks[0];
    const open = firstBlock?.elements.find((element) => element.id === "open");
    if (!firstBlock || !open) throw new Error("fixture element missing");
    firstBlock.elements.push(structuredClone(open));

    const index = indexSurveyTextsByLocator(survey);

    expect(index.byLocator.has("survey > elements[open] > headline")).toBe(false);
    expect(index.duplicates.has("survey > elements[open] > headline")).toBe(true);
  });

  test("knows which locators name stored rich text", () => {
    expect(isRichTextLocator("survey > welcomeCard > headline")).toBe(true);
    expect(isRichTextLocator("survey > elements[open] > subheader")).toBe(true);
    expect(isRichTextLocator("survey > elements[date] > html")).toBe(true);
    expect(isRichTextLocator("survey > elements[open] > placeholder")).toBe(false);
    expect(isRichTextLocator("survey > elements[single] > choices[no] > label")).toBe(false);
    expect(isRichTextLocator("survey > elements[address] > addressLine1 > placeholder")).toBe(false);
  });

  test("agrees with every text's own isRichText, so the server sanitizes each field as the editor stores it", () => {
    for (const text of walkSurveyTexts(EVERY_TEXT_SURVEY)) {
      expect({ locator: locatorOf(text), rich: isRichTextLocator(locatorOf(text)) }).toEqual({
        locator: locatorOf(text),
        rich: text.isRichText,
      });
    }
  });
});

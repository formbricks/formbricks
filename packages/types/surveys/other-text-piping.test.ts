import { describe, expect, test } from "vitest";
import {
  PIPED_OTHER_OPTION_ID,
  getOtherTextOfAnswer,
  getPipedOtherText,
  isPipedOtherOption,
  withPipedOtherAnswer,
  withPipedOtherOption,
} from "./other-text-piping";

/**
 * Piped "Other" text (ENG-7427): C1 asks which brands the respondent knows, with "Other – please
 * specify". C2 carries forward the brands picked in C1, and its "Other" shows the text typed in C1.
 */

const option = (id: string, label: string, de = `${label} (de)`) => ({ id, label: { default: label, de } });

const brands = (type: string) => ({
  id: "c1",
  type,
  choices: [option("acme", "Acme"), option("globex", "Globex"), option("other", "Other")],
});

const target = (type: string, extra: Record<string, unknown> = {}) => ({
  id: "c2",
  type,
  optionsCopiedFrom: "c1",
  choices: [option("acme", "Acme"), option("other", "Other"), option("none", "None")],
  ...extra,
});

const blocks = (source: object, question: object) => [
  { id: "b1", elements: [source] },
  { id: "b2", elements: [question] },
];

describe("getOtherTextOfAnswer", () => {
  test("a single select's Other text is the answer naming no option", () => {
    const source = brands("multipleChoiceSingle");
    expect(getOtherTextOfAnswer(source, "XYZ brand", "default")).toBe("XYZ brand");
    expect(getOtherTextOfAnswer(source, "Acme", "default")).toBeUndefined();
    // A label in another language still names the option.
    expect(getOtherTextOfAnswer(source, "Globex (de)", "default")).toBeUndefined();
    // Other picked, nothing typed yet.
    expect(getOtherTextOfAnswer(source, "", "default")).toBeUndefined();
  });

  test("a multi select's Other text is the entry after the Other marker", () => {
    const source = brands("multipleChoiceMulti");
    expect(getOtherTextOfAnswer(source, ["Acme", "", "XYZ brand"], "default")).toBe("XYZ brand");
    expect(getOtherTextOfAnswer(source, ["Acme", ""], "default")).toBeUndefined();
    expect(getOtherTextOfAnswer(source, ["Acme", "Globex"], "default")).toBeUndefined();
  });

  test("a ranking's Other text is the unmatched slot", () => {
    expect(getOtherTextOfAnswer(brands("ranking"), ["Globex", "XYZ brand", "Acme"], "default")).toBe(
      "XYZ brand"
    );
  });

  test("a source without an Other option has no Other text", () => {
    const source = { ...brands("multipleChoiceSingle"), choices: [option("acme", "Acme")] };
    expect(getOtherTextOfAnswer(source, "XYZ brand", "default")).toBeUndefined();
  });
});

describe("getPipedOtherText", () => {
  const c2 = target("multipleChoiceSingle");
  const survey = blocks(brands("multipleChoiceMulti"), c2);

  test("the Other text of the source's answer", () => {
    expect(getPipedOtherText(survey, c2, { c1: ["Acme", "", "XYZ brand"] }, "default")).toBe("XYZ brand");
  });

  test("nothing when the source has no Other text or no answer", () => {
    expect(getPipedOtherText(survey, c2, { c1: ["Acme"] }, "default")).toBeUndefined();
    expect(getPipedOtherText(survey, c2, {}, "default")).toBeUndefined();
  });

  test("nothing when the question carries nothing forward, has no Other, or names a missing source", () => {
    const data = { c1: ["", "XYZ brand"] };
    expect(
      getPipedOtherText(survey, { ...c2, optionsCopiedFrom: undefined }, data, "default")
    ).toBeUndefined();
    expect(
      getPipedOtherText(survey, { ...c2, choices: [option("acme", "Acme")] }, data, "default")
    ).toBeUndefined();
    expect(getPipedOtherText(survey, { ...c2, optionsCopiedFrom: "gone" }, data, "default")).toBeUndefined();
  });

  test("nothing from a source that cannot have Other text", () => {
    const pictures = blocks({ id: "c1", type: "pictureSelection", choices: [option("other", "Other")] }, c2);
    expect(getPipedOtherText(pictures, c2, { c1: ["XYZ brand"] }, "default")).toBeUndefined();
  });
});

describe("getPipedOtherText when the text names an option of the question", () => {
  const c2 = target("multipleChoiceSingle");
  const survey = blocks(brands("multipleChoiceMulti"), c2);

  test("pipes nothing: the respondent picks that option itself", () => {
    // "None" is an option of C2 only, so in C1 it is Other text.
    expect(getPipedOtherText(survey, c2, { c1: ["", "None"] }, "default")).toBeUndefined();
    expect(getPipedOtherText(survey, c2, { c1: ["", "None (de)"] }, "default")).toBeUndefined();
    expect(getPipedOtherText(survey, c2, { c1: ["", "none"] }, "default")).toBeUndefined();
  });
});

describe("withPipedOtherOption", () => {
  const c2 = target("multipleChoiceMulti");

  test("turns Other into an ordinary option labelled with the text in every language", () => {
    const piped = withPipedOtherOption(c2, "XYZ brand");
    expect(piped.choices.map((choice) => choice.id)).toEqual(["acme", PIPED_OTHER_OPTION_ID, "none"]);
    expect(piped.choices[1].label).toEqual({ default: "XYZ brand", de: "XYZ brand" });
    expect(c2.choices[1].id).toBe("other");
  });

  test("gives the piped option an id no authored option has", () => {
    const clash = { ...c2, choices: [option(PIPED_OTHER_OPTION_ID, "A"), ...c2.choices] };
    const ids = withPipedOtherOption(clash, "XYZ brand").choices.map((choice) => choice.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe(PIPED_OTHER_OPTION_ID);
  });

  test("gives the piped option an id no authored option has as its label either", () => {
    const clash = { ...c2, choices: [option("a", PIPED_OTHER_OPTION_ID, "x"), ...c2.choices] };
    const piped = withPipedOtherOption(clash, "XYZ brand").choices.find(
      (choice) => choice.label.default === "XYZ brand"
    );
    expect(piped?.id).not.toBe(PIPED_OTHER_OPTION_ID);
    expect(piped?.id.startsWith(PIPED_OTHER_OPTION_ID)).toBe(true);
  });

  test("marks the piped option, and only it, as piped", () => {
    const clash = { ...c2, choices: [option(PIPED_OTHER_OPTION_ID, "A"), ...c2.choices] };
    const marked = withPipedOtherOption(clash, "XYZ brand").choices.map(isPipedOtherOption);
    expect(marked).toEqual([false, false, true, false]);
  });

  test("leaves the question as it is without a text", () => {
    expect(withPipedOtherOption(c2, undefined)).toBe(c2);
  });
});

describe("withPipedOtherAnswer", () => {
  test("follows a changed text in the source", () => {
    const single = target("multipleChoiceSingle");
    expect(withPipedOtherAnswer(single, "XYZ", "XYZ brand", "default")).toBe("XYZ brand");
    expect(withPipedOtherAnswer(single, "Acme", "XYZ brand", "default")).toBe("Acme");

    const multi = target("multipleChoiceMulti");
    expect(withPipedOtherAnswer(multi, ["Acme", "XYZ"], "XYZ brand", "default")).toEqual([
      "Acme",
      "XYZ brand",
    ]);
  });

  test("returns the answer itself when nothing changes", () => {
    const multi = target("multipleChoiceMulti");
    const value = ["Acme", "XYZ brand"];
    expect(withPipedOtherAnswer(multi, value, "XYZ brand", "default")).toBe(value);
    expect(withPipedOtherAnswer(multi, ["XYZ"], undefined, "default")).toEqual(["XYZ"]);
  });
});

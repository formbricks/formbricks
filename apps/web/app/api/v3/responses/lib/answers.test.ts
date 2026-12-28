import { answer, choice, element, i18n, only, planFor, withSelections } from "./__mocks__/answers-setup";
import { describe, expect, test } from "vitest";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import { serializeAnswers } from "./answers";
import type { TV3ResponseAnswer } from "./resources";

const toggle = (placeholder: string) => ({ show: true, required: false, placeholder: i18n(placeholder) });

const withFields = (responseAnswer: TV3ResponseAnswer) => {
  if (!("fields" in responseAnswer) || responseAnswer.elementType === "formFields")
    throw new Error(`expected a composite answer, got ${responseAnswer.elementType}`);
  return responseAnswer;
};

describe("serializeAnswers — one branch per element type", () => {
  test("openText returns a string even when the input type is numeric", () => {
    const el = element({ id: "q1", type: "openText", inputType: "number" });

    expect(answer([el], { q1: "42" })).toMatchObject({
      elementType: "openText",
      valueText: "42",
      inputType: "number",
    });
  });

  /** `ZSurveyNPSElement` declares neither `range` nor `scale`; NPS is 0–10 by definition. */
  test("nps carries a hardcoded 0–10 range and no scale", () => {
    const el = element({ id: "q1", type: "nps" });
    const result = answer([el], { q1: 9 });

    expect(result).toMatchObject({ elementType: "nps", valueNumber: 9, range: { min: 0, max: 10 } });
    expect(result).not.toHaveProperty("scale");
  });

  test.each([
    ["rating", 7, "star"],
    ["csat", 5, "smiley"],
    ["ces", 7, "number"],
  ])("%s carries its own range and scale", (type, range, scale) => {
    const el = element({ id: "q1", type, range, scale });

    expect(answer([el], { q1: 4 })).toMatchObject({
      elementType: type,
      valueNumber: 4,
      range: { min: 1, max: range },
      scale,
    });
  });

  test.each([
    ["accepted", true],
    ["", false],
  ])("consent %s reads as %s and keeps the raw token", (raw, expected) => {
    const el = element({ id: "q1", type: "consent", label: i18n("I agree") });

    expect(answer([el], { q1: raw })).toMatchObject({ valueBoolean: expected, rawValue: raw });
  });

  /** `dismissed` is a real legacy token for a skipped CTA and must read as false, not as missing. */
  test.each([
    ["clicked", true],
    ["dismissed", false],
    ["", false],
  ])("cta %s reads as %s", (raw, expected) => {
    const el = element({ id: "q1", type: "cta" });

    expect(answer([el], { q1: raw })).toMatchObject({ valueBoolean: expected, rawValue: raw });
  });

  test.each([
    ["booked", true],
    ["skipped", false],
  ])("cal %s reports booked=%s and the raw token", (raw, expected) => {
    const el = element({ id: "q1", type: "cal", calUserName: "someone" });

    expect(answer([el], { q1: raw })).toMatchObject({ booked: expected, rawValue: raw });
  });

  describe("cal booking details", () => {
    const calEl = element({ id: "q1", type: "cal", calUserName: "someone" });
    const booking = { status: "booked", startTime: "2026-11-05T10:00:00.000Z", title: "Intro call" };
    const serialize = (el: TSurveyElement, data: Record<string, unknown>, calBookings: unknown) => {
      const { answers, unresolved } = serializeAnswers(
        planFor([el]),
        data as never,
        undefined,
        calBookings as never
      );
      expect(unresolved).toEqual([]);
      return answers[0];
    };

    test("the stored booking rides on the answer, and rawValue stays the stored string", () => {
      expect(serialize(calEl, { q1: "booked" }, { q1: booking })).toMatchObject({
        elementType: "cal",
        booked: true,
        rawValue: "booked",
        booking,
      });
    });

    test("a stored booking is not published for an answer that is no longer booked", () => {
      expect(serialize(calEl, { q1: "" }, { q1: booking })).toMatchObject({ booked: false });
      expect(serialize(calEl, { q1: "" }, { q1: booking })).not.toHaveProperty("booking");
    });

    test("an answer without stored details has no booking key", () => {
      expect(serialize(calEl, { q1: "booked" }, undefined)).not.toHaveProperty("booking");
      expect(serialize(calEl, { q1: "booked" }, null)).not.toHaveProperty("booking");
      expect(serialize(calEl, { q1: "booked" }, { other: booking })).not.toHaveProperty("booking");
    });

    test("a stored value that is not a booking is not published", () => {
      expect(serialize(calEl, { q1: "booked" }, { q1: { status: "cancelled" } })).not.toHaveProperty(
        "booking"
      );
    });

    test("fields outside the published booking are cut before they reach the body", () => {
      const result = serialize(calEl, { q1: "booked" }, { q1: { ...booking, injected: "x" } });

      expect(result).toMatchObject({ booking });
      expect((result as { booking: object }).booking).not.toHaveProperty("injected");
    });

    test("only a cal element carries a booking", () => {
      const text = element({ id: "q1", type: "openText" });

      expect(serialize(text, { q1: "hello" }, { q1: booking })).not.toHaveProperty("booking");
    });
  });

  /** Older clients wrote the element's display format; reformatting without knowing which moves the date. */
  test.each(["2026-09-09", "09-09-2026"])("date %s is returned verbatim", (raw) => {
    const el = element({ id: "q1", type: "date", format: "d-M-y" });

    expect(answer([el], { q1: raw })).toMatchObject({ elementType: "date", valueDate: raw });
  });

  test("fileUpload reports the urls and their count", () => {
    const el = element({ id: "q1", type: "fileUpload", allowMultipleFiles: true });

    expect(answer([el], { q1: ["/a.png", "/b.pdf"] })).toMatchObject({
      fileUrls: ["/a.png", "/b.pdf"],
      fileCount: 2,
    });
  });

  test("signature reports the stored url as one imageUrl string, as stored", () => {
    const el = element({ id: "q1", type: "signature", allowTypedSignature: true });
    const url = "/storage/ws/private/surveys/s/elements/q1/signature--fid--abc.png";

    expect(answer([el], { q1: url })).toEqual({
      position: 1,
      elementId: "q1",
      elementLabel: expect.any(String),
      elementType: "signature",
      imageUrl: url,
    });
  });

  test("a skipped signature stored as an empty string is still returned, with an empty imageUrl", () => {
    const el = element({ id: "q1", type: "signature", allowTypedSignature: true });

    expect(only([el], { q1: "" })).toEqual({
      answers: [
        {
          position: 1,
          elementId: "q1",
          elementLabel: expect.any(String),
          elementType: "signature",
          imageUrl: "",
        },
      ],
      unresolved: [],
    });
  });
});

describe("composite answers keep every slot", () => {
  const address = element({
    id: "q1",
    type: "address",
    addressLine1: toggle("Street"),
    addressLine2: toggle("Apt"),
    city: toggle("City"),
    state: toggle("State"),
    zip: toggle("ZIP"),
    country: toggle("Country"),
  });

  /**
   * The trap this exists for: the stored value is a fixed-length positional array, so dropping a
   * blank shifts every later value onto the wrong field and makes the stored array unreconstructable.
   */
  test("address emits all six slots in storage order, blanks included", () => {
    const result = withFields(answer([address], { q1: ["Rua A", "", "Lisboa", "", "1000-001", "PT"] }));

    expect(result.fields.map((f: { fieldId: string }) => f.fieldId)).toEqual([
      "addressLine1",
      "addressLine2",
      "city",
      "state",
      "zip",
      "country",
    ]);
    expect(result.fields.map((f: { slot: number }) => f.slot)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(result.fields[1]).toMatchObject({ fieldId: "addressLine2", valueText: "" });
    expect(result.fields[5]).toMatchObject({ fieldId: "country", valueText: "PT" });
  });

  test("the sub-field label comes from the element's placeholder", () => {
    const result = withFields(answer([address], { q1: ["Rua A", "", "", "", "", ""] }));

    expect(result.fields[0]).toMatchObject({ fieldId: "addressLine1", fieldLabel: "Street" });
  });

  test("a short stored array still yields every slot, padded", () => {
    const result = withFields(answer([address], { q1: ["Rua A"] }));

    expect(result.fields).toHaveLength(6);
    expect(result.fields[3]).toMatchObject({ fieldId: "state", valueText: "" });
  });

  test("contactInfo uses its own five fields", () => {
    const el = element({
      id: "q1",
      type: "contactInfo",
      firstName: toggle("First"),
      lastName: toggle("Last"),
      email: toggle("Email"),
      phone: toggle("Phone"),
      company: toggle("Company"),
    });

    expect(
      withFields(answer([el], { q1: ["Ada", "L", "a@b.c", "", ""] })).fields.map((f) => f.fieldId)
    ).toEqual(["firstName", "lastName", "email", "phone", "company"]);
  });
});

describe("formFields names each field it carries", () => {
  const form = element({
    id: "q1",
    type: "formFields",
    fields: [
      { id: "org", code: "q1_1", label: i18n("Organization name", { de: "Name der Organisation" }) },
      { id: "site", label: i18n("Website") },
      { id: "email", code: "q1_3", label: i18n("Email") },
    ],
  });

  test("lists the filled fields in form order with label and code", () => {
    expect(answer([form], { q1: { email: "ana@example.org", org: "Acme" } })).toMatchObject({
      elementType: "formFields",
      fields: [
        {
          fieldId: "org",
          fieldCode: "q1_1",
          fieldLabel: "Organization name",
          valueText: "Acme",
          match: "exact",
        },
        { fieldId: "email", fieldCode: "q1_3", fieldLabel: "Email", valueText: "ana@example.org" },
      ],
    });
  });

  test("returns blank values as stored, so a client can rebuild the answer from the list", () => {
    const stored = { q1: { org: "Acme", site: "  ", old: "" } };
    expect(answer([form], stored)).toMatchObject({
      fields: [
        { fieldId: "org", valueText: "Acme", match: "exact" },
        { fieldId: "site", valueText: "  ", match: "exact" },
        { fieldId: "old", valueText: "", match: "unmatched" },
      ],
    });
  });

  test("uses the response's language for the labels", () => {
    const { answers } = serializeAnswers(
      planFor([form], "de"),
      { q1: { org: "Acme", site: "acme.org" } },
      undefined
    );
    expect(answers[0]).toMatchObject({
      fields: [{ fieldLabel: "Name der Organisation" }, { fieldLabel: "Website", fieldCode: null }],
    });
  });

  test("keeps a value whose field is gone, last and unmatched", () => {
    expect(answer([form], { q1: { old: "42", org: "Acme" } })).toMatchObject({
      fields: [
        { fieldId: "org" },
        { fieldId: "old", fieldCode: null, fieldLabel: "old", valueText: "42", match: "unmatched" },
      ],
    });
  });

  test("a stored value that isn't a record of texts is unresolved", () => {
    const { answers, unresolved } = only([form], { q1: ["Acme"] });
    expect(answers).toEqual([]);
    expect(unresolved).toHaveLength(1);
  });
});

describe("choice resolution follows id → label → other → unmatched", () => {
  const withOther = element({
    id: "q1",
    type: "multipleChoiceSingle",
    choices: [choice("c1", "Blue"), choice("c2", "Green"), choice("other", "Other")],
  });
  const withoutOther = element({
    id: "q1",
    type: "multipleChoiceSingle",
    choices: [choice("c1", "Blue"), choice("c2", "Green")],
  });

  /**
   * "None of the above" is an author-written, translatable option, and the renderer stores its
   * label like any other. Reserving its id made a respondent who chose it come back as an Other
   * write-in — filed under Other by any consumer grouping on `optionId`, exactly as the contract
   * tells them to.
   */
  test("a none-of-the-above selection resolves to the none option, not to Other", () => {
    const withNone = element({
      id: "q1",
      type: "multipleChoiceSingle",
      choices: [choice("c1", "Blue"), choice("none", "None of the above"), choice("other", "Other")],
    });

    expect(withSelections(answer([withNone], { q1: "None of the above" })).selections[0]).toMatchObject({
      optionId: "none",
      optionLabel: "None of the above",
      match: "label",
    });
  });

  /** Without an Other choice the old behaviour was worse still: `unmatched`, naming nothing. */
  test("a none selection resolves even when the element offers no Other choice", () => {
    const noneNoOther = element({
      id: "q1",
      type: "multipleChoiceSingle",
      choices: [choice("c1", "Blue"), choice("none", "Keine Angabe")],
    });

    expect(withSelections(answer([noneNoOther], { q1: "Keine Angabe" })).selections[0]).toMatchObject({
      optionId: "none",
      match: "label",
    });
  });

  /** `other` stays reserved: a blank write-in stores `""`, so a literal "other" is a label. */
  test("a stored `other` is still treated as a write-in label, not as the Other option id", () => {
    const withOtherChoice = element({
      id: "q1",
      type: "multipleChoiceSingle",
      choices: [choice("c1", "Blue"), choice("other", "Other")],
    });

    expect(withSelections(answer([withOtherChoice], { q1: "other" })).selections[0]).toMatchObject({
      match: "other",
      rawValue: "other",
    });
  });

  test("a stored label resolves to its option", () => {
    expect(withSelections(answer([withOther], { q1: "Green" })).selections[0]).toMatchObject({
      optionId: "c2",
      optionLabel: "Green",
      match: "label",
    });
  });

  test("a stored id resolves exactly, and takes precedence over label matching", () => {
    expect(withSelections(answer([withOther], { q1: "c1" })).selections[0]).toMatchObject({
      optionId: "c1",
      optionLabel: "Blue",
      match: "exact",
    });
  });

  /**
   * The Other option is a real option with a real id, so a write-in names it. Returning nulls would
   * emit the exact payload the contract reserves for "nothing resolved" while `match` claims the
   * opposite — and a client branching on `optionId === null` would file every write-in as
   * unresolvable.
   */
  test("a write-in names the Other option rather than nulling it", () => {
    expect(withSelections(answer([withOther], { q1: "Teal" })).selections[0]).toMatchObject({
      optionId: "other",
      optionLabel: "Other",
      rawValue: "Teal",
      match: "other",
    });
  });

  /** The renderer stores `""` for Other-selected-but-blank; it is a selection, not a missing value. */
  test("a blank Other selection still names the Other option", () => {
    expect(withSelections(answer([withOther], { q1: "" })).selections[0]).toMatchObject({
      optionId: "other",
      rawValue: "",
      match: "other",
    });
  });

  /**
   * `"other"` is a behaviour id, not a value the renderer ever stores — it stores `""` for that.
   * So a stored `"other"` is a label reading "other", and matching it by id names the wrong choice.
   */
  test("a stored value equal to a reserved choice id is not matched by id", () => {
    const el = element({
      id: "q1",
      type: "multipleChoiceSingle",
      choices: [choice("c1", "Blue"), { id: "other", label: i18n("Other") }],
    });

    expect(withSelections(answer([el], { q1: "other" })).selections[0]).toMatchObject({
      optionId: "other",
      match: "other",
      rawValue: "other",
    });
  });

  /**
   * The distinction the contract is explicit about: a renamed option and a genuine write-in are
   * byte-identical as stored, so an element with no Other input must never claim one.
   */
  test("an unresolvable value on an element with no Other reports `unmatched`, not `other`", () => {
    expect(withSelections(answer([withoutOther], { q1: "Teal" })).selections[0]).toMatchObject({
      rawValue: "Teal",
      match: "unmatched",
      optionId: null,
    });
  });

  test("the value survives even when nothing resolves", () => {
    expect(withSelections(answer([withoutOther], { q1: "Teal" })).selections[0].rawValue).toBe("Teal");
  });

  test("multipleChoiceMulti resolves each entry independently", () => {
    const el = element({
      id: "q1",
      type: "multipleChoiceMulti",
      choices: [choice("c1", "Blue"), choice("other", "Other")],
    });
    const selections = withSelections(answer([el], { q1: ["Blue", "Chartreuse"] })).selections;

    expect(selections.map((s) => [s.match, s.optionId])).toEqual([
      ["label", "c1"],
      ["other", "other"],
    ]);
  });

  /** `ZSurveyPictureChoice` is `{id, imageUrl}` — no label to resolve, so ids match exactly. */
  test("pictureSelection matches on id and reports a null label", () => {
    const el = element({
      id: "q1",
      type: "pictureSelection",
      choices: [
        { id: "p1", imageUrl: "/a.png" },
        { id: "p2", imageUrl: "/b.png" },
      ],
    });

    expect(withSelections(answer([el], { q1: ["p2"] })).selections[0]).toMatchObject({
      optionId: "p2",
      optionLabel: null,
      match: "exact",
    });
  });

  test("ranking numbers its selections from one, in stored order", () => {
    const el = element({
      id: "q1",
      type: "ranking",
      choices: [choice("c1", "Speed"), choice("c2", "Price"), choice("c3", "Support")],
    });
    const selections = withSelections(answer([el], { q1: ["Support", "Speed", "Price"] })).selections;

    expect(selections.map((s) => [s.rank, s.optionId])).toEqual([
      [1, "c3"],
      [2, "c1"],
      [3, "c2"],
    ]);
  });

  test("no rank is emitted for non-ranking selections", () => {
    expect(withSelections(answer([withOther], { q1: "Blue" })).selections[0]).not.toHaveProperty("rank");
  });
});

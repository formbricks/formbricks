import { describe, expect, test, vi } from "vitest";
import type { TSurveyElement } from "@formbricks/types/surveys/elements";
import { buildAnswerPlan, serializeAnswers } from "./answers";
import type { TV3ResponseAnswer } from "./resources";

vi.mock("server-only", () => ({}));

const i18n = (value: string, extra: Record<string, string> = {}) => ({ default: value, ...extra });

const element = (over: Record<string, unknown>): TSurveyElement =>
  ({ headline: i18n("Headline"), required: false, ...over }) as unknown as TSurveyElement;

const choice = (id: string, label: string) => ({ id, label: i18n(label) });

const toggle = (placeholder: string) => ({ show: true, required: false, placeholder: i18n(placeholder) });

/** One block holding every element under test, so positions come out of a real flatten. */
const planFor = (elements: TSurveyElement[], lookupKey = "default") =>
  buildAnswerPlan([{ id: "blk", name: "Block", elements }], lookupKey);

const only = (elements: TSurveyElement[], data: Record<string, unknown>, ttc?: Record<string, number>) =>
  serializeAnswers(planFor(elements), data as never, ttc);

const answer = (elements: TSurveyElement[], data: Record<string, unknown>, ttc?: Record<string, number>) => {
  const { answers, unresolved } = only(elements, data, ttc);
  expect(unresolved, `unexpected unresolved: ${JSON.stringify(unresolved)}`).toEqual([]);
  return answers[0];
};

/**
 * Narrow the answer union to the variant carrying a given value field.
 *
 * `answers[0]` is the nine-member union, so `.selections` / `.fields` / `.rows` are not reachable on
 * it. `Extract<…, { elementType: "x" }>` does not work here: the grouped variants declare
 * `elementType` as a four-literal enum, so extracting on one literal yields `never` and every access
 * below it silently types as `never` while still compiling. The `in` operator narrows on the field
 * that actually distinguishes them.
 */
const withSelections = (answer: TV3ResponseAnswer) => {
  if (!("selections" in answer)) throw new Error(`expected a choice answer, got ${answer.elementType}`);
  return answer;
};

const withFields = (answer: TV3ResponseAnswer) => {
  if (!("fields" in answer) || answer.elementType === "formFields")
    throw new Error(`expected a composite answer, got ${answer.elementType}`);
  return answer;
};

const withRows = (answer: TV3ResponseAnswer) => {
  if (!("rows" in answer)) throw new Error(`expected a matrix answer, got ${answer.elementType}`);
  return answer;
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

  test("leaves out a field holding only spaces, as exports and the response card do", () => {
    const stored = { q1: { org: "Acme", site: "  ", old: " " } };
    expect(answer([form], stored)).toMatchObject({ fields: [{ fieldId: "org", valueText: "Acme" }] });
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

describe("matrix is keyed by localized labels, never ids", () => {
  const el = element({
    id: "q1",
    type: "matrix",
    rows: [choice("r1", "Speed"), choice("r2", "Price")],
    columns: [choice("col1", "Good"), choice("col2", "Bad")],
  });

  /**
   * The contract: "One entry per row the respondent answered. Rows left blank are omitted rather
   * than returned." A blank row was coming back as an `unmatched` entry — a row that was never
   * answered, reported as one whose column could not be resolved.
   */
  test("a row left blank is omitted rather than returned as unmatched", () => {
    const rows = withRows(answer([el], { q1: { Speed: "Good", Price: "" } })).rows;

    expect(rows.map((row) => row.rowId)).toEqual(["r1"]);
  });

  test("resolves both sides and keeps the stored key verbatim", () => {
    const rows = withRows(answer([el], { q1: { Speed: "Good" } })).rows;

    expect(rows[0]).toMatchObject({
      rawKey: "Speed",
      rowId: "r1",
      rowLabel: "Speed",
      columnId: "col1",
      columnLabel: "Good",
      rawValue: "Good",
      match: "label",
    });
  });

  test("a row that no longer resolves falls back to the stored key and nulls the ids", () => {
    const rows = withRows(answer([el], { q1: { Reliability: "Excellent" } })).rows;

    expect(rows[0]).toMatchObject({
      rawKey: "Reliability",
      rowId: null,
      rowLabel: "Reliability",
      columnId: null,
      columnLabel: null,
      match: "unmatched",
    });
  });
});

describe("unreadable values become unresolved rather than throwing or guessing", () => {
  test.each([
    ["openText holding an array", { id: "q1", type: "openText" }, ["a"]],
    ["nps holding a string", { id: "q1", type: "nps" }, "9"],
    ["matrix holding a string", { id: "q1", type: "matrix", rows: [], columns: [] }, "Good"],
    ["fileUpload holding a string", { id: "q1", type: "fileUpload", allowMultipleFiles: false }, "/a.png"],
    ["signature holding an array", { id: "q1", type: "signature", allowTypedSignature: true }, ["/a.png"]],
    ["signature holding a number", { id: "q1", type: "signature", allowTypedSignature: true }, 5],
    ["address holding an object", { id: "q1", type: "address" }, { city: "Lisboa" }],
  ])("%s", (_label, el, raw) => {
    const { answers, unresolved } = only([element(el)], { q1: raw });

    expect(answers).toEqual([]);
    expect(unresolved).toEqual([{ key: "q1", rawValue: raw, reason: "valueShapeMismatch" }]);
  });

  /**
   * A hidden field's value shares this map with answers, keyed by the field's name. Before the plan
   * knew the survey's declared fields it looked exactly like a deleted element, so every hidden
   * field on every response was published twice — once in `embeddedData[]` and once here as a
   * deletion that never happened.
   */
  test("a declared hidden field is neither an answer nor an unresolved deletion", () => {
    const plan = buildAnswerPlan(
      [{ id: "blk", name: "Block", elements: [element({ id: "q1", type: "openText" })] }],
      "default",
      ["plan"]
    );
    const { answers, unresolved } = serializeAnswers(plan, { q1: "answered", plan: "enterprise" }, undefined);

    expect(answers.map((a) => a.elementId)).toEqual(["q1"]);
    expect(unresolved).toEqual([]);
  });

  /**
   * The collision the ingest contract already settles: a question answer owns the address, so the
   * declared field is dropped at ingest (`element_id_collision`) and the value stored under that
   * key is the respondent's answer. Skipping it as a hidden field would relabel a real answer as
   * caller-supplied context, and hide it from the one collection it belongs in.
   */
  test("a declared field whose name is an element id does not suppress that element's answer", () => {
    const plan = buildAnswerPlan(
      [{ id: "blk", name: "Block", elements: [element({ id: "plan", type: "openText" })] }],
      "default",
      ["plan"]
    );
    const { answers, unresolved } = serializeAnswers(plan, { plan: "answered" }, undefined);

    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ elementId: "plan", valueText: "answered" });
    expect(unresolved).toEqual([]);
    expect(plan.ingestedStorageKeys.has("plan")).toBe(false);
  });

  /** Case-sensitive, like the ingest contract: `Plan` and `plan` are different storage slots. */
  test("a declared field differing only by case is still skipped as a hidden field", () => {
    const plan = buildAnswerPlan(
      [{ id: "blk", name: "Block", elements: [element({ id: "plan", type: "openText" })] }],
      "default",
      ["Plan"]
    );
    const { answers, unresolved } = serializeAnswers(plan, { plan: "answered", Plan: "hidden" }, undefined);

    expect(answers.map((a) => a.elementId)).toEqual(["plan"]);
    expect(unresolved).toEqual([]);
  });

  /**
   * `verifiedEmail` is the respondent's verified address, stamped into the answer map by the email
   * gate rather than sent by anyone. `unresolved[]` publishes `rawValue` verbatim, so reporting it
   * would put a real address in both views of every gated response.
   */
  test("a runtime-stamped system key is dropped rather than reported with its value", () => {
    const { answers, unresolved } = only([element({ id: "q1", type: "openText" })], {
      q1: "kept",
      verifiedEmail: "respondent@example.test",
    });

    expect(answers.map((a) => a.elementId)).toEqual(["q1"]);
    expect(unresolved).toEqual([]);
  });

  /**
   * The suppression is keyed on the element lookup failing first. A legacy survey can hold an
   * element whose id is one of those names, and its answer is a real answer.
   */
  test("an element whose id is a system key still serializes its answer", () => {
    const { answers, unresolved } = only([element({ id: "start", type: "openText" })], {
      start: "the answer",
    });

    expect(answers[0]).toMatchObject({ elementId: "start", valueText: "the answer" });
    expect(unresolved).toEqual([]);
  });

  /** `rawValue` is a four-shape union with no null member, so a JSON null cannot be reported. */
  test("a JSON null is skipped rather than emitted as an unreportable rawValue", () => {
    const { answers, unresolved } = only([element({ id: "q1", type: "openText" })], {
      q1: "kept",
      legacy_null: null,
    });

    expect(answers.map((a) => a.elementId)).toEqual(["q1"]);
    expect(unresolved).toEqual([]);
  });

  /**
   * The composite guard the module calls its own "never silently drop bytes" promise: an array
   * longer than the slot list cannot be mapped positionally without discarding the tail.
   */
  test("a composite array longer than its slot list is reported whole, not truncated", () => {
    const raw = ["a", "b", "c", "d", "e", "f", "g"];
    const { answers, unresolved } = only([element({ id: "q1", type: "address" })], { q1: raw });

    expect(answers).toEqual([]);
    expect(unresolved).toEqual([{ key: "q1", rawValue: raw, reason: "valueShapeMismatch" }]);
  });

  /**
   * The `valueShapeMismatch` twin of the orphan cases below. The element exists here, which is what
   * made this one easy to miss: `serializeOne` answering `valueShapeMismatch` says exactly that the
   * stored bytes do not fit it, so they are as likely to sit outside the four published shapes as an
   * orphan's. Casting shipped them verbatim into a field the committed schema types as one of four.
   */
  test.each([
    ["a matrix holding a number", "matrix", { "Row A": 5 }],
    ["a ranking holding numbers", "ranking", [1, 2]],
    ["an openText holding a boolean", "openText", true],
    ["a nested array", "openText", [["a"]]],
  ])("%s is reported nowhere rather than published", (_label, type, raw) => {
    const { answers, unresolved } = only([element({ id: "q1", type: type })], {
      q1: raw,
    });

    expect(answers).toEqual([]);
    expect(unresolved).toEqual([]);
  });

  test("a key with no element in the current definition is reported, not dropped", () => {
    const { answers, unresolved } = only([element({ id: "q1", type: "openText" })], {
      q1: "kept",
      gone: "also kept",
    });

    expect(answers).toHaveLength(1);
    expect(unresolved).toEqual([{ key: "gone", rawValue: "also kept", reason: "elementNotInSurvey" }]);
  });

  test("one bad value does not stop the others", () => {
    const { answers, unresolved } = only(
      [element({ id: "q1", type: "openText" }), element({ id: "q2", type: "nps" })],
      { q1: ["bad"], q2: 10 }
    );

    expect(answers).toHaveLength(1);
    expect(unresolved).toHaveLength(1);
  });
});

describe("position, order and timing", () => {
  const els = [
    element({ id: "q1", type: "openText" }),
    element({ id: "q2", type: "openText" }),
    element({ id: "q3", type: "openText" }),
  ];

  test("answers come back in survey order regardless of the stored key order", () => {
    const { answers } = only(els, { q3: "c", q1: "a", q2: "b" });

    expect(answers.map((a) => a.elementId)).toEqual(["q1", "q2", "q3"]);
    expect(answers.map((a) => a.position)).toEqual([1, 2, 3]);
  });

  test("timing converts to seconds", () => {
    expect(answer(els, { q1: "a" }, { q1: 4321.6 })).toMatchObject({ durationSeconds: 4.322 });
  });

  test("an element with no timing carries no duration at all", () => {
    expect(answer(els, { q1: "a" }, { q2: 1000 })).not.toHaveProperty("durationSeconds");
  });

  /**
   * The stored ttc is deliberately unbounded so pre-clamp rows still parse, and the contract
   * publishes `0 <= durationSeconds <= 86400`. Without clamping on read, a real historical row makes
   * the API violate its own schema.
   */
  test.each([
    ["a tab left open for days", 200_000_000, 86_400],
    ["a negative reading", -5_000, 0],
  ])("%s is clamped into the published range", (_label, ms, expected) => {
    expect(answer(els, { q1: "a" }, { q1: ms })).toMatchObject({ durationSeconds: expected });
  });
});

describe("labels resolve in the response's language", () => {
  test("the element label is the localized headline", () => {
    const el = element({
      id: "q1",
      type: "openText",
      headline: i18n("How satisfied?", { de: "Wie zufrieden?" }),
    });
    const { answers } = serializeAnswers(planFor([el], "de"), { q1: "sehr" }, undefined);

    expect(answers[0].elementLabel).toBe("Wie zufrieden?");
  });

  /** ENG-3682: paragraphs and list items used to glue together ("First lineSecond line"). */
  test("the element label separates the paragraphs and list items of an HTML headline", () => {
    const el = element({
      id: "q1",
      type: "openText",
      headline: i18n("<p>First line</p><ul><li>one</li><li>two</li></ul>"),
    });
    const { answers } = serializeAnswers(planFor([el]), { q1: "x" }, undefined);

    expect(answers[0].elementLabel).toBe("First line one two");
  });

  /** The ENG-2001 fallback: a blank translation must not blank the label. */
  test("an untranslated headline falls back to the default rather than going empty", () => {
    const el = element({ id: "q1", type: "openText", headline: i18n("How satisfied?", { de: "" }) });
    const { answers } = serializeAnswers(planFor([el], "de"), { q1: "x" }, undefined);

    expect(answers[0].elementLabel).toBe("How satisfied?");
  });

  test("choice matching uses the same language as the labels", () => {
    const el = element({
      id: "q1",
      type: "multipleChoiceSingle",
      choices: [{ id: "c1", label: i18n("Blue", { de: "Blau" }) }],
    });
    const { answers } = serializeAnswers(planFor([el], "de"), { q1: "Blau" }, undefined);
    expect(withSelections(answers[0]).selections[0]).toMatchObject({ optionId: "c1", match: "label" });
  });
});

/**
 * The third boundary where stored bytes reach the wire, and the one a live smoke found after the
 * other two were fixed: an orphaned `data` key is reported with its value verbatim. The `null` skip
 * nearby covers the shape that is easiest to picture; `["a", 1]` and `{ a: 5 }` are just as far
 * outside `rawValue`'s four-shape union.
 */
describe("what an orphaned key may publish as rawValue", () => {
  const orphan = (raw: unknown) =>
    serializeAnswers(buildAnswerPlan([], "default", []), { orphan: raw } as never, undefined).unresolved;

  test.each([
    ["an array with a non-string item", ["a", 1]],
    ["a record with a non-string value", { a: 5 }],
    ["a boolean", true],
    ["a nested array", [["a"]]],
  ])("%s is reported nowhere rather than published", (_label, raw) => {
    expect(orphan(raw)).toEqual([]);
  });

  test.each([
    ["a string", "kept"],
    ["a number", 7],
    ["a string array", ["a", "b"]],
    ["a string record", { row: "column" }],
  ])("%s the union declares is still reported", (_label, raw) => {
    expect(orphan(raw)).toEqual([{ key: "orphan", rawValue: raw, reason: "elementNotInSurvey" }]);
  });
});

describe("a block with no elements array (ENG-2497)", () => {
  test("is skipped, and the other blocks' elements keep their positions", () => {
    const plan = buildAnswerPlan(
      [
        { id: "empty", name: "Legacy block" },
        { id: "blk", name: "Block", elements: [element({ id: "q1", type: "openText" })] },
      ] as never,
      "default"
    );

    expect(serializeAnswers(plan, { q1: "answered" }, undefined).answers).toMatchObject([
      { elementId: "q1", position: 1, valueText: "answered" },
    ]);
  });
});

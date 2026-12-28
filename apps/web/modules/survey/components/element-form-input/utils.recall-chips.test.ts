import "./__mocks__/utils-setup";
import "@testing-library/jest-dom/vitest";
import { describe, expect, test } from "vitest";
import { TSurveyElement } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import {
  computeRecallItemRemoval,
  isRequiredToggleDisabled,
  listRecallPickerReservedEntries,
  segmentRecallChips,
} from "./utils";

/**
 * ENG-2931. `RecallWrapper` calls this from an effect keyed on the state it writes, so the
 * no-removal case must return `null` — anything else re-enters that effect until React aborts the
 * editor. The removal case has to hand the caller the complete post-removal state in one object,
 * because the caller writes it once.
 */
describe("computeRecallItemRemoval", () => {
  const nameItem = { id: "q1", label: "Name", type: "element" } as const;
  const cityItem = { id: "q2", label: "City", type: "element" } as const;

  test("returns null when every label is still in the rendered text", () => {
    const result = computeRecallItemRemoval(
      [{ ...nameItem }, { ...cityItem }],
      "Hi @Name from @City",
      "Hi #recall:q1/fallback:a# from #recall:q2/fallback:b#",
      { q1: "a", q2: "b" }
    );

    expect(result).toBeNull();
  });

  test("deleting a short label keeps the longer chip, its highlight and its fallback", () => {
    const source = { id: "source", label: "Source", type: "reserved" } as const;
    const utm = { id: "utmSource", label: "Source UTM", type: "reserved" } as const;
    const edited = "@Source UTM";
    expect(computeRecallItemRemoval([source, utm], edited, edited, { source: "x", utmSource: "y" })).toEqual({
      value: edited,
      recallItems: [utm],
      fallbacks: { utmSource: "y" },
    });
    expect(segmentRecallChips(edited, [source.label, utm.label])).toEqual([
      { kind: "recall", value: edited },
    ]);
  });

  test("returns null for an empty item list", () => {
    expect(computeRecallItemRemoval([], "plain text", "plain text", {})).toBeNull();
  });

  test("drops the missing item, strips its partial label and deletes its fallback", () => {
    const result = computeRecallItemRemoval(
      [{ ...nameItem }, { ...cityItem }],
      "Hi @Nam from @City",
      "Hi @Nam from #recall:q2/fallback:b#",
      { q1: "a", q2: "b" }
    );

    // Retained items and fallbacks are returned, not the stale ones the caller passed in.
    expect(result?.recallItems).toEqual([cityItem]);
    expect(result?.fallbacks).toEqual({ q2: "b" });
    // `@Nam` is what the operator's backspace left behind, so that is what gets stripped.
    expect(result?.value).toBe("Hi  from #recall:q2/fallback:b#");
  });

  test("removes several items in one pass", () => {
    const result = computeRecallItemRemoval(
      [{ ...nameItem }, { ...cityItem }],
      "Hi  from ",
      "Hi @Nam from @Cit",
      { q1: "a", q2: "b" }
    );

    expect(result?.recallItems).toEqual([]);
    expect(result?.fallbacks).toEqual({});
    expect(result?.value).toBe("Hi  from ");
  });

  test("leaves the caller's fallbacks object untouched", () => {
    const fallbacks = { q1: "a", q2: "b" };
    computeRecallItemRemoval([{ ...nameItem }], "gone", "gone", fallbacks);

    expect(fallbacks).toEqual({ q1: "a", q2: "b" });
  });
});

// The editor paints a rendered headline as a transparent overlay behind the input; every character of
// it has to line up, so the chip must cover exactly the `@Label` that `recallToHeadline` printed.
describe("segmentRecallChips", () => {
  test("splits the rendered text into the runs around each chip", () => {
    expect(segmentRecallChips("Hi @Name from @City!", ["Name", "City"])).toEqual([
      { kind: "text", value: "Hi " },
      { kind: "recall", value: "@Name" },
      { kind: "text", value: " from " },
      { kind: "recall", value: "@City" },
      { kind: "text", value: "!" },
    ]);
  });

  test("chips a label that only reads as a token after its nested blanking", () => {
    // ENG-7858: `replaceRecallInfoWithUnderline` blanks a complete nested token, and the `___` it
    // inserts does not get rescanned, so a label can hold `#recall:a` + `___` + `/fallback:z#` — text
    // that only reads as a complete token afterwards. A matcher that re-parsed it would look up `a___`
    // and paint no chip, leaving the label without its highlight.
    expect(segmentRecallChips("Hi @#recall:a___/fallback:z# there", ["#recall:a___/fallback:z#"])).toEqual([
      { kind: "text", value: "Hi " },
      { kind: "recall", value: "@#recall:a___/fallback:z#" },
      { kind: "text", value: " there" },
    ]);
  });

  test("chips a label at the very start, with no empty run before it", () => {
    expect(segmentRecallChips("@Name and @City", ["Name", "City"])).toEqual([
      { kind: "recall", value: "@Name" },
      { kind: "text", value: " and " },
      { kind: "recall", value: "@City" },
    ]);
  });

  test("chips each occurrence when the same label is held for both", () => {
    // `extractCompleteRecallIds` yields one id per token occurrence, so a text that recalls the same
    // element twice carries the label twice; the second occurrence must not stay unpainted.
    expect(segmentRecallChips("@Name vs @Name", ["Name", "Name"])).toEqual([
      { kind: "recall", value: "@Name" },
      { kind: "text", value: " vs " },
      { kind: "recall", value: "@Name" },
    ]);
  });

  test("keeps the whole text when no label is in it", () => {
    expect(segmentRecallChips("Nothing recalled", ["Name"])).toEqual([
      { kind: "text", value: "Nothing recalled" },
    ]);
  });

  test("returns nothing to paint for an empty text", () => {
    expect(segmentRecallChips("", ["Name"])).toEqual([]);
  });
});

describe("isRequiredToggleDisabled", () => {
  const field = (show: boolean, required: boolean) => ({ show, required });

  test("locks a CTA and leaves other questions alone", () => {
    expect(isRequiredToggleDisabled({ type: "cta" } as unknown as TSurveyElement)).toBe(true);
    expect(isRequiredToggleDisabled({ type: "openText" } as unknown as TSurveyElement)).toBe(false);
    expect(isRequiredToggleDisabled(undefined)).toBe(false);
  });

  test("locks a contact info question whose shown fields are all optional or one is required", () => {
    const contactInfo = (firstNameRequired: boolean, emailRequired: boolean) =>
      ({
        type: "contactInfo",
        firstName: field(true, firstNameRequired),
        lastName: field(false, true),
        email: field(true, emailRequired),
        phone: field(false, false),
        company: field(false, false),
      }) as unknown as TSurveyElement;
    expect(isRequiredToggleDisabled(contactInfo(false, false))).toBe(true);
    expect(isRequiredToggleDisabled(contactInfo(true, false))).toBe(true);
  });

  test("locks an address question whose shown fields are all optional or one is required", () => {
    const address = (cityRequired: boolean, zipRequired: boolean, line1Required = false) =>
      ({
        type: "address",
        addressLine1: field(true, line1Required),
        addressLine2: field(false, true),
        city: field(true, cityRequired),
        state: field(false, false),
        zip: field(true, zipRequired),
        country: field(false, false),
      }) as unknown as TSurveyElement;
    expect(isRequiredToggleDisabled(address(false, false))).toBe(true);
    expect(isRequiredToggleDisabled(address(true, false))).toBe(true);
    expect(isRequiredToggleDisabled(address(false, true))).toBe(true);
    expect(isRequiredToggleDisabled(address(true, true, true))).toBe(true);
  });
});

describe("listRecallPickerReservedEntries", () => {
  // One endScreen and one redirect-URL ending: both are endings, so both may recall the response ID.
  const survey: Pick<TSurvey, "endings"> = {
    endings: [
      { id: "end-screen", type: "endScreen" },
      { id: "redirect", type: "redirectToUrl", url: "https://example.com" },
    ],
  };
  const names = (elementId: string, declared: string[] = []) =>
    listRecallPickerReservedEntries(survey, elementId, declared).map((entry) => entry.name);

  test("offers Response ID on an ending card", () => {
    expect(names("end-screen")).toContain("responseId");
  });

  test("offers Response ID on a redirect-URL ending", () => {
    expect(names("redirect")).toContain("responseId");
  });

  test("does not offer Response ID outside an ending, but still offers the mid-survey fields", () => {
    // A question id, the welcome card, and a workflow email node id (which is no element either, so
    // a "not a question" check would have counted it as an ending).
    for (const elementId of ["question-1", "start", "workflow-node-1"]) {
      expect(names(elementId)).not.toContain("responseId");
      expect(names(elementId)).toContain("url");
    }
  });

  test("does not offer Response ID on an ending when the survey declares its own responseId", () => {
    // A legacy hidden field named responseId keeps owning the name, so the picker would otherwise
    // show two rows with the same label.
    expect(names("end-screen", ["responseId"])).not.toContain("responseId");
  });
});

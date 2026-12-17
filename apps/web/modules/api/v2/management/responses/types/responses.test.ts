import { describe, expect, test } from "vitest";
import { ZGetResponsesFilter } from "./responses";

describe("ZGetResponsesFilter", () => {
  test("defaults to a capped count", () => {
    expect(ZGetResponsesFilter.parse({}).precision).toBe("capped");
  });

  // `contactId=` parses to "", which the query builder ignores, so it must not count as an anchor.
  test.each([{}, { contactId: "" }])("refuses an exact count that is not anchored (%o)", (anchor) => {
    const result = ZGetResponsesFilter.safeParse({ precision: "exact", ...anchor });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ["precision"],
        message: "precision=exact requires surveyId or contactId",
      }),
    ]);
  });

  test.each([{ surveyId: "clbk1234567890123456789013" }, { contactId: "contact123" }])(
    "accepts an exact count anchored by %o",
    (anchor) => {
      expect(ZGetResponsesFilter.safeParse({ precision: "exact", ...anchor }).success).toBe(true);
    }
  );
});

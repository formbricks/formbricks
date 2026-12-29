import { expect, test } from "vitest";
import { RESPONSE_ID_MAX_LENGTH } from "@/modules/finish-later/lib/limits";
import { ZLinkSurveyContinuationCheckBody } from "./schemas";

test("takes a response ID of at most the limit's length", () => {
  const isTaken = (length: number) =>
    ZLinkSurveyContinuationCheckBody.safeParse({
      distributionId: "clxx1234567890123456789012",
      responseId: "x".repeat(length),
    }).success;
  expect(isTaken(RESPONSE_ID_MAX_LENGTH)).toBe(true);
  expect(isTaken(RESPONSE_ID_MAX_LENGTH + 1)).toBe(false);
});

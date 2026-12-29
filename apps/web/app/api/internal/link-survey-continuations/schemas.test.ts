import { expect, test } from "vitest";
import { RESPONSE_LINK_ANSWERS_MAX_LENGTH } from "@formbricks/types/responses";
import { GATE_TOKEN_MAX_LENGTH } from "@/modules/finish-later/lib/limits";
import { ZLinkSurveyContinuationBody } from "./schemas";

const ID = "clxx1234567890123456789012";

test.each([
  ["pinAuthToken", GATE_TOKEN_MAX_LENGTH],
  ["verifyToken", GATE_TOKEN_MAX_LENGTH],
  ["linkAnswers", RESPONSE_LINK_ANSWERS_MAX_LENGTH],
])("takes a %s of at most %i characters", (field, max) => {
  const isTaken = (length: number) =>
    ZLinkSurveyContinuationBody.safeParse({ surveyId: ID, distributionId: ID, [field]: "x".repeat(length) })
      .success;
  expect(isTaken(max)).toBe(true);
  expect(isTaken(max + 1)).toBe(false);
});

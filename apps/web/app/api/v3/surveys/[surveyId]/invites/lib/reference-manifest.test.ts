import { describe, expect, test } from "vitest";
import { collectV3BodyFieldPaths, findV3ReferenceRosterGaps } from "@/app/api/v3/lib/reference-roster";
import { V3_SURVEY_INVITE_BODY_FIELDS } from "./reference-manifest";
import { ZV3CreateSurveyInvitesBody, ZV3PatchSurveyInviteBody } from "./schemas";

describe("survey invite write body reference roster", () => {
  const gaps = findV3ReferenceRosterGaps(
    collectV3BodyFieldPaths([ZV3CreateSurveyInvitesBody, ZV3PatchSurveyInviteBody]),
    V3_SURVEY_INVITE_BODY_FIELDS
  );

  test("classifies every field the create and update bodies accept", () => {
    expect(gaps.unclassified).toEqual([]);
  });

  test("names no field the bodies no longer have", () => {
    expect(gaps.stale).toEqual([]);
  });

  test("gives every id-shaped field an entry of its own, so no reference hides in a subtree", () => {
    expect(gaps.hidden).toEqual([]);
  });
});

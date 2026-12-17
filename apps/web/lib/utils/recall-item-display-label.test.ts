import { describe, expect, test } from "vitest";
import type { TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { getRecallItemDisplayLabel } from "./recall-item-display-label";

describe("getRecallItemDisplayLabel", () => {
  test("keeps the Create survey invite outputs distinct in the Send email picker", () => {
    const outputs: TSurveyRecallItem[] = [
      { type: "variable", id: "steps.invite.surveyInviteLink", label: "Survey invite link · Invite B" },
      { type: "variable", id: "steps.invite.surveyInviteId", label: "Survey invite ID · Invite B" },
      { type: "variable", id: "steps.invite.isNewInvite", label: "Is new invite · Invite B" },
    ];

    const labels = outputs.map(getRecallItemDisplayLabel);
    expect(labels.map(({ text }) => text)).toEqual([
      "Survey invite link · Invite B",
      "Survey invite ID · Invite B",
      "Is new invite · Invite B",
    ]);
    expect(labels[0].title).toBe("Survey invite link · Invite B");
  });

  test("still shortens a survey variable in the middle", () => {
    expect(
      getRecallItemDisplayLabel({ type: "variable", id: "score", label: "0123456789 middle 9876543210" })
    ).toEqual({ text: "0123456789...9876543210", title: undefined });
  });
});

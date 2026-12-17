import { describe, expect, test } from "vitest";
import { getLinkTargetSelectedLabel, groupLinkTargetOptions, isRecallLinkTarget } from "./link-targets";

const invite = (id: string, label: string) => ({
  url: `#recall:steps.${id}.surveyInviteLink/fallback:#`,
  label,
  group: "Survey invite link",
  selectedLabel: `Survey invite link · ${label}`,
});
const responseLink = { url: "#recall:response.responseLink/fallback:#", label: "Response link" };

describe("groupLinkTargetOptions", () => {
  test("lists each group's options under one heading, in the order they come", () => {
    expect(
      groupLinkTargetOptions([invite("a", "Event invite"), invite("b", "Feedback invite"), responseLink])
    ).toEqual([
      { group: "Survey invite link", options: [invite("a", "Event invite"), invite("b", "Feedback invite")] },
      { group: null, options: [responseLink] },
    ]);
  });

  test("keeps a group together even when an ungrouped option comes between its options", () => {
    const sections = groupLinkTargetOptions([invite("a", "A"), responseLink, invite("b", "B")]);
    expect(sections.map((section) => section.options.map((option) => option.label))).toEqual([
      ["A", "B"],
      ["Response link"],
    ]);
  });

  test("an empty list has no sections", () => {
    expect(groupLinkTargetOptions([])).toEqual([]);
  });
});

describe("getLinkTargetSelectedLabel", () => {
  test("names the target with its group in the closed field, and falls back to the label", () => {
    expect(getLinkTargetSelectedLabel(invite("a", "Event invite"))).toBe("Survey invite link · Event invite");
    expect(getLinkTargetSelectedLabel(responseLink)).toBe("Response link");
  });
});

describe("isRecallLinkTarget", () => {
  test("tells a Variable target from a web address", () => {
    expect(isRecallLinkTarget("#recall:steps.invite.link/fallback:#")).toBe(true);
    expect(isRecallLinkTarget("https://example.com")).toBe(false);
    expect(isRecallLinkTarget(null)).toBe(false);
  });
});

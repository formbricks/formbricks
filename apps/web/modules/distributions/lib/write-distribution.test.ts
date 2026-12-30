import { describe, expect, test } from "vitest";
import {
  type TWriteDistribution,
  isInviteOnlyWithoutInvite,
  withDistributionGates,
} from "./write-distribution";

const survey = {
  pin: "1111",
  isVerifyEmailEnabled: true,
  recaptcha: { enabled: true, threshold: 0.9 },
};

const link: TWriteDistribution = {
  id: "link0000000000000000001",
  isSurveyLink: false,
  status: "active",
  access: "anyone",
  pin: "2222",
  isVerifyEmailEnabled: false,
  recaptcha: { enabled: true, threshold: 0.3 },
  finishLater: null,
};

describe("withDistributionGates", () => {
  test("a Link's PIN, email verification and reCAPTCHA replace the survey's", () => {
    expect(withDistributionGates(survey, link)).toEqual({
      pin: "2222",
      isVerifyEmailEnabled: false,
      recaptcha: { enabled: true, threshold: 0.3 },
    });
  });

  test("an app survey, which has no distribution, keeps its own", () => {
    expect(withDistributionGates(survey, null)).toEqual(survey);
  });

  test("a stored reCAPTCHA setting that doesn't parse means none", () => {
    expect(withDistributionGates(survey, { ...link, recaptcha: { enabled: "yes" } }).recaptcha).toBeNull();
  });
});

describe("isInviteOnlyWithoutInvite", () => {
  test("only a Link other than the Survey link, set to invite-only, refuses", () => {
    expect(isInviteOnlyWithoutInvite({ ...link, access: "invite_only" })).toBe(true);
    expect(isInviteOnlyWithoutInvite({ ...link, access: "anyone" })).toBe(false);
    // The Survey link's invite-only is its survey's single-use links, checked by the single-use check.
    expect(isInviteOnlyWithoutInvite({ ...link, access: "invite_only", isSurveyLink: true })).toBe(false);
    expect(isInviteOnlyWithoutInvite(null)).toBe(false);
  });
});

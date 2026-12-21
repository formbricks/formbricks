import { describe, expect, test } from "vitest";
import { planDistributionMove } from "./status";

const link = (status: "draft" | "active" | "paused" | "archived", isSurveyLink = false) => ({
  status,
  isSurveyLink,
});

describe("planDistributionMove", () => {
  test.each([
    ["publish", "draft", "active"],
    ["pause", "active", "paused"],
    ["resume", "paused", "active"],
    ["archive", "active", "archived"],
    ["archive", "paused", "archived"],
    ["unarchive", "archived", "paused"],
  ] as const)("%s moves a %s distribution to %s", (action, from, to) => {
    expect(planDistributionMove(link(from), action)).toEqual({ ok: true, to, changed: true });
  });

  test.each([
    ["publish", "active"],
    ["pause", "paused"],
    ["resume", "active"],
    ["archive", "archived"],
  ] as const)("%s on a distribution already %s changes nothing", (action, status) => {
    expect(planDistributionMove(link(status), action)).toEqual({ ok: true, to: status, changed: false });
  });

  test.each([
    ["publish", "paused"],
    ["publish", "archived"],
    ["pause", "draft"],
    ["pause", "archived"],
    ["resume", "draft"],
    ["resume", "archived"],
    ["archive", "draft"],
    ["unarchive", "draft"],
    ["unarchive", "active"],
    ["unarchive", "paused"],
  ] as const)("%s is refused on a %s distribution", (action, status) => {
    expect(planDistributionMove(link(status), action)).toEqual({ ok: false, reason: "invalid_state" });
  });

  test("the Survey link is never archived, whatever its status", () => {
    expect(planDistributionMove(link("active", true), "archive")).toEqual({
      ok: false,
      reason: "survey_link",
    });
    expect(planDistributionMove(link("paused", true), "archive")).toEqual({
      ok: false,
      reason: "survey_link",
    });
  });

  test("the Survey link can be paused and resumed", () => {
    expect(planDistributionMove(link("active", true), "pause")).toEqual({
      ok: true,
      to: "paused",
      changed: true,
    });
    expect(planDistributionMove(link("paused", true), "resume")).toEqual({
      ok: true,
      to: "active",
      changed: true,
    });
  });
});

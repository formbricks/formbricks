import { day, membersPolicy, responsesPolicy, surveysPolicy, target } from "./__mocks__/schedule-fixtures";
import { describe, expect, test } from "vitest";
import {
  addRetentionDays,
  getDueRetentionStep,
  getMemberRetentionClock,
  getRetentionClockCutoffs,
  getRetentionSchedule,
  getSurveyRetentionClock,
} from "./schedule";

describe("getRetentionClockCutoffs", () => {
  test.each([surveysPolicy, responsesPolicy, membersPolicy])(
    "selects nothing for action until a notice can have run, for $entity",
    (policy) => {
      const recent = { ...policy, enabledAt: day(1000) };
      const cutoff = (now: Date) => getRetentionClockCutoffs(recent, now).actionDueAtOrBefore;

      expect(cutoff(addRetentionDays(day(1000), policy.warnDays - 1))).toBeNull();
      expect(cutoff(addRetentionDays(day(1000), policy.warnDays))).not.toBeNull();
      expect(
        getRetentionClockCutoffs({ ...policy, enabledAt: null }, day(1000)).actionDueAtOrBefore
      ).toBeNull();
    }
  );

  // The sweep's SQL selects with these bounds and re-checks each row with getDueRetentionStep, so the
  // two must agree exactly at the boundary: a clock on the cutoff is due, one millisecond later isn't.
  const justAfter = (date: Date) => new Date(date.getTime() + 1);
  const policies = [surveysPolicy, responsesPolicy, membersPolicy];

  test.each(policies)("agrees with the notice step for $entity", (policy) => {
    const now = day(5000);
    const { noticeDueAtOrBefore } = getRetentionClockCutoffs(policy, now);

    expect(getDueRetentionStep(policy, target({ clock: noticeDueAtOrBefore }), now)).toBe("notify");
    expect(getDueRetentionStep(policy, target({ clock: justAfter(noticeDueAtOrBefore) }), now)).toBeNull();
  });

  test.each(policies)("agrees with the action for $entity once the notice has run", (policy) => {
    const now = day(5000);
    const { actionDueAtOrBefore } = getRetentionClockCutoffs(policy, now);
    const noticeDeliveredAt = addRetentionDays(now, -policy.warnDays);
    if (!actionDueAtOrBefore) throw new Error("expected a cutoff");

    // A notice computed for the clock it is tested with.
    const at = (clock: Date) => target({ clock, noticeClockAt: clock, noticeDeliveredAt });

    expect(getDueRetentionStep(policy, at(actionDueAtOrBefore), now)).toBe("act");
    expect(getDueRetentionStep(policy, at(justAfter(actionDueAtOrBefore)), now)).toBeNull();
  });
});

describe("getSurveyRetentionClock", () => {
  // Created on day 0, last changed on day 100, last response on day 200, never restored.
  const survey = { createdAt: day(0), updatedAt: day(100), lastResponseAt: day(200), restoredAt: null };

  test("'no response' counts from the last response", () => {
    expect(getSurveyRetentionClock(survey, ["noResponse"])).toEqual(day(200));
  });

  test("'no response' counts from the creation for a survey with no responses, ignoring edits", () => {
    expect(getSurveyRetentionClock({ ...survey, lastResponseAt: null }, ["noResponse"])).toEqual(day(0));
  });

  test("'no change' counts from the last change, ignoring responses", () => {
    expect(getSurveyRetentionClock(survey, ["noChange"])).toEqual(day(100));
  });

  test("'created before' counts from the creation, ignoring changes and responses", () => {
    expect(getSurveyRetentionClock(survey, ["createdBefore"])).toEqual(day(0));
  });

  test("ticked together, the latest date decides: every ticked condition must hold", () => {
    expect(getSurveyRetentionClock(survey, ["noResponse", "noChange"])).toEqual(day(200));
    expect(getSurveyRetentionClock(survey, ["noChange", "createdBefore"])).toEqual(day(100));
    expect(getSurveyRetentionClock(survey, ["noResponse", "noChange", "createdBefore"])).toEqual(day(200));
    expect(getSurveyRetentionClock({ ...survey, updatedAt: day(300) }, ["noResponse", "noChange"])).toEqual(
      day(300)
    );
  });

  test("a restore starts 'no response' and 'no change' over", () => {
    const restored = { ...survey, restoredAt: day(900) };
    expect(getSurveyRetentionClock(restored, ["noResponse"])).toEqual(day(900));
    expect(getSurveyRetentionClock({ ...restored, lastResponseAt: null }, ["noResponse"])).toEqual(day(900));
    expect(getSurveyRetentionClock(restored, ["noChange"])).toEqual(day(900));
    // A response or change after the restore counts from then.
    expect(getSurveyRetentionClock({ ...restored, lastResponseAt: day(950) }, ["noResponse"])).toEqual(
      day(950)
    );
  });

  test("a restore can't start 'created before' over: that is the restore's exemption's job", () => {
    expect(getSurveyRetentionClock({ ...survey, restoredAt: day(900) }, ["createdBefore"])).toEqual(day(0));
  });

  test("a policy with no conditions is refused rather than read as 'always due'", () => {
    expect(() => getSurveyRetentionClock(survey, [])).toThrow(
      "The surveys policy needs at least one condition"
    );
  });
});

describe("getMemberRetentionClock", () => {
  // An account long older than the policy, unless a test says otherwise.
  const member = (fields: { lastActiveAt?: Date | null; reactivatedAt?: Date | null; createdAt?: Date }) => ({
    createdAt: day(-2000),
    lastActiveAt: null,
    reactivatedAt: null,
    ...fields,
  });

  test("uses the last recorded activity: a completed sign-in or a session renewal", () => {
    expect(getMemberRetentionClock(member({ lastActiveAt: day(5) }), membersPolicy, day(10))).toEqual(day(5));
  });

  test("counts a member with no activity on record from when the policy was switched on", () => {
    expect(getMemberRetentionClock(member({}), membersPolicy, day(10))).toEqual(day(-1000));
    expect(getMemberRetentionClock(member({}), { enabledAt: null }, day(10))).toEqual(day(10));
  });

  test("counts an account created after the policy took effect from its creation, not the switch-on", () => {
    // Provisioned (say through the users API) long after the policy was switched on, never signed in.
    expect(getMemberRetentionClock(member({ createdAt: day(300) }), membersPolicy, day(301))).toEqual(
      day(300)
    );
    // Creation never moves the clock of someone active since.
    expect(
      getMemberRetentionClock(
        member({ createdAt: day(300), lastActiveAt: day(350) }),
        membersPolicy,
        day(400)
      )
    ).toEqual(day(350));
  });

  test("a reactivation restarts the clock without a sign-in", () => {
    expect(
      getMemberRetentionClock(
        member({ lastActiveAt: day(5), reactivatedAt: day(400) }),
        membersPolicy,
        day(401)
      )
    ).toEqual(day(400));
    expect(getMemberRetentionClock(member({ reactivatedAt: day(400) }), membersPolicy, day(401))).toEqual(
      day(400)
    );
  });

  test("activity after the reactivation still counts", () => {
    expect(
      getMemberRetentionClock(
        member({ lastActiveAt: day(500), reactivatedAt: day(400) }),
        membersPolicy,
        day(501)
      )
    ).toEqual(day(500));
  });

  test("a reactivation voids the notice that led to the deactivation", () => {
    const clock = getMemberRetentionClock(
      member({ lastActiveAt: day(0), reactivatedAt: day(400) }),
      membersPolicy,
      day(401)
    );

    expect(
      getRetentionSchedule(membersPolicy, target({ clock, noticeDeliveredAt: day(305) }), day(401)).noticeSent
    ).toBe(false);
  });
});

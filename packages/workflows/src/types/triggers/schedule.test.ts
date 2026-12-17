import { describe, expect, test } from "vitest";
import {
  ZWorkflowDefinitionInput,
  ZWorkflowDefinitionInputStrict,
  ZWorkflowEnableDefinition,
} from "../document";
import { ZWorkflowTriggerRunPayload } from "../runs";

const workspaceId = "cm9zr4mps000008l8btfy1vtz";
const surveyId = "cm9zr4q7i000108l84gozfggr";

const scheduleTrigger = (config: unknown) => ({
  id: "trigger",
  type: "trigger",
  triggerType: "schedule",
  config,
});

const weekdays = {
  timeZone: "Europe/Berlin",
  schedule: { type: "days_of_week", days: ["mon"], time: "08:00" },
};

const emailStep = (body: string, to: unknown = "support@example.com") => ({
  id: "email",
  type: "action",
  actionType: "send_email",
  config: {
    from: "noreply@example.com",
    to,
    replyTo: [],
    subject: "Check-in",
    body,
    attachResponseData: false,
  },
});

const definition = (config: unknown, nodes: unknown[] = [emailStep("Hi")]) => {
  const ids = ["trigger", ...nodes.map((node) => (node as { id: string }).id)];
  return {
    schemaVersion: 1,
    trigger: scheduleTrigger(config),
    nodes,
    edges: ids.slice(1).map((id, index) => ({ id: `e${index}`, source: ids[index], target: id })),
    entryNodeId: "trigger",
  };
};

const saveIssues = (config: unknown): string[] => {
  const result = ZWorkflowDefinitionInputStrict.safeParse(definition(config));
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
};

const enableIssues = (value: unknown): string[] => {
  const result = ZWorkflowEnableDefinition.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

describe("the Schedule trigger in a definition", () => {
  test("takes each of the three kinds with a time zone", () => {
    expect(saveIssues(weekdays)).toEqual([]);
    expect(saveIssues({ timeZone: "UTC", schedule: { type: "every_n_minutes", minutes: 10 } })).toEqual([]);
    expect(saveIssues({ timeZone: "Asia/Kolkata", schedule: { type: "every_hour", minute: 59 } })).toEqual(
      []
    );
  });

  test("refuses a time zone the server doesn't know when the workflow is saved, also an offset", () => {
    for (const timeZone of ["Mars/Olympus_Mons", "+01:00", ""]) {
      expect(saveIssues({ ...weekdays, timeZone })).toEqual(["trigger.config.timeZone"]);
    }
    expect(ZWorkflowDefinitionInput.safeParse(definition({ schedule: weekdays.schedule })).success).toBe(
      false
    );
  });

  test("refuses a time zone name longer than 64 characters", () => {
    expect(new Set(saveIssues({ ...weekdays, timeZone: `Europe/${"x".repeat(58)}` }))).toEqual(
      new Set(["trigger.config.timeZone"])
    );
    expect(saveIssues({ ...weekdays, timeZone: "America/Argentina/ComodRivadavia" })).toEqual([]);
  });

  test("refuses an invalid schedule: N, minute, days or time", () => {
    const invalid = [
      { type: "every_n_minutes", minutes: 5 },
      { type: "every_n_minutes", minutes: 45 },
      { type: "every_hour", minute: 60 },
      { type: "every_hour", minute: 1.5 },
      { type: "days_of_week", days: ["mon", "mon"], time: "08:00" },
      { type: "days_of_week", days: ["monday"], time: "08:00" },
      { type: "days_of_week", days: ["mon"], time: "24:00" },
      { type: "days_of_week", days: ["mon"], time: "8:00" },
      { type: "cron", pattern: "0 8 * * 1" },
    ];
    for (const schedule of invalid) {
      expect(saveIssues({ timeZone: "UTC", schedule }).length).toBeGreaterThan(0);
    }
  });

  test("refuses fields of another kind", () => {
    expect(
      saveIssues({ timeZone: "UTC", schedule: { type: "every_hour", minute: 0, days: ["mon"] } }).length
    ).toBeGreaterThan(0);
  });
});

describe("enabling a Schedule workflow", () => {
  test("a weekday schedule with no day saves as a draft and stops enabling", () => {
    const noDays = { timeZone: "UTC", schedule: { type: "days_of_week", days: [], time: "08:00" } };
    expect(saveIssues(noDays)).toEqual([]);
    expect(enableIssues(definition(noDays))).toEqual(["Choose at least one day of the week."]);
  });
});

describe("what a Schedule workflow's steps can read", () => {
  test("schedule. and steps. Variables are fine", () => {
    expect(
      enableIssues(definition(weekdays, [emailStep("Week of #recall:schedule.date/fallback:#")]))
    ).toEqual([]);
  });

  test("a payload. or response. Variable stops enabling", () => {
    expect(enableIssues(definition(weekdays, [emailStep("Hi #recall:payload.name/fallback:#")]))).toEqual([
      expect.stringMatching(/uses payload, which this workflow's trigger does not provide/),
    ]);
    expect(enableIssues(definition(weekdays, [emailStep("Hi #recall:response.q1/fallback:#")]))).toEqual([
      expect.stringMatching(/uses response, which this workflow's trigger does not provide/),
    ]);
  });

  test("in a fixed email, a Create invite step's link parameters may use schedule.", () => {
    const http = {
      id: "http",
      type: "action",
      actionType: "http_request",
      config: {
        method: "GET",
        url: "https://api.example.com/next-customer",
        queryParameters: [],
        headers: [],
        body: "",
        responseMode: "wait",
        continueOnError: false,
      },
    };
    const invite = {
      id: "invite",
      type: "action",
      actionType: "create_invite",
      config: {
        surveyId,
        embeddedData: [],
        contact: null,
        onContactNotFound: "reject",
        externalReference: "",
        expiry: { type: "never" },
        linkParameters: [{ key: "source", value: "week-#recall:schedule.date/fallback:#" }],
      },
    };
    const email = emailStep("<p>#recall:steps.invite.surveyInviteLink/fallback:#</p>", {
      type: "variable",
      ref: "steps.http.body.email",
    });
    expect(enableIssues(definition(weekdays, [http, invite, email]))).toEqual([]);
  });
});

describe("a scheduled run's payload", () => {
  test("keeps the scheduled time with its offset, the date and the zone, and a skip when it started none", () => {
    const payload = {
      type: "schedule",
      workspaceId,
      scheduledAt: "2026-12-04T07:10:00+01:00",
      date: "2026-12-04",
      timeZone: "Europe/Berlin",
      triggeredAt: "2026-12-04T06:58:00.000Z",
      skip: {
        reason: "not_running",
        count: 5,
        firstScheduledAt: "2026-12-04T07:10:00+01:00",
        lastScheduledAt: "2026-12-04T07:50:00+01:00",
        previousScheduledAt: "2026-12-04T07:00:00+01:00",
      },
    };
    expect(ZWorkflowTriggerRunPayload.parse(payload)).toEqual(payload);
    expect(
      ZWorkflowTriggerRunPayload.safeParse({ ...payload, skip: { ...payload.skip, reason: "paused" } })
        .success
    ).toBe(false);
  });
});

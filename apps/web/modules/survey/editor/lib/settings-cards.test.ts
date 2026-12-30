import { describe, expect, test } from "vitest";
import type { TBaseFilters } from "@formbricks/types/segment";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  countSegmentFilters,
  getPlacementSummary,
  getRecontactSummary,
  getResponseOptionsSummary,
  getSettingsCardIssues,
  getSettingsIssueCard,
  getTargetingSummary,
  getTriggerSummary,
} from "./settings-cards";
import { type TEditorIssue, withKey } from "./validation-issue-types";

const settingsIssue = (field: string): TEditorIssue =>
  withKey({ tab: "settings", targetId: null, level: "field", field, message: field, location: null });

describe("getSettingsIssueCard", () => {
  test("points each Settings field at the card that edits it", () => {
    expect(getSettingsIssueCard(settingsIssue("trigger"))).toBe("trigger");
    expect(getSettingsIssueCard(settingsIssue("showConditions"))).toBe("trigger");
    expect(getSettingsIssueCard(settingsIssue("targeting"))).toBe("audience");
    expect(getSettingsIssueCard(settingsIssue("responseLimit"))).toBe("response");
    expect(getSettingsIssueCard(settingsIssue("closedMessage"))).toBe("response");
    expect(getSettingsIssueCard(settingsIssue("recontactDays"))).toBe("recontact");
  });

  test("no card for another tab's issue or a field no card edits", () => {
    expect(getSettingsIssueCard({ tab: "styling", field: "customCss" })).toBeNull();
    expect(getSettingsIssueCard({ tab: "elements", field: "trigger" })).toBeNull();
    expect(getSettingsIssueCard(settingsIssue("somethingElse"))).toBeNull();
    expect(getSettingsIssueCard({ tab: "settings", field: null })).toBeNull();
  });

  test("getSettingsCardIssues keeps only the card's own", () => {
    const issues = [settingsIssue("trigger"), settingsIssue("responseLimit"), settingsIssue("delay")];
    expect(getSettingsCardIssues(issues, "trigger").map((issue) => issue.field)).toEqual([
      "trigger",
      "delay",
    ]);
    expect(getSettingsCardIssues(issues, "recontact")).toEqual([]);
  });
});

const trigger = (name: string) =>
  ({ actionClass: { id: name, name } }) as unknown as TSurvey["triggers"][number];

describe("getTriggerSummary", () => {
  test("names the actions and counts the conditions", () => {
    expect(
      getTriggerSummary(
        {
          triggers: [trigger("Page view"), trigger("Clicked pricing")],
          showConditions: {
            id: "root",
            connector: "and",
            conditions: [
              { id: "a" } as never,
              { id: "group", connector: "or", conditions: [{ id: "b" } as never, { id: "c" } as never] },
            ],
          },
          delay: 5,
          displayPercentage: 25,
        },
        0
      )
    ).toEqual({
      actionNames: ["Page view", "Clicked pricing"],
      openedByCreatives: false,
      conditionCount: 3,
      delay: 5,
      displayPercentage: 25,
    });
  });

  test("no trigger, no conditions; creatives opening the survey are noted", () => {
    expect(
      getTriggerSummary({ triggers: [], showConditions: null, delay: 0, displayPercentage: null }, 2)
    ).toEqual({
      actionNames: [],
      openedByCreatives: true,
      conditionCount: 0,
      delay: 0,
      displayPercentage: null,
    });
  });
});

describe("targeting", () => {
  const filters = [
    { id: "1", connector: null, resource: { id: "a" } },
    {
      id: "2",
      connector: "and",
      resource: [
        { id: "3", connector: null, resource: { id: "b" } },
        { id: "4", connector: "or", resource: { id: "c" } },
      ],
    },
  ] as unknown as TBaseFilters;

  test("counts filters inside groups", () => {
    expect(countSegmentFilters(filters)).toBe(3);
    expect(countSegmentFilters([])).toBe(0);
  });

  test("a saved segment by title, own filters by count, none as everyone", () => {
    expect(getTargetingSummary({ isPrivate: false, title: "Power users", filters })).toEqual({
      kind: "segment",
      title: "Power users",
    });
    expect(getTargetingSummary({ isPrivate: true, title: "survey-id", filters })).toEqual({
      kind: "filters",
      count: 3,
    });
    expect(getTargetingSummary({ isPrivate: true, title: "survey-id", filters: [] })).toEqual({
      kind: "everyone",
    });
    expect(getTargetingSummary(null)).toEqual({ kind: "everyone" });
  });
});

const responseSurvey = {
  type: "link",
  publishOn: null,
  closeOn: null,
  autoComplete: null,
  recaptcha: null,
  surveyClosedMessage: null,
  isVerifyEmailEnabled: false,
  pin: null,
  isAutoProgressingEnabled: false,
  isBackButtonHidden: false,
  isCaptureIpEnabled: false,
  isAnonymizeResponsesEnabled: false,
} as Parameters<typeof getResponseOptionsSummary>[0];

describe("getResponseOptionsSummary", () => {
  test("nothing on is an empty list (the card says No limits)", () => {
    expect(getResponseOptionsSummary(responseSurvey, true)).toEqual([]);
  });

  test("lists what is on, in the card's order", () => {
    expect(
      getResponseOptionsSummary(
        {
          ...responseSurvey,
          publishOn: new Date("2027-01-01"),
          autoComplete: 500,
          surveyClosedMessage: { heading: "Closed" },
          isBackButtonHidden: true,
        },
        true
      )
    ).toEqual(["startsOnDate", "responseLimit", "closedMessage", "hideBackButton"]);
  });

  // ENG-8354: a link survey's PIN, email verification and reCAPTCHA belong to its Links, so its card
  // neither edits nor names them.
  test("a link survey's card leaves out the settings its Links own", () => {
    // The editor passes the whole survey, PIN and email verification included.
    const linkSurvey = {
      ...responseSurvey,
      pin: "1234",
      isVerifyEmailEnabled: true,
      recaptcha: { enabled: true, threshold: 0.5 },
    };
    expect(getResponseOptionsSummary(linkSurvey, true)).toEqual([]);
  });

  test("an app survey names its spam protection, which needs the plan, and no closed message", () => {
    const appSurvey = {
      ...responseSurvey,
      type: "app",
      surveyClosedMessage: { heading: "Closed" },
      recaptcha: { enabled: true, threshold: 0.5 },
    } as const;
    expect(getResponseOptionsSummary(appSurvey, true)).toEqual(["spamProtection"]);
    expect(getResponseOptionsSummary(appSurvey, false)).toEqual([]);
  });

  // A link survey's distributions have their own; the survey's means nothing there.
  test("only an app survey names Finish later, while it is on (ENG-8573)", () => {
    const on = { finishLater: { enabled: true, duration: "1w" } } as const;
    const off = { finishLater: { enabled: false, duration: "1w" } } as const;

    expect(getResponseOptionsSummary({ ...responseSurvey, type: "app", ...on }, true)).toEqual([
      "finishLater",
    ]);
    expect(getResponseOptionsSummary({ ...responseSurvey, type: "app", ...off }, true)).toEqual([]);
    expect(getResponseOptionsSummary({ ...responseSurvey, type: "link", ...on }, true)).toEqual([]);
  });

  test("anonymizing overrides IP capture", () => {
    expect(
      getResponseOptionsSummary(
        { ...responseSurvey, isCaptureIpEnabled: true, isAnonymizeResponsesEnabled: true },
        true
      )
    ).toEqual(["anonymize"]);
  });
});

describe("getRecontactSummary", () => {
  test("the workspace cooldown until the survey sets its own", () => {
    expect(
      getRecontactSummary({ displayOption: "displayOnce", displayLimit: null, recontactDays: null }, false)
    ).toEqual({
      kind: "options",
      displayOption: "displayOnce",
      displayLimit: null,
      displayIntervalDays: null,
      cooldown: { kind: "workspace" },
    });
    expect(
      getRecontactSummary({ displayOption: "displayMultiple", displayLimit: null, recontactDays: 0 }, false)
    ).toMatchObject({ kind: "options", cooldown: { kind: "none" } });
  });

  test("a limited number of times carries the limit; days carry the count", () => {
    expect(
      getRecontactSummary({ displayOption: "displaySome", displayLimit: 3, recontactDays: 7 }, false)
    ).toEqual({
      kind: "options",
      displayOption: "displaySome",
      displayLimit: 3,
      displayIntervalDays: null,
      cooldown: { kind: "days", days: 7 },
    });
  });

  test("only creatives opening the survey switches the settings off", () => {
    expect(
      getRecontactSummary({ displayOption: "displaySome", displayLimit: 3, recontactDays: 7 }, true)
    ).toEqual({ kind: "creativesOnly" });
  });
});

describe("getPlacementSummary", () => {
  const resolved = { placement: "bottomLeft", overlay: "dark" } as const;

  test("the workspace default until the survey has a placement of its own", () => {
    expect(getPlacementSummary(null, resolved)).toEqual({ kind: "workspaceDefault" });
    expect(getPlacementSummary({ placement: null }, resolved)).toEqual({ kind: "workspaceDefault" });
  });

  test("the survey's own placement and overlay", () => {
    expect(getPlacementSummary({ placement: "bottomLeft" }, resolved)).toEqual({
      kind: "own",
      placement: "bottomLeft",
      overlay: "dark",
    });
  });

  test("not the workspace default once the survey sets its own overlay or click-outside close", () => {
    expect(getPlacementSummary({ placement: null, overlay: "dark" }, resolved)).toEqual({
      kind: "own",
      placement: "bottomLeft",
      overlay: "dark",
    });
    expect(getPlacementSummary({ clickOutsideClose: false }, resolved)).toEqual({
      kind: "own",
      placement: "bottomLeft",
      overlay: "dark",
    });
  });
});

import { createInstance } from "i18next";
import { describe, expect, test } from "vitest";
import {
  type TWorkflowCreateInviteActionConfig,
  ZWorkflowCreateInviteActionConfig,
} from "@formbricks/workflows";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import {
  changeLinkParameterKey,
  createLinkParameterRow,
  formatInviteExpiresAt,
  getAvailableLinkParameterKeys,
  getCreateInviteEmbeddedRows,
  getCreateInviteSurveyValidationProblems,
  getInviteRunResult,
  isInviteSurveyGone,
  setCreateInviteEmbeddedValue,
  toExpiryDays,
  toInviteSurveyFacts,
} from "./create-invite-panel";
import type { TRunDetailCreateInviteRow } from "./run-detail-rows";

const survey = {
  id: "srv_1",
  type: "link",
  archivedAt: null,
  visibility: null,
  embeddedFields: [
    { name: "agent", storageKey: "agent", source: "ingested", locked: false },
    { name: "segment", storageKey: "segment", source: "ingested", locked: true },
    { name: "score", storageKey: "score", source: "computed", locked: false },
  ],
  questionIds: ["q1", "q2"],
};

const config = (overrides: Partial<TWorkflowCreateInviteActionConfig> = {}) =>
  ZWorkflowCreateInviteActionConfig.parse({ surveyId: "", ...overrides });

describe("toInviteSurveyFacts", () => {
  test("only an ingested, unlocked field an invite can set is settable", () => {
    expect(toInviteSurveyFacts(survey, false).fields).toEqual([
      { name: "agent", settable: true },
      { name: "segment", settable: false },
      { name: "score", settable: false },
    ]);
  });

  test("an app, archived or restricted survey reads as such, in that order", () => {
    expect(
      toInviteSurveyFacts({ ...survey, type: "app", archivedAt: "2026-12-01T00:00:00Z" }, true).status
    ).toBe("not_link");
    expect(toInviteSurveyFacts({ ...survey, archivedAt: "2026-12-01T00:00:00Z" }, true).status).toBe(
      "archived"
    );
    expect(toInviteSurveyFacts(survey, true).status).toBe("restricted");
  });
});

describe("Embedded Data rows", () => {
  test("lists each settable field, then stored rows the survey no longer takes", () => {
    const { rows, hiddenCount } = getCreateInviteEmbeddedRows(
      config({
        embeddedData: [
          { field: "advisor", value: "x" },
          { field: "Agent", value: "y" },
        ],
      }),
      toInviteSurveyFacts(survey, false)
    );
    expect(rows).toEqual([
      { field: "agent", value: "y", index: 1 },
      { field: "advisor", value: "x", index: 0 },
    ]);
    expect(hiddenCount).toBe(2);
  });

  test("an empty value removes the row; a value sets it in place", () => {
    const rows = [
      { field: "agent", value: "a" },
      { field: "branch", value: "b" },
    ];
    expect(setCreateInviteEmbeddedValue(rows, "agent", "")).toEqual([{ field: "branch", value: "b" }]);
    expect(setCreateInviteEmbeddedValue(rows, "Agent", "c")).toEqual([
      { field: "agent", value: "c" },
      { field: "branch", value: "b" },
    ]);
    expect(setCreateInviteEmbeddedValue(rows, "region", "d")).toHaveLength(3);
  });
});

describe("link parameter keys", () => {
  test("a row offers its own key and the unused ones; Prefill answer always", () => {
    const parameters = [
      { key: "lang" as const, value: "de" },
      { key: "source" as const, value: "email" },
    ];
    const keys = getAvailableLinkParameterKeys(parameters, 0);
    expect(keys).toContain("lang");
    expect(keys).not.toContain("source");
    expect(keys.at(-1)).toBe("prefill");
  });

  test("a new row takes the first free key, then a prefill of a question not yet prefilled", () => {
    expect(createLinkParameterRow([], ["q1"])).toEqual({ key: "lang", value: "" });
    const allKeys = getAvailableLinkParameterKeys([], -1)
      .filter((key) => key !== "prefill")
      .map((key) => ({ key, value: "" })) as Parameters<typeof createLinkParameterRow>[0];
    expect(
      createLinkParameterRow([...allKeys, { key: "prefill", questionId: "q1", value: "" }], ["q1", "q2"])
    ).toEqual({
      key: "prefill",
      questionId: "q2",
      value: "",
    });
    expect(
      createLinkParameterRow([...allKeys, { key: "prefill", questionId: "q1", value: "" }], ["q1"])
    ).toBeNull();
  });

  test("switching a row to Prefill answer picks a question no other row prefills, keeping the value", () => {
    const parameters = [
      { key: "prefill" as const, questionId: "q1", value: "5" },
      { key: "lang" as const, value: "de" },
    ];
    expect(changeLinkParameterKey(parameters, 1, "prefill", ["q1", "q2"])).toEqual({
      key: "prefill",
      questionId: "q2",
      value: "de",
    });
  });
});

describe("Create survey invite in run detail", () => {
  const failed: TRunDetailCreateInviteRow = {
    kind: "create_invite",
    position: 2,
    stepId: "invite",
    stepType: "create_invite",
    badge: "failed",
    label: null,
    duration: null,
    error: "No contact matched",
    surveyId: "srv_1",
    inviteId: null,
    created: null,
    contactId: null,
    externalReference: null,
    expiresAt: null,
    link: null,
    embeddedData: [],
  };

  test("omits the expiry and link note when no invite was made", async () => {
    const t = await createInstance().init({ lng: "cimode" });
    expect(getInviteRunResult(failed, t, "en-US", "UTC")).toBeNull();
  });

  test("keeps the expiry and link note for an existing invite", async () => {
    const t = await createInstance().init({ lng: "cimode" });
    const row = { ...failed, badge: "succeeded" as const, error: null, inviteId: "inv_1", created: false };

    expect(getInviteRunResult(row, t, "en-US", "UTC")).toEqual({
      created: "workspace.workflows.run_invite_existed",
      expires: "workspace.workflows.create_invite_expires_never",
      note: "workspace.workflows.run_invite_link_note",
    });
  });

  test("a successful Test run shows the planned invite even without an ID", async () => {
    const t = await createInstance().init({ lng: "cimode" });
    const row: TRunDetailCreateInviteRow = {
      ...failed,
      badge: "would_create",
      error: null,
      created: true,
      expiresAt: "2026-12-31T22:59:00.000Z",
    };

    expect(getInviteRunResult(row, t, "en-US", "Europe/Berlin")).toEqual({
      created: "workspace.workflows.run_invite_would_create",
      expires: "Dec 31, 2026, 11:59 PM (Europe/Berlin)",
      note: "workspace.workflows.run_invite_test_run_note",
    });
  });
});

describe("an invite's expiry in run detail", () => {
  test("is shown on the organization's clock with its zone, whatever the browser's zone", () => {
    expect(formatInviteExpiresAt("2026-12-31T22:59:00.000Z", "en-US", "Europe/Berlin")).toBe(
      "Dec 31, 2026, 11:59 PM (Europe/Berlin)"
    );
    expect(formatInviteExpiresAt("2026-12-31T22:59:00.000Z", "en-US", "America/New_York")).toBe(
      "Dec 31, 2026, 5:59 PM (America/New_York)"
    );
  });
});

describe("getCreateInviteSurveyValidationProblems", () => {
  const definition = (inviteConfig: TWorkflowCreateInviteActionConfig) =>
    ({
      schemaVersion: 1,
      trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
      nodes: [
        {
          id: "invite",
          type: "action",
          label: "Create invite",
          actionType: "create_invite",
          config: inviteConfig,
        },
      ],
      edges: [{ id: "e1", source: "trigger", target: "invite" }],
      entryNodeId: "trigger",
    }) as never;
  const options = { isContactsEnabled: true, now: new Date("2026-12-08T00:00:00Z") };
  const facts = new Map([["srvone1", toInviteSurveyFacts({ ...survey, id: "srvone1" }, false)]]);

  test("a step whose survey checks fail is a problem at the step, so the badge isn't Valid", () => {
    const problems = getCreateInviteSurveyValidationProblems(
      definition(config({ surveyId: "srvone1", embeddedData: [{ field: "segment", value: "x" }] })),
      facts,
      options
    );
    expect(problems).toEqual([{ code: "step_needs_setup", field: "nodes.0.config" }]);
  });

  test("a step that fits its survey, or whose survey hasn't loaded, adds nothing", () => {
    expect(
      getCreateInviteSurveyValidationProblems(
        definition(config({ surveyId: "srvone1", embeddedData: [{ field: "agent", value: "x" }] })),
        facts,
        options
      )
    ).toEqual([]);
    expect(
      getCreateInviteSurveyValidationProblems(
        definition(config({ surveyId: "srvtwo2", embeddedData: [{ field: "nope", value: "x" }] })),
        facts,
        options
      )
    ).toEqual([]);
  });

  test("a step whose survey is gone (deleted or restricted) is a problem, not Valid", () => {
    expect(
      getCreateInviteSurveyValidationProblems(
        definition(config({ surveyId: "srvgone" })),
        new Map([["srvgone", null]]),
        options
      )
    ).toEqual([{ code: "step_needs_setup", field: "nodes.0.config" }]);
  });
});

describe("isInviteSurveyGone", () => {
  test("only a 403 or 404 means gone; a network error or a 500 leaves the survey unknown", () => {
    expect(isInviteSurveyGone(new V3ApiError({ status: 403, detail: "" }))).toBe(true);
    expect(isInviteSurveyGone(new V3ApiError({ status: 404, detail: "" }))).toBe(true);
    expect(isInviteSurveyGone(new V3ApiError({ status: 0, detail: "" }))).toBe(false);
    expect(isInviteSurveyGone(new V3ApiError({ status: 500, detail: "" }))).toBe(false);
    expect(isInviteSurveyGone(null)).toBe(false);
  });
});

describe("toExpiryDays", () => {
  test("keeps a whole number of days from 1 to 3,650 and gives nothing for an empty field", () => {
    expect(toExpiryDays("30")).toBe(30);
    expect(toExpiryDays("2.6")).toBe(3);
    expect(toExpiryDays("0")).toBe(1);
    expect(toExpiryDays("99999")).toBe(3650);
    expect(toExpiryDays("")).toBeNull();
    expect(toExpiryDays("  ")).toBeNull();
  });
});

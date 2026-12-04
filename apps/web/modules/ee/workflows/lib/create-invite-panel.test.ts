import { describe, expect, test } from "vitest";
import {
  type TWorkflowCreateInviteActionConfig,
  ZWorkflowCreateInviteActionConfig,
} from "@formbricks/workflows";
import {
  changeLinkParameterKey,
  createLinkParameterRow,
  formatInviteExpiresAt,
  fromExpiryPickerValue,
  getAvailableLinkParameterKeys,
  getCreateInviteEmbeddedRows,
  setCreateInviteEmbeddedValue,
  toExpiryPickerValue,
  toInviteSurveyFacts,
} from "./create-invite-panel";

const survey = {
  id: "srv_1",
  type: "link",
  archivedAt: null,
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

describe("expiry date in the organization's time zone", () => {
  test("a picked wall time in Berlin is stored as the exact moment, and read back the same", () => {
    expect(fromExpiryPickerValue("2026-12-31T23:59", "Europe/Berlin")).toBe("2026-12-31T22:59:00.000Z");
    expect(fromExpiryPickerValue("2026-07-01T12:00", "Europe/Berlin")).toBe("2026-07-01T10:00:00.000Z");
    expect(toExpiryPickerValue("2026-12-31T22:59:00.000Z", "Europe/Berlin")).toBe("2026-12-31T23:59");
    expect(fromExpiryPickerValue("2026-12-31", "UTC")).toBeNull();
  });

  test("a time the clock shows twice takes its first occurrence, as a schedule does", () => {
    // Berlin sets its clock back from 03:00 to 02:00 on 25 October 2026: 02:30 comes at 00:30Z and 01:30Z.
    expect(fromExpiryPickerValue("2026-10-25T02:30", "Europe/Berlin")).toBe("2026-10-25T00:30:00.000Z");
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

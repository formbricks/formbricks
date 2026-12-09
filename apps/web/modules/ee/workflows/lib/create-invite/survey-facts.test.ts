import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import type { TSurveyInviteSurvey } from "@/modules/survey-invites/lib/service";
import { loadWorkflowCreateInviteChecks } from "./survey-facts";

const {
  getSurveyInviteSurvey,
  findNotWorkspaceVisibleSurveyIds,
  getOrganizationIdFromWorkspaceId,
  getIsContactsEnabled,
} = vi.hoisted(() => ({
  getSurveyInviteSurvey: vi.fn(),
  findNotWorkspaceVisibleSurveyIds: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getIsContactsEnabled: vi.fn(),
}));

vi.mock("@/modules/survey-invites/lib/service", () => ({ getSurveyInviteSurvey }));
vi.mock("@/lib/survey/visibility/outbound", () => ({ findNotWorkspaceVisibleSurveyIds }));
vi.mock("@/lib/utils/helper", () => ({ getOrganizationIdFromWorkspaceId }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled }));

const field = (
  name: string,
  over: { source?: "ingested" | "computed" | "reserved"; locked?: boolean; storageKey?: string } = {}
): TLinkedEmbeddedField => ({
  field: {
    key: null,
    name,
    source: over.source ?? "ingested",
    dataType: "string",
    defaultValue: null,
    locked: over.locked ?? false,
  },
  link: { storageKey: over.storageKey ?? name },
});

const survey = (id: string, over: Partial<TSurveyInviteSurvey> = {}): TSurveyInviteSurvey => ({
  id,
  workspaceId: "ws_1",
  type: "link",
  archived: false,
  embeddedFields: [],
  elementIds: new Set(["q1"]),
  ...over,
});

const surveysById = (...surveys: TSurveyInviteSurvey[]) =>
  getSurveyInviteSurvey.mockImplementation(async (id: string) => surveys.find((s) => s.id === id) ?? null);

const load = (surveyIds: string[]) => loadWorkflowCreateInviteChecks({ workspaceId: "ws_1", surveyIds });

beforeEach(() => {
  vi.clearAllMocks();
  findNotWorkspaceVisibleSurveyIds.mockResolvedValue([]);
  getOrganizationIdFromWorkspaceId.mockResolvedValue("org_1");
  getIsContactsEnabled.mockResolvedValue(true);
});

describe("loadWorkflowCreateInviteChecks", () => {
  test("reads each survey within the run's workspace and reports the organization's contacts licence", async () => {
    surveysById(survey("s1"));
    getIsContactsEnabled.mockResolvedValue(false);

    const result = await load(["s1"]);

    expect(getSurveyInviteSurvey).toHaveBeenCalledWith("s1", "ws_1");
    expect(getIsContactsEnabled).toHaveBeenCalledWith("org_1");
    expect(result).toEqual({
      surveys: [{ surveyId: "s1", status: "ok", fields: [], questionIds: ["q1"] }],
      isContactsEnabled: false,
    });
  });

  test("leaves out a survey that is missing from the workspace", async () => {
    surveysById(survey("s1"));

    const result = await load(["gone", "s1"]);

    expect(result.surveys.map((s) => s.surveyId)).toEqual(["s1"]);
  });

  test.each([
    ["not_link", survey("s1", { type: "app" }), []],
    ["archived", survey("s1", { archived: true }), []],
    ["restricted", survey("s1"), ["s1"]],
    // An app survey that is also archived and restricted is reported by its first problem.
    ["not_link", survey("s1", { type: "app", archived: true }), ["s1"]],
    ["archived", survey("s1", { archived: true }), ["s1"]],
  ])("reports the survey as %s", async (status, found, restrictedIds) => {
    surveysById(found);
    findNotWorkspaceVisibleSurveyIds.mockResolvedValue(restrictedIds);

    const [facts] = (await load(["s1"])).surveys;

    expect(facts.status).toBe(status);
  });

  test("marks a field settable only when an invite may set it by the invites module's rule", async () => {
    surveysById(
      survey("s1", {
        embeddedFields: [
          field("agent"),
          field("score", { source: "computed" }),
          field("tier", { locked: true }),
          field("q1-copy", { storageKey: "q1" }),
          field("utm_source", { source: "reserved" }),
        ],
      })
    );

    const [facts] = (await load(["s1"])).surveys;

    expect(facts.fields).toEqual([
      { name: "agent", settable: true },
      { name: "score", settable: false },
      { name: "tier", settable: false },
      { name: "q1-copy", settable: false },
      { name: "utm_source", settable: false },
    ]);
  });
});

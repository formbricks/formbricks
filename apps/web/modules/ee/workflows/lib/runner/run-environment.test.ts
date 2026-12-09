import { describe, expect, test, vi } from "vitest";
import { type WorkflowRunEnvironment, createInitialRunContext } from "./run-environment";

vi.mock("@/lib/response/service", () => ({ getResponse: vi.fn() }));
vi.mock("@/lib/survey/service", () => ({ getSurvey: vi.fn() }));
vi.mock("@/lib/organization/service", () => ({ getOrganizationByWorkspaceId: vi.fn() }));
vi.mock("@/lib/workspace/service", () => ({ getWorkspaceMemberEmails: vi.fn() }));

const environment = (overrides: Partial<WorkflowRunEnvironment> = {}): WorkflowRunEnvironment => ({
  runId: "run",
  workflowId: "wf",
  workspaceId: "ws",
  surveyResponse: null,
  logoUrl: "",
  hideLogo: false,
  allowedRecipientEmails: new Set(),
  secretValues: new Map(),
  rateLimit: { actorUserId: null },
  publicDomain: "https://app.example.com",
  webappUrl: "https://app.example.com",
  isContactsEnabled: false,
  ...overrides,
});

describe("createInitialRunContext", () => {
  test("a Webhook run starts with its payload as the `payload` Variable source", () => {
    expect(createInitialRunContext(environment({ payload: { order: { id: 42 } } }))).toEqual({
      steps: {},
      payload: { order: { id: 42 } },
    });
  });

  test("a Schedule run reads its firing's scheduled time and date under `schedule`", () => {
    const schedule = { scheduledAt: "2026-12-07T09:00:00+01:00", date: "2026-12-07" };
    expect(createInitialRunContext(environment({ schedule }))).toEqual({ steps: {}, schedule });
  });

  test("a run with no payload has no `payload` source", () => {
    expect(createInitialRunContext(environment())).toEqual({ steps: {} });
  });

  test("computed Embedded Data reads under response.<storageKey>, next to the answers", () => {
    const surveyResponse = {
      survey: surveyWith([{ storageKey: "score_total", source: "computed" }]),
      response: { ...storedResponse, data: { plan: "gold", q1: "Yes" }, variables: { score_total: 82 } },
    } as unknown as WorkflowRunEnvironment["surveyResponse"];

    expect(createInitialRunContext(environment({ surveyResponse })).response?.data).toMatchObject({
      plan: "gold",
      q1: "Yes",
      score_total: 82,
    });
  });

  const storedResponse = {
    id: "clresponse0000000000000a",
    surveyId: "clsurvey00000000000000a",
    createdAt: new Date("2026-12-07T08:00:00.000Z"),
    updatedAt: new Date("2026-12-07T08:03:12.000Z"),
    finished: true,
    language: "de",
    data: { q1: "Yes" },
    variables: {},
    ttc: { _total: 192_400 },
    meta: {
      country: "DE",
      ipAddress: "203.0.113.7",
      userAgent: { browser: "Safari", os: "iOS", device: "mobile" },
    },
    contact: { id: "clcontact00000000000000a" },
  };
  const surveyWith = (embeddedFields: { storageKey: string; source?: "ingested" | "computed" }[] = []) => ({
    id: "clsurvey00000000000000a",
    blocks: [{ id: "b1", elements: [{ id: "q1", type: "openText" }] }],
    embeddedFields: embeddedFields.map(({ storageKey, source = "ingested" }) => ({
      field: { name: storageKey, source, dataType: "string", defaultValue: null, locked: false },
      link: { storageKey },
    })),
  });

  test("a Response completed run reads the response's server-side values and a link to it (ADR 0089)", () => {
    const surveyResponse = {
      survey: surveyWith(),
      response: storedResponse,
    } as unknown as WorkflowRunEnvironment["surveyResponse"];

    const data = createInitialRunContext(environment({ surveyResponse, isContactsEnabled: true })).response
      ?.data;

    expect(data).toMatchObject({
      q1: "Yes",
      responseId: "clresponse0000000000000a",
      surveyId: "clsurvey00000000000000a",
      country: "DE",
      browser: "Safari",
      os: "iOS",
      deviceType: "mobile",
      startedAt: "2026-12-07T08:00:00.000Z",
      finishedAt: "2026-12-07T08:03:12.000Z",
      durationSeconds: 192,
      contactId: "clcontact00000000000000a",
      responseLink:
        "https://app.example.com/workspaces/ws/surveys/clsurvey00000000000000a/responses?responseId=clresponse0000000000000a",
    });
    expect(data).not.toHaveProperty("ipAddress");
    expect(data).not.toHaveProperty("finished");
  });

  test("what the browser wrote can't stand in for a built-in value or an undeclared computed value", () => {
    const surveyResponse = {
      survey: surveyWith([{ storageKey: "score_total", source: "computed" }]),
      response: {
        ...storedResponse,
        data: { q1: "Yes", responseLink: "https://evil.test", contactId: "other-contact" },
        variables: {
          score_total: 82,
          responseLink: "https://evil.test",
          contactId: "other-contact",
          responseId: "other-response",
          extra: "planted",
        },
      },
    } as unknown as WorkflowRunEnvironment["surveyResponse"];

    const data = createInitialRunContext(environment({ surveyResponse })).response?.data;

    expect(data?.responseLink).toBe(
      "https://app.example.com/workspaces/ws/surveys/clsurvey00000000000000a/responses?responseId=clresponse0000000000000a"
    );
    expect(data?.responseId).toBe("clresponse0000000000000a");
    // Without the contacts licence the run has no contact ID at all, not the browser's.
    expect(data).not.toHaveProperty("contactId");
    expect(data).not.toHaveProperty("extra");
    expect(data?.score_total).toBe(82);
  });

  test("without the contacts licence a run reads the contact's ID as empty", () => {
    const surveyResponse = {
      survey: surveyWith(),
      response: storedResponse,
    } as unknown as WorkflowRunEnvironment["surveyResponse"];

    const data = createInitialRunContext(environment({ surveyResponse })).response?.data;

    expect(data).not.toHaveProperty("contactId");
    expect(data?.responseId).toBe("clresponse0000000000000a");
  });

  test("a survey field named like a built-in value keeps its own value, also when it is empty", () => {
    const surveyResponse = {
      survey: surveyWith([{ storageKey: "contactId" }, { storageKey: "country" }]),
      response: { ...storedResponse, data: { q1: "Yes", contactId: "crm-42" } },
    } as unknown as WorkflowRunEnvironment["surveyResponse"];

    const data = createInitialRunContext(environment({ surveyResponse, isContactsEnabled: true })).response
      ?.data;

    expect(data?.contactId).toBe("crm-42");
    expect(data).not.toHaveProperty("country");
  });

  test("built-in Survey info values read under response.<name>, and the survey's own fields win a clash", () => {
    const surveyResponse = {
      survey: surveyWith([{ storageKey: "source" }]),
      response: {
        data: { q1: "Yes", source: "from the survey" },
        variables: {},
        language: "de",
        meta: { url: "https://acme.example/pricing", source: "link" },
      },
    } as unknown as WorkflowRunEnvironment["surveyResponse"];

    const data = createInitialRunContext(environment({ surveyResponse })).response?.data;

    expect(data).toMatchObject({ q1: "Yes", language: "de", url: "https://acme.example/pricing" });
    expect(data?.source).toBe("from the survey");
  });
});

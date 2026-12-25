import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  type TWorkflowCreateInviteActionConfig,
  type TWorkflowCreateInviteActionNode,
  type TWorkflowRunContext,
  WORKFLOW_RENDER_LIMITS,
  ZWorkflowCreateInviteActionConfig,
} from "@formbricks/workflows";
import type { TWorkflowInviteOutcome } from "../../create-invite/invite-effects";
import type { WorkflowRunEffects } from "../effects";
import type { WorkflowRunEnvironment } from "../run-environment";
import { createInviteStepExecutor } from "./create-invite";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/constants", () => ({ ENCRYPTION_KEY: "a".repeat(64) }));
vi.mock("@/modules/email", () => ({ sendEmail: vi.fn() }));
vi.mock("@formbricks/jobs", () => ({ enqueueWorkflowHttpRequestDeliveryJob: vi.fn() }));
vi.mock("../../create-invite/invite-effects", () => ({}));

const TOKEN = "Ab3dE5gH7jK9mN1pQ3sT5v";
const DOMAIN = "https://surveys.example.com";
const EMAIL = "dana@example.com";

const node = (config: Partial<TWorkflowCreateInviteActionConfig> = {}): TWorkflowCreateInviteActionNode => ({
  id: "invite",
  type: "action",
  actionType: "create_invite",
  config: ZWorkflowCreateInviteActionConfig.parse({
    surveyId: "cm9zr4mps000108l8btfy1vtz",
    distributionId: "cm9zr4mps000208l8link0001",
    embeddedData: [
      { field: "agent", value: "#recall:payload.agent/fallback:#" },
      { field: "score", value: "#recall:payload.score/fallback:#" },
      { field: "empty", value: "#recall:payload.missing/fallback:#" },
    ],
    contact: { by: "email", value: "#recall:payload.customer.email/fallback:#" },
    externalReference: "#recall:payload.ticket/fallback:#",
    expiry: { type: "afterDays", days: 14 },
    linkParameters: [
      { key: "lang", value: "#recall:payload.language/fallback:#" },
      { key: "utm_source", value: "#recall:payload.missing/fallback:#" },
    ],
    ...config,
  }),
});

const context: TWorkflowRunContext = {
  payload: {
    agent: "J. Okafor",
    score: 4,
    customer: { email: EMAIL },
    ticket: "T-81",
    language: "de",
    until: "2026-12-31",
    blank: "",
  },
  steps: {},
};

const environment = {
  runId: "run_1",
  workflowId: "wf_1",
  workspaceId: "ws_1",
  publicDomain: DOMAIN,
  rateLimit: { organizationId: "org_1", actorUserId: null },
} as unknown as WorkflowRunEnvironment;

const createSurveyInvite = vi.fn<WorkflowRunEffects["createSurveyInvite"]>();
const effects = {
  sendEmail: vi.fn(),
  sendHttpRequest: vi.fn(),
  enqueueHttpRequestDelivery: null,
  createSurveyInvite,
} as unknown as WorkflowRunEffects;

const run = (
  config?: Partial<TWorkflowCreateInviteActionConfig>,
  runContext: TWorkflowRunContext = context
) =>
  createInviteStepExecutor.execute({
    node: node(config),
    context: runContext,
    environment,
    effects,
    saveOutput: vi.fn(),
  });

const created = (overrides: Partial<Extract<TWorkflowInviteOutcome, { kind: "created" }>> = {}) =>
  ({
    kind: "created",
    inviteId: "inv_1",
    created: true,
    contactId: "ct_1",
    contactEmail: "pat@example.com",
    expiresAt: new Date("2026-12-18T12:00:00.000Z"),
    bareLink: `${DOMAIN}/i/${TOKEN}`,
    ...overrides,
  }) as const;

const refused = (
  result: Extract<TWorkflowInviteOutcome, { kind: "refused" }>["result"]
): TWorkflowInviteOutcome => ({
  kind: "refused",
  result,
});

beforeEach(() => {
  vi.clearAllMocks();
  createSurveyInvite.mockResolvedValue(created());
});

describe("createInviteStepExecutor", () => {
  test("makes one invite from the filled-in settings, as its workflow, and hands on the link with its parameters", async () => {
    const outcome = await run();

    expect(createSurveyInvite).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      organizationId: "org_1",
      workflowId: "wf_1",
      surveyId: "cm9zr4mps000108l8btfy1vtz",
      distributionId: "cm9zr4mps000208l8link0001",
      row: {
        // A whole-value Variable keeps its type; a row that fills in empty is left off.
        embeddedData: { agent: "J. Okafor", score: 4 },
        contact: { email: EMAIL },
        externalReference: "T-81",
        expiresAt: expect.any(String),
      },
      onContactNotFound: "reject",
    });
    expect(outcome.status).toBe("succeeded");
    // A value that fills in empty leaves its parameter off.
    expect(outcome.variables).toEqual({
      surveyInviteLink: `${DOMAIN}/i/${TOKEN}?lang=de`,
      surveyInviteId: "inv_1",
      contactId: "ct_1",
      contactEmail: "pat@example.com",
      isContactFound: true,
      isNewInvite: true,
    });
  });

  test("a non-expiring invite leaves the expiry off the submitted row", async () => {
    await run({ expiry: { type: "never" } });

    expect(createSurveyInvite).toHaveBeenCalledOnce();
    expect(createSurveyInvite.mock.calls[0][0].row).not.toHaveProperty("expiresAt");
  });

  test("its saved output keeps what was filled in and the link with the token masked, never the link", async () => {
    const { output } = await run();

    expect(JSON.stringify(output)).not.toContain(TOKEN);
    expect(output).toEqual({
      surveyId: "cm9zr4mps000108l8btfy1vtz",
      inviteId: "inv_1",
      created: true,
      contactId: "ct_1",
      contactEmail: "pat@example.com",
      contactFound: true,
      externalReference: "T-81",
      expiresAt: "2026-12-18T12:00:00.000Z",
      link: `${DOMAIN}/i/••••••?lang=de`,
      embeddedData: { agent: "J. Okafor", score: 4 },
    });
    // A retried job resumes without the link; the runner rebuilds it from the invite.
    expect(createInviteStepExecutor.variablesFromOutput?.(output)).toEqual({
      surveyInviteId: "inv_1",
      contactId: "ct_1",
      contactEmail: "pat@example.com",
      isContactFound: true,
      isNewInvite: true,
      maskedLink: `${DOMAIN}/i/••••••?lang=de`,
    });
    // An output without a link (a step that failed before making one) hands on no link at all.
    expect(createInviteStepExecutor.variablesFromOutput?.({ inviteId: "inv_1" })).toStrictEqual({
      surveyInviteId: "inv_1",
    });
  });

  test("an external reference that already had an invite hands on isNewInvite false, and no contact ID when it has none", async () => {
    createSurveyInvite.mockResolvedValue(created({ created: false, contactId: null, contactEmail: null }));
    const { variables } = await run();
    expect(variables).toMatchObject({ isNewInvite: false });
    expect(variables).not.toHaveProperty("contactId");
    expect(variables).not.toHaveProperty("contactEmail");
  });

  test("a contact that isn't found, with the step told to make the invite anyway, hands on isContactFound false", async () => {
    createSurveyInvite.mockResolvedValue(created({ contactId: null, contactEmail: null }));
    const { status, output, variables } = await run({ onContactNotFound: "createWithoutContact" });

    expect(status).toBe("succeeded");
    expect(variables).toMatchObject({ isContactFound: false, isNewInvite: true });
    expect(variables).not.toHaveProperty("contactId");
    // A resumed run gets it back from the saved output.
    expect(createInviteStepExecutor.variablesFromOutput?.(output)).toMatchObject({ isContactFound: false });
  });

  test("a step that names no contact hands on no isContactFound at all", async () => {
    createSurveyInvite.mockResolvedValue(created({ contactId: null, contactEmail: null }));
    const { output, variables } = await run({ contact: null });

    expect(variables).not.toHaveProperty("isContactFound");
    expect(output).toMatchObject({ contactFound: null });
    expect(createInviteStepExecutor.variablesFromOutput?.(output)).not.toHaveProperty("isContactFound");
  });

  test("settings filling in past the budget together fail the step and make no invite (ENG-7940)", async () => {
    const long = "a".repeat(WORKFLOW_RENDER_LIMITS.maxInsertedPayloadLength / 2 + 1);
    const outcome = await run(
      {
        embeddedData: [
          { field: "one", value: "#recall:payload.long/fallback:#" },
          { field: "two", value: "#recall:payload.long/fallback:#" },
        ],
      },
      { ...context, payload: { ...context.payload, long } }
    );

    expect(outcome).toMatchObject({
      status: "failed",
      error: expect.stringContaining(
        `at most ${WORKFLOW_RENDER_LIMITS.maxInsertedPayloadLength.toString()} characters`
      ),
    });
    expect(createSurveyInvite).not.toHaveBeenCalled();
  });

  test("a Test run makes no invite and hands on the placeholder link with the parameters", async () => {
    createSurveyInvite.mockResolvedValue({
      kind: "would_create",
      existingInviteId: null,
      contactId: "ct_1",
      contactEmail: null,
      expiresAt: null,
      bareLink: `${DOMAIN}/i/TEST-RUN`,
    });
    const { status, output, variables } = await run();
    expect(status).toBe("succeeded");
    expect(variables).toEqual({
      surveyInviteLink: `${DOMAIN}/i/TEST-RUN?lang=de`,
      isNewInvite: true,
      contactId: "ct_1",
      isContactFound: true,
    });
    expect(output).toMatchObject({ inviteId: null, link: `${DOMAIN}/i/TEST-RUN?lang=de` });
  });

  describe("fails the step for good, naming the field or the Variable, never the value", () => {
    const expectRefusal = async (
      outcome: { status: string; error: string | null; retryable?: boolean },
      message: string
    ) => {
      expect(outcome.status).toBe("failed");
      expect(outcome.retryable).toBe(false);
      expect(outcome.error).toBe(message);
      for (const value of [EMAIL, "T-81", "J. Okafor"]) expect(outcome.error).not.toContain(value);
    };

    test("a contact that isn't found", async () => {
      createSurveyInvite.mockResolvedValue(
        refused({
          ok: false,
          reason: "invalid_rows",
          issues: [{ name: "invites[0].contact", reason: "No contact matches.", code: "invalid_reference" }],
        })
      );
      await expectRefusal(
        await run(),
        'No contact has the email in @customer.email, so no invite was created. To create the invite without a contact in this case, turn on "Create invite even when contact isn\'t found" on the step.'
      );
    });

    test("a lapsed contacts licence", async () => {
      createSurveyInvite.mockResolvedValue(refused({ ok: false, reason: "contacts_not_entitled" }));
      await expectRefusal(
        await run(),
        "This step ties its invite to a contact, and your plan no longer includes Contacts. No invite was created."
      );
    });

    test("a field removed or locked after enabling", async () => {
      createSurveyInvite.mockResolvedValue(
        refused({
          ok: false,
          reason: "invalid_rows",
          issues: [
            {
              name: "invites[0].embeddedData.agent",
              reason: "'agent' is locked on this survey, so an invite can't set it.",
              code: "unsupported_field",
            },
          ],
        })
      );
      await expectRefusal(
        await run(),
        'The Embedded Data field "agent" was removed from the survey or locked after this workflow was enabled. No invite was created.'
      );
    });

    test("an archived survey, or one that is no longer a link survey", async () => {
      createSurveyInvite.mockResolvedValue(refused({ ok: false, reason: "survey_archived" }));
      await expectRefusal(
        await run(),
        "The survey is archived, and an archived survey takes no new invites. No invite was created."
      );
      createSurveyInvite.mockResolvedValue(refused({ ok: false, reason: "survey_not_link" }));
      expect((await run()).error).toMatch(/no longer a link survey/);
    });

    test("a Link that is archived, or no longer one of the survey's Links", async () => {
      createSurveyInvite.mockResolvedValue(refused({ ok: false, reason: "distribution_archived" }));
      await expectRefusal(
        await run(),
        "The step's Link is archived, and an archived Link takes no new invites. No invite was created."
      );
      for (const reason of ["distribution_not_found", "distribution_not_link"] as const) {
        createSurveyInvite.mockResolvedValue(refused({ ok: false, reason }));
        expect((await run()).error).toMatch(/no longer one of the survey's Links/);
      }
    });

    test("a step saved before distributions makes its invite on the Survey link", async () => {
      await run({ distributionId: "" });
      expect(createSurveyInvite).toHaveBeenCalledWith(expect.objectContaining({ distributionId: null }));
    });

    test("an external reference that fills in empty, before any invite is made", async () => {
      await expectRefusal(
        await run({ externalReference: "#recall:payload.blank/fallback:#" }),
        "The external reference was empty: @blank had no value. No invite was created."
      );
      expect(createSurveyInvite).not.toHaveBeenCalled();
    });

    test("an expiry not later than now, or a bare date from a Variable", async () => {
      createSurveyInvite.mockResolvedValue(
        refused({
          ok: false,
          reason: "invalid_rows",
          issues: [{ name: "invites[0].expiresAt", reason: "The expiry must be later than now." }],
        })
      );
      await expectRefusal(
        await run(
          { expiry: { type: "fromVariable", value: "#recall:payload.validUntil/fallback:#" } },
          {
            ...context,
            payload: { ...context.payload, validUntil: "2020-01-01T00:00:00+01:00" },
          }
        ),
        "The expiry from @validUntil is not later than the time the step ran. No invite was created."
      );

      createSurveyInvite.mockClear();
      const bare = await run({ expiry: { type: "fromVariable", value: "#recall:payload.until/fallback:#" } });
      expect(bare.error).toMatch(/^The expiry from @until is not a full date and time with an offset/);
      expect(createSurveyInvite).not.toHaveBeenCalled();
    });

    test("Embedded Data over 16 KB", async () => {
      createSurveyInvite.mockResolvedValue(
        refused({
          ok: false,
          reason: "invalid_rows",
          issues: [{ name: "invites[0].embeddedData", reason: "over", code: "limit_exceeded" }],
        })
      );
      await expectRefusal(await run(), "The filled-in Embedded Data is over 16 KB. No invite was created.");
    });

    test("a finished link over 2 KB, before any invite is made", async () => {
      const long = { ...context, payload: { ...context.payload, language: "x".repeat(2100) } };
      expect((await run(undefined, long)).error).toMatch(/over 2 KB/);
      expect(createSurveyInvite).not.toHaveBeenCalled();
    });

    const rowIssue = (name: string, reason: string) =>
      refused({
        ok: false,
        reason: "invalid_rows",
        issues: [{ name, reason, code: "forbidden_identifier" }],
      });

    test("an external reference the invites module refuses, naming the Variable it came from", async () => {
      createSurveyInvite.mockResolvedValue(
        rowIssue("invites[0].externalReference", "It is longer than 255 characters.")
      );
      await expectRefusal(
        await run(),
        "The external reference from @ticket is not valid: It is longer than 255 characters. No invite was created."
      );
    });

    test("a fixed external reference the invites module refuses", async () => {
      createSurveyInvite.mockResolvedValue(
        rowIssue("invites[0].externalReference", "It has a control character.")
      );
      await expectRefusal(
        await run({ externalReference: "fixed-ref" }),
        "The external reference is not valid: It has a control character. No invite was created."
      );
    });

    test("a fixed expiry date that has passed", async () => {
      createSurveyInvite.mockResolvedValue(
        rowIssue("invites[0].expiresAt", "The expiry must be later than now.")
      );
      await expectRefusal(
        await run({ expiry: { type: "onDate", date: "2030-01-01T00:00:00.000Z" } }),
        "The expiry date set on the step is not later than the time the step ran. No invite was created."
      );
    });

    test("a value its Embedded Data field can't store", async () => {
      createSurveyInvite.mockResolvedValue(
        rowIssue("invites[0].embeddedData.score", "'score' can't be stored as an Embedded Data value.")
      );
      await expectRefusal(
        await run(),
        'The value filled in for the Embedded Data field "score" can\'t be stored in it. No invite was created.'
      );
    });

    test.each([
      ["a survey gone from the workspace", { kind: "survey_missing" }, /no longer exists in this workspace/],
      ["a survey restricted to some people", { kind: "survey_restricted" }, /restricted to some people/],
      [
        "a refusal the step has no words for",
        { kind: "refused", result: { ok: false, reason: "too_many_rows", maxRows: 1 } },
        /error in Formbricks/,
      ],
      [
        "an issue on a setting the step doesn't know",
        {
          kind: "refused",
          result: { ok: false, reason: "invalid_rows", issues: [{ name: "invites[0].other", reason: "x" }] },
        },
        /error in Formbricks/,
      ],
    ])("%s", async (_, outcome, message) => {
      createSurveyInvite.mockResolvedValue(outcome as TWorkflowInviteOutcome);
      const result = await run();
      expect(result).toMatchObject({ status: "failed", retryable: false });
      expect(result.error).toMatch(message);
    });

    test("an error inside Formbricks while making the invite", async () => {
      createSurveyInvite.mockRejectedValue(new Error("connection reset"));
      await expectRefusal(
        await run(),
        "The invite could not be created because of an error in Formbricks. No invite was created."
      );
    });
  });

  test("its input names only the survey, never the filled-in values", () => {
    expect(createInviteStepExecutor.describeInput(node())).toEqual({
      surveyId: "cm9zr4mps000108l8btfy1vtz",
    });
  });
});

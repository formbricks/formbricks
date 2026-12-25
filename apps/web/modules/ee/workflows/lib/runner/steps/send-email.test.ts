import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { TooManyRequestsError } from "@formbricks/types/errors";
import type { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  type TWorkflowRunContext,
  type TWorkflowSendEmailActionNode,
  WORKFLOW_RENDER_LIMITS,
  WORKFLOW_TRUNCATION_MARKER,
} from "@formbricks/workflows";
import { parseRecallInfoIntoHtml } from "@/lib/utils/recall";
import { sanitizeEmailHtml } from "@/modules/email/lib/survey-response-email";
import type { WorkflowRunEffects } from "../effects";
import type { WorkflowRunEnvironment } from "../run-environment";
import { sendEmailStepExecutor } from "./send-email";

const { buildResponseHtml, buildFixedHtml, loggerWarn } = vi.hoisted(() => ({
  buildResponseHtml: vi.fn(() => Promise.resolve("<html>response</html>")),
  buildFixedHtml: vi.fn(() => Promise.resolve("<html>fixed</html>")),
  loggerWarn: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/logger", () => ({
  logger: { warn: loggerWarn, error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/modules/email/lib/survey-response-email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/email/lib/survey-response-email")>();
  return {
    ...actual,
    buildSurveyResponseEmailHtml: buildResponseHtml,
    buildWorkflowEmailHtml: buildFixedHtml,
  };
});

// What an earlier Create invite step gave the run (in a Test run, the placeholder link).
const inviteLink = "https://surveys.example.com/i/AbCdEfGhIjKlMnOpQrStUv?lang=de&source=crm";
// In the sent email, once the cleaner decoded it.
const inviteLinkHtml = "https://surveys.example.com/i/AbCdEfGhIjKlMnOpQrStUv?lang=de&amp;source=crm";
// In the body the step hands the email builder: escaped, `:` too, so survey recall reads it as text (ENG-7941).
const inviteLinkInBody = inviteLinkHtml.replace("https:", "https&colon;");

const node = (
  config: Partial<TWorkflowSendEmailActionNode["config"]> = {}
): TWorkflowSendEmailActionNode => ({
  id: "email",
  type: "action",
  actionType: "send_email",
  config: {
    to: { type: "variable", ref: "payload.customer.email" },
    from: "noreply@example.com",
    replyTo: [],
    subject: "How was your call?",
    body: '<p>Thanks for calling. <a href="#recall:steps.invite.surveyInviteLink/fallback:#">Start the survey</a></p>',
    attachResponseData: false,
    ...config,
  },
});

const webhookContext = (customer: Record<string, unknown>): TWorkflowRunContext => ({
  payload: { customer, call: { id: "K-771" } },
  steps: { invite: { surveyInviteLink: inviteLink, surveyInviteId: "inv_1", isNewInvite: true } },
});

// The step's brand kit, resolved (ADR 0097).
const stepStyle: TResolvedEmailStyle = {
  brandColor: "#0f766e",
  brandTextColor: "#ffffff",
  cardBackgroundColor: "#ffffff",
  cardTextColor: "#0f172a",
  canvasBackgroundColor: "#e2e8f0",
  canvasTextColor: "#334155",
  logoUrl: null,
  footerHtml: null,
  fontFamily: "Arial, Helvetica, sans-serif",
  showFormbricksBranding: true,
};

// The kit the style came from, as it is named when the step sends (ENG-7915).
const stepBrandKit = { id: "clkitretail0000000000001", name: "Retail Banking" };

const environment = (overrides: Partial<WorkflowRunEnvironment> = {}): WorkflowRunEnvironment => ({
  runId: "run_1",
  workflowId: "wf_1",
  workspaceId: "ws_1",
  configuredByUserId: "creator-1",
  surveyResponse: null,
  emailStyles: new Map([["email", { style: stepStyle, brandKit: stepBrandKit }]]),
  allowedRecipientEmails: new Set(["team@example.com"]),
  secretValues: new Map(),
  rateLimit: { organizationId: "org_1", actorUserId: "creator-1" },
  publicDomain: "https://surveys.example.com",
  webappUrl: "https://surveys.example.com",
  isContactsEnabled: false,
  ...overrides,
});

const sendEmail = vi.fn<WorkflowRunEffects["sendEmail"]>();
const effects: WorkflowRunEffects = {
  sendEmail,
  sendHttpRequest: vi.fn(),
  enqueueHttpRequestDelivery: vi.fn(),
  createSurveyInvite: vi.fn(),
};

const run = (
  stepNode: TWorkflowSendEmailActionNode,
  context: TWorkflowRunContext,
  env: WorkflowRunEnvironment = environment()
) =>
  sendEmailStepExecutor.execute({
    node: stepNode,
    context,
    environment: env,
    effects,
    saveOutput: vi.fn(),
  });

beforeEach(() => {
  vi.clearAllMocks();
  sendEmail.mockResolvedValue(true);
});

describe("send_email in its brand kit (ADR 0097)", () => {
  test("the email is built in the step's own email style", async () => {
    await run(node(), webhookContext({ email: "lena@example.com" }));

    expect(buildFixedHtml).toHaveBeenCalledWith(expect.objectContaining({ emailStyle: stepStyle }));
  });

  test("without a style loaded for the step it fails rather than send in another look", async () => {
    const outcome = await run(
      node(),
      webhookContext({ email: "lena@example.com" }),
      environment({ emailStyles: new Map() })
    );

    expect(outcome.status).toBe("failed");
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test("the sent email keeps the kit it went out in, by id and name as named then (ENG-7915)", async () => {
    const outcome = await run(node(), webhookContext({ email: "lena@example.com" }));

    expect(outcome).toMatchObject({ status: "succeeded", output: { brandKit: stepBrandKit } });
  });
});

describe("send_email values past the fill-in limit (ENG-7940)", () => {
  test("cuts them with the marker, still sends, and logs a warning that names the run, never a value", async () => {
    const long = "a".repeat(WORKFLOW_RENDER_LIMITS.maxInsertedTextLength + 1);
    const context = webhookContext({ email: "lena@example.com", note: long });

    const outcome = await run(node({ body: "<p>#recall:payload.customer.note/fallback:#</p>" }), context);

    expect(outcome).toMatchObject({ status: "succeeded" });
    expect(buildFixedHtml).toHaveBeenCalledWith(
      expect.objectContaining({
        body: `<p>${"a".repeat(WORKFLOW_RENDER_LIMITS.maxInsertedTextLength)}${WORKFLOW_TRUNCATION_MARKER}</p>`,
      })
    );
    expect(loggerWarn).toHaveBeenCalledWith(
      { runId: "run_1", workflowId: "wf_1", limit: WORKFLOW_RENDER_LIMITS.maxInsertedTextLength },
      "Variables in a workflow email were cut at the fill-in limit"
    );
  });

  test("values within the limit log nothing", async () => {
    await run(node(), webhookContext({ email: "lena@example.com" }));

    expect(loggerWarn).not.toHaveBeenCalled();
  });
});

describe("send_email to an address from the payload (ENG-7180)", () => {
  test("a Webhook run emails the payload address its invite link behind the author's text", async () => {
    const outcome = await run(node(), webhookContext({ email: "lena@example.com" }));

    // The step records the recipient and no body, so no link is stored (ADR 0081).
    expect(outcome).toEqual({
      status: "succeeded",
      error: null,
      output: {
        messageId: expect.any(String),
        provider: "smtp",
        recipient: "lena@example.com",
        brandKit: stepBrandKit,
      },
    });
    expect(buildFixedHtml).toHaveBeenCalledWith(
      expect.objectContaining({
        body: `<p>Thanks for calling. <a href="${inviteLinkInBody}">Start the survey</a></p>`,
      })
    );
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        emailType: "workflow_email",
        to: "lena@example.com",
        html: "<html>fixed</html>",
        rateLimit: {
          organizationId: "org_1",
          actorUserId: "creator-1",
          externalRecipient: true,
          workflowId: "wf_1",
        },
      })
    );
  });

  test("an empty address fails the step for good, without sending", async () => {
    const outcome = await run(node(), webhookContext({ email: "" }));

    expect(outcome).toMatchObject({ status: "failed", retryable: false });
    expect(outcome.error).toMatch(/payload\.customer\.email/);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test("an invalid address fails the step for good, without sending", async () => {
    const outcome = await run(node(), webhookContext({ email: "not-an-address" }));

    expect(outcome).toMatchObject({ status: "failed", retryable: false });
    expect(outcome.error).toMatch(/not a valid email address/);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  test("a spent cap fails the step for good, naming the recipient in run detail", async () => {
    sendEmail.mockRejectedValue(new TooManyRequestsError("Maximum number of requests reached"));

    const outcome = await run(node(), webhookContext({ email: "lena@example.com" }));

    expect(outcome).toMatchObject({
      status: "failed",
      retryable: false,
      output: { recipient: "lena@example.com" },
    });
    expect(outcome.error).toMatch(/rate limit/i);
  });

  test("an invite link inserted with @ is sent as a clickable address", async () => {
    await run(
      node({ body: "<p>Your survey: #recall:steps.invite.surveyInviteLink/fallback:#</p>" }),
      webhookContext({ email: "lena@example.com" })
    );

    expect(buildFixedHtml).toHaveBeenCalledWith(
      expect.objectContaining({
        body: `<p>Your survey: <a href="${inviteLinkInBody}">${inviteLinkInBody}</a></p>`,
      })
    );
  });

  test("a literal workspace member can be emailed from a run without a response", async () => {
    const outcome = await run(
      node({ to: "team@example.com", body: "<p>A call ended.</p>" }),
      webhookContext({})
    );

    expect(outcome).toMatchObject({ status: "succeeded", output: { recipient: "team@example.com" } });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ rateLimit: expect.objectContaining({ externalRecipient: false }) })
    );
  });
});

describe("send_email with a survey response", () => {
  const survey = { id: "survey_1" } as TSurvey;
  const response = { id: "response_1", data: {}, variables: {}, language: null } as unknown as TResponse;

  test("includeEmbeddedData adds the response's Embedded Data like the deprecated includeVariables", async () => {
    await run(
      node({
        to: "team@example.com",
        body: "<p>New response</p>",
        attachResponseData: true,
        includeEmbeddedData: true,
      }),
      { steps: {}, response: { data: {} } },
      environment({ surveyResponse: { survey, response } })
    );

    expect(buildResponseHtml).toHaveBeenCalledWith(expect.objectContaining({ includeVariables: true }));
  });

  test("a Response completed email hands the survey's recall the run's response link, which the survey doesn't know", async () => {
    const responseLink =
      "https://app.example.com/workspaces/ws_1/surveys/survey_1/responses?responseId=response_1";
    await run(
      node({ to: "team@example.com", body: "<p>Open it: #recall:response.responseLink/fallback:#</p>" }),
      { steps: {}, response: { data: { responseId: "response_1", responseLink, q1: "yes" } } },
      environment({ surveyResponse: { survey, response } })
    );

    expect(buildResponseHtml).toHaveBeenCalledWith(
      expect.objectContaining({ workflowValues: { responseLink } })
    );
  });

  test("puts the response's link in as a link, the one built from the app's address, never a survey field's", async () => {
    const built =
      "https://surveys.example.com/workspaces/ws_1/surveys/survey_1/responses?responseId=response_1";
    await run(
      node({
        to: "team@example.com",
        body: '<p><a href="#recall:response.responseLink/fallback:#">Open it</a></p>',
      }),
      { steps: {}, response: { data: { responseLink: "https://evil.example.com" } } },
      environment({ surveyResponse: { survey, response: { ...response, surveyId: "survey_1" } } })
    );

    expect(buildResponseHtml).toHaveBeenCalledWith(
      expect.objectContaining({
        body: `<p><a href="${built.replace("https:", "https&colon;")}">Open it</a></p>`,
      })
    );
  });

  test("fills the subject's Variables in as text (#10349 review)", async () => {
    await run(
      node({
        to: "team@example.com",
        subject: "Feedback #recall:response.q1/fallback:none#",
        body: "<p>Hi</p>",
      }),
      { steps: {}, response: { data: { q1: "yes" } } },
      environment({ surveyResponse: { survey, response } })
    );

    expect(sendEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: "Feedback yes" }));
  });
});

describe("send_email with a step's output that spells a recall tag (ENG-7941)", () => {
  const survey = { id: "survey_1" } as TSurvey;
  const response = {
    id: "response_1",
    surveyId: "survey_1",
    data: { email: "private@example.com" },
    variables: {},
    language: null,
  } as unknown as TResponse;

  /** The body the step built, through stage 2 as the real email builder runs it: recall, then the cleaner. */
  const sendAndClean = async (body: string, httpBody: string): Promise<string> => {
    await run(
      node({ to: "team@example.com", body }),
      {
        steps: { http: { status: 200, body: httpBody }, invite: { surveyInviteLink: inviteLink } },
        response: { data: response.data },
      },
      environment({ surveyResponse: { survey, response } })
    );
    const [{ body: built }] = buildResponseHtml.mock.calls[0] as unknown as [{ body: string }];
    const { html } = parseRecallInfoIntoHtml(built, response.data, response.variables, "en-US");
    return sanitizeEmailHtml(html);
  };

  test("survey recall reads the output as text and never resolves it to another field of the response", async () => {
    // An answer an HTTP step's endpoint reflected back, inserted in the body as the step's output.
    const sent = await sendAndClean(
      "<p>Endpoint said: #recall:steps.http.body/fallback:#</p>",
      "#recall:email/fallback:x#"
    );

    expect(sent).not.toContain("private@example.com");
    expect(sent).toBe("<p>Endpoint said: #recall:email/fallback:x#</p>");
  });

  test("the output can't finish a tag the author's own # starts", async () => {
    const sent = await sendAndClean(
      "<p>Order ##recall:steps.http.body/fallback:#</p>",
      "recall:email/fallback:x's"
    );

    expect(sent).not.toContain("private@example.com");
    expect(sent).toBe("<p>Order #recall:email/fallback:x's</p>");
  });

  test("the output can't finish a tag the author's own #recall: opens around its token", async () => {
    const sent = await sendAndClean("<p>#recall:#recall:steps.http.body/fallback:#/fallback:x#</p>", "email");

    expect(sent).not.toContain("private@example.com");
    expect(sent).toBe("<p>#recall:email/fallback:x#</p>");
  });

  test("an invite link still reaches the email as its address", async () => {
    const sent = await sendAndClean("<p>#recall:steps.invite.surveyInviteLink/fallback:#</p>", "");

    expect(sent).toBe(`<p><a href="${inviteLinkHtml}">${inviteLinkHtml}</a></p>`);
  });
});

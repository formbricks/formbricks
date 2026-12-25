import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TWorkflowStepType } from "@formbricks/workflows";
import { executeStepWithInviteLinks, getMissingInviteLinkError } from "./step-invite-links";
import type { WorkflowStepExecution, WorkflowStepExecutor, WorkflowStepOutcome } from "./steps/types";

const { getSurveyInviteTokens } = vi.hoisted(() => ({ getSurveyInviteTokens: vi.fn() }));

vi.mock("@/modules/survey-invites/lib/service", () => ({ getSurveyInviteTokens }));
vi.mock("@/lib/constants", () => ({ ENCRYPTION_KEY: "a".repeat(64) }));

const TOKEN = "Ab3dE5gH7jK9mN1pQ3sT5v";
const LINK = `https://surveys.example.com/i/${TOKEN}?lang=de`;
const MASKED_LINK = "https://surveys.example.com/i/••••••?lang=de";

const execution = (
  steps: Record<string, unknown>,
  config: unknown = { url: "#recall:steps.invite.surveyInviteLink/fallback:#" }
) =>
  ({
    node: { id: "call", type: "action", actionType: "http_request", config },
    context: { payload: {}, steps },
    environment: { workspaceId: "ws_1" },
    saveOutput: vi.fn(() => Promise.resolve()),
  }) as unknown as WorkflowStepExecution<TWorkflowStepType> & { saveOutput: ReturnType<typeof vi.fn> };

/** A step that records the link it was given, in its saved request, its output and its error. */
const echoingExecutor = (status: WorkflowStepOutcome["status"] = "succeeded") =>
  ({
    execute: vi.fn(async (run: WorkflowStepExecution<"http_request">) => {
      const link = (run.context.steps.invite as { surveyInviteLink?: string }).surveyInviteLink ?? "none";
      await run.saveOutput({ request: { url: link } });
      return { status, output: { sent: link }, error: status === "failed" ? `failed for ${link}` : null };
    }),
  }) as unknown as WorkflowStepExecutor<TWorkflowStepType>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("executeStepWithInviteLinks", () => {
  test("masks the run's invite links in what the step saves, its output and its error, noting the masked invites", async () => {
    const run = execution({ invite: { surveyInviteLink: LINK, surveyInviteId: "inv_1", isNewInvite: true } });

    const outcome = await executeStepWithInviteLinks(echoingExecutor("failed"), run);

    expect(run.saveOutput).toHaveBeenCalledWith({
      request: { url: MASKED_LINK },
      maskedInviteIds: ["inv_1"],
    });
    expect(outcome.output).toEqual({ sent: MASKED_LINK });
    expect(outcome.error).toBe(`failed for ${MASKED_LINK}`);
  });

  test("keeps a null error null", async () => {
    const run = execution({ invite: { surveyInviteLink: LINK, surveyInviteId: "inv_1", isNewInvite: true } });

    const outcome = await executeStepWithInviteLinks(echoingExecutor("succeeded"), run);

    expect(outcome.error).toBeNull();
  });

  test("saves a record without invite links as it is, with no list of masked invites", async () => {
    const run = execution({}, { url: "https://crm.example.com" });
    const executor = {
      execute: vi.fn(async (step: WorkflowStepExecution<"http_request">) => {
        await step.saveOutput({ request: { url: "https://crm.example.com" } });
        return { status: "succeeded", output: { ok: true }, error: null };
      }),
    } as unknown as WorkflowStepExecutor<TWorkflowStepType>;

    const outcome = await executeStepWithInviteLinks(executor, run);

    expect(run.saveOutput).toHaveBeenCalledWith({ request: { url: "https://crm.example.com" } });
    expect(outcome).toEqual({ status: "succeeded", output: { ok: true }, error: null });
    expect(getSurveyInviteTokens).not.toHaveBeenCalled();
  });

  test("rebuilds a link a retried job holds only masked from its invite in the run's workspace, before the step runs", async () => {
    getSurveyInviteTokens.mockResolvedValue(new Map([["inv_1", TOKEN]]));
    const run = execution({
      invite: { maskedLink: MASKED_LINK, surveyInviteId: "inv_1", isNewInvite: true },
    });
    const executor = echoingExecutor();

    await executeStepWithInviteLinks(executor, run);

    expect(getSurveyInviteTokens).toHaveBeenCalledWith("ws_1", ["inv_1"]);
    // The step itself got the real link; what it recorded is masked again.
    expect(vi.mocked(executor.execute).mock.calls[0][0].context.steps.invite).toMatchObject({
      surveyInviteLink: LINK,
    });
    expect(run.saveOutput).toHaveBeenCalledWith({
      request: { url: MASKED_LINK },
      maskedInviteIds: ["inv_1"],
    });
  });

  test("fails the step for good, without running it, when the invite whose link it uses was deleted", async () => {
    getSurveyInviteTokens.mockResolvedValue(new Map());
    const run = execution({
      invite: { maskedLink: MASKED_LINK, surveyInviteId: "inv_1", isNewInvite: true },
    });
    const executor = echoingExecutor();

    const outcome = await executeStepWithInviteLinks(executor, run);

    expect(outcome).toEqual({
      status: "failed",
      error: getMissingInviteLinkError("invite"),
      output: {},
      retryable: false,
    });
    expect(executor.execute).not.toHaveBeenCalled();
  });
});

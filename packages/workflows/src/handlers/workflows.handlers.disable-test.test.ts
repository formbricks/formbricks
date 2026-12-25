import {
  authorizeAllow,
  definition,
  deniedResponse,
  handlers,
  loadCreateInviteChecks,
  makeCtx,
  makeRow,
  readJson,
  service,
  surveyId,
  verifyRecipientsAllowed,
  verifyTriggerSurvey,
  workflowId,
  workspaceId,
} from "./__mocks__/workflows.handlers-setup";
import { describe, expect, test, vi } from "vitest";

interface TestResultBody {
  data: { workflowId: string; ok: boolean; problems: { code: string; field: string; message: string }[] };
}

describe("disable", () => {
  test("disables an enabled workflow and returns 200", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "enabled" }));
    service.disableWorkflow.mockResolvedValue(makeRow({ status: "disabled" }));

    const res = await handlers.disable({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    expect(service.disableWorkflow).toHaveBeenCalledWith({ workflowId, workspaceId });
    const body = await readJson<{ data: { status: string } }>(res);
    expect(body.data.status).toBe("disabled");
  });

  test("rejects disabling a draft workflow with 422 invalid_workflow_state", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));

    const res = await handlers.disable({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(422);
    const body = await readJson<{ code: string }>(res);
    expect(body.code).toBe("invalid_workflow_state");
    expect(service.disableWorkflow).not.toHaveBeenCalled();
  });

  test("returns 403 for an unknown workflow without disabling", async () => {
    service.getWorkflowById.mockResolvedValue(null);

    const res = await handlers.disable({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(403);
    expect(service.disableWorkflow).not.toHaveBeenCalled();
  });
});

describe("testWorkflow", () => {
  test("returns ok=true for an executable enabled workflow with a valid trigger survey", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "enabled" }));

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    expect(verifyTriggerSurvey).toHaveBeenCalledWith({ workspaceId, surveyId, endingCardIds: [] });
    const body = await readJson<TestResultBody>(res);
    expect(body.data).toEqual({ workflowId, ok: true, problems: [] });
  });

  test("authorizes at read — it is a dry run and the MCP tool is workflows:read scoped", async () => {
    // ENG-2223: this authorized at "readWrite", so a read-scoped caller got a 403 from a tool that
    // persists nothing. Raising it back means moving test_workflow's declared MCP scope with it.
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "enabled" }));

    await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(authorizeAllow).toHaveBeenCalledWith(workspaceId, "read");
  });

  test("tests a disabled workflow", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "disabled" }));

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    const body = await readJson<TestResultBody>(res);
    expect(body.data.ok).toBe(true);
  });

  test("tests a draft workflow (dry-run before going live)", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    const body = await readJson<TestResultBody>(res);
    expect(body.data.ok).toBe(true);
  });

  test("rejects an archived workflow with 422 invalid_workflow_state without checking the survey", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "archived" }));

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(422);
    const body = await readJson<{ code: string }>(res);
    expect(body.code).toBe("invalid_workflow_state");
    expect(verifyTriggerSurvey).not.toHaveBeenCalled();
  });

  test("collects every executability issue in one pass without throwing", async () => {
    service.getWorkflowById.mockResolvedValue(
      makeRow({ status: "enabled", definition: { ...definition, nodes: [], edges: [] } })
    );

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    const body = await readJson<TestResultBody>(res);
    expect(body.data.ok).toBe(false);
    expect(body.data.problems.map((p) => p.code)).toContain("definition_not_executable");
  });

  test("reports a trigger survey that is not workspace-visible", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    verifyTriggerSurvey.mockResolvedValue({
      surveyExists: true,
      missingEndingCardIds: [],
      surveyNotWorkspaceVisible: true,
    });

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    const body = await readJson<TestResultBody>(res);
    expect(body.data.ok).toBe(false);
    expect(body.data.problems.map((p) => p.code)).toContain("survey_not_workspace_visible");
  });

  test("skips the survey check when the definition is not executable", async () => {
    service.getWorkflowById.mockResolvedValue(
      makeRow({ status: "enabled", definition: { ...definition, nodes: [], edges: [] } })
    );
    verifyTriggerSurvey.mockResolvedValue({ surveyExists: false, missingEndingCardIds: [] });

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    // The trigger config is read from the validated `executable.data`, never the raw persisted
    // JSON, so an unparseable definition never reaches (and never throws in) the survey check.
    expect(res.status).toBe(200);
    expect(verifyTriggerSurvey).not.toHaveBeenCalled();
    const codes = (await readJson<TestResultBody>(res)).data.problems.map((p) => p.code);
    expect(codes).toContain("definition_not_executable");
    expect(codes).not.toContain("survey_not_found");
  });

  test("reports an incomplete send_email action as not executable", async () => {
    const incompleteEmailDefinition = {
      ...definition,
      nodes: [
        {
          ...definition.nodes[0],
          config: { ...definition.nodes[0].config, to: "", subject: "", body: "" },
        },
      ],
    };
    service.getWorkflowById.mockResolvedValue(
      makeRow({ status: "enabled", definition: incompleteEmailDefinition })
    );

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    const body = await readJson<TestResultBody>(res);
    expect(body.data.ok).toBe(false);
    const fields = body.data.problems
      .filter((p) => p.code === "definition_not_executable")
      .map((p) => p.field);
    expect(fields).toEqual(
      expect.arrayContaining(["nodes.0.config.to", "nodes.0.config.subject", "nodes.0.config.body"])
    );
  });

  test("reports a missing ending card", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "enabled" }));
    verifyTriggerSurvey.mockResolvedValue({ surveyExists: true, missingEndingCardIds: ["ec_missing"] });

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    const body = await readJson<TestResultBody>(res);
    expect(body.data.ok).toBe(false);
    const problem = body.data.problems.find((p) => p.code === "ending_card_not_found");
    expect(problem?.field).toBe("definition.trigger.config.endingCardIds");
  });

  test("reports a non-member literal recipient as a problem instead of testing green (ENG-2029)", async () => {
    // Default definition's send_email targets a literal address (support@example.com).
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    verifyRecipientsAllowed.mockResolvedValue({ disallowedEmails: ["support@example.com"] });

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(verifyRecipientsAllowed).toHaveBeenCalledWith({ workspaceId, emails: ["support@example.com"] });
    expect(res.status).toBe(200);
    const body = await readJson<TestResultBody>(res);
    expect(body.data.ok).toBe(false);
    const problem = body.data.problems.find((p) => p.code === "recipient_not_allowed");
    expect(problem?.field).toBe("definition.nodes.config.to");
    expect(problem?.message).toContain("support@example.com");
  });

  test("skips the recipient check for a respondent-field recipient", async () => {
    service.getWorkflowById.mockResolvedValue(
      makeRow({
        status: "draft",
        definition: {
          ...definition,
          nodes: [
            {
              ...definition.nodes[0],
              config: { ...definition.nodes[0].config, to: "email-question-id" },
            },
          ],
        },
      })
    );

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    expect(verifyRecipientsAllowed).not.toHaveBeenCalled();
    expect((await readJson<TestResultBody>(res)).data.ok).toBe(true);
  });

  test("skips the recipient check when the definition is not executable", async () => {
    service.getWorkflowById.mockResolvedValue(
      makeRow({ status: "enabled", definition: { ...definition, nodes: [], edges: [] } })
    );

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(200);
    expect(verifyRecipientsAllowed).not.toHaveBeenCalled();
  });

  test("returns 403 for an unknown workflow without checking the survey", async () => {
    service.getWorkflowById.mockResolvedValue(null);

    const res = await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } });

    expect(res.status).toBe(403);
    expect(verifyTriggerSurvey).not.toHaveBeenCalled();
  });

  test("returns the authorization denial without checking the survey", async () => {
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "enabled" }));
    const ctx = makeCtx({ authorize: vi.fn().mockResolvedValue(deniedResponse()) });

    const res = await handlers.testWorkflow({ ctx, params: { workflowId } });

    expect(res.status).toBe(403);
    expect(verifyTriggerSurvey).not.toHaveBeenCalled();
  });
});

describe("Create invite checks on enable and test (ENG-7792)", () => {
  const inviteSurveyId = "cm9zr4mps000008l8invsrvyx";
  const inviteLinkId = "cm9zr4mps000108l8invlink1";
  const withInvite = makeRow({
    status: "draft",
    definition: {
      ...definition,
      nodes: [
        {
          id: "invite",
          type: "action" as const,
          actionType: "create_invite" as const,
          label: "Invite the customer",
          config: {
            surveyId: inviteSurveyId,
            distributionId: inviteLinkId,
            embeddedData: [{ field: "advisor", value: "J. Okafor" }],
            contact: null,
            onContactNotFound: "reject" as const,
            externalReference: "",
            expiry: { type: "never" as const },
            linkParameters: [],
          },
        },
      ],
      edges: [{ id: "e1", source: "trigger", target: "invite" }],
    },
  });
  const facts = (overrides: Record<string, unknown> = {}) => ({
    surveyId: inviteSurveyId,
    status: "ok" as const,
    fields: [{ name: "advisor", settable: true }],
    questionIds: [],
    links: [{ id: inviteLinkId, status: "active" as const }],
    ...overrides,
  });

  test("enable refuses an archived survey with a code that names the step and the setting", async () => {
    service.getWorkflowById.mockResolvedValue(withInvite);
    loadCreateInviteChecks.mockResolvedValue({
      surveys: [facts({ status: "archived" })],
      isContactsEnabled: true,
    });

    const res = await handlers.enable({ ctx: makeCtx(), params: { workflowId } });

    expect(loadCreateInviteChecks).toHaveBeenCalledWith({ workspaceId, surveyIds: [inviteSurveyId] });
    expect(res.status).toBe(422);
    const body = await readJson<{ detail: string; invalid_params: { name: string; reason: string }[] }>(res);
    expect(body.invalid_params.map((param) => param.name)).toEqual(["definition.nodes.0.config.surveyId"]);
    expect(body.invalid_params[0].reason).toMatch(/^Step Invite the customer: The survey is archived/);
    expect(body.detail).toMatch(/archived/);
    expect(service.enableWorkflow).not.toHaveBeenCalled();
  });

  test("the test check reports a locked field as a create_invite_ problem", async () => {
    service.getWorkflowById.mockResolvedValue(withInvite);
    loadCreateInviteChecks.mockResolvedValue({
      surveys: [facts({ fields: [{ name: "advisor", settable: false }] })],
      isContactsEnabled: true,
    });

    const body = await readJson<TestResultBody>(
      await handlers.testWorkflow({ ctx: makeCtx(), params: { workflowId } })
    );

    expect(body.data.ok).toBe(false);
    expect(body.data.problems).toEqual([
      expect.objectContaining({
        code: "create_invite_field_locked",
        field: "definition.nodes.0.config.embeddedData.0.field",
      }),
    ]);
  });

  test("a step whose survey takes its values is enabled, and a workflow without one looks nothing up", async () => {
    service.getWorkflowById.mockResolvedValue(withInvite);
    service.enableWorkflow.mockResolvedValue(makeRow({ status: "enabled" }));
    loadCreateInviteChecks.mockResolvedValue({ surveys: [facts()], isContactsEnabled: true });
    expect((await handlers.enable({ ctx: makeCtx(), params: { workflowId } })).status).toBe(200);

    loadCreateInviteChecks.mockClear();
    service.getWorkflowById.mockResolvedValue(makeRow({ status: "draft" }));
    await handlers.enable({ ctx: makeCtx(), params: { workflowId } });
    expect(loadCreateInviteChecks).not.toHaveBeenCalled();
  });
});

import {
  FILE_CONTENT_MARKER,
  INSTANCE,
  aiTimeoutEnv,
  allLogged,
  body,
  call,
  importFile,
  importResult,
  mocks,
  readEvents,
  upload,
} from "./__mocks__/operations-setup";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { OperationNotAllowedError, TooManyRequestsError } from "@formbricks/types/errors";
import { problemForbidden } from "@/app/api/v3/lib/response";
import { openedUploads } from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import { SurveyImportInputError } from "@/modules/survey/import/core/errors";
import type { TSurveyImportLane } from "@/modules/survey/import/core/lane";
import { SURVEY_IMPORT_DEADLINE_MS } from "@/modules/survey/import/limits";
import type { TRunQsfImportParams } from "@/modules/survey/import/qsf/pipeline";
import { runSurveyImportLane } from "./operations";

describe("streamSurveyImport", () => {
  beforeEach(() => {
    aiTimeoutEnv.multiplier = 1;
    vi.clearAllMocks();
    openedUploads.length = 0;
    mocks.requireV3WorkspaceAccess.mockResolvedValue({
      organizationId: "org_1",
      workspaceId: body.workspaceId,
    });
    mocks.assertOrganizationAIConfigured.mockResolvedValue({ isInstanceConfigured: true });
    mocks.applyRateLimit.mockResolvedValue(undefined);
    mocks.prepareQsfImport.mockImplementation(mocks.realPrepareQsfImport);
    mocks.readFormbricksFile.mockImplementation(mocks.realReadFormbricksFile);
    mocks.runQsfImport.mockImplementation(async ({ onProgress }: TRunQsfImportParams) => {
      onProgress("ai");
      onProgress("assembling");
      return importResult;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("the upload's thread", () => {
    test.each([
      ["the import runs", () => undefined, 200],
      [
        "the lane's rate limit refuses it",
        () => mocks.applyRateLimit.mockRejectedValueOnce(new TooManyRequestsError("Rate limit exceeded", 30)),
        429,
      ],
      [
        "the AI gate refuses it",
        () =>
          mocks.assertOrganizationAIConfigured.mockRejectedValue(
            new OperationNotAllowedError("ai_features_not_enabled")
          ),
        403,
      ],
      [
        "the reader refuses the file",
        () =>
          mocks.prepareQsfImport.mockImplementationOnce(() => {
            throw new SurveyImportInputError([{ name: "file", reason: "x" }], "Refused.");
          }),
        422,
      ],
      [
        "the reader fails",
        () =>
          mocks.prepareQsfImport.mockImplementationOnce(() => {
            throw new SyntaxError("broken reader");
          }),
        500,
      ],
    ])("ends when %s, so the next upload gets its turn", async (_label, arrange, status) => {
      arrange();

      const response = await call();
      await response.text();

      expect(response.status).toBe(status);
      expect(openedUploads).toHaveLength(1);
      expect(openedUploads[0].closed).toBe(true);
    });

    test("stops reading for a client that left, answers 499 and logs no failure", async () => {
      const client = new AbortController();
      mocks.applyRateLimit.mockImplementationOnce(async () => {
        client.abort();
      });

      const response = await call(client.signal);

      expect(response.status).toBe(499);
      expect(mocks.prepareQsfImport).not.toHaveBeenCalled();
      expect(mocks.log.error).not.toHaveBeenCalled();
      expect(openedUploads[0].closed).toBe(true);
    });
  });

  describe("before the stream opens", () => {
    test("returns the access check's 403 as is and does nothing else", async () => {
      mocks.requireV3WorkspaceAccess.mockResolvedValue(problemForbidden("req_1", "Forbidden"));

      const response = await call();

      expect(response.status).toBe(403);
      expect(mocks.requireV3WorkspaceAccess).toHaveBeenCalledWith(
        expect.anything(),
        body.workspaceId,
        "readWrite",
        "req_1",
        INSTANCE
      );
      expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
      expect(mocks.runQsfImport).not.toHaveBeenCalled();
    });

    test.each([
      ["ai_features_not_enabled", 403],
      ["ai_smart_tools_disabled", 403],
      ["ai_instance_not_configured", 503],
    ])("answers the AI gate reason %s with %i and its own code", async (code, status) => {
      mocks.assertOrganizationAIConfigured.mockRejectedValue(new OperationNotAllowedError(code));

      const response = await call();

      expect(response.status).toBe(status);
      expect(response.headers.get("Content-Type")).toContain("application/problem+json");
      await expect(response.json()).resolves.toMatchObject({ code });
      expect(mocks.runQsfImport).not.toHaveBeenCalled();
    });

    test("answers an exhausted AI quota with 429 and Retry-After", async () => {
      mocks.assertOrganizationAIConfigured.mockRejectedValue(new TooManyRequestsError("quota", 42));

      const response = await call();

      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("42");
    });

    test("checks the AI gate before the Qualtrics reader reads the file", async () => {
      mocks.assertOrganizationAIConfigured.mockRejectedValue(
        new OperationNotAllowedError("ai_smart_tools_disabled")
      );

      // A Qualtrics export by its shape, which the reader would refuse for its missing SurveyEntry.
      const response = await call(undefined, { SurveyElements: [] });

      expect(response.status).toBe(403);
      expect(mocks.prepareQsfImport).not.toHaveBeenCalled();
    });

    test("runs a lane that uses no AI with AI off, and never asks the AI gate", async () => {
      mocks.assertOrganizationAIConfigured.mockRejectedValue(
        new OperationNotAllowedError("ai_features_not_enabled")
      );
      const lane: TSurveyImportLane<string, string> = {
        kind: "qsf",
        usesAI: false,
        rateLimit: null,
        prepare: (input) => input,
        run: async ({ onProgress }) => {
          onProgress("assembling");
          return importResult;
        },
      };

      const response = await runSurveyImportLane({
        req: new Request("http://localhost/api/internal/surveys/import/stream", { method: "POST" }),
        authentication: { user: { id: "user_1" } } as never,
        organizationId: "org_1",
        workspaceId: body.workspaceId,
        lane,
        input: "file",
        fileBytes: 4,
        requestId: "req_1",
        instance: INSTANCE,
      });

      expect(response.status).toBe(200);
      const events = await readEvents(response);
      expect(events.map((event) => event.type)).toEqual(["start", "progress", "progress", "done"]);
      expect(events.at(-1)).toMatchObject({ report: importResult.report });
      expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
      // A lane the default v3 bucket covers is charged nothing more here.
      expect(mocks.applyRateLimit).not.toHaveBeenCalled();
    });

    test("gives a lane that uses no AI its deadline unscaled by AI_TIMEOUT_MULTIPLIER", async () => {
      aiTimeoutEnv.multiplier = 3;
      const run = vi.fn(async () => importResult);
      const response = await runSurveyImportLane({
        req: new Request("http://localhost/api/internal/surveys/import/stream", { method: "POST" }),
        authentication: { user: { id: "user_1" } } as never,
        organizationId: "org_1",
        workspaceId: body.workspaceId,
        lane: { kind: "formbricks", usesAI: false, rateLimit: null, prepare: (input: string) => input, run },
        input: "file",
        fileBytes: 4,
        requestId: "req_1",
        instance: INSTANCE,
      });
      await readEvents(response);

      expect(run).toHaveBeenCalledWith(expect.objectContaining({ deadlineMs: SURVEY_IMPORT_DEADLINE_MS }));
    });

    test("answers a refusal from a lane that checks the file asynchronously before the stream opens", async () => {
      const response = await runSurveyImportLane({
        req: new Request("http://localhost/api/internal/surveys/import/stream", { method: "POST" }),
        authentication: { user: { id: "user_1" } } as never,
        organizationId: "org_1",
        workspaceId: body.workspaceId,
        lane: {
          kind: "formbricks",
          usesAI: false,
          rateLimit: null,
          prepare: async () => {
            throw new SurveyImportInputError(
              [{ name: "file.formbricks.format", reason: "Too new", identifier: "2" }],
              "The Formbricks file was written by a newer version of Formbricks.",
              "formbricks_file_too_new"
            );
          },
          run: async () => importResult,
        },
        input: "file",
        fileBytes: 4,
        requestId: "req_1",
        instance: INSTANCE,
      });

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "formbricks_file_too_new",
        invalid_params: [{ name: "file.formbricks.format", identifier: "2" }],
      });
    });

    test("imports a Formbricks file without AI or the AI bucket, and sends its references with the draft", async () => {
      mocks.assertOrganizationAIConfigured.mockRejectedValue(
        new OperationNotAllowedError("ai_features_not_enabled")
      );
      const draft = {
        workspaceId: body.workspaceId,
        name: "Onboarding (imported)",
        status: "draft",
        defaultLanguage: "en-US",
        blocks: [{ id: "b1", name: "Block 1", elements: [{ id: "q1" }] }],
      };
      const references = { actionClasses: [], attributeKeys: [], embeddedFields: [] };
      const source = {
        surveyId: "clsurvey0000000000000001",
        workspaceId: body.workspaceId,
        updatedAt: "2026-10-29T09:00:00.000Z",
      };
      const plan = {
        actionClasses: new Map(),
        attributeKeysToCreate: [],
        attributeKeyDirectoryId: null,
        languagesToCreate: [],
        issues: [],
      };
      mocks.previewFormbricksFileImport.mockResolvedValue({
        draft,
        references,
        issues: [{ code: "content_only", severity: "info" }],
        source,
        plan,
      });
      const match = {
        surveyId: source.surveyId,
        name: "Onboarding",
        status: "paused",
        updatedAt: "2026-10-30T09:00:00.000Z",
        exportedUpdatedAt: source.updatedAt,
        triggers: "same",
        issues: [],
      };
      mocks.findFormbricksFileMatch.mockResolvedValue(match);
      const file = { formbricks: { format: 1 }, survey: { name: "Onboarding" } };
      // The file as the reader read it; the preview takes it from there.
      const read = { content: { survey: { name: "Onboarding" }, references }, source, issues: [] };
      mocks.readFormbricksFile.mockReturnValueOnce(read);

      const response = await importFile(upload(JSON.stringify(file), "Onboarding.formbricks.json"));

      expect(response.status).toBe(200);
      const events = await readEvents(response);
      expect(events.map((event) => event.type)).toEqual(["start", "progress", "progress", "done"]);
      expect(events.at(-1)).toMatchObject({
        payload: draft,
        references,
        match,
        report: {
          source: { kind: "formbricks", fileName: "Onboarding.formbricks.json" },
          summary: { blocks: 1, questions: 1, languages: ["en-US"] },
          issues: [{ code: "content_only", severity: "info" }],
        },
      });
      expect(mocks.readFormbricksFile).toHaveBeenCalledWith(file);
      expect(mocks.previewFormbricksFileImport).toHaveBeenCalledWith({
        read,
        workspaceId: body.workspaceId,
        organizationId: "org_1",
        userId: "user_1",
      });
      // The Match is the file's survey as the importing user may see it.
      expect(mocks.findFormbricksFileMatch).toHaveBeenCalledWith({
        source,
        workspaceId: body.workspaceId,
        actor: { type: "user", id: "user_1" },
        draft,
        plan,
      });
      expect(mocks.assertOrganizationAIConfigured).not.toHaveBeenCalled();
      expect(mocks.applyRateLimit).not.toHaveBeenCalled();
    });

    test("answers 500 when reading the file fails unexpectedly, and logs where, never what it said", async () => {
      // A reader that fails on the file can quote it, so the message stays out of the log.
      mocks.prepareQsfImport.mockImplementationOnce(() => {
        throw new SyntaxError(`Unexpected token in ${FILE_CONTENT_MARKER}`);
      });

      const response = await call();

      expect(response.status).toBe(500);
      expect(JSON.stringify(await response.json())).not.toContain(FILE_CONTENT_MARKER);
      expect(mocks.log.error).toHaveBeenCalledWith(
        expect.objectContaining({ errName: "SyntaxError", operation: "surveys.import", statusCode: 500 }),
        "Survey import could not read the file"
      );
      expect(allLogged()).not.toContain(FILE_CONTENT_MARKER);
      expect(mocks.runQsfImport).not.toHaveBeenCalled();
    });

    test("answers a QSF past the reader's limits with 422, before any AI is spent", async () => {
      let nested: unknown = { Type: "Block", ID: "BL_1" };
      for (let level = 0; level < 65; level++) nested = { Type: "Group", Flow: [nested] };
      const elements = body.qsf.SurveyElements as unknown[];

      const response = await call(undefined, {
        ...body.qsf,
        SurveyElements: [...elements.slice(0, 2), { Element: "FL", Payload: { Flow: [nested] } }],
      });

      expect(response.status).toBe(422);
      const problem = (await response.json()) as { invalid_params: { name: string; reason: string }[] };
      expect(problem.invalid_params[0].reason).toContain("deeper than 64 levels");
      expect(JSON.stringify(problem)).not.toContain(FILE_CONTENT_MARKER);
      expect(mocks.runQsfImport).not.toHaveBeenCalled();
    });

    test("answers a Qualtrics export the reader cannot read with 422 and what is missing", async () => {
      const response = await call(undefined, { SurveyElements: [] });

      expect(response.status).toBe(422);
      const problem = (await response.json()) as { invalid_params: { name: string }[] };
      expect(problem.invalid_params.map((param) => param.name)).toContain("file.SurveyEntry");
      expect(mocks.runQsfImport).not.toHaveBeenCalled();
    });
  });
});

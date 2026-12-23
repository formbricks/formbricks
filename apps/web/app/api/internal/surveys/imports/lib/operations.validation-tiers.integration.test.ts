import {
  BLOCKS,
  ENDING_ID,
  afterCommit,
  auditLogStub,
  commit,
  countReferences,
  documentDraft,
  entitlements,
  exportedFile,
  fixture,
  owner,
  preview,
  previewDone,
  surveyIdOf,
  surveyLimit,
} from "./__mocks__/operations-integration-setup";
import { createId } from "@paralleldrive/cuid2";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurveyBlockLogic } from "@formbricks/types/surveys/blocks";
import { exportSurveyOperation } from "@/app/api/internal/surveys/[surveyId]/export/lib/operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { cache } from "@/lib/cache";
import {
  claimSurveyImportIdempotencyKey,
  fingerprintSurveyImportRequest,
  getSurveyImportIdempotencyCacheKey,
} from "./idempotency";
import { createSurveyImport } from "./operations";

describe("POST /api/internal/surveys/imports is idempotent per Idempotency-Key", () => {
  test("a repeat gets the same 201 and creates one survey; the same key with another body is a 422", async () => {
    const target = fixture.otherWorkspaceId;
    const done = await previewDone(target, exportedFile);
    const idempotencyKey = createId();
    const before = await prisma.survey.count({ where: { workspaceId: target } });

    const first = await commit({ workspaceId: target, ...done, idempotencyKey });
    const auditLog = auditLogStub();
    const repeat = await commit({ workspaceId: target, ...done, idempotencyKey, auditLog });

    expect(first.status).toBe(201);
    expect(repeat.status).toBe(201);
    expect(repeat.headers.get("Location")).toBe(first.headers.get("Location"));
    expect(await prisma.survey.count({ where: { workspaceId: target } })).toBe(before + 1);

    const changed = await commit({
      workspaceId: target,
      payload: { ...done.payload, name: "Something else" },
      references: done.references,
      idempotencyKey,
    });
    expect(changed.status).toBe(422);
    expect(await changed.json()).toMatchObject({ code: "idempotency_key_reused" });
  });

  test("a repeat while the first request runs is a 409, and a failed request gives its key back", async () => {
    const target = fixture.otherWorkspaceId;
    const done = await previewDone(target, exportedFile);
    const idempotencyKey = createId();
    const { workspaceId: _workspaceId, ...survey } = done.payload;
    const running = await claimSurveyImportIdempotencyKey({
      userId: fixture.users.owner,
      idempotencyKey,
      fingerprint: fingerprintSurveyImportRequest({
        workspaceId: target,
        survey,
        references: done.references,
      }),
    });
    expect(running.kind).toBe("claimed");

    const inFlight = await commit({ workspaceId: target, ...done, idempotencyKey });
    expect(inFlight.status).toBe(409);
    expect(await inFlight.json()).toMatchObject({ code: "idempotency_key_in_use" });
    expect(inFlight.headers.get("Retry-After")).toEqual(expect.any(String));

    if (running.kind === "claimed") await running.release();
    surveyLimit.fail = true;
    const failed = await commit({ workspaceId: target, ...done, idempotencyKey });
    expect(failed.status).toBe(422);
    surveyLimit.fail = false;

    const retried = await commit({ workspaceId: target, ...done, idempotencyKey });
    expect(retried.status).toBe(201);
  });

  test.each([
    ["a Formbricks file", true],
    ["a draft with no references", false],
  ])(
    "a create of %s whose work after the commit fails is still created once: 201, and a retry replays it",
    async (_label, withReferences) => {
      const target = fixture.otherWorkspaceId;
      // A Formbricks file comes back with its references; a document lane's draft is the survey alone.
      const done = withReferences ? await previewDone(target, exportedFile) : null;
      const idempotencyKey = createId();
      const request = {
        workspaceId: target,
        payload: done ? done.payload : documentDraft(target),
        ...(done ? { references: done.references } : {}),
        idempotencyKey,
      };
      const before = await prisma.survey.count({ where: { workspaceId: target } });

      afterCommit.fail = true;
      const first = await commit(request);
      const retried = await commit(request);

      expect(first.status).toBe(201);
      expect(retried.status).toBe(201);
      expect(retried.headers.get("Location")).toBe(first.headers.get("Location"));
      expect(await prisma.survey.count({ where: { workspaceId: target } })).toBe(before + 1);
    }
  );

  describe("a create that outlives its claim", () => {
    const userId = () => fixture.users.owner;
    const claimFor = (idempotencyKey: string) =>
      claimSurveyImportIdempotencyKey({ userId: userId(), idempotencyKey, fingerprint: "the request" });
    /** The in-flight record's expiry, as Redis would run it. */
    const expire = async (idempotencyKey: string) => {
      const redis = await cache.getRedisClient();
      await redis?.del(getSurveyImportIdempotencyCacheKey(userId(), idempotencyKey));
    };

    test("does not write over a retry that claimed the key after it expired", async () => {
      const idempotencyKey = createId();
      const slow = await claimFor(idempotencyKey);
      await expire(idempotencyKey);
      const retry = await claimFor(idempotencyKey);
      expect([slow.kind, retry.kind]).toEqual(["claimed", "claimed"]);
      if (slow.kind !== "claimed" || retry.kind !== "claimed") return;

      await slow.complete("survey_slow");
      expect(await claimFor(idempotencyKey)).toEqual({ kind: "in_flight" });

      await retry.complete("survey_retry");
      expect(await claimFor(idempotencyKey)).toEqual({ kind: "replay", surveyId: "survey_retry" });
    });

    test("still records itself when nothing claimed the key in the meantime", async () => {
      const idempotencyKey = createId();
      const slow = await claimFor(idempotencyKey);
      await expire(idempotencyKey);
      if (slow.kind !== "claimed") throw new Error(`expected a claim, got ${slow.kind}`);

      await slow.complete("survey_slow");

      expect(await claimFor(idempotencyKey)).toEqual({ kind: "replay", surveyId: "survey_slow" });
    });
  });

  test("refuses a create without a key", async () => {
    const response = await createSurveyImport({
      req: new Request("http://localhost/api/internal/surveys/imports", { method: "POST" }),
      authentication: owner(),
      body: { workspaceId: fixture.otherWorkspaceId, survey: {}, references: {} },
      requestId: "req_commit",
      instance: "/api/internal/surveys/imports",
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ invalid_params: [{ name: "Idempotency-Key" }] });
  });
});

describe("the three validation tiers", () => {
  test("a malformed file is refused naming each field, and nothing is created", async () => {
    const target = fixture.otherWorkspaceId;
    const before = await countReferences(target);
    const survey = structuredClone(exportedFile.survey) as {
      blocks: { elements: Record<string, unknown>[] }[];
    };
    delete survey.blocks[0].elements[0].headline;
    delete survey.blocks[0].elements[1].headline;

    const response = await preview(target, { ...exportedFile, survey });

    expect(response.status).toBe(422);
    const problem = (await response.json()) as { code: string; invalid_params: { name: string }[] };
    expect(problem.code).toBe("formbricks_file_invalid");
    expect(problem.invalid_params.map((param) => param.name)).toEqual([
      "file.survey.blocks.0.elements.0.headline",
      "file.survey.blocks.0.elements.1.headline",
    ]);
    expect(await countReferences(target)).toEqual(before);
  });

  test("a broken logic reference is refused, naming where it is", async () => {
    const survey = structuredClone(exportedFile.survey) as {
      blocks: { logic: { actions: { target: string }[] }[] }[];
    };
    survey.blocks[0].logic[0].actions[0].target = createId();

    const response = await preview(fixture.otherWorkspaceId, { ...exportedFile, survey });

    expect(response.status).toBe(422);
    const problem = (await response.json()) as { code: string; invalid_params: { name: string }[] };
    expect(problem.code).toBe("formbricks_file_invalid");
    expect(problem.invalid_params.every((param) => param.name.startsWith("file.survey.blocks.0.logic"))).toBe(
      true
    );
  });

  test("a file from a newer Formbricks is refused as such", async () => {
    const response = await preview(fixture.otherWorkspaceId, {
      ...exportedFile,
      formbricks: { ...(exportedFile.formbricks as object), format: 2 },
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "formbricks_file_too_new" });
  });

  test("unknown keys are dropped with a warning each, and parts the workspace cannot hold removed with one", async () => {
    entitlements.contacts = false;
    const survey = { ...(exportedFile.survey as object), tone: "friendly" };

    const done = await previewDone(fixture.otherWorkspaceId, {
      ...exportedFile,
      survey,
      exportedBy: "ChatGPT",
    });

    expect(done.report.issues).toEqual(
      expect.arrayContaining([
        { code: "unknown_key_dropped", severity: "warning", params: { field: "survey.tone" } },
        { code: "unknown_key_dropped", severity: "warning", params: { field: "exportedBy" } },
        { code: "targeting_removed", severity: "warning" },
      ])
    );
    expect(done.payload).not.toHaveProperty("tone");
    expect(done.payload).not.toHaveProperty("targeting");
  });
});

describe("a Formbricks file with the flow editor's typed Embedded Data and start rules (ENG-6930, ENG-6932)", () => {
  test("imports its start rule and calculated date field, and keeps a shared field the target lacks as the survey's own", async () => {
    // The source: a link survey whose start rule stamps a calculated date field, with a shared field
    // only the source workspace's library has. Neither the date field nor the rule is in the legacy
    // `variables`; the file carries them in `embeddedFields` and `startLogic`.
    const workspaceId = fixture.workspaceId;
    const sharedKey = `segment_code_${createId().slice(0, 8)}`;
    const dateStorageKey = createId();
    const startRule: TSurveyBlockLogic = {
      id: createId(),
      conditions: { id: createId(), connector: "and", conditions: [] },
      actions: [
        {
          id: createId(),
          objective: "calculate",
          variableId: dateStorageKey,
          operator: "assign",
          value: { type: "expression", value: { type: "call", fn: "now", args: [] } },
        },
      ],
    };
    const source = await prisma.survey.create({
      data: {
        name: "Flow survey",
        type: "link",
        status: "draft",
        workspaceId,
        ownerId: fixture.users.owner,
        blocks: [{ ...BLOCKS[0], logic: [] }],
        endings: [{ id: ENDING_ID, type: "endScreen", headline: { default: "Thanks!" } }],
        startLogic: [startRule],
      },
      select: { id: true },
    });
    const [dateField, sharedField] = await Promise.all([
      prisma.embeddedData.create({
        data: {
          name: "signed_up_at",
          source: "computed",
          dataType: "date",
          workspaceId,
          surveyId: source.id,
        },
      }),
      prisma.embeddedData.create({
        data: { key: sharedKey, name: "Segment code", source: "ingested", dataType: "string", workspaceId },
      }),
    ]);
    await prisma.surveyEmbeddedData.createMany({
      data: [
        {
          workspaceId,
          surveyId: source.id,
          embeddedDataId: dateField.id,
          storageKey: dateStorageKey,
          order: 0,
        },
        { workspaceId, surveyId: source.id, embeddedDataId: sharedField.id, storageKey: sharedKey, order: 1 },
      ],
    });
    await synchronizeAuthzedIntegrationFixture();

    const exported = await exportSurveyOperation({
      surveyId: source.id,
      format: "json",
      authentication: owner(),
      requestId: "req_export_flow",
      instance: `/api/internal/surveys/${source.id}/export`,
    });
    expect(exported.status).toBe(200);
    const file = (await exported.json()) as Record<string, unknown>;

    const target = fixture.otherWorkspaceId;
    const done = await previewDone(target, file);
    const response = await commit({
      workspaceId: target,
      payload: done.payload,
      references: done.references,
    });

    expect(response.status).toBe(201);
    const surveyId = surveyIdOf(response);
    const created = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: {
        startLogic: true,
        embeddedDataLinks: {
          select: {
            storageKey: true,
            embeddedData: { select: { key: true, surveyId: true, source: true, dataType: true } },
          },
        },
      },
    });
    expect(created.startLogic).toEqual([startRule]);
    const links = Object.fromEntries(
      created.embeddedDataLinks.map(({ storageKey, embeddedData }) => [storageKey, embeddedData])
    );
    // The rule's field arrives under the address the rule names.
    expect(links[dateStorageKey]).toEqual({ key: null, surveyId, source: "computed", dataType: "date" });
    // The target's library has no such key: the field is the survey's own, not a refused import.
    expect(links[sharedKey]).toEqual({ key: null, surveyId, source: "ingested", dataType: "string" });
  });
});

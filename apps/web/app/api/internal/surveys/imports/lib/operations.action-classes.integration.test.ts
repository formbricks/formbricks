import {
  PRICING_CONFIG,
  auditLogStub,
  commit,
  documentDraft,
  entitlements,
  exportedFile,
  fixture,
  previewDone,
  surveyIdOf,
} from "./__mocks__/operations-integration-setup";
import { createId } from "@paralleldrive/cuid2";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TActionClassNoCodeConfig } from "@formbricks/types/action-classes";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import {
  SURVEY_IMPORT_MAX_DRAFT_BYTES,
  SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION,
  SURVEY_IMPORT_MAX_TEXT_CHARS,
} from "@/modules/survey/import/limits";

describe("the action classes a Formbricks file brings", () => {
  /** A fresh workspace in the foreign organization, holding these action classes. */
  const workspaceWith = async (
    actionClasses: {
      name: string;
      type: "code" | "noCode";
      key?: string;
      noCodeConfig?: TActionClassNoCodeConfig;
    }[]
  ) => {
    const { organizationId } = await prisma.workspace.findUniqueOrThrow({
      where: { id: fixture.foreignWorkspaceId },
      select: { organizationId: true },
    });
    const { workspaceId } = await createWorkspaceWithContactDirectory(organizationId, createId());
    await prisma.actionClass.createMany({
      data: actionClasses.map((actionClass) => ({ ...actionClass, workspaceId })),
    });
    await synchronizeAuthzedIntegrationFixture();
    return workspaceId;
  };

  /** The exported file with its triggers replaced by one on each of these actions. */
  const withActions = (actionClasses: Record<string, unknown>[]) => {
    const file = structuredClone(exportedFile) as {
      survey: { distribution: Record<string, unknown> };
      references: Record<string, unknown>;
    };
    file.references.actionClasses = actionClasses;
    file.survey.distribution.triggers = actionClasses.map(({ id }) => ({ actionClassId: id }));
    return file;
  };

  const codeAction = (name: string, key: string) => ({
    id: createId(),
    name,
    description: null,
    type: "code",
    key,
    noCodeConfig: null,
  });

  /** Preview and create, returning the names of the action classes the created survey's triggers use. */
  const importTriggers = async (workspaceId: string, file: unknown) => {
    const done = await previewDone(workspaceId, file);
    const response = await commit({ workspaceId, payload: done.payload, references: done.references });
    expect(response.status).toBe(201);
    const created = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyIdOf(response) },
      select: { triggers: { select: { actionClass: { select: { name: true } } } } },
    });
    return { done, names: created.triggers.map(({ actionClass }) => actionClass.name) };
  };

  test("an action named like an import gets the next free number, not a name the workspace has", async () => {
    const workspaceId = await workspaceWith([
      { name: "Signup (imported)", type: "code", key: "signup-a" },
      { name: "Signup (imported 2)", type: "code", key: "signup-b" },
    ]);

    const { done, names } = await importTriggers(
      workspaceId,
      withActions([codeAction("Signup (imported)", "signup-c")])
    );

    expect(done.report.issues).toContainEqual({
      code: "action_class_created",
      severity: "info",
      params: { name: "Signup (imported 3)" },
    });
    expect(names).toEqual(["Signup (imported 3)"]);
  });

  test("a name with LIKE wildcards in it is looked up as written", async () => {
    const workspaceId = await workspaceWith([
      { name: "50%_off", type: "code", key: "sale-a" },
      { name: "50%_off (imported)", type: "code", key: "sale-b" },
      // Would match the name read as a pattern, and is a different name.
      { name: "50X off (imported 2)", type: "code", key: "sale-c" },
    ]);

    const { names } = await importTriggers(workspaceId, withActions([codeAction("50%_off", "sale-d")]));

    expect(names).toEqual(["50%_off (imported 2)"]);
  });

  test("a no-code action is matched by its configuration whatever the order of its keys", async () => {
    const workspaceId = await workspaceWith([
      {
        name: "Pricing visit",
        type: "noCode",
        noCodeConfig: { urlFilters: [{ value: "/pricing", rule: "contains" }], type: "pageView" },
      },
      { name: "Other visit", type: "noCode", noCodeConfig: { type: "pageView", urlFilters: [] } },
    ]);

    const { done, names } = await importTriggers(
      workspaceId,
      withActions([
        {
          id: createId(),
          name: "Pricing page",
          description: null,
          type: "noCode",
          key: null,
          noCodeConfig: PRICING_CONFIG,
        },
      ])
    );

    expect(done.report.issues.map((issue) => issue.code)).not.toContain("action_class_created");
    expect(names).toEqual(["Pricing visit"]);
  });
});

describe("a reviewed draft that carries no references (Qualtrics, Word, Excel, CSV)", () => {
  test("is created through the import, named against the workspace as it is now, as a draft", async () => {
    const target = fixture.otherWorkspaceId;
    // Another import took the previewed name in the meantime.
    await prisma.survey.create({
      data: { name: "Visit survey (imported)", type: "link", workspaceId: target, blocks: [] },
    });
    const auditLog = auditLogStub();

    const response = await commit({ workspaceId: target, payload: documentDraft(target), auditLog });

    expect(response.status).toBe(201);
    const created = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyIdOf(response) },
      select: { name: true, status: true, workspaceId: true, blocks: true },
    });
    expect(created).toMatchObject({
      name: "Visit survey (imported 2)",
      status: "draft",
      workspaceId: target,
    });
    expect(auditLog).toMatchObject({ targetId: surveyIdOf(response) });
  });

  test("is idempotent per Idempotency-Key, like a Formbricks file's", async () => {
    const target = fixture.otherWorkspaceId;
    const idempotencyKey = createId();
    const payload = documentDraft(target);
    const before = await prisma.survey.count({ where: { workspaceId: target } });

    const first = await commit({ workspaceId: target, payload, idempotencyKey });
    const repeat = await commit({ workspaceId: target, payload, idempotencyKey });

    expect(first.status).toBe(201);
    expect(repeat.headers.get("Location")).toBe(first.headers.get("Location"));
    expect(await prisma.survey.count({ where: { workspaceId: target } })).toBe(before + 1);
  });

  // ENG-3607 keeps links in imported headlines; ENG-3891 gates them in the v3 create on plans
  // without external URLs. The import stays exempt from that half of the gate.
  test("keeps a link in a headline on a plan without external URLs", async () => {
    entitlements.externalUrls = false;
    const target = fixture.otherWorkspaceId;
    const payload = documentDraft(target);
    const linked = '<p>Read the <a href="https://example.com/visit">visit notes</a></p>';
    payload.blocks[0].elements[0].headline = { "en-US": linked };

    const response = await commit({ workspaceId: target, payload });

    expect(response.status).toBe(201);
    const created = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyIdOf(response) },
      select: { blocks: true },
    });
    expect(JSON.stringify(created.blocks)).toContain('href=\\"https://example.com/visit\\"');
  });

  test("refuses a draft the create would refuse, naming the field, and creates nothing", async () => {
    const target = fixture.otherWorkspaceId;
    const before = await prisma.survey.count({ where: { workspaceId: target } });
    const payload = documentDraft(target);
    payload.blocks[0].elements[0].headline = {} as never;

    const response = await commit({ workspaceId: target, payload });

    expect(response.status).toBe(422);
    const problem = (await response.json()) as { invalid_params: { name: string }[] };
    expect(problem.invalid_params.map((param) => param.name)).toContain(
      "survey.blocks.0.elements.0.headline"
    );
    expect(await prisma.survey.count({ where: { workspaceId: target } })).toBe(before);
  });

  // ENG-7508: the client sends the draft back, so it cannot choose the survey's visibility.
  test.each(["workspace", "restricted"])(
    "refuses a draft naming visibility %s, and creates nothing",
    async (visibility) => {
      const target = fixture.otherWorkspaceId;
      const before = await prisma.survey.count({ where: { workspaceId: target } });

      const response = await commit({
        workspaceId: target,
        payload: { ...documentDraft(target), visibility },
      });

      expect(response.status).toBe(422);
      const problem = (await response.json()) as { invalid_params: { name: string; code?: string }[] };
      expect(problem.invalid_params).toContainEqual(
        expect.objectContaining({ name: "survey.visibility", code: "unsupported_field" })
      );
      expect(await prisma.survey.count({ where: { workspaceId: target } })).toBe(before);
    }
  );
});

describe("a reviewed draft past the caps every import holds a survey to", () => {
  test.each([
    [
      "a text longer than an import takes",
      (payload: ReturnType<typeof documentDraft>) => {
        payload.blocks[0].elements[0].headline = { "en-US": "x".repeat(SURVEY_IMPORT_MAX_TEXT_CHARS + 1) };
      },
      "survey.blocks.0.elements.0.headline.en-US",
    ],
    [
      "a question with more choices than an import takes",
      (payload: ReturnType<typeof documentDraft>) => {
        Object.assign(payload.blocks[0].elements[0], {
          type: "multipleChoiceSingle",
          choices: Array.from({ length: SURVEY_IMPORT_MAX_OPTIONS_PER_QUESTION + 1 }, (_, index) => ({
            id: `c${index}`,
            label: { "en-US": `Choice ${index}` },
          })),
        });
      },
      "survey.blocks.0.elements.0.choices",
    ],
  ])("is refused 422 for %s, naming it, and creates nothing", async (_, breakIt, name) => {
    const target = fixture.otherWorkspaceId;
    const before = await prisma.survey.count({ where: { workspaceId: target } });
    const payload = documentDraft(target);
    breakIt(payload);

    const response = await commit({ workspaceId: target, payload });

    expect(response.status).toBe(422);
    const problem = (await response.json()) as { invalid_params: { name: string; code?: string }[] };
    expect(problem.invalid_params).toContainEqual(expect.objectContaining({ name, code: "limit_exceeded" }));
    expect(await prisma.survey.count({ where: { workspaceId: target } })).toBe(before);
  });

  test("is refused 413 when it weighs more than a draft may, and creates nothing", async () => {
    const target = fixture.otherWorkspaceId;
    const before = await prisma.survey.count({ where: { workspaceId: target } });
    const payload = documentDraft(target);
    // Under the per-text cap, so the size is what refuses it.
    const text = "x".repeat(SURVEY_IMPORT_MAX_TEXT_CHARS);
    payload.blocks[0].elements = Array.from(
      { length: Math.ceil(SURVEY_IMPORT_MAX_DRAFT_BYTES / SURVEY_IMPORT_MAX_TEXT_CHARS) + 1 },
      (_, index) => ({ ...payload.blocks[0].elements[0], id: `q${index}`, headline: { "en-US": text } })
    );

    const response = await commit({ workspaceId: target, payload });

    expect(response.status).toBe(413);
    expect(await prisma.survey.count({ where: { workspaceId: target } })).toBe(before);
  });
});

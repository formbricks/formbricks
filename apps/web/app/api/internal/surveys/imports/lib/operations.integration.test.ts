import {
  BLOCKS,
  ENDING_ID,
  VARIABLE_ID,
  auditLogStub,
  commit,
  countReferences,
  entitlements,
  exportedFile,
  fixture,
  previewDone,
  surveyIdOf,
  surveyLimit,
} from "./__mocks__/operations-integration-setup";
import { createId } from "@paralleldrive/cuid2";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";

describe("a Formbricks file imported into another organization", () => {
  test("previews from its bytes without AI, and creates a draft that matches the source, its references created there", async () => {
    const target = fixture.foreignWorkspaceId;
    // The target already has the shared field, and an action under the code action's name with another key.
    await prisma.embeddedData.create({
      data: { key: "plan_tier", name: "Plan", source: "ingested", dataType: "string", workspaceId: target },
    });
    await prisma.actionClass.create({
      data: { name: "Checkout", type: "code", key: "buy", workspaceId: target },
    });

    const done = await previewDone(target, exportedFile);

    expect(done.report.source.kind).toBe("formbricks");
    expect(done.payload).toMatchObject({
      name: "In-app survey (imported)",
      status: "draft",
      workspaceId: target,
    });
    const codes = done.report.issues.map((issue) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "targeting_filter_removed",
        "action_class_created",
        "attribute_key_created",
        "content_only",
      ])
    );
    expect(done.report.issues).toContainEqual({
      code: "action_class_created",
      severity: "info",
      params: { name: "Checkout (imported)" },
    });
    // Nothing is written by a preview.
    expect(await prisma.survey.count({ where: { workspaceId: target } })).toBe(0);

    const auditLog = auditLogStub();
    const response = await commit({
      workspaceId: target,
      payload: done.payload,
      references: done.references,
      auditLog,
    });

    expect(response.status).toBe(201);
    const surveyId = surveyIdOf(response);
    expect(response.headers.get("Location")).toBe(`/api/v3/surveys/${surveyId}`);
    expect(await response.json()).toEqual({ data: { id: surveyId } });
    // The survey as v3 create records it, and every reference the import created alongside it.
    const createdKeys = done.report.issues.filter((issue) => issue.code === "attribute_key_created");
    expect(auditLog).toMatchObject({
      organizationId: expect.any(String),
      targetId: surveyId,
      newObject: {
        id: surveyId,
        name: "In-app survey (imported)",
        createdFrom: "import",
        createdReferences: {
          actionClasses: [
            { id: expect.any(String), name: "Checkout (imported)" },
            { id: expect.any(String), name: "Pricing page" },
          ],
          attributeKeys: createdKeys.map((issue) => issue.params?.key),
          languages: ["de-DE"],
        },
      },
    });

    const created = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: {
        workspaceId: true,
        name: true,
        type: true,
        status: true,
        displayOption: true,
        displayIntervalDays: true,
        blocks: true,
        endings: true,
        triggers: { select: { actionClass: { select: { name: true, key: true, workspaceId: true } } } },
        segment: { select: { filters: true } },
        languages: { select: { default: true, language: { select: { code: true, alias: true } } } },
        embeddedDataLinks: {
          select: { storageKey: true, embeddedData: { select: { key: true, surveyId: true } } },
        },
      },
    });
    expect(created).toMatchObject({
      workspaceId: target,
      name: "In-app survey (imported)",
      type: "app",
      status: "draft",
      displayOption: "displayOnce",
      displayIntervalDays: 30,
    });
    // The content, ids included, as the source has it — apart from the question and answer codes the
    // create fills (ENG-6782).
    expect(
      JSON.parse(JSON.stringify(created.blocks), (key, value: unknown) =>
        key === "code" ? undefined : value
      )
    ).toEqual(BLOCKS);
    expect(created.endings).toEqual([
      { id: ENDING_ID, type: "endScreen", headline: { default: "Thanks!", "de-DE": "Danke!" } },
    ]);
    // The code action was created under a free name; the no-code one created with its configuration.
    expect(
      created.triggers.map(({ actionClass }) => actionClass).sort((a, b) => a.name.localeCompare(b.name))
    ).toEqual([
      { name: "Checkout (imported)", key: "checkout", workspaceId: target },
      { name: "Pricing page", key: null, workspaceId: target },
    ]);
    // Targeting keeps its attribute filter; the segment and survey filters pointed at the source.
    expect(created.segment?.filters).toEqual([
      expect.objectContaining({
        connector: null,
        resource: expect.objectContaining({ root: { type: "attribute", contactAttributeKey: "plan" } }),
      }),
    ]);
    expect(
      await prisma.contactAttributeKey.findUnique({
        where: { key_workspaceId: { key: "plan", workspaceId: target } },
        select: { name: true, description: true },
      })
    ).toEqual({ name: "Plan", description: "Billing plan" });
    // The language the import added has the source workspace's alias.
    expect(created.languages.map(({ default: isDefault, language }) => ({ isDefault, ...language }))).toEqual(
      expect.arrayContaining([
        { isDefault: true, code: "en-US", alias: null },
        { isDefault: false, code: "de-DE", alias: "German" },
      ])
    );
    // The shared field is linked to the target's library; the local ones are the survey's own.
    const links = Object.fromEntries(
      created.embeddedDataLinks.map(({ storageKey, embeddedData }) => [storageKey, embeddedData])
    );
    expect(links.plan_tier).toEqual({ key: "plan_tier", surveyId: null });
    expect(links.channel).toEqual({ key: null, surveyId });
    expect(links[VARIABLE_ID]).toEqual({ key: null, surveyId });
  });

  test("keeps a link in a headline on a plan without external URLs (ENG-3891)", async () => {
    // A workspace of its own, so the import does not take a name the tests after it number against.
    const organization = await prisma.workspace.findUniqueOrThrow({
      where: { id: fixture.foreignWorkspaceId },
      select: { organizationId: true },
    });
    const { workspaceId: target } = await createWorkspaceWithContactDirectory(
      organization.organizationId,
      "Linked headlines"
    );
    await synchronizeAuthzedIntegrationFixture();
    const done = await previewDone(target, exportedFile);
    const payload = structuredClone(done.payload) as typeof done.payload & {
      blocks: { elements: { headline: Record<string, string> }[] }[];
    };
    const element = payload.blocks[0].elements[0];
    element.headline = Object.fromEntries(
      Object.keys(element.headline).map((code) => [
        code,
        '<p><a href="https://example.com/more">More</a></p>',
      ])
    );
    entitlements.externalUrls = false;

    const response = await commit({ workspaceId: target, payload, references: done.references });

    expect(response.status).toBe(201);
    const created = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyIdOf(response) },
      select: { blocks: true },
    });
    expect(JSON.stringify(created.blocks)).toContain('href=\\"https://example.com/more\\"');
  });

  test("matches the references a workspace already has, and numbers the next import of the same survey", async () => {
    const target = fixture.foreignWorkspaceId;
    const before = await countReferences(target);

    const done = await previewDone(target, exportedFile);
    expect(done.payload.name).toBe("In-app survey (imported 2)");
    expect(done.report.issues.map((issue) => issue.code)).not.toContain("action_class_created");

    const response = await commit({
      workspaceId: target,
      payload: done.payload,
      references: done.references,
    });

    expect(response.status).toBe(201);
    const after = await countReferences(target);
    expect(after).toEqual({ ...before, surveys: before.surveys + 1, embeddedData: before.embeddedData + 2 });
  });

  test("never trusts an action class id the client sends: a trigger is matched by its key, in the target", async () => {
    const target = fixture.otherWorkspaceId;
    const done = await previewDone(target, exportedFile);
    const sourceCheckoutId = (
      await prisma.actionClass.findFirstOrThrow({
        where: { workspaceId: fixture.workspaceId, key: "checkout" },
        select: { id: true },
      })
    ).id;
    // The client points the trigger at an action class of another workspace, which it also lists.
    const triggers = (done.payload.distribution as { triggers: { actionClassId: string }[] }).triggers;
    expect(triggers).toContainEqual({ actionClassId: sourceCheckoutId });

    const response = await commit({
      workspaceId: target,
      payload: done.payload,
      references: done.references,
    });

    expect(response.status).toBe(201);
    const created = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyIdOf(response) },
      select: { triggers: { select: { actionClass: { select: { id: true, workspaceId: true } } } } },
    });
    expect(created.triggers.every(({ actionClass }) => actionClass.workspaceId === target)).toBe(true);
    expect(created.triggers.map(({ actionClass }) => actionClass.id)).not.toContain(sourceCheckoutId);
  });

  test("two imports racing to create the same action class create it once, and both link it", async () => {
    const target = fixture.otherWorkspaceId;
    const done = await previewDone(target, exportedFile);
    // An action class the target does not have yet, so both imports plan to create it.
    const key = `race_${createId()}`;
    const references = done.references as {
      actionClasses: { type: string; key: string | null; name: string }[];
    };
    const raced = {
      ...references,
      actionClasses: references.actionClasses.map((actionClass) =>
        actionClass.type === "code" ? { ...actionClass, key, name: key } : actionClass
      ),
    };

    const [first, second] = await Promise.all([
      commit({ workspaceId: target, payload: done.payload, references: raced }),
      commit({ workspaceId: target, payload: done.payload, references: raced }),
    ]);

    expect([first.status, second.status]).toEqual([201, 201]);
    const created = await prisma.actionClass.findMany({
      where: { workspaceId: target, key },
      select: { id: true },
    });
    expect(created).toHaveLength(1);
    const linked = await prisma.surveyTrigger.findMany({
      where: { surveyId: { in: [surveyIdOf(first), surveyIdOf(second)] }, actionClass: { key } },
      select: { surveyId: true, actionClassId: true },
    });
    expect(new Set(linked.map(({ surveyId }) => surveyId)).size).toBe(2);
    expect(linked.every(({ actionClassId }) => actionClassId === created[0].id)).toBe(true);
  });

  test("leaves nothing behind when the create fails after its references were written", async () => {
    const organization = await prisma.workspace.findUniqueOrThrow({
      where: { id: fixture.foreignWorkspaceId },
      select: { organizationId: true },
    });
    const { workspaceId: empty } = await createWorkspaceWithContactDirectory(
      organization.organizationId,
      "Empty"
    );
    await synchronizeAuthzedIntegrationFixture();
    const done = await previewDone(empty, exportedFile);
    const before = await countReferences(empty);
    surveyLimit.fail = true;

    const response = await commit({
      workspaceId: empty,
      payload: done.payload,
      references: done.references,
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "workspace_survey_limit_reached" });
    expect(await countReferences(empty)).toEqual(before);
    expect(before).toMatchObject({ surveys: 0, actionClasses: 0, attributeKeys: 0, languages: 0 });
  });
});

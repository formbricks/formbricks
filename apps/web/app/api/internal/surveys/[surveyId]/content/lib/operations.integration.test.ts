import {
  BLOCKS,
  type TPreviewDone,
  editFile,
  exportFile,
  fixture,
  headlineOf,
  owner,
  preview,
  reworded,
  seedSurvey,
  storedSurvey,
  update,
} from "./__mocks__/operations-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { exportSurveyOperation } from "@/app/api/internal/surveys/[surveyId]/export/lib/operations";
import { streamSurveyImport } from "@/app/api/internal/surveys/import/lib/operations";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { sessionOf } from "@/integration/dashboards-fixture";
import { editExcelExport, rowOf } from "@/modules/survey/excel-export/__fixtures__/edit-sheet";
import type { TSurveyImportMatch } from "@/modules/survey/import/types";
import { updateSurveyContent } from "./operations";

const auditLogStub = (): TV3AuditLog => ({
  action: "updated",
  targetType: "survey",
  userId: fixture.users.owner,
  targetId: "unknown",
  organizationId: "unknown",
  status: "failure",
  userType: "user",
});

describe("a Formbricks file of a survey in this workspace", () => {
  test("is a Match, and Update replaces the content while keeping the id, name, status, settings and styling", async () => {
    const surveyId = await seedSurvey({ status: "paused" });
    const file = await exportFile(surveyId);
    const before = await storedSurvey(surveyId);

    const done = await preview(reworded(file));

    expect(done.match).toEqual({
      surveyId,
      name: "Onboarding",
      status: "paused",
      updatedAt: before.updatedAt.toISOString(),
      exportedUpdatedAt: before.updatedAt.toISOString(),
      triggers: "same",
      issues: [],
      updateRefusal: [],
    });

    const auditLog = auditLogStub();
    const response = await update(surveyId, done, { updatedAt: done.match!.exportedUpdatedAt }, auditLog);

    expect(response.status).toBe(200);
    const after = await storedSurvey(surveyId);
    expect(await response.json()).toEqual({
      data: { id: surveyId, updatedAt: after.updatedAt.toISOString() },
    });
    expect(headlineOf(after)).toBe("Which colour do you like?");
    expect(after).toMatchObject({
      name: before.name,
      status: "paused",
      styling: before.styling,
      metadata: before.metadata,
    });
    expect(
      await prisma.survey.count({
        where: { workspaceId: fixture.workspaceId, name: { contains: "imported" } },
      })
    ).toBe(0);
    expect(auditLog).toMatchObject({
      targetId: surveyId,
      organizationId: fixture.organizationId,
      newObject: {
        id: surveyId,
        updatedFrom: "import",
        createdReferences: { actionClasses: [], attributeKeys: [], languages: [] },
      },
    });
  });

  test("Update never writes the share metadata, even from an older file that carries it", async () => {
    const surveyId = await seedSurvey({ status: "paused" });
    const file = editFile(await exportFile(surveyId), (survey) => {
      survey.metadata = { title: { "en-US": "Title from the file" } };
    });
    expect((await exportFile(surveyId)).survey).not.toHaveProperty("metadata");

    const done = await preview(reworded(file));
    expect(done.report.issues).toContainEqual({
      code: "unknown_key_dropped",
      severity: "warning",
      params: { field: "survey.metadata" },
    });
    expect(done.payload).not.toHaveProperty("metadata");

    const response = await update(surveyId, done, { updatedAt: done.match!.exportedUpdatedAt });

    expect(response.status).toBe(200);
    expect((await storedSurvey(surveyId)).metadata).toEqual({ title: { default: "Share title" } });
  });

  test("is no match for a user who cannot edit the survey, or in another workspace", async () => {
    const restrictedId = await seedSurvey({ status: "draft", visibility: "restricted" });
    const restrictedFile = await exportFile(restrictedId);

    // The editor may write in the workspace, but not in a survey restricted to its owner.
    expect((await preview(restrictedFile, sessionOf(fixture.users.editor))).match).toBeUndefined();
    expect((await preview(restrictedFile)).match).toMatchObject({ surveyId: restrictedId });

    const elsewhere = await prisma.survey.create({
      data: { name: "Elsewhere", type: "link", workspaceId: fixture.otherWorkspaceId, blocks: BLOCKS },
      select: { id: true },
    });
    await synchronizeAuthzedIntegrationFixture();
    const fromElsewhere = await exportFile(elsewhere.id);
    expect((await preview(fromElsewhere)).match).toBeUndefined();

    // The Update itself refuses such a survey as if it did not exist.
    const done = await preview(restrictedFile);
    const { workspaceId: _workspaceId, ...survey } = done.payload;
    const refused = await updateSurveyContent({
      surveyId: restrictedId,
      body: {
        survey,
        references: done.references,
        updatedAt: done.match!.updatedAt,
        triggers: "keep",
      },
      authentication: sessionOf(fixture.users.editor),
      requestId: "req_update",
      instance: "/api/internal/surveys/content",
    });
    expect(refused.status).toBe(403);
  });
});

describe("an Excel export, matched with the survey it names (ENG-6809)", () => {
  /** The survey's Excel export, as the card menu downloads it. */
  const exportSheet = async (surveyId: string): Promise<Uint8Array> => {
    const response = await exportSurveyOperation({
      surveyId,
      format: "xlsx",
      authentication: owner(),
      requestId: "req_export",
      instance: `/api/internal/surveys/${surveyId}/export`,
    });
    expect(response.status).toBe(200);
    return new Uint8Array(await response.arrayBuffer());
  };

  /** What New survey › Import answers for the sheet: the Match it offers, or the response it refuses with. */
  const importSheet = async (bytes: Uint8Array, authentication: TV3Authentication = owner()) => {
    const response = await streamSurveyImport({
      req: new Request("http://localhost/api/internal/surveys/import/stream", { method: "POST" }),
      authentication,
      workspaceId: fixture.workspaceId,
      file: new File([new Uint8Array(bytes)], "Onboarding.xlsx"),
      requestId: "req_preview",
      instance: "/api/internal/surveys/import/stream",
    });
    if (response.status !== 200) {
      const { requestId: _requestId, ...problem } = (await response.json()) as Record<string, unknown>;
      return { status: response.status, problem };
    }
    const done = (await response.text())
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((event) => event.type === "done") as
      | { match?: TSurveyImportMatch; report: { source: { kind: string } } }
      | undefined;
    return { status: response.status, kind: done?.report.source.kind, match: done?.match };
  };

  test("offers to update a survey in this workspace the user may edit, read without AI", async () => {
    const surveyId = await seedSurvey({ status: "draft" });

    const answer = await importSheet(await exportSheet(surveyId));

    expect(answer).toMatchObject({ status: 200, kind: "excel_export", match: { surveyId } });
  });

  // The journey New survey › Import exists for: a reviewer edits the downloaded sheet, adds a question,
  // and the Update writes both into the survey it was exported from, without creating another.
  test("an edited sheet updates the survey it came from with its edited text and an added question", async () => {
    const surveyId = await seedSurvey({ status: "draft" });
    const surveysBefore = await prisma.survey.count({ where: { workspaceId: fixture.workspaceId } });
    // Key, question ID, type, then the text: the export's columns for a survey in one language.
    const TEXT = 3;
    const edited = editExcelExport(await exportSheet(surveyId), (rows) => {
      const feedback = rowOf(rows, "element.feedback.headline");
      rows[feedback][TEXT] = "Anything else to add?";
      const added = rows[0].map(() => "");
      added[1] = "anything_more";
      added[2] = "Free text";
      added[TEXT] = "Anything more?";
      return [...rows.slice(0, feedback + 1), added, ...rows.slice(feedback + 1)];
    });

    const response = await streamSurveyImport({
      req: new Request("http://localhost/api/internal/surveys/import/stream", { method: "POST" }),
      authentication: owner(),
      workspaceId: fixture.workspaceId,
      file: new File([new Uint8Array(edited)], "Onboarding.xlsx"),
      requestId: "req_preview",
      instance: "/api/internal/surveys/import/stream",
    });
    expect(response.status).toBe(200);
    const done = (await response.text())
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((event) => event.type === "done") as TPreviewDone | undefined;
    expect(done?.match).toMatchObject({ surveyId });

    const updated = await update(surveyId, done!, { updatedAt: done!.match!.exportedUpdatedAt });

    expect(updated.status).toBe(200);
    const after = await storedSurvey(surveyId);
    const elements = (
      after.blocks as { elements: { id: string; type: string; headline: unknown }[] }[]
    ).flatMap((block) => block.elements);
    expect(elements).toMatchObject([
      { id: "color", type: "multipleChoiceSingle" },
      { id: "feedback", type: "openText" },
      { code: "anything_more", type: "openText" },
    ]);
    expect(elements[2].id).not.toBe("anything_more");
    expect(elements[1].headline).toEqual({ default: "Anything else to add?" });
    expect(elements[2].headline).toEqual({ default: "Anything more?" });
    expect(after.name).toBe("Onboarding");
    expect(await prisma.survey.count({ where: { workspaceId: fixture.workspaceId } })).toBe(surveysBefore);
  });

  test("answers an export of a survey the user may not update as one of a survey that never existed", async () => {
    // A survey that never existed: exported, then deleted.
    const goneId = await seedSurvey({ status: "draft" });
    const neverExisted = await exportSheet(goneId);
    await prisma.survey.delete({ where: { id: goneId } });
    const baseline = await importSheet(neverExisted);
    expect(baseline.match).toBeUndefined();

    // Restricted to its owner: the editor may write in the workspace, not in the survey.
    const restrictedId = await seedSurvey({ status: "draft", visibility: "restricted" });
    const restricted = await exportSheet(restrictedId);
    expect(await importSheet(restricted, sessionOf(fixture.users.editor))).toEqual(baseline);
    expect((await importSheet(restricted)).match).toMatchObject({ surveyId: restrictedId });

    // In another workspace the owner may edit: an import into this one doesn't offer to update it.
    const elsewhere = await prisma.survey.create({
      data: { name: "Elsewhere", type: "link", workspaceId: fixture.otherWorkspaceId, blocks: BLOCKS },
      select: { id: true },
    });
    await synchronizeAuthzedIntegrationFixture();
    expect(await importSheet(await exportSheet(elsewhere.id))).toEqual(baseline);

    // Archived since the export.
    const archivedId = await seedSurvey({ status: "draft" });
    const beforeArchive = await exportSheet(archivedId);
    await prisma.survey.update({ where: { id: archivedId }, data: { archivedAt: new Date() } });
    expect(await importSheet(beforeArchive)).toEqual(baseline);
  });
});

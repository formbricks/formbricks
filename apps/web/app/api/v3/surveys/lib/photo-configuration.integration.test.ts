import { createId } from "@paralleldrive/cuid2";
import { afterEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { type TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { updateSurveyContent } from "@/app/api/internal/surveys/[surveyId]/content/lib/operations";
import { exportSurveyOperation } from "@/app/api/internal/surveys/[surveyId]/export/lib/operations";
import { createSurveyImport } from "@/app/api/internal/surveys/imports/lib/operations";
import { flushAfter } from "@/integration/after";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { seedDashboardsFixture, sessionOf } from "@/integration/dashboards-fixture";
import {
  createV3SurveyResponseFromRawInput,
  editV3SurveyBlocksResponse,
  getV3Survey,
  patchV3SurveyResponse,
} from "./operations";

vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal())
);
vi.mock("@/lingodotdev/server", () => ({ getTranslate: async () => (key: string) => key }));
afterEach(flushAfter);

type Photo = { id: string; type: "fileUpload"; headline: Record<string, string>; optimizePhotos?: boolean };
type Resource = { id: string; updatedAt: string; blocks: { id: string; name?: string; elements: Photo[] }[] };
const resource = async (response: Response, status = 200): Promise<Resource> => {
  const body = (await response.json()) as { data: Resource };
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body.data;
};
const photo = (id: string, optimizePhotos?: boolean) => ({
  id,
  type: "fileUpload" as const,
  headline: { "en-US": id },
  required: false,
  allowMultipleFiles: true,
  allowedFileExtensions: ["heic"],
  ...(optimizePhotos !== undefined && { optimizePhotos }),
});
const settings = (blocks: Resource["blocks"]) =>
  blocks.flatMap((block) => block.elements.map(({ id, optimizePhotos }) => ({ id, optimizePhotos })));

test("photo optimization survives API writes and Formbricks file round trips", async () => {
  const fixture = await seedDashboardsFixture();
  const authentication = sessionOf(fixture.users.owner);
  const context = { authentication, requestId: "photo-config", instance: "/api/v3/surveys" };
  const workspaceId = fixture.workspaceId;
  const read = (surveyId: string) => getV3Survey({ ...context, surveyId });
  const created = await resource(
    await createV3SurveyResponseFromRawInput({
      ...context,
      body: {
        workspaceId,
        name: "Photo configuration",
        defaultLanguage: "en-US",
        blocks: [{ id: createId(), name: "Photos", elements: [photo("default"), photo("disabled", false)] }],
      },
    }),
    201
  );
  expect(settings(created.blocks)).toEqual([
    { id: "default", optimizePhotos: true },
    { id: "disabled", optimizePhotos: false },
  ]);

  // A stored pre-feature question has no flag. Re-sending it must keep its behavior off.
  await synchronizeAuthzedIntegrationFixture();
  const stored = await prisma.survey.findUniqueOrThrow({
    where: { id: created.id },
    select: { blocks: true },
  });
  const oldBlocks = stored.blocks as TSurveyBlock[];
  const first = oldBlocks[0].elements[0];
  if (first.type !== TSurveyElementTypeEnum.FileUpload) throw new Error("Missing photo fixture");
  delete first.optimizePhotos;
  await prisma.survey.update({ where: { id: created.id }, data: { blocks: oldBlocks } });
  const loaded = await resource(await read(created.id));
  expect(loaded.blocks[0].elements[0]).not.toHaveProperty("optimizePhotos");
  const patched = await resource(
    await patchV3SurveyResponse({
      ...context,
      surveyId: created.id,
      body: {
        blocks: [{ ...loaded.blocks[0], elements: [...loaded.blocks[0].elements, photo("new_patch")] }],
      },
    })
  );
  expect(settings(patched.blocks)).toEqual([
    { id: "default", optimizePhotos: undefined },
    { id: "disabled", optimizePhotos: false },
    { id: "new_patch", optimizePhotos: true },
  ]);
  const edited = await resource(
    await editV3SurveyBlocksResponse({
      ...context,
      surveyId: created.id,
      body: {
        ops: [
          {
            op: "insert",
            position: { type: "end" },
            block: { name: "More photos", elements: [photo("new_block")] },
          },
        ],
      },
    })
  );
  expect(settings(edited.blocks)).toEqual([
    ...settings(patched.blocks),
    { id: "new_block", optimizePhotos: true },
  ]);

  // Export bytes and the real import operation preserve true, false and a missing old flag.
  const exported = await exportSurveyOperation({ ...context, surveyId: created.id, format: "json" });
  expect(exported.status).toBe(200);
  const file = (await exported.json()) as { survey: Resource; references: Record<string, unknown> };
  expect(settings(file.survey.blocks)).toEqual(settings(edited.blocks));
  const imported = await resource(
    await createSurveyImport({
      ...context,
      req: new Request("http://localhost/api/internal/surveys/imports", {
        method: "POST",
        headers: { "Idempotency-Key": `"${createId()}"` },
      }),
      body: { workspaceId, survey: file.survey, references: file.references },
    }),
    201
  );
  await synchronizeAuthzedIntegrationFixture();
  const restored = await resource(await read(imported.id));
  expect(settings(restored.blocks)).toEqual(settings(edited.blocks));
  expect(restored.blocks[0].elements[0]).not.toHaveProperty("optimizePhotos");

  // An old file can introduce a question to a different survey. Its absent flag still means off.
  const updatedFile = structuredClone(file.survey);
  updatedFile.blocks[0].elements[0].id = "old_file_new_id";
  const updated = await updateSurveyContent({
    ...context,
    surveyId: created.id,
    body: { survey: updatedFile, references: file.references, updatedAt: edited.updatedAt, triggers: "keep" },
  });
  expect(updated.status, await updated.text()).toBe(200);
  const reloaded = await resource(await read(created.id));
  expect(settings(reloaded.blocks)).toEqual([
    { id: "old_file_new_id", optimizePhotos: false },
    ...settings(edited.blocks).slice(1),
  ]);
});

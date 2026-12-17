import { expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { createAttachmentExport, getActiveAttachmentExport } from "./service";

test("only the requester's queued or running export in this survey and workspace is reusable", async () => {
  await resetDb();
  const [organization, user] = await Promise.all([
    prisma.organization.create({ data: { name: "Exports" } }),
    prisma.user.create({ data: { name: "Requester", email: "requester@example.com" } }),
  ]);
  const { workspaceId } = await createWorkspaceWithContactDirectory(organization.id);
  const survey = await prisma.survey.create({
    data: { name: "Feedback", type: "link", workspaceId },
  });
  const scope = { surveyId: survey.id, workspaceId, requestedById: user.id };
  const { row } = await createAttachmentExport({
    ...scope,
    filterCriteria: undefined,
    timeZone: "UTC",
    fileCount: 1,
    responseCount: 1,
  });

  expect(await getActiveAttachmentExport(scope)).toMatchObject({ id: row.id, status: "queued" });
  expect(await getActiveAttachmentExport({ ...scope, requestedById: "other" })).toBeNull();
  expect(await getActiveAttachmentExport({ ...scope, workspaceId: "other" })).toBeNull();
  expect(await getActiveAttachmentExport({ ...scope, surveyId: "other" })).toBeNull();

  await prisma.attachmentExport.update({ where: { id: row.id }, data: { status: "running" } });
  expect(await getActiveAttachmentExport(scope)).toMatchObject({ id: row.id, status: "running" });

  await prisma.attachmentExport.update({ where: { id: row.id }, data: { status: "completed" } });
  expect(await getActiveAttachmentExport(scope)).toBeNull();
});

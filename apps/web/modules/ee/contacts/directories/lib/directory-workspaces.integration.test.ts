import { createId } from "@paralleldrive/cuid2";
import { expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { createContactDirectory, updateContactDirectory } from "./directory-service";

test("a workspace joins even when a shared segment holds its survey's private segment title", async () => {
  await resetDb();
  const { id: organizationId } = await prisma.organization.create({ data: { name: "Test organization" } });
  const { id: workspaceId } = await prisma.workspace.create({ data: { organizationId, name: "Joining" } });
  const createDirectory = (name: string) =>
    createContactDirectory({ organizationId, name, matchingKey: "email", workspaceIds: [] });
  const { id: directoryId } = await createDirectory("Target");
  const other = await createDirectory("Other");

  const surveyId = createId();
  const privateSegment = await prisma.segment.create({
    data: { workspaceId, title: surveyId, isPrivate: true },
  });
  await prisma.survey.create({
    data: { id: surveyId, name: "Targeted", type: "app", workspaceId, segmentId: privateSegment.id },
  });
  // Before ENG-7561, shared segments could take the id of a survey outside their directory.
  const shared = await prisma.segment.create({ data: { directoryId, title: surveyId, isPrivate: false } });
  const unrelated = await prisma.segment.create({ data: { directoryId, title: "VIP", isPrivate: false } });
  const elsewhere = await prisma.segment.create({
    data: { directoryId: other.id, title: surveyId, isPrivate: false },
  });

  await updateContactDirectory({ organizationId, directoryId, workspaceIds: [workspaceId] });

  const survey = await prisma.survey.findUniqueOrThrow({
    where: { id: surveyId },
    select: {
      workspace: { select: { contactDirectoryId: true } },
      segment: { select: { id: true, title: true, directoryId: true, isPrivate: true } },
    },
  });
  expect(survey.workspace.contactDirectoryId).toBe(directoryId);
  expect(survey.segment).toEqual({ id: privateSegment.id, title: surveyId, directoryId, isPrivate: true });
  expect(await prisma.segment.findUniqueOrThrow({ where: { id: shared.id } })).toMatchObject({
    directoryId,
    isPrivate: false,
    title: expect.stringMatching(new RegExp(`^${surveyId}-[a-z0-9]{24}$`)),
  });
  expect(await prisma.segment.findUniqueOrThrow({ where: { id: unrelated.id } })).toEqual(unrelated);
  expect(await prisma.segment.findUniqueOrThrow({ where: { id: elsewhere.id } })).toEqual(elsewhere);
});

import {
  expectOwnPrivateSegment,
  readSegment,
  s,
  switchToApp,
} from "./__mocks__/segment-survey-id-title-copy-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { updateContactDirectory } from "@/modules/ee/contacts/directories/lib/directory-service";

describe("a workspace with no directory joining one", () => {
  test("adopts a shared segment titled with a survey id renamed, so segments nesting it keep resolving", async () => {
    // Left from before the check covered the whole organization: a shared segment of a directoryless
    // workspace titled with the id of a survey of the directory it joins later, nested by a private one.
    const victim = await s.victimIn(s.b.workspaceId, "draft");
    const planted = await prisma.segment.create({
      data: { title: victim, isPrivate: false, filters: [], workspaceId: s.bare },
      select: { id: true },
    });
    const nesting = await prisma.segment.create({
      data: {
        title: await s.survey(s.bare, "Nesting", "app"),
        isPrivate: true,
        filters: [
          {
            id: "n1",
            connector: null,
            resource: {
              id: "r1",
              root: { type: "segment", segmentId: planted.id },
              qualifier: { operator: "userIsIn" },
              value: planted.id,
            },
          },
        ] as never,
        workspaceId: s.bare,
      },
      select: { id: true },
    });
    const ordinary = await prisma.segment.create({
      data: { title: "Power users", isPrivate: false, filters: [], workspaceId: s.bare },
      select: { id: true },
    });
    // A second directoryless workspace with a segment of the same title (the legacy unique index is per
    // workspace): both join in one call, so their new titles must differ.
    const { id: bare2 } = await prisma.workspace.create({
      data: { name: "Bare 2", organizationId: s.organizationId },
      select: { id: true },
    });
    const plantedToo = await prisma.segment.create({
      data: { title: victim, isPrivate: false, filters: [], workspaceId: bare2 },
      select: { id: true },
    });

    await updateContactDirectory({
      organizationId: s.organizationId,
      directoryId: s.b.directoryId,
      workspaceIds: [s.b.workspaceId, s.bare, bare2],
    });

    // Renamed with a fresh random suffix: a title no segment holds, and different for the two.
    const renamed = await readSegment(planted.id);
    const renamedToo = await readSegment(plantedToo.id);
    for (const segment of [renamed, renamedToo]) {
      expect(segment.directoryId).toBe(s.b.directoryId);
      expect(segment.title).toMatch(new RegExp(String.raw`^${victim}-[a-z0-9]{24}$`));
    }
    expect(renamed.title).not.toBe(renamedToo.title);
    // A nested segment resolves only within the nesting segment's directory (`prisma-query.ts`, the
    // segment filter's directory check): both now share it.
    expect(await readSegment(nesting.id)).toMatchObject({ directoryId: s.b.directoryId });
    expect(await readSegment(ordinary.id)).toMatchObject({ directoryId: s.b.directoryId });
    await switchToApp(victim, true);
    await expectOwnPrivateSegment(victim);
  });
});

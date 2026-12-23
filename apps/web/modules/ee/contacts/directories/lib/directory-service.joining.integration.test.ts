import {
  createDirectoryWith,
  createOrganization,
  createWorkspaceWithoutDirectory,
  directoryOf,
  filterOn,
  isArchived,
} from "./__mocks__/directory-service-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createContactAttributeKey } from "@/modules/ee/contacts/lib/contact-attribute-keys";
import { getWorkspaceContactDirectoryId } from "@/modules/ee/contacts/lib/contact-directory";
import { createSegment, resetSegmentInSurvey } from "@/modules/ee/contacts/segments/lib/segments";
import {
  ContactDirectoryArchiveHasWorkspacesError,
  ContactDirectoryArchivedError,
  ContactDirectoryChangedError,
  ContactDirectoryNameTakenError,
  ContactDirectoryWorkspacesInOtherDirectoryError,
} from "./directory-errors";
import { createContactDirectory, listContactDirectories, updateContactDirectory } from "./directory-service";

// Decision 3: a workspace joins only while it has no directory; nothing moves or gets deleted.
describe("joining a directory", () => {
  test("refuses a workspace that uses another directory, even one it is alone in", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId: soloId,
      workspaceIds: [soloWorkspaceId],
    } = await createDirectoryWith(organizationId, "Solo", ["Solo"]);
    const {
      directoryId: targetId,
      workspaceIds: [targetWorkspaceId],
    } = await createDirectoryWith(organizationId, "Target", ["Target"]);

    await expect(
      updateContactDirectory({
        organizationId,
        directoryId: targetId,
        workspaceIds: [targetWorkspaceId, soloWorkspaceId],
      })
    ).rejects.toBeInstanceOf(ContactDirectoryWorkspacesInOtherDirectoryError);
    await expect(
      createContactDirectory({
        organizationId,
        name: "New",
        matchingKey: "email",
        workspaceIds: [soloWorkspaceId],
      })
    ).rejects.toBeInstanceOf(ContactDirectoryWorkspacesInOtherDirectoryError);

    expect(await directoryOf(soloWorkspaceId)).toBe(soloId);
    expect(await prisma.contactDirectory.count({ where: { id: soloId } })).toBe(1);
    expect(await prisma.contactDirectory.count({ where: { name: "New" } })).toBe(0);
  });

  test("takes a workspace removed from another directory, whose old rows stay behind", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId: oldId,
      workspaceIds: [stayingId, movingId],
    } = await createDirectoryWith(organizationId, "Old", ["Staying", "Moving"]);
    const contact = await prisma.contact.create({ data: { workspaceId: movingId, directoryId: oldId } });
    await updateContactDirectory({ organizationId, directoryId: oldId, workspaceIds: [stayingId] });

    const { id: newId } = await createContactDirectory({
      organizationId,
      name: "New",
      matchingKey: "userId",
      workspaceIds: [movingId],
    });

    expect(await directoryOf(movingId)).toBe(newId);
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } })).toMatchObject({
      directoryId: oldId,
    });
  });

  // The previous release's unique indexes on (key, workspaceId) and (workspaceId, title) stay until 7.0.
  test("lets a workspace reuse, in its new directory, the names of keys and segments it left behind", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId: oldId,
      workspaceIds: [stayingId, movingId],
    } = await createDirectoryWith(organizationId, "Old", ["Staying", "Moving"]);
    const plan = await prisma.contactAttributeKey.create({
      data: { key: "plan", name: "Plan", directoryId: oldId, workspaceId: movingId },
    });
    const vip = await prisma.segment.create({
      data: {
        title: "VIP",
        isPrivate: false,
        filters: filterOn("plan"),
        workspaceId: movingId,
        directoryId: oldId,
      },
    });
    const survey = await prisma.survey.create({
      data: { name: "Targeted", workspaceId: movingId, type: "app", status: "inProgress" },
    });
    const privateSegment = await prisma.segment.create({
      data: {
        title: survey.id,
        isPrivate: true,
        filters: filterOn("plan"),
        workspaceId: movingId,
        directoryId: oldId,
        surveys: { connect: { id: survey.id } },
      },
    });
    await updateContactDirectory({ organizationId, directoryId: oldId, workspaceIds: [stayingId] });

    const { id: newId } = await createContactDirectory({
      organizationId,
      name: "New",
      matchingKey: "email",
      workspaceIds: [movingId],
    });

    const newPlan = await createContactAttributeKey({ workspaceId: movingId, key: "plan" });
    const other = await prisma.survey.create({
      data: { name: "Other", workspaceId: movingId, type: "app", status: "draft" },
    });
    const newVip = await createSegment(
      {
        workspaceId: movingId,
        surveyId: other.id,
        title: "VIP",
        isPrivate: false,
        filters: filterOn("plan"),
      },
      // No reference guard runs for this fixture: the write goes into the workspace's own directory.
      { expectedDirectoryId: await getWorkspaceContactDirectoryId(movingId) }
    );
    const reset = await resetSegmentInSurvey(survey.id);

    expect(await prisma.contactAttributeKey.findUniqueOrThrow({ where: { id: newPlan.id } })).toMatchObject({
      directoryId: newId,
      workspaceId: movingId,
    });
    expect(await prisma.segment.findUniqueOrThrow({ where: { id: newVip.id } })).toMatchObject({
      directoryId: newId,
      workspaceId: movingId,
    });
    expect(await prisma.segment.findUniqueOrThrow({ where: { id: reset.id } })).toMatchObject({
      title: survey.id,
      directoryId: newId,
      workspaceId: movingId,
    });
    // The old directory keeps its rows, now with no workspace of origin.
    for (const row of [
      await prisma.contactAttributeKey.findUniqueOrThrow({ where: { id: plan.id } }),
      await prisma.segment.findUniqueOrThrow({ where: { id: vip.id } }),
      await prisma.segment.findUniqueOrThrow({ where: { id: privateSegment.id } }),
    ]) {
      expect(row).toMatchObject({ directoryId: oldId, workspaceId: null });
    }
  });

  test("rejoining the same directory leaves the rows it kept there as they were", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [stayingId, movingId],
    } = await createDirectoryWith(organizationId, "Customers", ["Staying", "Moving"]);
    const plan = await prisma.contactAttributeKey.create({
      data: { key: "plan", name: "Plan", directoryId, workspaceId: movingId },
    });
    const vip = await prisma.segment.create({
      data: { title: "VIP", isPrivate: false, filters: [], workspaceId: movingId, directoryId },
    });

    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [stayingId] });
    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [stayingId, movingId] });

    expect(await prisma.contactAttributeKey.findUniqueOrThrow({ where: { id: plan.id } })).toMatchObject({
      directoryId,
      workspaceId: movingId,
    });
    expect(await prisma.segment.findUniqueOrThrow({ where: { id: vip.id } })).toMatchObject({
      directoryId,
      workspaceId: movingId,
    });
  });
});

// ADR 0064: archiving is always asked for; an archived directory has no workspaces, an active one may have none.
describe("archiving a directory", () => {
  test("removing its last workspace leaves it active; it can't be archived while it has one", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [workspaceId],
    } = await createDirectoryWith(organizationId, "Customers", ["Only"]);

    await expect(
      updateContactDirectory({ organizationId, directoryId, isArchived: true })
    ).rejects.toBeInstanceOf(ContactDirectoryArchiveHasWorkspacesError);
    expect(await isArchived(directoryId)).toBe(false);

    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [] });

    expect(await isArchived(directoryId)).toBe(false);
    expect(await directoryOf(workspaceId)).toBeNull();
  });

  test("removing its last workspace archives it when the same save asks to", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [workspaceId],
    } = await createDirectoryWith(organizationId, "Customers", ["Only"]);

    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [], isArchived: true });

    expect(await isArchived(directoryId)).toBe(true);
    expect(await directoryOf(workspaceId)).toBeNull();
  });

  test("an archived directory gets workspaces only when the same save unarchives it", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [workspaceId],
    } = await createDirectoryWith(organizationId, "Customers", ["Only"]);
    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [], isArchived: true });

    await expect(
      updateContactDirectory({ organizationId, directoryId, workspaceIds: [workspaceId] })
    ).rejects.toBeInstanceOf(ContactDirectoryArchivedError);
    expect(await directoryOf(workspaceId)).toBeNull();
    expect(await isArchived(directoryId)).toBe(true);

    await updateContactDirectory({
      organizationId,
      directoryId,
      workspaceIds: [workspaceId],
      isArchived: false,
    });

    expect(await isArchived(directoryId)).toBe(false);
    expect(await directoryOf(workspaceId)).toBe(directoryId);
  });

  test("an archived directory can be unarchived without a workspace", async () => {
    const organizationId = await createOrganization();
    const { directoryId } = await createDirectoryWith(organizationId, "Customers", ["Only"]);
    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [], isArchived: true });

    await updateContactDirectory({ organizationId, directoryId, isArchived: false });

    expect(await isArchived(directoryId)).toBe(false);
    expect(await prisma.workspace.count({ where: { contactDirectoryId: directoryId } })).toBe(0);
  });

  test("the list keeps an archived directory, marked archived and with no workspaces", async () => {
    const organizationId = await createOrganization();
    const { directoryId } = await createDirectoryWith(organizationId, "Customers", ["Only"]);
    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [], isArchived: true });

    const list = await listContactDirectories(organizationId);

    expect(list.directories).toEqual([
      expect.objectContaining({ id: directoryId, isArchived: true, workspaces: [] }),
    ]);
    expect(list.workspaces).toEqual([expect.objectContaining({ directoryId: null })]);
  });

  test("the list shows an active directory with no workspaces as active", async () => {
    const organizationId = await createOrganization();
    const { directoryId } = await createDirectoryWith(organizationId, "Customers", ["Only"]);
    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [] });

    const list = await listContactDirectories(organizationId);

    expect(list.directories).toEqual([
      expect.objectContaining({ id: directoryId, isArchived: false, workspaces: [] }),
    ]);
  });
});

describe("directory names", () => {
  test("are unique in the organization whatever their case, and a directory can change its own case", async () => {
    const organizationId = await createOrganization();
    const create = async (name: string) =>
      createContactDirectory({
        organizationId,
        name,
        matchingKey: "email",
        workspaceIds: [await createWorkspaceWithoutDirectory(organizationId, name)],
      });
    const northwind = await create("Northwind");
    const acme = await create("Acme");

    await expect(create("  NORTHWIND ")).rejects.toBeInstanceOf(ContactDirectoryNameTakenError);
    await expect(
      updateContactDirectory({ organizationId, directoryId: acme.id, name: "northwind" })
    ).rejects.toBeInstanceOf(ContactDirectoryNameTakenError);
    await updateContactDirectory({ organizationId, directoryId: northwind.id, name: "NorthWind" });

    expect(
      (await prisma.contactDirectory.findMany({ select: { name: true }, orderBy: { name: "asc" } })).map(
        ({ name }) => name
      )
    ).toEqual(["Acme", "NorthWind"]);
  });

  test("a rename waits for another save of the organization's names, then sees its name", async () => {
    const organizationId = await createOrganization();
    const directory = await createContactDirectory({
      organizationId,
      name: "Acme",
      matchingKey: "email",
      workspaceIds: [await createWorkspaceWithoutDirectory(organizationId, "A")],
    });

    // Another save, as the service makes one: it holds the names lock and writes "NORTHWIND", but has
    // not committed yet when the rename to "Northwind" starts.
    let releaseOtherSave = () => {};
    const otherSaveHolds = new Promise<void>((resolve) => {
      releaseOtherSave = resolve;
    });
    let otherSaveStarted = () => {};
    const started = new Promise<void>((resolve) => {
      otherSaveStarted = resolve;
    });
    const otherSave = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"contact-directory-name:" + organizationId}))`;
      await tx.contactDirectory.create({ data: { organizationId, name: "NORTHWIND", matchingKey: "email" } });
      otherSaveStarted();
      await otherSaveHolds;
    });
    await started;

    const rename = updateContactDirectory({ organizationId, directoryId: directory.id, name: "Northwind" });
    // Without the lock the rename would find the name free now, before the other save commits.
    await new Promise((resolve) => setTimeout(resolve, 300));
    releaseOtherSave();
    await otherSave;

    await expect(rename).rejects.toBeInstanceOf(ContactDirectoryNameTakenError);
  });
});

// ADR 0035: `updatedAt` is the precondition a v3 PATCH sends, so it must move whenever the resource does.
describe("a directory's updatedAt", () => {
  const updatedAtOf = async (directoryId: string) =>
    (await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directoryId } })).updatedAt;

  /** Backdates the directory, so a write in the same millisecond as the setup still shows. */
  const backdate = async (directoryId: string) => {
    const past = new Date("2026-01-01T00:00:00.000Z");
    await prisma.$executeRaw`UPDATE "ContactDirectory" SET "updated_at" = ${past} WHERE "id" = ${directoryId}`;
    return past;
  };

  test("moves when only its workspaces change, adding one or removing one", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [workspaceId],
    } = await createDirectoryWith(organizationId, "Customers", ["Only"]);
    const extraId = await createWorkspaceWithoutDirectory(organizationId, "Extra");

    const past = await backdate(directoryId);
    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [workspaceId, extraId] });
    expect((await updatedAtOf(directoryId)).getTime()).toBeGreaterThan(past.getTime());

    await backdate(directoryId);
    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [workspaceId] });
    expect((await updatedAtOf(directoryId)).getTime()).toBeGreaterThan(past.getTime());
  });

  test("stays when a save changes nothing", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [workspaceId],
    } = await createDirectoryWith(organizationId, "Customers", ["Only"]);
    const past = await backdate(directoryId);

    await updateContactDirectory({
      organizationId,
      directoryId,
      name: " Customers ",
      workspaceIds: [workspaceId],
    });
    await updateContactDirectory({ organizationId, directoryId, isArchived: false });

    expect(await updatedAtOf(directoryId)).toEqual(past);
  });

  test("a stale expectedUpdatedAt writes nothing; the current one lets the save through", async () => {
    const organizationId = await createOrganization();
    const { directoryId } = await createDirectoryWith(organizationId, "Customers", ["Only"]);
    const current = await backdate(directoryId);
    const stale = new Date(current.getTime() - 1);

    const refused = updateContactDirectory({
      organizationId,
      directoryId,
      name: "Renamed",
      expectedUpdatedAt: stale,
    });
    await expect(refused).rejects.toBeInstanceOf(ContactDirectoryChangedError);
    await expect(refused).rejects.toMatchObject({ expectedUpdatedAt: stale, currentUpdatedAt: current });
    expect((await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directoryId } })).name).toBe(
      "Customers"
    );

    await updateContactDirectory({
      organizationId,
      directoryId,
      name: "Renamed",
      expectedUpdatedAt: current,
    });
    expect((await prisma.contactDirectory.findUniqueOrThrow({ where: { id: directoryId } })).name).toBe(
      "Renamed"
    );
  });
});

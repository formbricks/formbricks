import {
  createDirectoryWith,
  createOrganization,
  directoryOf,
  filterOn,
  isArchived,
} from "./__mocks__/directory-service-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT } from "./constants";
import { updateContactDirectory } from "./directory-service";
import { getContactDirectoryTargetedSurveys } from "./directory-workspace-links";

/** An organization administrator reading `readableWorkspaceIds`: every survey of them is named. */
const seeingEverything = (readableWorkspaceIds: string[]) => () =>
  Promise.resolve({
    actor: { enforced: true, isOrganizationAdmin: true, kind: "user" as const, userId: "admin" },
    readableWorkspaceIds,
    // The SQL predicate decides these cases; the graph confirmation has its own unit tests.
    readableSurveyIds: null,
  });

// Decision 1: removing a workspace only unlinks it; adding it back restores everything.
describe("removing a workspace from a directory", () => {
  test("only clears its directory: contacts, keys, segments and its surveys' segments stay", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [keptId, removedId],
    } = await createDirectoryWith(organizationId, "Customers", ["Kept", "Removed"]);
    const contact = await prisma.contact.create({ data: { workspaceId: removedId, directoryId } });
    const plan = await prisma.contactAttributeKey.create({
      data: { key: "plan", name: "Plan", directoryId, workspaceId: removedId },
    });
    const publicSegment = await prisma.segment.create({
      data: {
        title: "VIP",
        isPrivate: false,
        filters: filterOn("plan"),
        workspaceId: removedId,
        directoryId,
      },
    });
    const privateSegment = await prisma.segment.create({
      data: {
        title: "survey-1",
        isPrivate: true,
        filters: filterOn("plan"),
        workspaceId: removedId,
        directoryId,
      },
    });
    const surveys = await Promise.all(
      [publicSegment.id, privateSegment.id].map((segmentId) =>
        prisma.survey.create({
          data: { name: "Targeted", workspaceId: removedId, type: "app", status: "inProgress", segmentId },
          select: { id: true },
        })
      )
    );

    const result = await updateContactDirectory({ organizationId, directoryId, workspaceIds: [keptId] });

    expect(result.next).toMatchObject({ workspaceIds: [keptId], isArchived: false, pausedSurveyIds: [] });
    expect(await directoryOf(removedId)).toBeNull();
    expect(await prisma.contact.findUniqueOrThrow({ where: { id: contact.id } })).toMatchObject({
      directoryId,
      workspaceId: removedId,
    });
    expect(await prisma.contactAttributeKey.findUniqueOrThrow({ where: { id: plan.id } })).toMatchObject({
      directoryId,
    });
    for (const segment of [publicSegment, privateSegment]) {
      expect(await prisma.segment.findUniqueOrThrow({ where: { id: segment.id } })).toMatchObject({
        directoryId,
      });
    }
    expect(
      await prisma.survey.findMany({
        where: { id: { in: surveys.map(({ id }) => id) } },
        select: { segmentId: true, status: true },
        orderBy: { segmentId: "asc" },
      })
    ).toEqual(
      [publicSegment.id, privateSegment.id]
        .sort((x, y) => x.localeCompare(y))
        .map((segmentId) => ({ segmentId, status: "inProgress" }))
    );
    expect(await isArchived(directoryId)).toBe(false);

    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [keptId, removedId] });

    expect(await directoryOf(removedId)).toBe(directoryId);
    expect(await prisma.contact.count({ where: { directoryId } })).toBe(1);
  });

  test("pauses, when asked, only the removed workspace's running app surveys with a filtered segment", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [keptId, removedId],
    } = await createDirectoryWith(organizationId, "Customers", ["Kept", "Removed"]);
    const segment = (
      workspaceId: string,
      filters: unknown[],
      isPrivate = true,
      title = `s-${filters.length}`
    ) =>
      prisma.segment.create({
        data: {
          title: `${title}-${workspaceId}`,
          isPrivate,
          filters: filters as never,
          workspaceId,
          directoryId,
        },
        select: { id: true },
      });
    const filtered = await segment(removedId, filterOn("email"));
    const publicFiltered = await segment(removedId, filterOn("email"), false, "public");
    const unfiltered = await segment(removedId, []);
    const keptFiltered = await segment(keptId, filterOn("email"));
    const publishOn = new Date(Date.now() + 86_400_000);
    const survey = async (
      name: string,
      data: {
        workspaceId?: string;
        type?: "app" | "link";
        status?: "inProgress" | "paused" | "draft" | "completed";
        segmentId?: string | null;
        publishOn?: Date;
        archivedAt?: Date;
      }
    ) =>
      (
        await prisma.survey.create({
          data: { name, workspaceId: removedId, type: "app", status: "inProgress", ...data },
          select: { id: true },
        })
      ).id;
    const running = await survey("Running", { segmentId: filtered.id });
    const scheduled = await survey("Scheduled", {
      status: "paused",
      publishOn,
      segmentId: publicFiltered.id,
    });
    const untouched = [
      await survey("No filters", { segmentId: unfiltered.id }),
      await survey("No segment", { segmentId: null }),
      await survey("Link", { type: "link", segmentId: filtered.id }),
      await survey("Draft", { status: "draft", segmentId: filtered.id }),
      await survey("Completed", { status: "completed", segmentId: filtered.id }),
      await survey("Paused", { status: "paused", segmentId: filtered.id }),
      await survey("Archived", { segmentId: filtered.id, archivedAt: new Date() }),
      await survey("Kept workspace", { workspaceId: keptId, segmentId: keptFiltered.id }),
    ];
    const statuses = async () =>
      Object.fromEntries(
        (await prisma.survey.findMany({ select: { id: true, status: true, publishOn: true } })).map(
          ({ id, status, publishOn: date }) => [id, { status, scheduled: date !== null }]
        )
      );
    const before = await statuses();

    // The confirm step lists exactly the surveys the save would pause.
    const targeted = await getContactDirectoryTargetedSurveys(
      organizationId,
      directoryId,
      seeingEverything([removedId, keptId])
    );
    expect(targeted?.workspaces.find((w) => w.workspaceId === removedId)?.surveys).toEqual([
      { id: running, name: "Running", status: "inProgress" },
      { id: scheduled, name: "Scheduled", status: "scheduled" },
    ]);

    const result = await updateContactDirectory({
      organizationId,
      directoryId,
      workspaceIds: [keptId],
      pauseSurveysInWorkspaceIds: [removedId, keptId],
    });

    const after = await statuses();
    expect(result.next.pausedSurveyIds.sort((x, y) => x.localeCompare(y))).toEqual(
      [running, scheduled].sort((x, y) => x.localeCompare(y))
    );
    expect(after[running]).toEqual({ status: "paused", scheduled: false });
    expect(after[scheduled]).toEqual({ status: "paused", scheduled: false });
    for (const id of untouched) expect(after[id]).toEqual(before[id]);
  });

  test("lists at most the limit of a workspace's targeted surveys, by name, and counts them all", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [workspaceId],
    } = await createDirectoryWith(organizationId, "Customers", ["Busy"]);
    const segment = await prisma.segment.create({
      data: { title: "VIP", isPrivate: false, filters: filterOn("email"), workspaceId, directoryId },
    });
    const total = CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT + 2;
    await prisma.survey.createMany({
      data: Array.from({ length: total }, (_, index) => ({
        name: `Survey ${String(total - index).padStart(3, "0")}`,
        workspaceId,
        type: "app" as const,
        status: "inProgress" as const,
        segmentId: segment.id,
      })),
    });

    const targeted = await getContactDirectoryTargetedSurveys(
      organizationId,
      directoryId,
      seeingEverything([workspaceId])
    );

    const [entry] = targeted?.workspaces ?? [];
    expect(entry.totalCount).toBe(total);
    expect(entry.surveys).toHaveLength(CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT);
    expect(entry.surveys[0].name).toBe("Survey 001");
    expect(entry.surveys.at(-1)?.name).toBe(
      `Survey ${String(CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT).padStart(3, "0")}`
    );
  });

  test("caps the surveys an API key can read, and only counts the restricted ones, whatever their name", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [workspaceId],
    } = await createDirectoryWith(organizationId, "Customers", ["Busy"]);
    const segment = await prisma.segment.create({
      data: { title: "VIP", isPrivate: false, filters: filterOn("email"), workspaceId, directoryId },
    });
    const visible = CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT + 1;
    const app = { workspaceId, type: "app" as const, status: "inProgress" as const, segmentId: segment.id };
    await prisma.survey.createMany({
      data: [
        ...Array.from({ length: visible }, (_, index) => ({
          ...app,
          name: `Shared ${String(index).padStart(3, "0")}`,
        })),
        // Named to sort first: a hidden survey must not take a listed one's place.
        { ...app, name: "A restricted", visibility: "restricted" as const },
        { ...app, name: "B restricted", visibility: "restricted" as const },
      ],
    });

    const targeted = await getContactDirectoryTargetedSurveys(organizationId, directoryId, () =>
      Promise.resolve({
        actor: { enforced: true, kind: "apiKey" },
        readableWorkspaceIds: [workspaceId],
        readableSurveyIds: null,
      })
    );

    const [entry] = targeted?.workspaces ?? [];
    expect(entry.totalCount).toBe(visible + 2);
    expect(entry.hiddenCount).toBe(2);
    expect(entry.surveys).toHaveLength(CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT);
    expect(entry.surveys.every(({ name }) => name.startsWith("Shared"))).toBe(true);
  });

  test("counts an ownerless restricted survey as hidden from a member, not as nothing", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [workspaceId],
    } = await createDirectoryWith(organizationId, "Customers", ["Busy"]);
    const segment = await prisma.segment.create({
      data: { title: "VIP", isPrivate: false, filters: filterOn("email"), workspaceId, directoryId },
    });
    const app = { workspaceId, type: "app" as const, status: "inProgress" as const, segmentId: segment.id };
    await prisma.survey.createMany({
      data: [
        { ...app, name: "Shared" },
        // No owner: the member's "or one they own" test is NULL for it, which must still read as hidden.
        { ...app, name: "Ownerless restricted", visibility: "restricted" as const, ownerId: null },
      ],
    });

    const targeted = await getContactDirectoryTargetedSurveys(organizationId, directoryId, () =>
      Promise.resolve({
        actor: { enforced: true, isOrganizationAdmin: false, kind: "user", userId: "member-without-surveys" },
        readableWorkspaceIds: [workspaceId],
        readableSurveyIds: null,
      })
    );

    const [entry] = targeted?.workspaces ?? [];
    expect(entry.totalCount).toBe(2);
    expect(entry.hiddenCount).toBe(1);
    expect(entry.surveys.map(({ name }) => name)).toEqual(["Shared"]);
  });

  test("pauses nothing without the option", async () => {
    const organizationId = await createOrganization();
    const {
      directoryId,
      workspaceIds: [keptId, removedId],
    } = await createDirectoryWith(organizationId, "Customers", ["Kept", "Removed"]);
    const segment = await prisma.segment.create({
      data: { title: "s", isPrivate: true, filters: filterOn("email"), workspaceId: removedId, directoryId },
    });
    const survey = await prisma.survey.create({
      data: {
        name: "Running",
        workspaceId: removedId,
        type: "app",
        status: "inProgress",
        segmentId: segment.id,
      },
    });

    await updateContactDirectory({ organizationId, directoryId, workspaceIds: [keptId] });

    expect(await prisma.survey.findUniqueOrThrow({ where: { id: survey.id } })).toMatchObject({
      status: "inProgress",
    });
  });
});

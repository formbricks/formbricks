import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { WorkflowStatus } from "@formbricks/database/prisma";
import type { TWorkflowDefinition, TWorkflowExecutableDefinition } from "@formbricks/workflows";
import { createWorkflowsService } from "@formbricks/workflows/server";
import { resetDb } from "@/integration/reset-db";
import { workflowBrandKitStore } from "@/modules/ee/workflows/lib/brand-kit-store";
import { createWorkspace } from "@/modules/workspaces/settings/lib/workspace";
import { BrandKitAvailabilityInUseError, BrandKitInUseError, BrandKitNameTakenError } from "./kit-errors";
import {
  createBrandKit,
  deleteBrandKit,
  getBrandKit,
  getBrandKitWorkspaces,
  listBrandKits,
  updateBrandKit,
} from "./kits";

// The bucket is not part of this suite.
vi.mock("./kit-storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./kit-storage")>()),
  deleteBrandKitFilesBestEffort: vi.fn(),
}));
// No file is in the bucket: a survey that copied a deleted kit's background fails the delete's file copy,
// which runs in the delete's transaction after the steps moved.
vi.mock("@formbricks/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@formbricks/storage")>()),
  getFileStream: vi.fn(() => Promise.resolve({ ok: false, error: { code: "file_not_found_error" } })),
}));

/**
 * ADR 0097 against real PostgreSQL: a workflow uses a kit when its draft or its live version (the highest
 * version of an enabled workflow) has a Send email step on it. Those workflows count, block a delete
 * without replacement and a narrowing, and move with a replacement; archived workflows block nothing and
 * move with the kit, to the replacement or their workspace's default kit.
 */

type TStep = { id: string; brandKitId?: string };

const definition = (steps: TStep[]): TWorkflowExecutableDefinition => ({
  schemaVersion: 1,
  trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
  nodes: [
    ...steps.map(({ id, brandKitId }): TWorkflowExecutableDefinition["nodes"][number] => ({
      id,
      type: "action",
      actionType: "send_email",
      config: {
        to: "",
        from: "team@example.com",
        replyTo: [],
        subject: "Thanks",
        body: "<p>Thanks</p>",
        attachResponseData: false,
        ...(brandKitId ? { brandKitId } : {}),
      },
    })),
    {
      id: "http",
      type: "action",
      actionType: "http_request",
      config: {
        method: "GET",
        url: "https://x.test",
        queryParameters: [],
        headers: [],
        responseMode: "wait",
        continueOnError: false,
      },
    },
  ],
  edges: [],
  entryNodeId: "trigger",
});

/** A workflow row as it is stored, with its draft and its published versions (oldest first). */
const createWorkflow = async (
  workspaceId: string,
  name: string,
  { status, draft, versions = [] }: { status: WorkflowStatus; draft: TStep[]; versions?: TStep[][] }
) => {
  const workflow = await prisma.workflow.create({
    data: { workspaceId, name, status, definition: definition(draft) },
    select: { id: true, updatedAt: true },
  });
  for (const [index, steps] of versions.entries()) {
    await prisma.workflowVersion.create({
      data: { workflowId: workflow.id, workspaceId, version: index + 1, definition: definition(steps) },
    });
  }
  return workflow;
};

/** The kit of each Send email step, by step id, in the draft and in each version (oldest first). */
const kitsOf = async (workflowId: string) => {
  const stepKits = (stored: unknown) =>
    Object.fromEntries(
      (stored as TWorkflowDefinition).nodes.flatMap((node) =>
        node.type === "action" && node.actionType === "send_email"
          ? [[node.id, node.config.brandKitId ?? null]]
          : []
      )
    );
  const { definition: draft, versions } = await prisma.workflow.findUniqueOrThrow({
    where: { id: workflowId },
    select: { definition: true, versions: { select: { definition: true }, orderBy: { version: "asc" } } },
  });
  return { draft: stepKits(draft), versions: versions.map((version) => stepKits(version.definition)) };
};

const updatedAtOf = async (workflowId: string) =>
  (await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId }, select: { updatedAt: true } }))
    .updatedAt;

const kitOf = async (workspaceId: string) =>
  (
    await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { defaultBrandKitId: true },
    })
  ).defaultBrandKitId;

const newWorkspace = (organizationId: string, name: string) =>
  createWorkspace(organizationId, { name }, { workspaceLimit: null });

describe("workflows as brand kit usage", () => {
  let organizationId: string;

  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    organizationId = (await prisma.organization.create({ data: { name: "Electrolux" } })).id;
  }, 120_000);

  const newKit = async (name: string) =>
    (await createBrandKit({ organizationId, name, isMultipleKitsAllowed: true })).id;

  test("a workflow counts once when its draft or its live version uses the kit; archived workflows, older versions and a disabled workflow's versions don't", async () => {
    const germany = await newWorkspace(organizationId, "Germany");
    const austria = await newWorkspace(organizationId, "Austria");
    const germanKit = await kitOf(germany.id);
    const aeg = await newKit("AEG");
    await prisma.survey.create({ data: { name: "NPS", workspaceId: germany.id, brandKitId: aeg } });

    await createWorkflow(germany.id, "Draft on AEG", {
      status: "draft",
      draft: [{ id: "a", brandKitId: aeg }],
    });
    await createWorkflow(germany.id, "Live on AEG", {
      status: "enabled",
      draft: [{ id: "a", brandKitId: germanKit }],
      versions: [[{ id: "a", brandKitId: germanKit }], [{ id: "a", brandKitId: aeg }]],
    });
    await createWorkflow(austria.id, "Both, two steps", {
      status: "enabled",
      draft: [
        { id: "a", brandKitId: aeg },
        { id: "b", brandKitId: aeg },
      ],
      versions: [[{ id: "a", brandKitId: aeg }]],
    });
    await createWorkflow(germany.id, "Older version on AEG", {
      status: "enabled",
      draft: [{ id: "a", brandKitId: germanKit }],
      versions: [[{ id: "a", brandKitId: aeg }], [{ id: "a", brandKitId: germanKit }]],
    });
    await createWorkflow(germany.id, "Disabled, version on AEG", {
      status: "disabled",
      draft: [{ id: "a", brandKitId: germanKit }],
      versions: [[{ id: "a", brandKitId: aeg }]],
    });
    await createWorkflow(germany.id, "Archived on AEG", {
      status: "archived",
      draft: [{ id: "a", brandKitId: aeg }],
      versions: [[{ id: "a", brandKitId: aeg }]],
    });
    // A step an older pod wrote during a rolling upgrade has no kit: it uses none.
    await createWorkflow(germany.id, "No kit", { status: "draft", draft: [{ id: "a" }] });

    const listed = await listBrandKits(organizationId);
    expect(listed.find((kit) => kit.id === aeg)).toMatchObject({ surveyCount: 1, workflowCount: 3 });
    expect(listed.find((kit) => kit.id === germanKit)).toMatchObject({ workflowCount: 3 });
    const austrianKit = await kitOf(austria.id);
    expect(listed.find((kit) => kit.id === austrianKit)).toMatchObject({ workflowCount: 0 });
    expect(await getBrandKit(organizationId, aeg)).toMatchObject({ workflowCount: 3 });
    // The saved kit, which the editor's saved toast counts.
    expect((await updateBrandKit({ organizationId, brandKitId: aeg, name: "AEG 2" })).kit).toMatchObject({
      surveyCount: 1,
      popupCount: 0,
      workflowCount: 3,
    });
    expect(await getBrandKitWorkspaces(organizationId, aeg)).toEqual([
      expect.objectContaining({ id: austria.id, surveyCount: 0, workflowCount: 1 }),
      expect.objectContaining({ id: germany.id, surveyCount: 1, workflowCount: 2 }),
    ]);
  });

  test("a kit only a workflow uses can't be deleted without a replacement, also when only the live version uses it", async () => {
    const germany = await newWorkspace(organizationId, "Germany");
    const aeg = await newKit("AEG");
    const draft = await createWorkflow(germany.id, "Thanks", {
      status: "draft",
      draft: [{ id: "a", brandKitId: aeg }],
    });
    const zanussi = await newKit("Zanussi");
    await createWorkflow(germany.id, "Live", {
      status: "enabled",
      draft: [{ id: "a", brandKitId: await kitOf(germany.id) }],
      versions: [[{ id: "a", brandKitId: zanussi }]],
    });

    const refused = await deleteBrandKit(organizationId, aeg).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(BrandKitInUseError);
    expect((refused as BrandKitInUseError).usage).toEqual({
      surveys: [],
      surveyCount: 0,
      workflows: [{ id: draft.id, name: "Thanks", workspaceId: germany.id, workspaceName: "Germany" }],
      workflowCount: 1,
      popups: [],
      popupCount: 0,
      workspaces: [],
      isOrganizationDefault: false,
    });
    await expect(deleteBrandKit(organizationId, zanussi)).rejects.toBeInstanceOf(BrandKitInUseError);
    expect(await getBrandKit(organizationId, aeg)).not.toBeNull();
    expect(await getBrandKit(organizationId, zanussi)).not.toBeNull();
  });

  test("a replacement takes over the steps in every draft and version, archived ones too, and makes itself available there", async () => {
    const germany = await newWorkspace(organizationId, "Germany");
    const austria = await newWorkspace(organizationId, "Austria");
    const germanKit = await kitOf(germany.id);
    const austrianKit = await kitOf(austria.id);
    const aeg = await newKit("AEG");
    const zanussi = await newKit("Zanussi");
    // The upgraded kit is available only in its own workspace.
    expect((await getBrandKit(organizationId, austrianKit))?.availableWorkspaceIds).toEqual([austria.id]);

    const live = await createWorkflow(germany.id, "Live", {
      status: "enabled",
      draft: [
        { id: "a", brandKitId: aeg },
        { id: "b", brandKitId: zanussi },
      ],
      versions: [[{ id: "a", brandKitId: aeg }], [{ id: "a", brandKitId: aeg }]],
    });
    const archived = await createWorkflow(germany.id, "Archived", {
      status: "archived",
      draft: [{ id: "a", brandKitId: aeg }],
      versions: [[{ id: "a", brandKitId: aeg }]],
    });
    const untouched = await createWorkflow(germany.id, "Elsewhere", {
      status: "draft",
      draft: [{ id: "a", brandKitId: germanKit }],
    });

    const result = await deleteBrandKit(organizationId, aeg, austrianKit);

    expect(result.replacement).toMatchObject({ brandKitId: austrianKit, workflowsMoved: 2 });
    expect(await kitsOf(live.id)).toEqual({
      draft: { a: austrianKit, b: zanussi },
      versions: [{ a: austrianKit }, { a: austrianKit }],
    });
    expect(await kitsOf(archived.id)).toEqual({ draft: { a: austrianKit }, versions: [{ a: austrianKit }] });
    // Each rewritten workflow moved on, so an editor that read it before sees a conflict.
    expect((await updatedAtOf(live.id)).getTime()).toBeGreaterThan(live.updatedAt.getTime());
    expect((await updatedAtOf(archived.id)).getTime()).toBeGreaterThan(archived.updatedAt.getTime());
    expect(await updatedAtOf(untouched.id)).toEqual(untouched.updatedAt);
    // Every workspace whose workflows moved can use the replacement.
    expect([...(await getBrandKit(organizationId, austrianKit))!.availableWorkspaceIds].sort()).toEqual(
      [austria.id, germany.id].sort()
    );
  });

  test("an editor that read the workflow before a replacement is told it changed instead of saving the deleted kit back", async () => {
    const service = createWorkflowsService({
      prisma,
      webhookTokens: { issue: () => ({ hash: "hash", encrypted: "encrypted" }), reveal: () => "token" },
      brandKits: workflowBrandKitStore,
    });
    const germany = await newWorkspace(organizationId, "Germany");
    const aeg = await newKit("AEG");
    const zanussi = await newKit("Zanussi");
    const opened = await service.createWorkflow(
      {
        workspaceId: germany.id,
        name: "Thanks",
        definition: definition([{ id: "a", brandKitId: aeg }]),
      },
      { createdBy: null }
    );

    await deleteBrandKit(organizationId, aeg, zanussi);

    await expect(
      service.updateWorkflow(
        { workflowId: opened.id, workspaceId: germany.id },
        {
          name: "Thanks again",
          definition: opened.definition,
          storedDefinition: opened.definition,
          expectedUpdatedAt: opened.updatedAt,
        }
      )
    ).rejects.toMatchObject({ status: 409 });
    expect(await kitsOf(opened.id)).toEqual({ draft: { a: zanussi }, versions: [] });
  });

  test("narrowing is refused while a workflow of a removed workspace uses the kit", async () => {
    const germany = await newWorkspace(organizationId, "Germany");
    const austria = await newWorkspace(organizationId, "Austria");
    const aeg = await newKit("AEG");
    const workflow = await createWorkflow(austria.id, "Thanks", {
      status: "enabled",
      draft: [{ id: "a", brandKitId: await kitOf(austria.id) }],
      versions: [[{ id: "a", brandKitId: aeg }]],
    });

    const refused = await updateBrandKit({
      organizationId,
      brandKitId: aeg,
      availability: { type: "workspaces", workspaceIds: [germany.id] },
    }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(BrandKitAvailabilityInUseError);
    expect((refused as BrandKitAvailabilityInUseError).usage).toMatchObject({
      surveyCount: 0,
      workflows: [{ id: workflow.id, name: "Thanks", workspaceId: austria.id, workspaceName: "Austria" }],
      workflowCount: 1,
      workspaces: [],
    });
    expect(await getBrandKit(organizationId, aeg)).toMatchObject({ availability: "all" });
    expect(await kitsOf(workflow.id)).toEqual({
      draft: { a: await kitOf(austria.id) },
      versions: [{ a: aeg }],
    });
  });

  test.each([
    { movedTo: "a replacement", withReplacement: true },
    { movedTo: "the workspace's default kit", withReplacement: false },
  ])(
    "a delete that fails after its steps moved to $movedTo leaves them on the kit",
    async ({ withReplacement }) => {
      const germany = await newWorkspace(organizationId, "Germany");
      const aeg = await newKit("AEG");
      const zanussi = await newKit("Zanussi");
      // Archived, so its steps move with or without a replacement and block neither.
      const archived = await createWorkflow(germany.id, "Archived", {
        status: "archived",
        draft: [{ id: "a", brandKitId: aeg }],
        versions: [[{ id: "a", brandKitId: aeg }]],
      });
      // On Germany's kit, but its styling copied AEG's background, whose file isn't in the bucket.
      await prisma.survey.create({
        data: {
          name: "Copied",
          workspaceId: germany.id,
          styling: { background: { bg: `/storage/${aeg}/public/bg.jpg`, bgType: "upload" } },
        },
      });

      await expect(
        deleteBrandKit(organizationId, aeg, withReplacement ? zanussi : undefined)
      ).rejects.toThrow(`Could not read brand kit image ${aeg}/public/bg.jpg`);

      expect(await getBrandKit(organizationId, aeg)).not.toBeNull();
      expect(await kitsOf(archived.id)).toEqual({ draft: { a: aeg }, versions: [{ a: aeg }] });
      expect(await updatedAtOf(archived.id)).toEqual(archived.updatedAt);
    }
  );

  test("a narrowing whose save fails after its steps moved leaves them on the kit", async () => {
    const germany = await newWorkspace(organizationId, "Germany");
    const austria = await newWorkspace(organizationId, "Austria");
    const aeg = await newKit("AEG");
    await newKit("Zanussi");
    const archived = await createWorkflow(austria.id, "Archived in Austria", {
      status: "archived",
      draft: [{ id: "a", brandKitId: aeg }],
      versions: [[{ id: "a", brandKitId: aeg }]],
    });

    // The name is written after the availability, and it is taken.
    await expect(
      updateBrandKit({
        organizationId,
        brandKitId: aeg,
        name: "Zanussi",
        availability: { type: "workspaces", workspaceIds: [germany.id] },
      })
    ).rejects.toBeInstanceOf(BrandKitNameTakenError);

    expect(await getBrandKit(organizationId, aeg)).toMatchObject({ name: "AEG", availability: "all" });
    expect(await kitsOf(archived.id)).toEqual({ draft: { a: aeg }, versions: [{ a: aeg }] });
    expect(await updatedAtOf(archived.id)).toEqual(archived.updatedAt);
  });

  test("a kit only archived workflows and older versions use is narrowed away and deleted; their steps move to their workspace's default kit", async () => {
    const service = createWorkflowsService({
      prisma,
      webhookTokens: { issue: () => ({ hash: "hash", encrypted: "encrypted" }), reveal: () => "token" },
      brandKits: workflowBrandKitStore,
    });
    const germany = await newWorkspace(organizationId, "Germany");
    const austria = await newWorkspace(organizationId, "Austria");
    const germanKit = await kitOf(germany.id);
    const austrianKit = await kitOf(austria.id);
    const aeg = await newKit("AEG");
    const inAustria = await createWorkflow(austria.id, "Archived in Austria", {
      status: "archived",
      draft: [{ id: "a", brandKitId: aeg }],
      versions: [[{ id: "a", brandKitId: aeg }]],
    });
    const older = await createWorkflow(austria.id, "Older version in Austria", {
      status: "enabled",
      draft: [{ id: "a", brandKitId: austrianKit }],
      versions: [[{ id: "a", brandKitId: aeg }], [{ id: "a", brandKitId: austrianKit }]],
    });
    const inGermany = await createWorkflow(germany.id, "Archived in Germany", {
      status: "archived",
      draft: [{ id: "a", brandKitId: aeg }],
    });

    // Narrowed away from Austria: Austria's steps move to Austria's default kit, Germany's stay.
    await updateBrandKit({
      organizationId,
      brandKitId: aeg,
      availability: { type: "workspaces", workspaceIds: [germany.id] },
    });
    expect(await kitsOf(inAustria.id)).toEqual({ draft: { a: austrianKit }, versions: [{ a: austrianKit }] });
    expect(await kitsOf(older.id)).toEqual({
      draft: { a: austrianKit },
      versions: [{ a: austrianKit }, { a: austrianKit }],
    });
    expect(await kitsOf(inGermany.id)).toEqual({ draft: { a: aeg }, versions: [] });

    // Deleted without a replacement: Germany's archived step moves to Germany's default kit.
    await deleteBrandKit(organizationId, aeg);
    expect(await getBrandKit(organizationId, aeg)).toBeNull();
    expect(await kitsOf(inGermany.id)).toEqual({ draft: { a: germanKit }, versions: [] });

    // Restored, the workflow names a kit its workspace can use.
    await service.setStatus({ workflowId: inGermany.id, workspaceId: germany.id }, "draft");
    expect(await kitsOf(inGermany.id)).toEqual({ draft: { a: germanKit }, versions: [] });
  });
});

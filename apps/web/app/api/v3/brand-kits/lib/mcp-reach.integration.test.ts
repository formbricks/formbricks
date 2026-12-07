import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { runRecordingMcpReach, withAuthorizationSurface } from "@/lib/authorization/context";
import { getAuthzedClient } from "@/lib/authzed/client";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { deleteV3BrandKit, getV3BrandKit, listV3BrandKits, patchV3BrandKit } from "./operations";
import type { TV3BrandKitResource } from "./serializers";

/**
 * ENG-7674 against a real PostgreSQL and SpiceDB: what an MCP grant limited to selected workspaces lets its
 * client read of brand kits (ADR-0068). It reads the kits available in its workspaces — those selected for
 * one of them and those available in all workspaces — and of each only what its workspaces reach. It
 * changes no kit: a kit applies across workspaces, so a write needs the grant to reach the organization.
 */

const GRANT_ID = "mcpgrantbrandkitreach0001";
const instance = "/api/mcp";

const seed = async () => {
  const organization = await prisma.organization.create({ data: { name: "Kit Reach Org" } });
  const workspace = (name: string) =>
    prisma.workspace.create({
      data: { name, organizationId: organization.id },
      select: { defaultBrandKitId: true, id: true },
    });
  const inGrant = await workspace("In");
  const outOfGrant = await workspace("Out");
  const owner = await prisma.user.create({ data: { email: "owner@kit-reach.test", name: "Owner" } });
  await prisma.membership.create({
    data: { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
  });

  const everywhere = await prisma.brandKit.create({
    data: { availability: "all", name: "Everywhere", organizationId: organization.id },
  });
  const shared = await prisma.brandKit.create({
    data: { availability: "workspaces", name: "Shared", organizationId: organization.id },
  });
  await prisma.brandKitWorkspace.createMany({
    data: [inGrant.id, outOfGrant.id].map((workspaceId) => ({ brandKitId: shared.id, workspaceId })),
  });
  // The out-of-grant workspace uses the all-workspaces kit: as its default and in one survey.
  await prisma.workspace.update({ where: { id: outOfGrant.id }, data: { defaultBrandKitId: everywhere.id } });
  await prisma.survey.create({
    data: { name: "Out survey", workspaceId: outOfGrant.id, brandKitId: everywhere.id },
  });
  await prisma.survey.create({
    data: { name: "In survey", workspaceId: inGrant.id, brandKitId: everywhere.id },
  });

  const drained = await drainAuthzedOutbox();
  expect(drained).toMatchObject({ deadLettered: 0, failed: 0, status: "drained" });

  // The grant selects only the "In" workspace (`workspace#mcp_grant`, as the grant projection writes it).
  await getAuthzedClient().writeRelationships([
    {
      operation: "touch",
      relationship: {
        relation: "mcp_grant",
        resource: { objectId: inGrant.id, objectType: "workspace" },
        subject: { objectId: GRANT_ID, objectType: "mcp_grant" },
      },
    },
  ]);

  return {
    authentication: {
      user: { id: owner.id, email: "owner@kit-reach.test" },
      expires: "2099-01-01T00:00:00.000Z",
    } as unknown as TV3Authentication,
    everywhere: everywhere.id,
    inGrant,
    organizationId: organization.id,
    otherKit: outOfGrant.defaultBrandKitId,
    outOfGrant,
    ownKit: inGrant.defaultBrandKitId,
    ownerId: owner.id,
    shared: shared.id,
  };
};

type TSeed = Awaited<ReturnType<typeof seed>>;

/** Runs `callback` as an MCP tool call under the workspace-limited grant, reporting its reach. */
const underGrant = <T>(s: TSeed, callback: () => Promise<T>) =>
  withAuthorizationSurface("mcp", () => runRecordingMcpReach(callback), {
    mcpGrant: { id: GRANT_ID, userId: s.ownerId },
  });

const body = async (response: Response) => (await response.json()) as { data: TV3BrandKitResource[] };

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
});

describe("brand kits under an MCP grant limited to selected workspaces (ENG-7674)", () => {
  test("lists the kits available in its workspaces, the all-workspaces kit included", async () => {
    const s = await seed();
    const { result, reach } = await underGrant(s, () =>
      listV3BrandKits({
        organizationId: s.organizationId,
        limit: 25,
        authentication: s.authentication,
        requestId: "r",
        instance,
      })
    );
    expect(result.status).toBe(200);
    expect(reach.confirmed).toBe(true);
    const ids = (await body(result)).data.map((kit) => kit.id).sort();
    expect(ids).toEqual([s.everywhere, s.ownKit, s.shared].sort());
  });

  test("shows of each kit only the workspaces and surveys its workspaces reach", async () => {
    const s = await seed();
    const { result } = await underGrant(s, () =>
      listV3BrandKits({
        organizationId: s.organizationId,
        limit: 25,
        authentication: s.authentication,
        requestId: "r",
        instance,
      })
    );
    const kits = new Map((await body(result)).data.map((kit) => [kit.id, kit]));
    expect(kits.get(s.shared)?.availability).toEqual({ type: "workspaces", workspaceIds: [s.inGrant.id] });
    expect(kits.get(s.everywhere)).toMatchObject({ defaultForWorkspaces: [], surveyCount: 1 });
    expect(kits.get(s.ownKit)?.defaultForWorkspaces.map(({ id }) => id)).toEqual([s.inGrant.id]);
  });

  test("reads an all-workspaces kit by id, and not a kit available only outside its workspaces", async () => {
    const s = await seed();
    const read = (brandKitId: string) =>
      underGrant(s, () =>
        getV3BrandKit({ brandKitId, authentication: s.authentication, requestId: "r", instance })
      );

    const everywhere = await read(s.everywhere);
    expect(everywhere.result.status).toBe(200);
    expect(everywhere.reach.confirmed).toBe(true);

    const other = await read(s.otherKit);
    expect(other.result.status).toBe(404);
    expect(other.reach.denied).toBe(true);
  });

  test("changes no kit, not even one it reads", async () => {
    const s = await seed();
    const patched = await underGrant(s, () =>
      patchV3BrandKit({
        brandKitId: s.everywhere,
        body: { name: "Renamed" },
        authentication: s.authentication,
        requestId: "r",
        instance,
      })
    );
    expect([403, 404]).toContain(patched.result.status);
    expect(patched.reach.denied).toBe(true);
    // Selected for its workspace and one it doesn't reach: `brand_kit#mcp_reach` alone would let it through.
    const patchedShared = await underGrant(s, () =>
      patchV3BrandKit({
        brandKitId: s.shared,
        body: { name: "Renamed" },
        authentication: s.authentication,
        requestId: "r",
        instance,
      })
    );
    expect(patchedShared.result.status).toBe(403);
    expect(patchedShared.reach.denied).toBe(true);
    expect((await prisma.brandKit.findUniqueOrThrow({ where: { id: s.shared } })).name).toBe("Shared");
    const deleted = await underGrant(s, () =>
      deleteV3BrandKit({ brandKitId: s.shared, authentication: s.authentication, requestId: "r", instance })
    );
    expect(deleted.reach.denied).toBe(true);
    expect(await prisma.brandKit.count({ where: { id: { in: [s.everywhere, s.shared] } } })).toBe(2);
    expect((await prisma.brandKit.findUniqueOrThrow({ where: { id: s.everywhere } })).name).toBe(
      "Everywhere"
    );
  });

  test("an organization the grant reaches no workspace of lists nothing", async () => {
    const s = await seed();
    const other = await prisma.organization.create({ data: { name: "Unreached" } });
    await prisma.membership.create({
      data: { accepted: true, organizationId: other.id, role: "owner", userId: s.ownerId },
    });
    await prisma.brandKit.create({ data: { availability: "all", name: "Theirs", organizationId: other.id } });
    await drainAuthzedOutbox();
    const { result, reach } = await underGrant(s, () =>
      listV3BrandKits({
        organizationId: other.id,
        limit: 25,
        authentication: s.authentication,
        requestId: "r",
        instance,
      })
    );
    expect(result.status).toBe(403);
    expect(reach.denied).toBe(true);
  });
});

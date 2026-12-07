import { describe, expect, test, vi } from "vitest";
import { getWorkspaceDefaultBrandKitId, seedContractBrandKits } from "./contract-brand-kits";

const ORGANIZATION_ID = "clctorganization00000001";
const WORKSPACE_ID = "clctworkspace00000000001";
const DEFAULT_KIT_ID = "clctdefaultkit0000000001";

const createClient = () => {
  const upsert = vi.fn((_args: unknown) => Promise.resolve({}));
  const findUniqueOrThrow = vi.fn(() => Promise.resolve({ defaultBrandKitId: DEFAULT_KIT_ID }));
  return {
    client: { brandKit: { upsert }, workspace: { findUniqueOrThrow } } as never,
    upsert,
    findUniqueOrThrow,
  };
};

describe("getWorkspaceDefaultBrandKitId", () => {
  test("answers the workspace's Workspace default kit", async () => {
    const { client, findUniqueOrThrow } = createClient();

    expect(await getWorkspaceDefaultBrandKitId(client, WORKSPACE_ID)).toBe(DEFAULT_KIT_ID);
    expect(findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: WORKSPACE_ID },
      select: { defaultBrandKitId: true },
    });
  });
});

describe("seedContractBrandKits", () => {
  test("creates each disposable kit in the organization, keeps it on a rerun, and answers the read kit", async () => {
    const { client, upsert } = createClient();
    const kits = [
      { id: "clctbrandkitpatch0000001", name: "Contract fixture — brand kit patch" },
      { id: "clctbrandkitdelete000001", name: "Contract fixture — brand kit delete" },
    ];

    const readKitId = await seedContractBrandKits(client, {
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
      kits,
    });

    expect(readKitId).toBe(DEFAULT_KIT_ID);
    expect(upsert.mock.calls.map(([args]) => args)).toEqual(
      kits.map(({ id, name }) => ({
        where: { id },
        update: {},
        create: { id, name, organizationId: ORGANIZATION_ID, styling: { allowStyleOverwrite: true } },
      }))
    );
  });
});

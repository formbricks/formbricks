import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { deleteFilesByPrefix, getFileStream, uploadFileStream } from "@formbricks/storage";
import { duplicateBrandKit } from "./kit-duplicate";
import { BrandKitNotFoundError, BrandKitsPlanRequiredError } from "./kit-errors";

vi.mock("server-only", () => ({}));
vi.mock("@paralleldrive/cuid2", () => ({ createId: () => "clcopy1111111111111111111" }));
vi.mock("@formbricks/storage", () => ({
  deleteFilesByPrefix: vi.fn(),
  getFileStream: vi.fn(),
  uploadFileStream: vi.fn(),
}));
vi.mock("./authorization", () => ({ projectBrandKitsAfterCommit: vi.fn() }));

const ORG = "clorg11111111111111111111";
const KIT = "clkit11111111111111111111";
const COPY = "clcopy1111111111111111111";
const WS = "clws111111111111111111111";

const source = {
  name: "Acme",
  styling: { brandColor: { light: "#000000" }, background: { bg: `/storage/${KIT}/public/bg.jpg` } },
  logo: { url: `/storage/${WS}/public/logo.png` },
  customCss: null,
  faviconUrl: `/storage/${KIT}/public/favicon.ico`,
  linkPreviewImageUrl: null,
  logoPlacement: "topLeft",
  email: { logo: { type: "custom", url: `/storage/${KIT}/public/email.png` }, brand: "#0f766e" },
  availability: "workspaces",
  workspaces: [{ workspaceId: WS }],
};

const tx = {
  $queryRaw: vi.fn(),
  brandKit: { count: vi.fn(), findMany: vi.fn(), create: vi.fn() },
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.brandKit.findFirst.mockResolvedValue(source as never);
  prisma.$transaction.mockImplementation(((fn: (client: typeof tx) => unknown) => fn(tx)) as never);
  tx.$queryRaw.mockResolvedValue([{ id: ORG }]);
  tx.brandKit.count.mockResolvedValue(1);
  tx.brandKit.findMany.mockResolvedValue([{ name: "Acme (copy)" }]);
  tx.brandKit.create.mockResolvedValue({ id: COPY });
  // A fresh stream per read: a stream can only be consumed once.
  vi.mocked(getFileStream).mockImplementation(async () => ({
    ok: true,
    data: { body: new Blob(["x"]).stream(), contentType: "image/png", contentLength: 1 },
  }));
  vi.mocked(uploadFileStream).mockResolvedValue({ ok: true, data: undefined });
  vi.mocked(deleteFilesByPrefix).mockResolvedValue({ ok: true, data: undefined });
});

describe("duplicateBrandKit", () => {
  test("copies the kit's own images under the copy and points the copy at them", async () => {
    await expect(
      duplicateBrandKit({ organizationId: ORG, brandKitId: KIT, isMultipleKitsAllowed: true })
    ).resolves.toEqual({ id: COPY });

    expect(
      vi
        .mocked(uploadFileStream)
        .mock.calls.map(([key]) => key)
        .sort()
    ).toEqual([`${COPY}/public/bg.jpg`, `${COPY}/public/email.png`, `${COPY}/public/favicon.ico`]);
    const { data } = tx.brandKit.create.mock.calls[0][0];
    expect(data).toMatchObject({
      id: COPY,
      name: "Acme (copy 2)",
      faviconUrl: `/storage/${COPY}/public/favicon.ico`,
      styling: { background: { bg: `/storage/${COPY}/public/bg.jpg` } },
      // Filed under the workspace, not the kit: shared, not copied.
      logo: { url: `/storage/${WS}/public/logo.png` },
      email: { logo: { type: "custom", url: `/storage/${COPY}/public/email.png` }, brand: "#0f766e" },
      availability: "workspaces",
      workspaces: { create: [{ workspaceId: WS }] },
    });
  });

  test("refuses a second kit without the plan and removes the copied images", async () => {
    await expect(
      duplicateBrandKit({ organizationId: ORG, brandKitId: KIT, isMultipleKitsAllowed: false })
    ).rejects.toBeInstanceOf(BrandKitsPlanRequiredError);
    expect(tx.brandKit.create).not.toHaveBeenCalled();
    expect(deleteFilesByPrefix).toHaveBeenCalledWith(`${COPY}/`);
  });

  test("fails without copying anything when the kit is not the organization's", async () => {
    prisma.brandKit.findFirst.mockResolvedValue(null);
    await expect(
      duplicateBrandKit({ organizationId: ORG, brandKitId: KIT, isMultipleKitsAllowed: true })
    ).rejects.toBeInstanceOf(BrandKitNotFoundError);
    expect(getFileStream).not.toHaveBeenCalled();
  });

  test("fails and cleans up when an image can't be read", async () => {
    vi.mocked(getFileStream).mockResolvedValue({
      ok: false,
      error: { code: "file_not_found_error" },
    } as never);
    await expect(
      duplicateBrandKit({ organizationId: ORG, brandKitId: KIT, isMultipleKitsAllowed: true })
    ).rejects.toThrow(/Could not read brand kit image/);
    expect(deleteFilesByPrefix).toHaveBeenCalledWith(`${COPY}/`);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

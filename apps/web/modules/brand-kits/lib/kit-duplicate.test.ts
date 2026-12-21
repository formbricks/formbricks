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
  email: {
    logo: { type: "custom", url: `/storage/${KIT}/public/email.png` },
    brand: "#0f766e",
    footer: `<p><a href="https://example.com/storage/${KIT}/public/policy">Policy</a></p>`,
  },
  availability: "workspaces",
  workspaces: [{ workspaceId: WS }],
};

const tx = {
  $queryRaw: vi.fn(),
  brandKit: { count: vi.fn(), findMany: vi.fn(), create: vi.fn() },
  brandKitRetainedFile: { findMany: vi.fn(), createMany: vi.fn() },
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.brandKit.findFirst.mockResolvedValue(source as never);
  prisma.$transaction.mockImplementation(((fn: (client: typeof tx) => unknown) => fn(tx)) as never);
  tx.$queryRaw.mockResolvedValue([{ id: ORG }]);
  tx.brandKit.count.mockResolvedValue(1);
  tx.brandKit.findMany.mockResolvedValue([{ name: "Acme (copy)" }]);
  tx.brandKit.create.mockResolvedValue({ id: COPY });
  tx.brandKitRetainedFile.findMany.mockResolvedValue([]);
  // A fresh stream per read: a stream can only be consumed once.
  vi.mocked(getFileStream).mockImplementation(() =>
    Promise.resolve({
      ok: true,
      data: { body: new Blob(["x"]).stream(), contentType: "image/png", contentLength: 1 },
    })
  );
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
      email: {
        logo: { type: "custom", url: `/storage/${COPY}/public/email.png` },
        brand: "#0f766e",
        // The footer is the user's HTML: kept as written, even where it names the source kit's folder.
        footer: `<p><a href="https://example.com/storage/${KIT}/public/policy">Policy</a></p>`,
      },
      availability: "workspaces",
      workspaces: { create: [{ workspaceId: WS }] },
    });
    expect(tx.brandKitRetainedFile.createMany).not.toHaveBeenCalled();
  });

  test("keeps the source's retained files for the copy, so they stay served once the source is deleted", async () => {
    // The workspace was deleted while the source showed its logo: the file was kept for the source.
    prisma.brandKit.findFirst.mockResolvedValue({
      ...source,
      email: { logo: { type: "custom", url: `/storage/${WS}/public/email-logo.png` } },
    } as never);
    tx.brandKitRetainedFile.findMany.mockResolvedValue([
      { storageKey: `${WS}/public/logo.png` },
      { storageKey: `${WS}/public/email-logo.png` },
    ]);

    await duplicateBrandKit({ organizationId: ORG, brandKitId: KIT, isMultipleKitsAllowed: true });

    expect(tx.brandKitRetainedFile.findMany).toHaveBeenCalledWith({
      where: {
        brandKitId: KIT,
        storageKey: { in: expect.arrayContaining([`${WS}/public/logo.png`, `${WS}/public/email-logo.png`]) },
      },
      select: { storageKey: true },
    });
    expect(tx.brandKitRetainedFile.createMany).toHaveBeenCalledWith({
      data: [
        { storageKey: `${WS}/public/logo.png`, brandKitId: COPY },
        { storageKey: `${WS}/public/email-logo.png`, brandKitId: COPY },
      ],
      skipDuplicates: true,
    });
    // The kit is created first: a retained file row references it.
    expect(tx.brandKit.create.mock.invocationCallOrder[0]).toBeLessThan(
      tx.brandKitRetainedFile.createMany.mock.invocationCallOrder[0]
    );
  });

  test("refuses a second kit without the plan and removes the copied images", async () => {
    await expect(
      duplicateBrandKit({ organizationId: ORG, brandKitId: KIT, isMultipleKitsAllowed: false })
    ).rejects.toBeInstanceOf(BrandKitsPlanRequiredError);
    expect(tx.brandKit.create).not.toHaveBeenCalled();
    expect(deleteFilesByPrefix).toHaveBeenCalledWith(`${COPY}/`);
  });

  test("refuses the copy when the source is deleted after it was read, before anything is created", async () => {
    // The source's workspaces are locked first; then the source kit's row: gone, so its retained files may be.
    tx.$queryRaw.mockResolvedValueOnce([{ id: WS }]).mockResolvedValueOnce([]);
    await expect(
      duplicateBrandKit({ organizationId: ORG, brandKitId: KIT, isMultipleKitsAllowed: true })
    ).rejects.toBeInstanceOf(BrandKitNotFoundError);
    const locks = tx.$queryRaw.mock.calls.map(([strings]) => (strings as TemplateStringsArray).join("?"));
    // Workspaces before the kit, as a workspace delete takes them (FOR UPDATE, then the orphaned kit); key
    // share only, so a kit delete that moves workspace defaults isn't blocked. Then the kit, before the
    // organization, in the order a kit delete takes its locks.
    expect(locks[0]).toContain('FROM "Workspace"');
    expect(locks[0]).toContain("FOR KEY SHARE");
    expect(locks[1]).toContain('FROM "BrandKit"');
    expect(locks[1]).toContain("FOR SHARE");
    expect(tx.brandKit.create).not.toHaveBeenCalled();
    expect(deleteFilesByPrefix).toHaveBeenCalledWith(`${COPY}/`);
  });

  test("locks the workspaces whose storage holds its shared images, also with no workspace links", async () => {
    // Available everywhere, so linked to no workspace, but its email logo lives under another workspace's
    // folder: a delete of that workspace retains the file for the kits showing it, so the copy must not
    // slip between that delete reading the kits and committing.
    const OTHER_WS = "clws222222222222222222222";
    prisma.brandKit.findFirst.mockResolvedValue({
      ...source,
      logo: null,
      availability: "all",
      workspaces: [],
      email: { logo: { type: "custom", url: `/storage/${OTHER_WS}/public/email-logo.png` } },
    } as never);

    await duplicateBrandKit({ organizationId: ORG, brandKitId: KIT, isMultipleKitsAllowed: true });

    const [strings, ...values] = tx.$queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    // The query text with its nested fragments (the legacy-folder match is one); a fragment's text and
    // values are getters, which JSON leaves out.
    const toText = (value: unknown): string =>
      typeof value === "object" && value !== null && "sql" in value && "values" in value
        ? `${String(value.sql)} ${JSON.stringify(value.values)}`
        : JSON.stringify(value);
    const sql = [strings.join("?"), ...values.map(toText)].join(" ");
    expect(sql).toContain('FROM "Workspace"');
    expect(sql).toContain('"legacyEnvironmentId"');
    expect(sql).toContain(OTHER_WS);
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

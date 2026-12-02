import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { deleteFile, deleteFilesByPrefix } from "@formbricks/storage";
import {
  brandKitImageKeys,
  deleteBrandKitFilesBestEffort,
  findForeignKitImageField,
  isBrandKitImageFile,
  isBrandKitStorageId,
  readKitReferencedKeys,
  selectUnreferencedLegacyKitKeys,
} from "./kit-storage";

vi.mock("@formbricks/storage", () => ({ deleteFile: vi.fn(), deleteFilesByPrefix: vi.fn() }));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn() } }));

const KIT = "clkit11111111111111111111";
const WS = "clws111111111111111111111";
const ENV = "clenv11111111111111111111";

const kit = (overrides: Partial<Parameters<typeof brandKitImageKeys>[0]> = {}) => ({
  logo: null,
  faviconUrl: null,
  linkPreviewImageUrl: null,
  styling: {},
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(deleteFile).mockResolvedValue({ ok: true, data: undefined });
  vi.mocked(deleteFilesByPrefix).mockResolvedValue({ ok: true, data: undefined });
});

describe("brandKitImageKeys", () => {
  test("names the stored key of every public file the kit shows: logo, favicon, preview image, background", () => {
    expect(
      brandKitImageKeys(
        kit({
          logo: { url: `https://app.example.com/storage/${WS}/public/my%20logo.png` },
          faviconUrl: `/storage/${KIT}/public/favicon.ico`,
          linkPreviewImageUrl: `/storage/${KIT}/public/preview.png`,
          styling: { background: { bg: `/storage/${ENV}/public/bg.jpg`, bgType: "upload" } },
        })
      )
    ).toEqual(
      new Set([
        `${WS}/public/my logo.png`,
        `${KIT}/public/favicon.ico`,
        `${KIT}/public/preview.png`,
        `${ENV}/public/bg.jpg`,
      ])
    );
  });

  test("ignores private files, other URLs and names that don't decode", () => {
    expect(
      brandKitImageKeys(
        kit({
          logo: { url: `/storage/${WS}/private/x.png` },
          faviconUrl: "https://cdn.example.com/favicon.ico",
          linkPreviewImageUrl: `/storage/${WS}/public/bad%E0.png`,
          styling: { background: { bg: "#ffffff" } },
        })
      )
    ).toEqual(new Set());
  });
});

describe("findForeignKitImageField", () => {
  const stored = kit({
    logo: { url: `/storage/${WS}/public/logo.png` },
    styling: { background: { bg: `/storage/${ENV}/public/bg.jpg`, bgType: "upload" } },
  });

  test("allows the kit's own uploads, http(s) URLs, removals and images the kit already shows", () => {
    expect(
      findForeignKitImageField(KIT, stored, {
        logo: { url: `https://app.example.com/storage/${KIT}/public/new.png` },
        faviconUrl: "https://cdn.example.com/favicon.ico",
        linkPreviewImageUrl: null,
        styling: { background: { bg: `/storage/${ENV}/public/bg.jpg`, bgType: "upload" } },
      })
    ).toBeNull();
    expect(
      findForeignKitImageField(KIT, stored, { logo: { url: `/storage/${WS}/public/logo.png` } })
    ).toBeNull();
    expect(findForeignKitImageField(KIT, stored, {})).toBeNull();
  });

  test("names the first field with a new file under another storage folder, or a private one", () => {
    expect(findForeignKitImageField(KIT, stored, { faviconUrl: `/storage/${WS}/public/favicon.ico` })).toBe(
      "faviconUrl"
    );
    expect(
      findForeignKitImageField(KIT, stored, {
        styling: { background: { bg: `/storage/${WS}/public/logo.png`, bgType: "upload" } },
      })
    ).toBeNull();
    expect(
      findForeignKitImageField(KIT, stored, {
        styling: { background: { bg: `/storage/${WS}/public/other.jpg`, bgType: "upload" } },
      })
    ).toBe("styling");
    expect(findForeignKitImageField(KIT, stored, { logo: { url: `/storage/${KIT}/private/x.png` } })).toBe(
      "logo"
    );
    expect(
      findForeignKitImageField(KIT, stored, { linkPreviewImageUrl: `/storage/${WS}/public/bad%E0.png` })
    ).toBe("linkPreviewImageUrl");
  });
});

describe("readKitReferencedKeys", () => {
  test("keeps only keys under the asked storage folders", async () => {
    prisma.$queryRaw.mockResolvedValue([
      kit({ logo: { url: `/storage/${WS}/public/logo.png` }, faviconUrl: `/storage/${KIT}/public/f.ico` }),
    ]);

    expect(await readKitReferencedKeys(prisma, { storageIds: [WS], organizationId: "org" })).toEqual(
      new Set([`${WS}/public/logo.png`])
    );
  });

  test("asks nothing for no storage folder", async () => {
    expect(await readKitReferencedKeys(prisma, { storageIds: [] })).toEqual(new Set());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("selectUnreferencedLegacyKitKeys", () => {
  const deleted = kit({
    logo: { url: `/storage/${WS}/public/logo.png` },
    faviconUrl: `/storage/${KIT}/public/f.ico`,
    styling: { background: { bg: `/storage/${WS}/public/bg.png` } },
  });

  test("selects the deleted kit's workspace-filed images nothing else shows; the kit's own folder goes anyway", async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([]) // other kits
      .mockResolvedValueOnce([{ value: [null, {}] }]); // the workspace and its surveys

    expect(
      await selectUnreferencedLegacyKitKeys(prisma, { organizationId: "org", brandKitId: KIT, kit: deleted })
    ).toEqual([`${WS}/public/logo.png`, `${WS}/public/bg.png`]);
  });

  test("keeps an image another kit or the workspace itself still shows", async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([kit({ logo: { url: `/storage/${WS}/public/logo.png` } })])
      .mockResolvedValueOnce([{ value: { background: { bg: `/storage/${WS}/public/bg.png` } } }]);

    expect(
      await selectUnreferencedLegacyKitKeys(prisma, { organizationId: "org", brandKitId: KIT, kit: deleted })
    ).toEqual([]);
  });

  test("reads nothing for a kit whose images are all filed under it", async () => {
    expect(
      await selectUnreferencedLegacyKitKeys(prisma, {
        organizationId: "org",
        brandKitId: KIT,
        kit: kit({ faviconUrl: `/storage/${KIT}/public/f.ico` }),
      })
    ).toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("isBrandKitImageFile", () => {
  test("is true only for the exact file a kit shows", async () => {
    prisma.$queryRaw.mockResolvedValue([kit({ logo: { url: `/storage/${WS}/public/logo.png` } })]);

    expect(await isBrandKitImageFile(WS, "logo.png")).toBe(true);
    expect(await isBrandKitImageFile(WS, "other.png")).toBe(false);
  });
});

describe("deleteBrandKitFilesBestEffort", () => {
  test("deletes the kit's folder and the given workspace-filed images", async () => {
    await deleteBrandKitFilesBestEffort(KIT, [`${WS}/public/logo.png`]);

    expect(deleteFilesByPrefix).toHaveBeenCalledWith(`${KIT}/`);
    expect(deleteFile).toHaveBeenCalledWith(`${WS}/public/logo.png`);
  });

  test("never throws on a storage failure", async () => {
    vi.mocked(deleteFile).mockRejectedValue(new Error("s3 down"));

    await expect(deleteBrandKitFilesBestEffort(KIT, [`${WS}/public/logo.png`])).resolves.toBeUndefined();
  });

  test("logs a delete the storage refused, never throwing", async () => {
    const error = { code: "unknown", message: "s3 refused" } as const;
    vi.mocked(deleteFilesByPrefix).mockResolvedValue({ ok: false, error } as never);

    await expect(deleteBrandKitFilesBestEffort(KIT)).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      { error, brandKitId: KIT },
      "Could not delete a brand kit's images"
    );
  });
});

describe("isBrandKitStorageId", () => {
  test("is true only for a storage id that names a kit", async () => {
    prisma.brandKit.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    expect(await isBrandKitStorageId(KIT)).toBe(true);
    expect(await isBrandKitStorageId(WS)).toBe(false);
  });
});

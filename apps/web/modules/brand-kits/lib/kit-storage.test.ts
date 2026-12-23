import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { logger } from "@formbricks/logger";
import { deleteFile, deleteFilesByPrefix, getFileStream, uploadFileStream } from "@formbricks/storage";
import {
  brandKitImageKeys,
  deleteBrandKitFilesBestEffort,
  findUnplaceableKitImageField,
  isBrandKitImageFile,
  isBrandKitStorageId,
  kitImageStorageIds,
  lockKitImageWorkspaces,
  moveKitFilesToSurveys,
  readKitReferencedKeys,
  retainKitReferencedFiles,
  selectUnreferencedLegacyKitKeys,
} from "./kit-storage";

vi.mock("@formbricks/storage", () => ({
  deleteFile: vi.fn(),
  deleteFilesByPrefix: vi.fn(),
  getFileStream: vi.fn(),
  uploadFileStream: vi.fn(),
}));
vi.mock("@formbricks/logger", () => ({ logger: { error: vi.fn() } }));

const KIT = "clkit11111111111111111111";
const WS = "clws111111111111111111111";
const ENV = "clenv11111111111111111111";

const kit = (overrides: Partial<Parameters<typeof brandKitImageKeys>[0]> = {}) => ({
  logo: null,
  faviconUrl: null,
  linkPreviewImageUrl: null,
  styling: {},
  email: null,
  ...overrides,
});

const emailLogo = (url: string) => ({ logo: { type: "custom", url } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(deleteFile).mockResolvedValue({ ok: true, data: undefined });
  vi.mocked(deleteFilesByPrefix).mockResolvedValue({ ok: true, data: undefined });
  vi.mocked(getFileStream).mockImplementation(() =>
    Promise.resolve({ ok: true, data: { body: new ReadableStream(), contentType: "image/png" } } as never)
  );
  vi.mocked(uploadFileStream).mockResolvedValue({ ok: true, data: undefined } as never);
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

  test("names the email style's own logo, and nothing else of the email style", () => {
    expect(brandKitImageKeys(kit({ email: emailLogo(`/storage/${WS}/public/email.png`) }))).toEqual(
      new Set([`${WS}/public/email.png`])
    );
    // A footer is text, even one that reads like a storage path.
    expect(
      brandKitImageKeys(
        kit({ email: { logo: { type: "none" }, footer: `/storage/${WS}/public/footer.png` } })
      )
    ).toEqual(new Set());
  });
});

describe("kitImageStorageIds", () => {
  test("names the storage folders a save's images use other than the kit's own, sorted and once", () => {
    expect(
      kitImageStorageIds(KIT, {
        logo: { url: `https://app.example.com/storage/${WS}/public/logo.png` },
        faviconUrl: `/storage/${KIT}/public/favicon.ico`,
        linkPreviewImageUrl: "https://cdn.example.com/preview.png",
        styling: {
          background: { bg: `/storage/${ENV}/private/bg.jpg` },
          other: `/storage/${WS}/public/x.png`,
        },
      })
    ).toEqual([ENV, WS].sort());
    expect(kitImageStorageIds(KIT, {})).toEqual([]);
  });

  test("names the folder of a new email logo", () => {
    expect(kitImageStorageIds(KIT, { email: emailLogo(`/storage/${WS}/public/email.png`) })).toEqual([WS]);
    expect(kitImageStorageIds(KIT, { email: { footer: `/storage/${WS}/public/x.png` } })).toEqual([]);
  });
});

describe("lockKitImageWorkspaces", () => {
  test("locks the organization's workspaces filed under the folders and answers their ids and environment ids", async () => {
    prisma.$queryRaw.mockResolvedValue([
      { id: WS, legacyEnvironmentId: ENV },
      { id: "clws222222222222222222222", legacyEnvironmentId: null },
    ]);

    expect(await lockKitImageWorkspaces(prisma, "org", [ENV, "clws222222222222222222222"])).toEqual(
      new Set([WS, ENV, "clws222222222222222222222"])
    );
    const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
    expect((strings as unknown as string[]).join("?")).toContain("FOR KEY SHARE");
    expect(values).toContain("org");
  });

  test("locks nothing for a save naming no other folder", async () => {
    expect(await lockKitImageWorkspaces(prisma, "org", [])).toEqual(new Set());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("findUnplaceableKitImageField", () => {
  const stored = kit({
    logo: { url: `/storage/${WS}/public/logo.png` },
    styling: { background: { bg: `/storage/${ENV}/public/bg.jpg`, bgType: "upload" } },
  });
  const LOCKED = new Set(["clws222222222222222222222"]);

  test("allows http(s) URLs, removals, the kit's own uploads, locked workspaces' files and images the kit shows", () => {
    expect(
      findUnplaceableKitImageField(
        KIT,
        stored,
        {
          logo: { url: `https://app.example.com/storage/${KIT}/public/new.png` },
          faviconUrl: "https://cdn.example.com/favicon.ico",
          linkPreviewImageUrl: `/storage/clws222222222222222222222/public/preview.png`,
          styling: { background: { bg: `/storage/${ENV}/public/bg.jpg`, bgType: "upload" } },
        },
        LOCKED
      )
    ).toBeNull();
    expect(
      findUnplaceableKitImageField(
        KIT,
        stored,
        { logo: { url: `/storage/${WS}/public/logo.png` } },
        new Set()
      )
    ).toBeNull();
    expect(findUnplaceableKitImageField(KIT, stored, { faviconUrl: null }, new Set())).toBeNull();
  });

  test("names the first field with a new file of no locked workspace, a private file, or a name that does not decode", () => {
    expect(
      findUnplaceableKitImageField(KIT, stored, { faviconUrl: `/storage/${WS}/public/favicon.ico` }, LOCKED)
    ).toBe("faviconUrl");
    expect(
      findUnplaceableKitImageField(
        KIT,
        stored,
        { styling: { background: { bg: `/storage/${WS}/public/other.jpg`, bgType: "upload" } } },
        LOCKED
      )
    ).toBe("styling");
    expect(
      findUnplaceableKitImageField(KIT, stored, { logo: { url: `/storage/${KIT}/private/x.png` } }, LOCKED)
    ).toBe("logo");
    expect(
      findUnplaceableKitImageField(
        KIT,
        stored,
        { linkPreviewImageUrl: `/storage/clws222222222222222222222/public/bad%E0.png` },
        LOCKED
      )
    ).toBe("linkPreviewImageUrl");
  });

  test("checks an email logo like the kit's other images", () => {
    const withEmailLogo = kit({ email: emailLogo(`/storage/${ENV}/public/email.png`) });
    expect(
      findUnplaceableKitImageField(
        KIT,
        stored,
        { email: emailLogo(`/storage/${WS}/public/other.png`) },
        LOCKED
      )
    ).toBe("email");
    expect(
      findUnplaceableKitImageField(KIT, stored, { email: emailLogo(`/storage/${KIT}/private/x.png`) }, LOCKED)
    ).toBe("email");
    // The email logo the kit already shows, its own uploads, a locked workspace's file, other logo states.
    for (const email of [
      emailLogo(`/storage/${ENV}/public/email.png`),
      emailLogo(`/storage/${KIT}/public/email.png`),
      emailLogo("/storage/clws222222222222222222222/public/email.png"),
      emailLogo("https://cdn.example.com/email.png"),
      { logo: { type: "none" } },
      { footer: `/storage/${WS}/private/x.png` },
      null,
    ]) {
      expect(findUnplaceableKitImageField(KIT, withEmailLogo, { email }, LOCKED)).toBeNull();
    }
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
    expect(await readKitReferencedKeys(prisma, { storageIds: [], organizationId: "org" })).toEqual(new Set());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("retainKitReferencedFiles", () => {
  test("records each kept file for every kit that shows it, and answers the kept keys", async () => {
    prisma.$queryRaw.mockResolvedValue([
      { id: KIT, ...kit({ logo: { url: `/storage/${WS}/public/logo.png` } }) },
      { id: "clkit22222222222222222222", ...kit({ faviconUrl: `/storage/${WS}/public/logo.png` }) },
    ]);

    expect(await retainKitReferencedFiles(prisma, { storageIds: [WS], organizationId: "org" })).toEqual(
      new Set([`${WS}/public/logo.png`])
    );
    expect(prisma.brandKitRetainedFile.createMany).toHaveBeenCalledWith({
      data: [
        { storageKey: `${WS}/public/logo.png`, brandKitId: KIT },
        { storageKey: `${WS}/public/logo.png`, brandKitId: "clkit22222222222222222222" },
      ],
      skipDuplicates: true,
    });
  });

  test("writes nothing when no kit shows a file of the workspace", async () => {
    prisma.$queryRaw.mockResolvedValue([]);

    expect(await retainKitReferencedFiles(prisma, { storageIds: [WS], organizationId: "org" })).toEqual(
      new Set()
    );
    expect(prisma.brandKitRetainedFile.createMany).not.toHaveBeenCalled();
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

  // CodeRabbit 4765585411: a survey copied into another workspace keeps its styling unchanged, so its
  // background can still name the source workspace's file; the second query reads the organization's
  // surveys, not only the storage workspace's.
  test("keeps an image a survey anywhere in the organization still shows, in one organization-scoped read", async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ value: { background: { bg: `/storage/${WS}/public/bg.png` } } }]);

    expect(
      await selectUnreferencedLegacyKitKeys(prisma, { organizationId: "org", brandKitId: KIT, kit: deleted })
    ).toEqual([`${WS}/public/logo.png`]);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    const [, [strings, ...values]] = prisma.$queryRaw.mock.calls;
    const surveyPart = (strings as unknown as string[]).join("?").split("UNION ALL")[1];
    expect(surveyPart).toContain('w."organizationId" = ?');
    expect(surveyPart).not.toContain('w."id" = ?');
    expect(values).toContain("org");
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
  // CodeRabbit 4765585404: a lookup by the retained file's key (its primary key), not a scan of every kit.
  test("is true only for a retained file one of its kits still shows, read by key", async () => {
    prisma.brandKitRetainedFile.findMany.mockResolvedValue([
      { brandKit: kit({ logo: { url: `/storage/${WS}/public/old.png` } }) },
      { brandKit: kit({ logo: { url: `/storage/${WS}/public/logo.png` } }) },
    ] as never);

    expect(await isBrandKitImageFile(WS, "logo.png")).toBe(true);
    expect(prisma.brandKitRetainedFile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { storageKey: `${WS}/public/logo.png` } })
    );
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  test("is false for a file no kit retains, or one its kits no longer show", async () => {
    prisma.brandKitRetainedFile.findMany.mockResolvedValueOnce([]);
    expect(await isBrandKitImageFile(WS, "other.png")).toBe(false);

    prisma.brandKitRetainedFile.findMany.mockResolvedValueOnce([{ brandKit: kit() }] as never);
    expect(await isBrandKitImageFile(WS, "logo.png")).toBe(false);
  });

  test("serves a retained file a kit shows as its email logo", async () => {
    prisma.brandKitRetainedFile.findMany.mockResolvedValue([
      { brandKit: kit({ email: emailLogo(`/storage/${WS}/public/email.png`) }) },
    ] as never);

    expect(await isBrandKitImageFile(WS, "email.png")).toBe(true);
    expect(prisma.brandKitRetainedFile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: { brandKit: { select: expect.objectContaining({ email: true }) } },
      })
    );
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

describe("moveKitFilesToSurveys", () => {
  const styling = {
    background: { bgType: "image", bg: `/storage/${KIT}/public/bg--fid--1.png` },
    cardBackgroundColor: { light: "#fff" },
  };

  test("copies a survey's kit-filed background under its workspace and points the survey at the copy", async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ id: "s1", workspaceId: WS, styling }]);

    await moveKitFilesToSurveys(prisma, { organizationId: "org", brandKitId: KIT });

    expect(getFileStream).toHaveBeenCalledWith(`${KIT}/public/bg--fid--1.png`);
    expect(uploadFileStream).toHaveBeenCalledWith(`${WS}/public/bg--fid--1.png`, expect.anything(), {
      contentType: "image/png",
    });
    expect(prisma.survey.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: {
        styling: {
          ...styling,
          background: { bgType: "image", bg: `/storage/${WS}/public/bg--fid--1.png` },
        },
      },
    });
  });

  test("reads only the organization's surveys that mention the kit's folder", async () => {
    prisma.$queryRaw.mockResolvedValueOnce([]);

    await moveKitFilesToSurveys(prisma, { organizationId: "org", brandKitId: KIT });

    const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
    expect((strings as unknown as string[]).join("?")).toContain('w."organizationId" = ?');
    expect(values).toEqual(["org", `%/storage/${KIT}/public/%`]);
    expect(prisma.survey.update).not.toHaveBeenCalled();
    expect(uploadFileStream).not.toHaveBeenCalled();
  });

  test("fails, so the delete rolls back, when a file can't be copied", async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ id: "s1", workspaceId: WS, styling }]);
    vi.mocked(getFileStream).mockResolvedValueOnce({ ok: false, error: { code: "not_found" } } as never);

    await expect(moveKitFilesToSurveys(prisma, { organizationId: "org", brandKitId: KIT })).rejects.toThrow(
      "Could not read brand kit image"
    );
    expect(prisma.survey.update).not.toHaveBeenCalled();
  });
});

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import { DELETE, GET } from "./route";

const mocks = vi.hoisted(() => ({
  applyRateLimit: vi.fn(),
  authorizePrivateDownload: vi.fn(),
  deleteFile: vi.fn(),
  getErrorResponseFromStorageError: vi.fn(),
  getFileStreamForDownload: vi.fn(),
  getSession: vi.fn(),
  logFileDeletion: vi.fn(),
  resolveClientApiIds: vi.fn(),
  isBrandKitStorageId: vi.fn(),
  isBrandKitImageFile: vi.fn(),
  constants: { ENVOY_RATE_LIMITING_ENABLED: true },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/constants", () => mocks.constants);
vi.mock("@/app/storage/[workspaceId]/[accessType]/[...filePath]/lib/auth", () => ({
  authorizePrivateDownload: mocks.authorizePrivateDownload,
}));
vi.mock("./lib/audit-logs", () => ({ logFileDeletion: mocks.logFileDeletion }));
vi.mock("@/lib/utils/resolve-client-id", () => ({ resolveClientApiIds: mocks.resolveClientApiIds }));
vi.mock("@/modules/brand-kits/lib/kit-storage", () => ({
  isBrandKitStorageId: mocks.isBrandKitStorageId,
  isBrandKitImageFile: mocks.isBrandKitImageFile,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/core/rate-limit/rate-limit-configs", () => ({
  rateLimitConfigs: { storage: { delete: {} } },
}));
vi.mock("@/modules/storage/service", () => ({
  deleteFile: mocks.deleteFile,
  getFileStreamForDownload: mocks.getFileStreamForDownload,
}));
vi.mock("@/modules/storage/utils", () => ({
  getErrorResponseFromStorageError: mocks.getErrorResponseFromStorageError,
}));

const WORKSPACE_ID = "ws-1";

const request = new NextRequest(`http://localhost/storage/${WORKSPACE_ID}/private/file`);

// The router has decoded each segment once by the time the handler sees `filePath`.
const params = (filePath: string[], accessType = "private") => ({
  params: Promise.resolve({ workspaceId: WORKSPACE_ID, accessType, filePath }),
});

// Stored names that a second decode would break: a literal `%20`, and a bare `%` that does not decode at all.
const NAMES_WITH_PERCENT: [string, string][] = [
  ["a literal %20", "Test%20tiara--fid--abc.png"],
  ["a bare %", "100%--fid--abc.png"],
];

describe("storage route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveClientApiIds.mockResolvedValue({ workspaceId: WORKSPACE_ID });
    mocks.authorizePrivateDownload.mockResolvedValue({
      ok: true,
      data: { authType: "session", userId: "user-1" },
    });
    mocks.getSession.mockResolvedValue({ user: { id: "user-1" } });
    mocks.applyRateLimit.mockResolvedValue(undefined);
    mocks.deleteFile.mockResolvedValue({ ok: true, data: undefined });
    mocks.getFileStreamForDownload.mockResolvedValue({
      ok: true,
      data: { body: new ReadableStream(), contentType: "image/png", contentLength: 1 },
    });
  });

  // Regression (ENG-3077, ENG-6887): the router decodes the param once and objects are stored under that
  // name, so the handler must pass it on untouched. A second decode here turned `Test%20tiara` into
  // `Test tiara` and made `100%` throw, so these files could be neither downloaded nor deleted.
  describe.each(NAMES_WITH_PERCENT)("a file name with %s", (_label, fileName) => {
    test("DELETE removes the object under the name as given", async () => {
      const response = await DELETE(request, params([fileName]));

      expect(response.status).toBe(200);
      expect(mocks.deleteFile).toHaveBeenCalledWith(WORKSPACE_ID, "private", fileName, WORKSPACE_ID);
    });

    test("GET reads the object under the name as given", async () => {
      const response = await GET(request, params([fileName]));

      expect(response.status).toBe(200);
      expect(mocks.getFileStreamForDownload).toHaveBeenCalledWith(
        fileName,
        WORKSPACE_ID,
        "private",
        WORKSPACE_ID
      );
    });
  });

  test("DELETE joins nested segments without decoding them", async () => {
    await DELETE(request, params(["surveys", "survey-1", "elements", "el-1", "100%--fid--abc.png"]));

    expect(mocks.deleteFile).toHaveBeenCalledWith(
      WORKSPACE_ID,
      "private",
      "surveys/survey-1/elements/el-1/100%--fid--abc.png",
      WORKSPACE_ID
    );
  });

  test("DELETE hands the access check the same segments it deletes", async () => {
    const filePath = ["surveys", "survey-1", "elements", "el-1", "100%--fid--abc.png"];

    await DELETE(request, params(filePath));

    expect(mocks.authorizePrivateDownload).toHaveBeenCalledWith(request, WORKSPACE_ID, "DELETE", filePath);
  });

  // Envoy limits an API-key DELETE only by its `x-api-key` header (ENG-8025): any other API-key DELETE is
  // counted by the app, against the key.
  describe("an API-key DELETE", () => {
    const deleteWith = (headers: Record<string, string>) =>
      DELETE(
        new NextRequest(`http://localhost/storage/${WORKSPACE_ID}/private/file`, {
          method: "DELETE",
          headers,
        }),
        params(["file--fid--abc.png"])
      );

    beforeEach(() => {
      mocks.getSession.mockResolvedValue(null);
      mocks.authorizePrivateDownload.mockResolvedValue({
        ok: true,
        data: { authType: "apiKey", apiKeyId: "api-key-1" },
      });
      mocks.constants.ENVOY_RATE_LIMITING_ENABLED = true;
    });

    test("leaves the limit to Envoy when the key came in x-api-key", async () => {
      const response = await deleteWith({ "x-api-key": "fbk_test" });

      expect(response.status).toBe(200);
      expect(mocks.applyRateLimit).not.toHaveBeenCalled();
    });

    test("is limited by the app when the key came as a Bearer token", async () => {
      mocks.applyRateLimit.mockRejectedValue(new TooManyRequestsError("Rate limit exceeded"));

      const response = await deleteWith({ authorization: "Bearer fbk_test" });

      expect(response.status).toBe(429);
      expect(mocks.applyRateLimit).toHaveBeenCalledWith(expect.anything(), "api-key-1");
      expect(mocks.deleteFile).not.toHaveBeenCalled();
    });

    test("is limited by the app when Envoy is not deployed", async () => {
      mocks.constants.ENVOY_RATE_LIMITING_ENABLED = false;

      await deleteWith({ "x-api-key": "fbk_test" });

      expect(mocks.applyRateLimit).toHaveBeenCalledWith(expect.anything(), "api-key-1");
    });
  });

  test("DELETE reports a storage failure through the shared error response", async () => {
    mocks.deleteFile.mockResolvedValue({ ok: false, error: { code: "file_not_found_error" } });
    mocks.getErrorResponseFromStorageError.mockReturnValue(new Response(null, { status: 404 }));

    const response = await DELETE(request, params(["missing--fid--abc.png"]));

    expect(response.status).toBe(404);
    expect(mocks.logFileDeletion).toHaveBeenCalledWith(
      expect.objectContaining({ failureReason: "file_not_found_error" })
    );
  });

  // Regression (ENG-7108): the stored Content-Type came from the uploader, and browsers read
  // `image/png;,text/html` as HTML, so an uploaded ".png" ran script on the app origin.
  describe("served Content-Type", () => {
    test.each(["private", "public"])(
      "GET serves a %s file by its extension, never by the type stored with it",
      async (accessType) => {
        mocks.getFileStreamForDownload.mockResolvedValue({
          ok: true,
          data: { body: new ReadableStream(), contentType: "image/png;,text/html", contentLength: 1 },
        });

        const response = await GET(request, params(["evil--fid--1.png"], accessType));

        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toBe("image/png");
        expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      }
    );

    test.each([
      ["report--fid--1.PDF", "application/pdf"],
      ["notes--fid--1.txt", "text/plain"],
      ["legacy--fid--1.svg", "application/octet-stream"],
    ])("GET serves %s as %s", async (fileName, expected) => {
      const response = await GET(request, params([fileName]));

      expect(response.headers.get("Content-Type")).toBe(expected);
    });
  });

  describe("attachment export archives", () => {
    test.each([
      ["by path segments", ["surveys", "srv1", "exports", "exp1.zip"]],
      ["percent-encoded into one segment", ["surveys%2Fsrv1%2Fexports%2Fexp1.zip"]],
    ])("GET refuses an archive %s", async (_label, filePath) => {
      const response = await GET(request, params(filePath));

      expect(response.status).toBe(404);
      // Refused before any lookup: the only way to an archive is the audited, requester-scoped route.
      expect(mocks.authorizePrivateDownload).not.toHaveBeenCalled();
      expect(mocks.getFileStreamForDownload).not.toHaveBeenCalled();
    });

    test("GET still serves a survey's uploaded files", async () => {
      const response = await GET(
        request,
        params(["surveys", "srv1", "elements", "el1", "photo--fid--1.jpg"])
      );

      expect(response.status).toBe(200);
      expect(mocks.getFileStreamForDownload).toHaveBeenCalled();
    });
  });

  // Decision 4: a kit's images are filed under the kit, not a workspace (review fix 7).
  describe("a brand kit's images", () => {
    const KIT_ID = "clkit11111111111111111111";
    const kitParams = (accessType: string) => ({
      params: Promise.resolve({ workspaceId: KIT_ID, accessType, filePath: ["logo--fid--1.png"] }),
    });

    beforeEach(() => {
      mocks.resolveClientApiIds.mockResolvedValue(null);
      mocks.isBrandKitStorageId.mockResolvedValue(true);
    });

    test("GET serves a public image filed under a kit", async () => {
      const response = await GET(request, kitParams("public"));

      expect(response.status).toBe(200);
      expect(mocks.getFileStreamForDownload).toHaveBeenCalledWith("logo--fid--1.png", KIT_ID, "public");
    });

    test("GET serves nothing private under a kit, and nothing under an unknown id", async () => {
      expect((await GET(request, kitParams("private"))).status).toBe(404);

      mocks.isBrandKitStorageId.mockResolvedValue(false);
      mocks.isBrandKitImageFile.mockResolvedValue(false);
      expect((await GET(request, kitParams("public"))).status).toBe(404);
      expect(mocks.getFileStreamForDownload).not.toHaveBeenCalled();
    });

    test("GET serves a deleted workspace's file that a surviving kit still shows, and only that file", async () => {
      mocks.isBrandKitStorageId.mockResolvedValue(false);
      mocks.isBrandKitImageFile.mockResolvedValue(true);

      expect((await GET(request, kitParams("public"))).status).toBe(200);
      expect(mocks.isBrandKitImageFile).toHaveBeenCalledWith(KIT_ID, "logo--fid--1.png");
      expect(mocks.getFileStreamForDownload).toHaveBeenCalledWith("logo--fid--1.png", KIT_ID, "public");
    });

    test("GET answers a kit image storage can't read with the shared storage error response", async () => {
      const storageError = { code: "file_not_found_error" };
      mocks.getFileStreamForDownload.mockResolvedValue({ ok: false, error: storageError });
      mocks.getErrorResponseFromStorageError.mockReturnValue(new Response(null, { status: 404 }));

      expect((await GET(request, kitParams("public"))).status).toBe(404);
      expect(mocks.getErrorResponseFromStorageError).toHaveBeenCalledWith(storageError, {
        fileName: "logo--fid--1.png",
      });
    });

    test("DELETE removes nothing under a kit: a kit's images go with the kit", async () => {
      const response = await DELETE(request, kitParams("public"));

      expect(response.status).toBe(404);
      expect(mocks.deleteFile).not.toHaveBeenCalled();
    });
  });
});

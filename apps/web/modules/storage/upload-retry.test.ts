import jwt from "jsonwebtoken";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StorageErrorCode, getSignedUploadUrl } from "@formbricks/storage";
import { getSignedUrlForUpload } from "./service";

vi.mock("@/lib/constants", async (importOriginal: () => Promise<typeof import("@/lib/constants")>) => ({
  ...(await importOriginal()),
  AUTH_SECRET: "upload-identity-test-secret",
}));
vi.mock(
  "@formbricks/storage",
  async (importOriginal: () => Promise<typeof import("@formbricks/storage")>) => ({
    ...(await importOriginal()),
    getSignedUploadUrl: vi.fn(async (name: string, _type: string, path: string) => ({
      ok: true as const,
      data: { signedUrl: "https://storage.test/upload", presignedFields: { key: `${path}/${name}` } },
    })),
  })
);
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());
const scope = ["surveys", "survey", "elements", "photo", "optimized-v1"];
const sign = (token?: string, path = scope, name = "photo.jpg", workspace = "ws") =>
  getSignedUrlForUpload(name, workspace, "private", 1024, path, { token });
const signedData = async (result: ReturnType<typeof sign>) => {
  const signed = await result;
  if (!signed.ok) throw new Error("Signing failed");
  return signed.data;
};

test("renewing a timed-out job's policy targets the same object; new selections remain distinct", async () => {
  const first = await signedData(sign());
  expect(first.uploadToken).toEqual(expect.any(String));
  const retry = await signedData(sign(first.uploadToken));
  expect(retry.fileUrl).toBe(first.fileUrl);
  expect(retry.uploadToken).toBe(first.uploadToken);
  const calls = vi.mocked(getSignedUploadUrl).mock.calls;
  expect(calls[1][0]).toBe(calls[0][0]);
  expect((await signedData(sign())).fileUrl).not.toBe(first.fileUrl);
  const legacyA = await signedData(getSignedUrlForUpload("photo.jpg", "ws", "private", 1024, scope));
  expect(
    (await signedData(getSignedUrlForUpload("photo.jpg", "ws", "private", 1024, scope))).fileUrl
  ).not.toBe(legacyA.fileUrl);
});

test("a retry capability cannot name another file, workspace, survey, element or output namespace", async () => {
  const first = await signedData(sign());
  vi.mocked(getSignedUploadUrl).mockClear();
  for (const changed of [
    sign(first.uploadToken, scope, "other.jpg"),
    sign(first.uploadToken, scope, "photo.jpg", "other-workspace"),
    sign(first.uploadToken, ["surveys", "other-survey", "elements", "photo", "optimized-v1"]),
    sign(first.uploadToken, ["surveys", "survey", "elements", "other-element", "optimized-v1"]),
    sign(first.uploadToken, scope.slice(0, -1)),
  ])
    expect(await changed).toEqual({ ok: false, error: { code: StorageErrorCode.InvalidInput } });
  expect(getSignedUploadUrl).not.toHaveBeenCalled();
});

test("invalid, wrong-purpose, unsigned and expired tokens never allocate a fresh object", async () => {
  vi.useFakeTimers();
  const first = await signedData(sign());
  if (!first.uploadToken) throw new Error("Missing retry token");
  const payload = jwt.decode(first.uploadToken);
  if (!payload || typeof payload === "string") throw new Error("Invalid token fixture");
  const wrongAlgorithm = jwt.sign(payload, "upload-identity-test-secret", { algorithm: "HS384" });
  const unsigned = jwt.sign(payload, null, { algorithm: "none" });
  const wrongSecret = jwt.sign(payload, "different-secret");
  const wrongPurpose = jwt.sign(
    {
      purpose: "different",
      fileId: "00000000-0000-4000-8000-000000000000",
      scope: JSON.stringify(["ws/private/" + scope.join("/"), "photo.jpg"]),
    },
    "upload-identity-test-secret",
    { expiresIn: "1d" }
  );
  vi.mocked(getSignedUploadUrl).mockClear();
  for (const token of [
    "invalid",
    "x".repeat(4097),
    first.uploadToken + "x",
    wrongPurpose,
    wrongAlgorithm,
    unsigned,
    wrongSecret,
  ]) {
    expect(await sign(token)).toEqual({ ok: false, error: { code: StorageErrorCode.InvalidInput } });
  }
  vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
  expect(await sign(first.uploadToken)).toEqual({
    ok: false,
    error: { code: StorageErrorCode.InvalidInput },
  });
  expect(getSignedUploadUrl).not.toHaveBeenCalled();
});

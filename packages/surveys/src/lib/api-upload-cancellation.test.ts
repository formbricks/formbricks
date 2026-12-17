import { afterEach, expect, test, vi } from "vitest";
import { ApiClient } from "./api-client";

afterEach(() => vi.unstubAllGlobals());

test("cancellation spans both requests and the retry token is retained before storage starts", async () => {
  const retry: { token?: string } = {};
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input) => {
    if (input === "https://app.example/api/v1/client/workspace/storage")
      return Response.json({
        data: {
          signedUrl: "https://storage.example/upload",
          fileUrl: "https://storage.example/photo.jpg",
          presignedFields: { key: "photo.jpg" },
          uploadToken: "server-issued-token",
        },
      });
    expect(retry.token).toBe("server-issued-token");
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  const client = new ApiClient({ appUrl: "https://app.example", workspaceId: "workspace" });
  const file = { name: "photo.jpg", type: "image/jpeg", base64: "data:image/jpeg;base64,AQ==" };
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await client.uploadFile(file, { optimizedPhoto: true }, controller.signal, retry)).toBe(
      "https://storage.example/photo.jpg"
    );
  }
  expect(fetch).toHaveBeenCalledTimes(4);
  for (const [, options] of fetch.mock.calls) expect(options?.signal).toBe(controller.signal);
  const payload = (index: number) => {
    const body = fetch.mock.calls[index][1]?.body;
    if (typeof body !== "string") throw new Error("Expected JSON signing request");
    return JSON.parse(body);
  };
  expect(payload(0)).toEqual({
    fileName: "photo.jpg",
    fileType: "image/jpeg",
    optimizedPhoto: true,
    retryUpload: true,
  });
  expect(payload(2)).toEqual({ ...payload(0), uploadToken: "server-issued-token" });
});

test("a backend without retry support cannot start an untracked storage write", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json({
      data: {
        signedUrl: "https://storage.example/upload",
        fileUrl: "https://storage.example/photo.jpg",
        presignedFields: { key: "photo.jpg" },
      },
    })
  );
  vi.stubGlobal("fetch", fetch);
  const client = new ApiClient({ appUrl: "https://app.example", workspaceId: "workspace" });
  await expect(
    client.uploadFile(
      { name: "photo.jpg", type: "image/jpeg", base64: "data:image/jpeg;base64,AQ==" },
      {},
      undefined,
      {}
    )
  ).rejects.toThrow("Upload retry capability missing");
  expect(fetch).toHaveBeenCalledTimes(1);
});

import { afterEach, expect, test, vi } from "vitest";
import { ApiClient } from "./api-client";

afterEach(() => vi.unstubAllGlobals());

test("the queue's cancellation signal reaches signing and storage without entering the request body", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({
        data: {
          signedUrl: "https://storage.example/upload",
          fileUrl: "https://storage.example/photo.jpg",
          presignedFields: { key: "photo.jpg" },
        },
      })
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  const client = new ApiClient({ appUrl: "https://app.example", workspaceId: "workspace" });
  const result = await client.uploadFile(
    { name: "photo.jpg", type: "image/jpeg", base64: "data:image/jpeg;base64,AQ==" },
    { optimizedPhoto: true },
    controller.signal
  );
  expect(result).toBe("https://storage.example/photo.jpg");
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const [, options] of fetch.mock.calls) expect(options?.signal).toBe(controller.signal);
  const body = fetch.mock.calls[0][1]?.body;
  if (typeof body !== "string") throw new Error("Expected a JSON signing request");
  expect(JSON.parse(body)).toEqual({
    fileName: "photo.jpg",
    fileType: "image/jpeg",
    optimizedPhoto: true,
  });
});

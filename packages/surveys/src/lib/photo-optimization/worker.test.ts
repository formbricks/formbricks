import { readFile } from "node:fs/promises";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const startWorker = async (decoderUrl?: string) => {
  vi.stubGlobal("__FB_PHOTO_DECODER_URL__", decoderUrl);
  // Stop at the script-loading boundary, before any decoder or pixel allocation.
  const importScripts = vi.fn(() => {
    throw new Error("Stopped before decoder execution");
  });
  const postMessage = vi.fn();
  vi.stubGlobal("importScripts", importScripts);
  vi.stubGlobal("postMessage", postMessage);
  vi.stubGlobal("OffscreenCanvas", vi.fn());
  vi.stubGlobal("createImageBitmap", vi.fn());
  vi.stubGlobal("onmessage", null);
  await import("./worker");
  const bytes = await readFile(
    new URL(
      "../../../../../apps/web/app/api/internal/heic-conversions/lib/fixtures/tiny.heic",
      import.meta.url
    )
  );
  const file = new File([new Uint8Array(bytes)], "camera.heic", { type: "image/heic" });
  const worker = globalThis as unknown as { onmessage(event: MessageEvent): void };
  worker.onmessage(
    new MessageEvent("message", {
      data: { file, maxBytes: 1024, decoderUrl: "https://attacker.invalid/decoder.js" },
    })
  );
  return { importScripts, postMessage };
};

test("a photo message cannot override the decoder chosen by the bootstrap", async () => {
  const trusted = "https://formbricks.example/js/fb-photo-heic-pinned.js";
  const { importScripts, postMessage } = await startWorker(trusted);
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ error: "invalid" }));
  expect(importScripts).toHaveBeenCalledExactlyOnceWith(trusted);
});

test("a missing bootstrap configuration refuses the photo without loading a message-supplied script", async () => {
  const { importScripts, postMessage } = await startWorker();
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ error: "unsupported" }));
  expect(importScripts).not.toHaveBeenCalled();
});

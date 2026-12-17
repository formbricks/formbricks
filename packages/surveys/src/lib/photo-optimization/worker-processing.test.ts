import { readFile } from "node:fs/promises";
import { afterEach, expect, test, vi } from "vitest";
import { jpegEnvelope, tinyPng } from "./__fixtures__/image-envelopes";
import { PHOTO_LIMITS } from "./limits";

type Reply = { blob: Blob } | { error: string };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

// Only browser graphics and the external decoder are replaced. The worker's parsing,
// resource guards, metadata writer, output selection and cleanup are the production code.
const harness = () => {
  const options = {
    alpha: 255,
    width: 4000,
    height: 3000,
    missingContext: false,
    wrongType: false,
    empty: false,
    encoderFailure: false,
    primary: true,
    displayFailure: false,
    heicWidth: 16,
    heicHeight: 16,
    missingModule: false,
  };
  const close = vi.fn();
  class Bitmap {
    width = options.width;
    height = options.height;
    close = close;
  }
  const encode = vi.fn(async ({ type }: { type: string; quality?: number }) => {
    if (options.encoderFailure) throw new Error("Device encoder failed");
    return new Blob(options.empty ? [] : [type === "image/png" ? tinyPng() : jpegEnvelope()], {
      type: options.wrongType ? "image/webp" : type,
    });
  });
  const context = {
    imageSmoothingQuality: "low",
    drawImage: vi.fn(),
    putImageData: vi.fn(),
    createImageData: vi.fn(() => ({ data: new Uint8ClampedArray(4) })),
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([20, 40, 60, options.alpha]) })),
  };
  const canvases: Canvas[] = [];
  class Canvas {
    constructor(
      public width: number,
      public height: number
    ) {
      canvases.push(this);
    }
    getContext() {
      return options.missingContext ? null : context;
    }
    convertToBlob = encode;
  }
  const image = {
    get_width: () => options.heicWidth,
    get_height: () => options.heicHeight,
    is_primary: () => options.primary,
    free: vi.fn(),
    display: (pixels: unknown, callback: (result: unknown) => void) =>
      callback(options.displayFailure ? null : pixels),
  };
  const images = [image];
  const decoderContext = {};
  const freeContext = vi.fn();
  class Decoder {
    decoder = decoderContext;
    decode() {
      return images;
    }
  }
  const bitmap = vi.fn(async () => new Bitmap());
  const post = vi.fn<(reply: Reply) => void>();
  const loadScript = vi.fn();
  vi.stubGlobal("ImageBitmap", Bitmap);
  vi.stubGlobal("OffscreenCanvas", Canvas);
  vi.stubGlobal("createImageBitmap", bitmap);
  vi.stubGlobal("postMessage", post);
  vi.stubGlobal("onmessage", null);
  vi.stubGlobal("importScripts", loadScript);
  vi.stubGlobal("__FB_PHOTO_DECODER_URL__", "https://app.example/js/pinned-heic.js");
  vi.stubGlobal("libheif", () =>
    options.missingModule ? undefined : { HeifDecoder: Decoder, heif_context_free: freeContext }
  );
  const send = async (
    file = new File([jpegEnvelope()], "photo.jpg"),
    maxBytes: number = PHOTO_LIMITS.outputBytes
  ): Promise<Reply> => {
    await import("./worker");
    const worker = globalThis as unknown as { onmessage(event: MessageEvent): void };
    worker.onmessage(new MessageEvent("message", { data: { file, maxBytes } }));
    await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
    return post.mock.calls[0][0];
  };
  return {
    options,
    close,
    encode,
    context,
    canvases,
    image,
    images,
    decoderContext,
    freeContext,
    bitmap,
    loadScript,
    send,
  };
};
const heicFile = async () =>
  new File(
    [
      new Uint8Array(
        await readFile(
          new URL(
            "../../../../../apps/web/app/api/internal/heic-conversions/lib/fixtures/tiny.heic",
            import.meta.url
          )
        )
      ),
    ],
    "photo.heic",
    { type: "image/heic" }
  );

test.each([
  [255, "image/jpeg"],
  [254, "image/png"],
  [0, "image/png"],
] as const)("alpha %s chooses %s, applies the resize profile and closes the bitmap", async (alpha, type) => {
  const h = harness();
  h.options.alpha = alpha;
  const reply = await h.send();
  if (!("blob" in reply)) throw new Error("Expected an optimized photo");
  expect(reply.blob.type).toBe(type);
  expect(h.canvases).toEqual([expect.objectContaining({ width: 2560, height: 1920 })]);
  expect(h.bitmap).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), { imageOrientation: "from-image" });
  expect(h.encode).toHaveBeenCalledExactlyOnceWith({ type, quality: PHOTO_LIMITS.jpegQuality });
  expect(h.context.drawImage).toHaveBeenCalledExactlyOnceWith(
    await h.bitmap.mock.results[0].value,
    0,
    0,
    2560,
    1920
  );
  expect(h.context.imageSmoothingQuality).toBe("high");
  expect(await reply.blob.text()).not.toContain("secret");
  expect(h.close).toHaveBeenCalledOnce();
  expect(h.loadScript).not.toHaveBeenCalled();
});

test.each(["wrongType", "empty", "encoderFailure"] as const)(
  "%s refuses encoder output and closes its source",
  async (flag) => {
    const h = harness();
    h.options[flag] = true;
    expect(await h.send()).toEqual({ error: "invalid" });
    expect(h.close).toHaveBeenCalledOnce();
  }
);
test("a final-byte limit fails the photo and still closes its source", async () => {
  const h = harness();
  expect(await h.send(undefined, 1)).toEqual({ error: "output_limit" });
  expect(h.close).toHaveBeenCalledOnce();
});
test("decoded dimensions are checked again before allocating an output canvas", async () => {
  const h = harness();
  h.options.width = 8001;
  h.options.height = 8000;
  expect(await h.send()).toEqual({ error: "source_limit" });
  expect(h.canvases).toHaveLength(0);
  expect(h.close).toHaveBeenCalledOnce();
});
test("a missing canvas implementation fails before decoding", async () => {
  const h = harness();
  vi.stubGlobal("OffscreenCanvas", undefined);
  expect(await h.send()).toEqual({ error: "unsupported" });
  expect(h.bitmap).not.toHaveBeenCalled();
});
test("a missing drawing context fails without retaining a bitmap", async () => {
  const h = harness();
  h.options.missingContext = true;
  expect(await h.send()).toEqual({ error: "unsupported" });
  expect(h.close).toHaveBeenCalledOnce();
});
test("an oversized source is refused before reading or decoding it", async () => {
  const h = harness();
  const file = new File([jpegEnvelope()], "photo.jpg");
  Object.defineProperty(file, "size", { value: PHOTO_LIMITS.sourceBytes + 1 });
  const read = vi.spyOn(file, "arrayBuffer");
  expect(await h.send(file)).toEqual({ error: "source_limit" });
  expect(read).not.toHaveBeenCalled();
});
test("HEIC frees decoder allocations and releases its source canvas after encoding", async () => {
  const h = harness();
  const reply = await h.send(await heicFile());
  expect(reply).toEqual({ blob: expect.any(Blob) });
  expect(h.loadScript).toHaveBeenCalledExactlyOnceWith("https://app.example/js/pinned-heic.js");
  expect(h.image.free).toHaveBeenCalledOnce();
  expect(h.freeContext).toHaveBeenCalledExactlyOnceWith(h.decoderContext);
  expect(h.canvases[0]).toMatchObject({ width: 1, height: 1 });
});
test.each(["multiple", "non-primary", "display", "dimensions", "module"] as const)(
  "HEIC %s failure never returns a source fallback",
  async (failure) => {
    const h = harness();
    if (failure === "multiple") h.images.push({ ...h.image, free: vi.fn() });
    if (failure === "non-primary") h.options.primary = false;
    if (failure === "display") h.options.displayFailure = true;
    if (failure === "dimensions") h.options.heicWidth = 65535;
    if (failure === "module") h.options.missingModule = true;
    const expected =
      failure === "display" ? "invalid" : failure === "dimensions" ? "source_limit" : "unsupported";
    expect(await h.send(await heicFile())).toEqual({ error: expected });
    for (const image of h.images) expect(image.free).toHaveBeenCalledTimes(failure === "module" ? 0 : 1);
    expect(h.freeContext).toHaveBeenCalledTimes(failure === "module" ? 0 : 1);
  }
);

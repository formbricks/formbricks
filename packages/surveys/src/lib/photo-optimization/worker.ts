import { assertHeicOrientation, readPhotoMetadata } from "./capture-time";
import { inspectPhoto } from "./image-header";
import { PHOTO_LIMITS, PhotoOptimizationError, checkPhotoDimensions, getPhotoOutputSize } from "./limits";
import { writeOutputMetadata } from "./output-metadata";

interface HeifImage {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  display(data: ImageData, callback: (result: ImageData | null) => void): void;
  free(): void;
}
interface HeifDecoder {
  decoder: unknown;
  decode(bytes: Uint8Array): HeifImage[];
}
interface HeifModule {
  HeifDecoder: new () => HeifDecoder;
  heif_context_free(context: unknown): void;
}
interface PhotoRequest {
  file: File;
  maxBytes: number;
}
interface PhotoWorker {
  readonly __FB_PHOTO_DECODER_URL__?: string;
  libheif?: () => HeifModule;
  importScripts(url: string): void;
  onmessage: ((event: MessageEvent<PhotoRequest>) => void) | null;
  postMessage(message: { blob: Blob } | { error: string }): void;
}
const scope = globalThis as unknown as PhotoWorker;
// Script selection belongs to the immutable bootstrap, never to a photo message.
const decoderUrl = scope.__FB_PHOTO_DECODER_URL__;

const decodeHeic = async (bytes: Uint8Array): Promise<OffscreenCanvas> => {
  if (!decoderUrl) throw new PhotoOptimizationError("unsupported");
  scope.importScripts(decoderUrl);
  const module = scope.libheif?.();
  if (!module) throw new PhotoOptimizationError("unsupported");
  const decoder = new module.HeifDecoder();
  let images: HeifImage[] = [];
  try {
    images = decoder.decode(bytes);
    // A still image may have auxiliary thumbnails, but multiple top-level images are ambiguous.
    if (images.length !== 1 || !images[0].is_primary()) throw new PhotoOptimizationError("unsupported");
    const image = images[0];
    const width = image.get_width();
    const height = image.get_height();
    checkPhotoDimensions(width, height);
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) throw new PhotoOptimizationError("unsupported");
    const pixels = context.createImageData(width, height);
    await new Promise<void>((resolve, reject) =>
      image.display(pixels, (result) => {
        if (!result) {
          reject(new PhotoOptimizationError("invalid"));
          return;
        }
        context.putImageData(result, 0, 0);
        resolve();
      })
    );
    // libheif applies the HEIF container's rotation/mirroring while decoding.
    return canvas;
  } finally {
    images.forEach((image) => image.free());
    if (decoder.decoder) module.heif_context_free(decoder.decoder);
  }
};

const processPhoto = async ({ file, maxBytes }: PhotoRequest): Promise<Blob> => {
  if (file.size > PHOTO_LIMITS.sourceBytes) throw new PhotoOptimizationError("source_limit");
  if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    throw new PhotoOptimizationError("unsupported");
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const format = inspectPhoto(bytes);
  const metadata = await readPhotoMetadata(buffer);
  if (format === "heic") assertHeicOrientation(metadata);
  const source =
    format === "heic"
      ? await decodeHeic(bytes)
      : await createImageBitmap(new Blob([buffer]), { imageOrientation: "from-image" });
  try {
    const { width, height } = getPhotoOutputSize(source.width, source.height);
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true, colorSpace: "srgb" });
    if (!context) throw new PhotoOptimizationError("unsupported");
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    let transparent = false;
    for (let offset = 3; offset < pixels.length; offset += 4) {
      if (pixels[offset] !== 255) {
        transparent = true;
        break;
      }
    }
    const type = transparent ? "image/png" : "image/jpeg";
    const encoded = await canvas.convertToBlob({ type, quality: PHOTO_LIMITS.jpegQuality });
    if (encoded.type !== type || encoded.size === 0) throw new PhotoOptimizationError("invalid");
    const output = writeOutputMetadata(new Uint8Array(await encoded.arrayBuffer()), type, metadata.time);
    if (output.length > Math.min(maxBytes, PHOTO_LIMITS.outputBytes))
      throw new PhotoOptimizationError("output_limit");
    return new Blob([output], { type });
  } finally {
    if (source instanceof ImageBitmap) source.close();
    else {
      source.width = 1;
      source.height = 1;
    }
  }
};

scope.onmessage = (event) => {
  void processPhoto(event.data).then(
    (blob) => scope.postMessage({ blob }),
    (error: unknown) =>
      scope.postMessage({ error: error instanceof PhotoOptimizationError ? error.code : "invalid" })
  );
};

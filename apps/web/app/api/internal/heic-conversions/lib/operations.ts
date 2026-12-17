import "server-only";
import { logger } from "@formbricks/logger";
import { problemUnprocessableContent, successResponse } from "@/app/api/v3/lib/response";
import { HEIC_CONVERSION_MAX_PIXELS } from "@/lib/constants";
import { loggableError } from "@/lib/utils/loggable-error";
import type { THeicConversionBody } from "../schemas";
import { serializeHeicConversion } from "../serializers";
import { HEIC_CONVERSION_JPEG_QUALITY } from "./constants";

/**
 * `POST /api/internal/heic-conversions`: turn an iPhone photo (HEIC) into a JPEG the browser can show and
 * upload. Nothing is stored and nothing is read but the image, so any signed-in user may convert.
 */
export async function convertHeicToJpegOperation({
  body,
  requestId,
  instance,
}: {
  body: THeicConversionBody;
  requestId: string;
  instance?: string;
}): Promise<Response> {
  // Loaded on first use: the decoder is large and only this route needs it.
  const [{ default: convert }, { default: decode }] = await Promise.all([
    import("heic-convert"),
    import("heic-decode"),
  ]);
  const buffer = Buffer.from(body.image, "base64");

  let jpeg: ArrayBuffer;
  try {
    // all() reads image handles and dimensions; pixels are only allocated by an image's decode().
    const images = await decode.all({ buffer });
    try {
      // heic-convert converts the first image, so inspect the same one, including for multi-image HEICs.
      const image = images[0];
      if (
        !image ||
        !Number.isSafeInteger(image.width) ||
        !Number.isSafeInteger(image.height) ||
        image.width <= 0 ||
        image.height <= 0
      ) {
        throw new TypeError("Invalid HEIC image dimensions");
      }
      if (image.width * image.height > HEIC_CONVERSION_MAX_PIXELS) {
        return problemUnprocessableContent(
          requestId,
          `The image exceeds the ${HEIC_CONVERSION_MAX_PIXELS / 1_000_000} megapixel conversion limit.`,
          { instance }
        );
      }
    } finally {
      // Free the metadata handles even on refusal, before convert creates its own decoder context.
      images.dispose();
    }

    jpeg = await convert({
      // `heic-decode` reads the bytes by index, so it needs a typed array; `@types/heic-convert` says
      // ArrayBufferLike, which a bare ArrayBuffer satisfies and the decoder then rejects.
      buffer: buffer as unknown as ArrayBufferLike,
      format: "JPEG",
      quality: HEIC_CONVERSION_JPEG_QUALITY,
    });
  } catch (error) {
    logger.withContext({ requestId }).warn(loggableError(error), "HEIC conversion failed");
    return problemUnprocessableContent(requestId, "The image is not a HEIC image that can be converted.", {
      instance,
    });
  }

  return successResponse(serializeHeicConversion(jpeg), { requestId });
}

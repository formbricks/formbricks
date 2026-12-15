import { PHOTO_LIMITS, PhotoOptimizationError } from "./limits";

/** ExifReader skips rejected blocks, so retain exhaustion outside its swallowed promise. */
export const createMetadataDecompressor = () => {
  let exceeded = false;
  return {
    options: {
      maxDecompressedSize: PHOTO_LIMITS.metadataBytes,
      // ExifReader serializes these calls and supplies the remaining aggregate budget plus one byte.
      deflate: async (data: Uint8Array, { maxOutputLength }: { maxOutputLength: number }) => {
        if (exceeded) throw new PhotoOptimizationError("source_limit");
        const stream = new Blob([new Uint8Array(data)])
          .stream()
          .pipeThrough(new DecompressionStream("deflate"));
        const reader = stream.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total >= maxOutputLength) {
              exceeded = true;
              await reader.cancel();
              throw new PhotoOptimizationError("source_limit");
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        const output = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          output.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return output;
      },
    },
    assertWithinBudget: () => {
      if (exceeded) throw new PhotoOptimizationError("source_limit");
    },
  };
};

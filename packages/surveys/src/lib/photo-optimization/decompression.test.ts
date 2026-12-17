import { crc32, deflateSync } from "node:zlib";
import { afterEach, expect, test, vi } from "vitest";
import { readPhotoMetadata } from "./capture-time";
import { PHOTO_LIMITS } from "./limits";

afterEach(() => vi.restoreAllMocks());

const compressedPng = (...lengths: number[]): ArrayBuffer => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
    "base64"
  );
  const chunks = lengths.map((length, index) => {
    const data = Buffer.concat([Buffer.from(`Comment${index}\0\0`), deflateSync(Buffer.alloc(length, "a"))]);
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length);
    chunk.write("zTXt", 4);
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    return chunk;
  });
  return new Uint8Array(Buffer.concat([png.subarray(0, 33), ...chunks, png.subarray(33)])).buffer;
};

test("metadata at the exact decompression budget remains readable", async () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await readPhotoMetadata(compressedPng(PHOTO_LIMITS.metadataBytes));
  expect(warning).not.toHaveBeenCalled();
});

test.each([
  [PHOTO_LIMITS.metadataBytes + 1],
  [PHOTO_LIMITS.metadataBytes / 2, PHOTO_LIMITS.metadataBytes / 2 + 1],
])("metadata exceeding the aggregate decompression budget is refused: %j", async (...lengths) => {
  await expect(readPhotoMetadata(compressedPng(...lengths))).rejects.toThrow("source_limit");
});

test("a refused read cannot poison a concurrent or later photo's budget", async () => {
  const results = await Promise.allSettled([
    readPhotoMetadata(compressedPng(PHOTO_LIMITS.metadataBytes + 1)),
    readPhotoMetadata(compressedPng(PHOTO_LIMITS.metadataBytes)),
  ]);
  expect(results[0]).toMatchObject({ status: "rejected", reason: { code: "source_limit" } });
  expect(results[1].status).toBe("fulfilled");
  await expect(readPhotoMetadata(compressedPng(PHOTO_LIMITS.metadataBytes))).resolves.toBeDefined();
});

test("exhaustion prevents inflation of later compressed blocks", async () => {
  const NativeStream = globalThis.DecompressionStream;
  const stream = vi.spyOn(globalThis, "DecompressionStream").mockImplementation(function (format) {
    return new NativeStream(format);
  });
  await expect(
    readPhotoMetadata(compressedPng(PHOTO_LIMITS.metadataBytes + 1, PHOTO_LIMITS.metadataBytes + 1))
  ).rejects.toThrow("source_limit");
  expect(stream).toHaveBeenCalledTimes(1);
});

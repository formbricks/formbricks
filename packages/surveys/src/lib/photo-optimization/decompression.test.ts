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

test("both metadata passes cap inflated PNG text at the feature's metadata budget", async () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await readPhotoMetadata(compressedPng(PHOTO_LIMITS.metadataBytes));
  expect(warning).not.toHaveBeenCalled();
  for (const lengths of [
    [PHOTO_LIMITS.metadataBytes + 1],
    [PHOTO_LIMITS.metadataBytes / 2, PHOTO_LIMITS.metadataBytes / 2 + 1],
  ]) {
    warning.mockClear();
    await readPhotoMetadata(compressedPng(...lengths));
    expect(warning).toHaveBeenCalledTimes(2);
    for (const [message] of warning.mock.calls) expect(message).toContain(String(PHOTO_LIMITS.metadataBytes));
  }
});

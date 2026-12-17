import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { convertHeicToJpegOperation } from "./operations";

describe("HEIC conversion with the real decoder and encoder", () => {
  test("converts a small HEIC fixture into a readable JPEG", async () => {
    const image = await readFile(new URL("./fixtures/tiny.heic", import.meta.url));

    const response = await convertHeicToJpegOperation({
      body: { image: image.toString("base64") },
      requestId: "heic-fixture-test",
    });

    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.contentType).toBe("image/jpeg");
    const jpeg = Buffer.from(data.image, "base64");
    expect(await sharp(jpeg).metadata()).toMatchObject({ format: "jpeg", width: 16, height: 16 });
  });
});

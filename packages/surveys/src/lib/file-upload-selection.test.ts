import { describe, expect, test, vi } from "vitest";
import { prepareFilesForUpload } from "./file-upload-selection";

type TOptimize = Parameters<typeof prepareFilesForUpload>[2];

const MB = 1024 * 1024;

/** A file that reports `size` bytes without holding them, so a 12 MB photo costs nothing. */
const sizedFile = (name: string, size: number): File => {
  const file = new File(["x"], name);
  Object.defineProperty(file, "size", { value: size });
  return file;
};

describe("prepareFilesForUpload", () => {
  test("checks the max file size on the optimized photo, so a big photo that shrinks uploads", async () => {
    const source = sizedFile("IMG_0042.heic", 12 * MB);
    const optimized = sizedFile("IMG_0042.jpg", 1.5 * MB);
    const optimize = vi.fn<TOptimize>(() => Promise.resolve([optimized]));

    const result = await prepareFilesForUpload([source], { maxSizeInMB: 5, optimizePhotos: true }, optimize);

    expect(optimize).toHaveBeenCalledWith([source]);
    expect(result).toEqual({
      filesToUpload: [optimized],
      noValidType: false,
      sizeRejectedFiles: [],
      duplicateFiles: [],
    });
  });

  test("rejects a photo that stays over the max file size, by the name it would upload under", async () => {
    const fallback = sizedFile("IMG_0042.jpg", 12 * MB);
    const optimize = vi.fn<TOptimize>(() => Promise.resolve([fallback]));

    const result = await prepareFilesForUpload(
      [sizedFile("IMG_0042.jpg", 12 * MB)],
      { maxSizeInMB: 5, optimizePhotos: true },
      optimize
    );

    expect(result).toEqual({
      filesToUpload: [],
      noValidType: false,
      sizeRejectedFiles: ["IMG_0042.jpg"],
      duplicateFiles: [],
    });
  });

  test("optimizes only the files that pass the file type check", async () => {
    const photo = sizedFile("photo.jpg", MB);
    const optimize = vi.fn<TOptimize>((files: File[]) => Promise.resolve(files));

    const result = await prepareFilesForUpload(
      [photo, sizedFile("notes.pdf", MB)],
      { allowedFileExtensions: ["jpg"], optimizePhotos: true },
      optimize
    );

    expect(optimize).toHaveBeenCalledWith([photo]);
    expect(result.filesToUpload).toEqual([photo]);
  });

  test("reports when no file has an allowed type, without optimizing anything", async () => {
    const optimize = vi.fn<TOptimize>((files: File[]) => Promise.resolve(files));

    const result = await prepareFilesForUpload(
      [sizedFile("notes.pdf", MB)],
      { allowedFileExtensions: ["jpg"], optimizePhotos: true },
      optimize
    );

    expect(result).toEqual({
      filesToUpload: [],
      noValidType: true,
      sizeRejectedFiles: [],
      duplicateFiles: [],
    });
    expect(optimize).not.toHaveBeenCalled();
  });

  test.each([undefined, false])(
    "with the toggle %s, checks the originals as today",
    async (optimizePhotos) => {
      const big = sizedFile("big.jpg", 12 * MB);
      const small = sizedFile("small.jpg", MB);
      const optimize = vi.fn<TOptimize>((files: File[]) => Promise.resolve(files));

      const result = await prepareFilesForUpload([big, small], { maxSizeInMB: 5, optimizePhotos }, optimize);

      expect(optimize).not.toHaveBeenCalled();
      expect(result).toEqual({
        filesToUpload: [small],
        noValidType: false,
        sizeRejectedFiles: ["big.jpg"],
        duplicateFiles: [],
      });
    }
  );

  test("leaves out a photo whose optimized name is already uploaded, like IMG_1.heic next to IMG_1.jpg", async () => {
    const optimized = sizedFile("IMG_1.jpg", MB);
    const other = sizedFile("IMG_2.jpg", MB);
    const optimize = vi.fn<TOptimize>(() => Promise.resolve([optimized, other]));

    const result = await prepareFilesForUpload(
      [sizedFile("IMG_1.heic", 3 * MB), sizedFile("IMG_2.heic", 3 * MB)],
      { optimizePhotos: true },
      optimize,
      ["img_1.JPG"]
    );

    expect(result).toEqual({
      filesToUpload: [other],
      noValidType: false,
      sizeRejectedFiles: [],
      duplicateFiles: ["IMG_1.jpg"],
    });
  });

  test("leaves out a second photo that optimizing gives the same name, like photo.jpg and photo.webp", async () => {
    const fromJpeg = sizedFile("photo.jpg", MB);
    const fromWebp = sizedFile("photo.jpg", MB);
    const optimize = vi.fn<TOptimize>(() => Promise.resolve([fromJpeg, fromWebp]));

    const result = await prepareFilesForUpload(
      [sizedFile("photo.jpg", 3 * MB), sizedFile("photo.webp", 3 * MB)],
      { optimizePhotos: true },
      optimize
    );

    expect(result).toEqual({
      filesToUpload: [fromJpeg],
      noValidType: false,
      sizeRejectedFiles: [],
      duplicateFiles: ["photo.jpg"],
    });
  });

  test("lets a photo that fits take a name an oversized file in the same selection would have had", async () => {
    const tooBig = sizedFile("photo.jpg", 33 * MB);
    const fromWebp = sizedFile("photo.jpg", MB);
    const optimize = vi.fn<TOptimize>(() => Promise.resolve([tooBig, fromWebp]));

    const result = await prepareFilesForUpload(
      [sizedFile("photo.jpg", 33 * MB), sizedFile("photo.webp", 3 * MB)],
      { maxSizeInMB: 5, optimizePhotos: true },
      optimize
    );

    expect(result).toEqual({
      filesToUpload: [fromWebp],
      noValidType: false,
      sizeRejectedFiles: ["photo.jpg"],
      duplicateFiles: [],
    });
  });

  test("takes any size when the question sets no max file size", async () => {
    const big = sizedFile("big.jpg", 200 * MB);
    const result = await prepareFilesForUpload([big], {}, vi.fn<TOptimize>());
    expect(result.filesToUpload).toEqual([big]);
  });
});

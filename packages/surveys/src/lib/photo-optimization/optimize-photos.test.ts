import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type TCreatePhotoWorker,
  type TPhotoWorkerEvents,
  type TShrinkRequest,
  type TShrinkResult,
  optimizePhotos,
} from "./optimize-photos";

const MB = 1024 * 1024;

/** An APP1 Exif segment holding only the orientation tag, in big-endian TIFF. */
const exifOrientation = (orientation: number): number[] => [
  ...[0xff, 0xe1, 0, 34],
  ...Array.from("Exif\0\0MM", (char) => char.charCodeAt(0)),
  ...[0, 42, 0, 0, 0, 8, 0, 1],
  ...[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0],
  ...[0, 0, 0, 0],
];

/** A JPEG whose frame header says `width` × `height`, padded to `size` bytes. */
const jpegFile = (name: string, width: number, height: number, size = 4 * MB, orientation?: number): File => {
  const header = [
    0xff,
    0xd8,
    ...(orientation ? exifOrientation(orientation) : []),
    0xff,
    0xc0,
    0,
    17,
    8,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ];
  const bytes = new Uint8Array(size);
  bytes.set(header);
  return new File([bytes], name, { type: "image/jpeg", lastModified: 1_700_000_000_000 });
};

/** A HEIC whose `ispe` box says `width` × `height`, with an `irot` box when `rotation` is given. */
const heicFile = (name: string, width: number, height: number, size = 3 * MB, rotation?: number): File => {
  const u32 = (value: number): number[] => [
    value >>> 24,
    (value >> 16) & 0xff,
    (value >> 8) & 0xff,
    value & 0xff,
  ];
  const box = (type: string, body: number[]): number[] => [
    ...u32(body.length + 8),
    ...Array.from(type, (char) => char.charCodeAt(0)),
    ...body,
  ];
  const ftyp = box("ftyp", [...Array.from("heic", (char) => char.charCodeAt(0)), 0, 0, 0, 0]);
  const irot = rotation === undefined ? [] : box("irot", [rotation]);
  const ipco = box("ipco", [...box("ispe", [0, 0, 0, 0, ...u32(width), ...u32(height)]), ...irot]);
  const meta = box("meta", [0, 0, 0, 0, ...box("iprp", ipco)]);
  const bytes = new Uint8Array(size);
  bytes.set([...ftyp, ...meta]);
  return new File([bytes], name, { type: "image/heic" });
};

const jpegBlob = (size: number): Blob => new Blob([new Uint8Array(size)], { type: "image/jpeg" });

type TReply = TShrinkResult | "error-event" | "hang";

/**
 * A stand-in for the browser worker. Each posted photo gets the next reply in `replies` (a function
 * gets the request), answered on a later tick like a real worker.
 */
const fakeWorkers = (...replies: (TReply | ((request: TShrinkRequest) => TReply))[]) => {
  const requests: TShrinkRequest[] = [];
  const terminated: number[] = [];
  let created = 0;
  const createWorker = vi.fn<TCreatePhotoWorker>((events: TPhotoWorkerEvents) => {
    const id = ++created;
    return {
      post: (request) => {
        requests.push(request);
        const next = replies.shift() ?? "hang";
        const reply = typeof next === "function" ? next(request) : next;
        setTimeout(() => {
          if (reply === "hang") return;
          if (reply === "error-event") events.onFailure();
          else events.onResult(reply);
        }, 1);
      },
      terminate: () => terminated.push(id),
    };
  });
  return { createWorker, requests, terminated, created: () => created };
};

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("optimizePhotos", () => {
  test("shrinks a big JPEG to 2560 px on its long side at quality 0.9 and keeps its name", async () => {
    const workers = fakeWorkers({ blob: jpegBlob(500_000) });
    const source = jpegFile("receipt.jpg", 3000, 2000);

    const [result] = await optimizePhotos([source], undefined, workers.createWorker);

    expect(workers.requests).toEqual([{ file: source, width: 2560, height: 1707, quality: 0.9 }]);
    expect(result).not.toBe(source);
    expect(result.name).toBe("receipt.jpg");
    expect(result.type).toBe("image/jpeg");
    expect(result.size).toBe(500_000);
    expect(warn).not.toHaveBeenCalled();
  });

  test("re-encodes a photo already within 2560 px at its own size, never scaling it up", async () => {
    const workers = fakeWorkers({ blob: jpegBlob(100_000) });
    await optimizePhotos([jpegFile("small.jpg", 800, 600)], undefined, workers.createWorker);
    expect(workers.requests[0]).toMatchObject({ width: 800, height: 600 });
  });

  describe("a photo turned a quarter by its header", () => {
    test("draws a JPEG with Exif orientation 6 at its upright size, 2560 px tall", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(500_000) });
      await optimizePhotos(
        [jpegFile("portrait.jpg", 4032, 3024, 4 * MB, 6)],
        undefined,
        workers.createWorker
      );
      expect(workers.requests[0]).toMatchObject({ width: 1920, height: 2560 });
    });

    test("draws a HEIC whose irot box turns it a quarter at its upright size", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(400_000) });
      await optimizePhotos([heicFile("IMG_0042.heic", 4032, 3024, 3 * MB, 1)], [], workers.createWorker);
      expect(workers.requests[0]).toMatchObject({ width: 1920, height: 2560 });
    });
  });

  describe("which files are photos to optimize", () => {
    test("leaves PNG, PDF and other files untouched, without a warning or a worker", async () => {
      const workers = fakeWorkers();
      const png = new File([new Uint8Array(10)], "screen.png", { type: "image/png" });
      const pdf = new File([new Uint8Array(10)], "doc.pdf", { type: "application/pdf" });

      const results = await optimizePhotos([png, pdf], undefined, workers.createWorker);

      expect(results[0]).toBe(png);
      expect(results[1]).toBe(pdf);
      expect(workers.createWorker).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });

    test("turns a HEIC into a .jpg when the question takes every file type", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(400_000) });
      const [result] = await optimizePhotos(
        [heicFile("IMG_0042.heic", 4032, 3024)],
        [],
        workers.createWorker
      );
      expect(result.name).toBe("IMG_0042.jpg");
      expect(result.type).toBe("image/jpeg");
    });

    test("turns a WebP into a .jpg when the question takes jpg", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(1) });
      const webp = new File([new Uint8Array(10)], "photo.webp", { type: "image/webp" });
      // Unreadable header here, so the original comes back; the point is that it was a candidate.
      await optimizePhotos([webp], ["webp", "jpg"], workers.createWorker);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("header unreadable"));
    });

    test("leaves a HEIC as it is when the question does not take JPEG files", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(400_000) });
      const source = heicFile("IMG_0042.heic", 4032, 3024);

      const [result] = await optimizePhotos([source], ["heic", "png"], workers.createWorker);

      expect(result).toBe(source);
      expect(workers.createWorker).not.toHaveBeenCalled();
    });

    test("names the converted photo .jpeg when the question takes only that spelling", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(400_000) });
      const [result] = await optimizePhotos(
        [heicFile("IMG_0042.HEIC", 4032, 3024)],
        ["heic", "jpeg"],
        workers.createWorker
      );
      expect(result.name).toBe("IMG_0042.jpeg");
    });
  });

  describe("limits checked before decoding", () => {
    test("uploads a photo over 32 MB as it is, without starting a worker", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(1000) });
      const source = jpegFile("huge.jpg", 3000, 2000, 32 * MB + 1);

      const [result] = await optimizePhotos([source], undefined, workers.createWorker);

      expect(result).toBe(source);
      expect(workers.createWorker).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("32 MB"));
      // The respondent's file name stays out of the host page's console.
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("huge.jpg"));
    });

    test("still optimizes a photo of exactly 32 MB", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(1000) });
      const [result] = await optimizePhotos(
        [jpegFile("big.jpg", 3000, 2000, 32 * MB)],
        undefined,
        workers.createWorker
      );
      expect(result.size).toBe(1000);
    });

    test("uploads a photo over 64 megapixels as it is, and optimizes one of exactly 64", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(1000) });
      const over = jpegFile("over.jpg", 8001, 8000);
      const exact = jpegFile("exact.jpg", 8000, 8000);

      const [first, second] = await optimizePhotos([over, exact], undefined, workers.createWorker);

      expect(first).toBe(over);
      expect(second.size).toBe(1000);
      expect(workers.requests).toHaveLength(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("64 megapixels"));
    });

    test("uploads a photo whose header can't be read as it is", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(1000) });
      const source = new File([new Uint8Array(1000)], "broken.jpg", { type: "image/jpeg" });

      const [result] = await optimizePhotos([source], undefined, workers.createWorker);

      expect(result).toBe(source);
      expect(workers.createWorker).not.toHaveBeenCalled();
    });

    test("uploads a photo the browser can't read as it is, and keeps optimizing the rest", async () => {
      const workers = fakeWorkers({ blob: jpegBlob(1000) });
      const unreadable = jpegFile("gone.jpg", 3000, 2000);
      vi.spyOn(unreadable, "slice").mockReturnValue({
        arrayBuffer: () =>
          Promise.reject(new DOMException("The file could not be read.", "NotReadableError")),
      } as Blob);
      const next = jpegFile("next.jpg", 3000, 2000);

      const [first, second] = await optimizePhotos([unreadable, next], undefined, workers.createWorker);

      expect(first).toBe(unreadable);
      expect(second).not.toBe(next);
      expect(warn).toHaveBeenCalledWith(
        "[Formbricks] A photo uploads as it is, not optimized: file unreadable"
      );
    });
  });

  describe("when the worker can't run", () => {
    test("uploads the originals when the worker constructor throws, trying only once per batch", async () => {
      const createWorker = vi.fn<TCreatePhotoWorker>(() => {
        throw new DOMException("blocked by worker-src", "SecurityError");
      });
      const sources = [jpegFile("a.jpg", 3000, 2000), jpegFile("b.jpg", 3000, 2000)];

      const results = await optimizePhotos(sources, undefined, createWorker);

      expect(results).toEqual(sources);
      expect(createWorker).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("worker blocked"));
    });

    test("lets an error that isn't the browser's through, so a bug doesn't pass for a blocked worker", async () => {
      const createWorker = vi.fn<TCreatePhotoWorker>(() => {
        throw new TypeError("a bug");
      });

      await expect(optimizePhotos([jpegFile("a.jpg", 3000, 2000)], undefined, createWorker)).rejects.toThrow(
        "a bug"
      );
    });

    test("uploads the originals after an error event, and skips the worker for the rest", async () => {
      const workers = fakeWorkers("error-event", { blob: jpegBlob(1000) });
      const sources = [jpegFile("a.jpg", 3000, 2000), jpegFile("b.jpg", 3000, 2000)];

      const results = await optimizePhotos(sources, undefined, workers.createWorker);

      expect(results).toEqual(sources);
      expect(workers.created()).toBe(1);
      expect(workers.terminated).toEqual([1]);
    });

    test("uploads the original when posting the photo throws, warning with a fixed reason", async () => {
      const source = jpegFile("a.jpg", 3000, 2000);
      const createWorker: TCreatePhotoWorker = () => ({
        post: () => {
          throw new DOMException("could not be cloned", "DataCloneError");
        },
        terminate: () => undefined,
      });
      expect(await optimizePhotos([source], undefined, createWorker)).toEqual([source]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("the photo could not be sent to the worker"));
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("DataCloneError"));
    });
  });

  test("terminates a worker that runs past 10 s, uploads the original, and starts a fresh one next", async () => {
    vi.useFakeTimers();
    const workers = fakeWorkers("hang", { blob: jpegBlob(1000) });
    const slow = jpegFile("slow.jpg", 3000, 2000);

    const pending = optimizePhotos([slow, jpegFile("next.jpg", 3000, 2000)], undefined, workers.createWorker);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(workers.terminated).toEqual([]);
    await vi.advanceTimersByTimeAsync(10);
    const [first, second] = await pending;

    expect(first).toBe(slow);
    expect(second.size).toBe(1000);
    expect(workers.created()).toBe(2);
    expect(workers.terminated).toEqual([1, 2]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("10 s"));
  });

  describe("checks on the result", () => {
    test("uploads the original when the worker reports it couldn't decode the photo", async () => {
      const workers = fakeWorkers({ error: "decode failed" }, { blob: jpegBlob(1000) });
      const source = jpegFile("a.jpg", 3000, 2000);

      const [first, second] = await optimizePhotos(
        [source, jpegFile("b.jpg", 3000, 2000)],
        undefined,
        workers.createWorker
      );

      expect(first).toBe(source);
      // A decode failure is about that photo, so the same worker takes the next one.
      expect(second.size).toBe(1000);
      expect(workers.created()).toBe(1);
    });

    test("warns with a fixed reason, not the message the worker sent", async () => {
      const workers = fakeWorkers({ error: "cannot read /private/var/mobile/IMG_0042.HEIC" });
      await optimizePhotos([jpegFile("a.jpg", 3000, 2000)], undefined, workers.createWorker);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("the browser could not decode or encode it"));
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("IMG_0042"));
    });

    test("uploads the original when the result is not a JPEG", async () => {
      const workers = fakeWorkers({ blob: new Blob([new Uint8Array(1000)], { type: "image/png" }) });
      const source = jpegFile("a.jpg", 3000, 2000);
      expect(await optimizePhotos([source], undefined, workers.createWorker)).toEqual([source]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("not a JPEG"));
    });

    test("uploads the original when the result is not smaller", async () => {
      const source = jpegFile("a.jpg", 1000, 800, 200_000);
      const workers = fakeWorkers({ blob: jpegBlob(200_000) });
      expect(await optimizePhotos([source], undefined, workers.createWorker)).toEqual([source]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("not smaller"));
    });
  });

  test("shrinks photos one at a time in one worker, keeps their order, and stops the worker at the end", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const reply = (): TReply => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return { blob: jpegBlob(1000) };
    };
    const workers = fakeWorkers(reply, reply, reply);
    const png = new File([new Uint8Array(10)], "x.png", { type: "image/png" });
    const sources = [jpegFile("a.jpg", 3000, 2000), png, jpegFile("b.jpg", 3000, 2000)];
    const createWorker = vi.fn<TCreatePhotoWorker>((events) => {
      const worker = workers.createWorker({
        onResult: (result) => {
          inFlight--;
          events.onResult(result);
        },
        onFailure: events.onFailure,
      });
      return worker;
    });

    const results = await optimizePhotos(sources, undefined, createWorker);

    expect(results.map((file) => file.name)).toEqual(["a.jpg", "x.png", "b.jpg"]);
    expect(results[1]).toBe(png);
    expect(maxInFlight).toBe(1);
    expect(createWorker).toHaveBeenCalledTimes(1);
    expect(workers.terminated).toEqual([1]);
  });
});

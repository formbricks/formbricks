import { strFromU8, unzipSync } from "fflate";
import { randomBytes } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { readZip } from "@/lib/analysis-export/__fixtures__/read-zip";
import { ZipArchiveClosedError, createZipWriter } from "./zip-writer";

const collect = async (stream: Readable): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

const settled = () => new Promise((resolve) => setTimeout(resolve, 30));

/** Central directory fields of the first entry: method, flags, version needed, DOS time and the attributes. */
const firstCentralHeader = (zip: Buffer) => {
  const at = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  return {
    versionNeeded: zip.readUInt16LE(at + 6),
    flags: zip.readUInt16LE(at + 8),
    method: zip.readUInt16LE(at + 10),
    dosTime: zip.readUInt32LE(at + 12),
    externalAttributes: zip.readUInt32LE(at + 38),
  };
};

const writeAll = async (
  entries: [string, Parameters<ReturnType<typeof createZipWriter>["add"]>[1]][],
  options: Parameters<typeof createZipWriter>[0]
): Promise<Buffer> => {
  const writer = createZipWriter(options);
  const reading = collect(writer.stream);
  for (const [name, source] of entries) await writer.add(name, source);
  await writer.finish();
  return reading;
};

describe("createZipWriter", () => {
  test.each([
    { level: 6, zip64: false },
    { level: 0, zip64: false },
    { level: 6, zip64: true },
    { level: 0, zip64: true },
  ])("reads back in order with two independent readers (level $level, zip64 $zip64)", async (options) => {
    const big = randomBytes(300_000);
    const zip = await writeAll(
      [
        ["[Content_Types].xml", "<Types/>"],
        ["folder/Straße ü 😀.txt", Readable.from(["Grüße ", "aus ", "Köln"])],
        ["empty.txt", ""],
        ["big.bin", Readable.from([big.subarray(0, 100_000), big.subarray(100_000)])],
        ["bytes.bin", new Uint8Array([1, 2, 3])],
      ],
      options
    );

    const entries = readZip(zip);
    expect(entries.map((entry) => entry.name)).toEqual([
      "[Content_Types].xml",
      "folder/Straße ü 😀.txt",
      "empty.txt",
      "big.bin",
      "bytes.bin",
    ]);
    expect(entries[1].data.toString("utf8")).toBe("Grüße aus Köln");
    expect(entries[2].data).toHaveLength(0);
    expect(entries[3].data.equals(big)).toBe(true);

    const unzipped = unzipSync(new Uint8Array(zip));
    expect(Object.keys(unzipped)).toEqual(entries.map((entry) => entry.name));
    expect(strFromU8(unzipped["[Content_Types].xml"])).toBe("<Types/>");
    expect(Buffer.from(unzipped["big.bin"]).equals(big)).toBe(true);
  });

  test("deflates at a level above 0 and stores at level 0", async () => {
    const text = "a".repeat(10_000);
    const deflated = await writeAll([["a.txt", text]], { level: 6 });
    const stored = await writeAll([["a.txt", text]], { level: 0 });
    expect(firstCentralHeader(deflated).method).toBe(8);
    expect(firstCentralHeader(stored).method).toBe(0);
    expect(deflated.length).toBeLessThan(1_000);
    expect(stored.length).toBeGreaterThan(10_000);
  });

  test("marks names as UTF-8, stamps the time in UTC and writes a regular 0644 file", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-01T10:20:31.000Z"));
    try {
      const zip = await writeAll([["ü.txt", "x"]], { level: 6 });
      const header = firstCentralHeader(zip);
      expect(header.flags & 0x0800).toBe(0x0800);
      expect(header.externalAttributes >>> 16).toBe(0o100644);
      // The Info-ZIP "UT" extra field carries the time in UTC, whatever the server's time zone.
      const ut = zip.indexOf(Buffer.from([0x55, 0x54, 0x05, 0x00]));
      expect(ut).toBeGreaterThan(-1);
      expect(zip.readUInt32LE(ut + 5)).toBe(Date.parse("2026-09-01T10:20:31.000Z") / 1000);
    } finally {
      vi.useRealTimers();
    }
  });

  test("Zip64 marks every entry and ends with the Zip64 records; a plain zip has none", async () => {
    const zip64 = await writeAll([["a.txt", "x"]], { level: 0, zip64: true });
    const plain = await writeAll([["a.txt", "x"]], { level: 0 });
    expect(firstCentralHeader(zip64).versionNeeded).toBe(45);
    expect(zip64.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06]))).toBe(true);
    expect(firstCentralHeader(plain).versionNeeded).toBe(20);
    expect(plain.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06]))).toBe(false);
  });

  test("counts the bytes it wrote: after finish, the archive's size", async () => {
    const writer = createZipWriter({ level: 6 });
    const reading = collect(writer.stream);
    await writer.add("a.txt", "hello");
    await writer.finish();
    expect(writer.bytesWritten()).toBe((await reading).length);
  });

  test("an entry added without waiting still goes out after the one before it", async () => {
    const writer = createZipWriter({ level: 6 });
    const reading = collect(writer.stream);
    const slow = new PassThrough();
    void writer.add("first.txt", slow);
    void writer.add("second.txt", "2");
    const finished = writer.finish();
    slow.end("1");
    await finished;
    expect(readZip(await reading).map((entry) => [entry.name, entry.data.toString()])).toEqual([
      ["first.txt", "1"],
      ["second.txt", "2"],
    ]);
  });

  test("an error of the source rejects its entry and everything after it; abort fails the reader", async () => {
    const writer = createZipWriter({ level: 6 });
    const source = new PassThrough();
    const added = writer.add("a.txt", source);
    const next = new PassThrough();
    const queued = writer.add("b.txt", next);
    const reading = collect(writer.stream);

    source.write("part");
    source.destroy(new Error("read failed"));

    await expect(added).rejects.toThrow("read failed");
    await expect(queued).rejects.toThrow("read failed");
    await expect(writer.finish()).rejects.toThrow("read failed");
    // The queued stream never got its turn, and is not left open.
    expect(next.destroyed).toBe(true);

    writer.abort(new Error("read failed"));
    await expect(reading).rejects.toThrow("read failed");
  });

  test("a source destroyed without an error fails its entry instead of leaving it pending", async () => {
    const writer = createZipWriter({ level: 6 });
    void collect(writer.stream).catch(() => undefined);
    const source = new PassThrough();
    const added = writer.add("a.txt", source);
    source.write("part");
    await settled();

    source.destroy();

    await expect(added).rejects.toThrow("The source of a.txt closed before it ended");
    await expect(writer.finish()).rejects.toThrow("closed before it ended");
    writer.abort(new Error("done"));
  });

  test("a stream added after the archive closed or finished is destroyed, not left open", async () => {
    const closed = createZipWriter({ level: 0 });
    closed.stream.destroy();
    await settled();
    const late = new PassThrough();
    await expect(closed.add("late.bin", late)).rejects.toBeInstanceOf(ZipArchiveClosedError);
    expect(late.destroyed).toBe(true);

    const finished = createZipWriter({ level: 0 });
    void collect(finished.stream);
    await finished.finish();
    const after = new PassThrough();
    await expect(finished.add("after.bin", after)).rejects.toThrow("already finished");
    expect(after.destroyed).toBe(true);
  });

  test("abort stops the source being read", async () => {
    const writer = createZipWriter({ level: 6 });
    const source = new PassThrough();
    writer.stream.on("error", () => undefined);
    const added = writer.add("a.txt", source);
    source.write("part");
    await settled();

    writer.abort(new Error("export cancelled"));

    await expect(added).rejects.toThrow("export cancelled");
    expect(source.destroyed).toBe(true);
  });

  test.each([0, 6])(
    "closing the stream early destroys the source, so it stops reading (level %d)",
    async (level) => {
      const writer = createZipWriter({ level });
      const source = new PassThrough();
      const added = writer.add("a.txt", source);
      source.write("part");
      await settled();

      writer.stream.destroy();
      await settled();

      expect(source.destroyed).toBe(true);
      await expect(added).rejects.toThrow("The archive was closed before it finished");
    }
  );

  test("a reader that does not pull holds the source back", async () => {
    let pulled = 0;
    async function* many() {
      for (let i = 0; i < 400; i++) {
        pulled++;
        // As a storage stream would: each chunk arrives later.
        yield await Promise.resolve(randomBytes(30_000));
      }
    }
    const writer = createZipWriter({ level: 0 });
    void writer.add("a.bin", many());
    void writer.finish();
    await settled();
    // What the pipe buffers between the source and the reader hold (about 1 MB), not the source.
    expect(pulled).toBeLessThan(60);

    const zip = await collect(writer.stream);
    expect(pulled).toBe(400);
    expect(readZip(zip)[0].data).toHaveLength(400 * 30_000);
  });

  test("refuses an entry added after finish, and a name the format cannot hold", async () => {
    const writer = createZipWriter({ level: 6 });
    void collect(writer.stream).catch(() => undefined);
    await expect(writer.add("x".repeat(70_000), "x")).rejects.toThrow("too long");
    const source = new PassThrough();
    await expect(writer.add("../escape.txt", source)).rejects.toThrow("invalid relative path");
    // A stream yazl refused is not left open.
    expect(source.destroyed).toBe(true);
    writer.abort(new Error("done"));

    const finished = createZipWriter({ level: 6 });
    void collect(finished.stream);
    await finished.finish();
    await expect(finished.add("late.txt", "x")).rejects.toThrow("already finished");
  });
});

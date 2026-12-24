import { ZipArchive } from "archiver";
import { PassThrough, Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import { readZip } from "./__fixtures__/read-zip";
import { createSingleFileZip } from "./analysis-zip";
import { appendStreamedEntry } from "./zip-entry";

const collect = async (stream: Readable): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

const settled = () => new Promise((resolve) => setTimeout(resolve, 30));

describe("appendStreamedEntry", () => {
  test("a streamed entry is in the archive under its name", async () => {
    const archive = new ZipArchive();
    appendStreamedEntry(archive, Readable.from(["hello ", "world"]), "a.txt");
    void archive.finalize();

    const entries = readZip(await collect(archive));
    expect(entries.map((entry) => entry.name)).toEqual(["a.txt"]);
    expect(entries[0].data.toString()).toBe("hello world");
  });

  test("an error of the source destroys the archive with it, instead of hanging it", async () => {
    const archive = new ZipArchive();
    const source = new PassThrough();
    appendStreamedEntry(archive, source, "a.txt");
    void archive.finalize();
    const reading = collect(archive);

    source.write("part");
    source.destroy(new Error("read failed"));

    await expect(reading).rejects.toThrow("read failed");
  });

  test("closing the archive early destroys the source, so it stops reading", async () => {
    const archive = new ZipArchive();
    const source = new PassThrough();
    appendStreamedEntry(archive, source, "a.txt");
    void archive.finalize();

    archive.destroy();
    await settled();

    expect(source.destroyed).toBe(true);
  });
});

describe("createSingleFileZip with a stream", () => {
  test("zips a stream into one file, bytes unchanged", async () => {
    const entries = readZip(await collect(createSingleFileZip("r.csv", Readable.from(['"a"\n', "1"]))));
    expect(entries.map((entry) => entry.name)).toEqual(["r.csv"]);
    expect(entries[0].data.toString()).toBe('"a"\n1');
  });

  test("still zips a string", async () => {
    const entries = readZip(await collect(createSingleFileZip("r.csv", "x")));
    expect(entries[0].data.toString()).toBe("x");
  });
});

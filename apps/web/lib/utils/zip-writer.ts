import { PassThrough, Readable, Transform } from "node:stream";
import { ZipFile } from "yazl";

/**
 * A streaming ZIP writer over yazl: entries go out one at a time as they are read, so memory holds a
 * chunk, not the archive. The output is a Node `Readable` that pulls: while nobody reads it, the entry
 * being written waits, and so does whatever feeds that entry (backpressure end to end).
 *
 * yazl writes Zip64 records wherever an entry, an offset or the entry count needs them, so no archive
 * is capped at 4 GiB. With `zip64` every entry and the end record carry them, as the attachment export
 * did with archiver (ENG-8655).
 *
 * This wrapper adds what yazl leaves to its caller: an error of a source stream fails the archive (yazl
 * would wait for it forever), a stream source is not opened before its turn, and an archive closed
 * early (a client that left) destroys the source being read.
 */

export type TZipSource = string | Uint8Array | AsyncIterable<string | Uint8Array>;

export type TZipWriterOptions = {
  /** zlib level 1-9 deflates each entry; 0 stores it as is (for files that do not compress). */
  level: number;
  /** Writes Zip64 records on every entry and at the end, not only where the sizes need them. */
  zip64?: boolean;
};

export type TZipWriter = {
  /** The archive's bytes. Destroying it (a client that left) stops the entry being read. */
  stream: Readable;
  /**
   * Queues an entry. Entries are written in the order they were added; a stream source is not read
   * before its turn, and the promise resolves once it has been read to the end. A failure (the source's
   * own error, or the stream destroyed) rejects, and so does every later `add` and `finish`: the archive
   * is broken. The caller ends it with `abort`, after its own cleanup.
   */
  add: (name: string, source: TZipSource) => Promise<void>;
  /** Writes the central directory after the entries already added, and resolves once it is written. */
  finish: () => Promise<void>;
  /** Destroys the stream with `error`, so its reader fails, and stops the entry being read. */
  abort: (error: unknown) => void;
  /** Bytes the reader has taken so far: after the stream ends, the archive's size. */
  bytesWritten: () => number;
};

// A regular file, rw-r--r--.
const FILE_MODE = 0o100644;
const MAX_NAME_BYTES = 0xffff;
const CLOSED_EARLY = "The archive was closed before it finished";

/** The reader went away (a client that cancelled the download) before the archive was finished. */
export class ZipArchiveClosedError extends Error {
  constructor(cause?: unknown) {
    super(CLOSED_EARLY, cause === undefined || cause === null ? undefined : { cause });
    this.name = "ZipArchiveClosedError";
  }
}

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

const toReadable = (source: AsyncIterable<string | Uint8Array>): Readable =>
  source instanceof Readable ? source : Readable.from(source, { objectMode: false });

export const createZipWriter = ({ level, zip64 = false }: TZipWriterOptions): TZipWriter => {
  const zipfile = new ZipFile();
  const entryOptions = { compressionLevel: level, mode: FILE_MODE, forceZip64Format: zip64 };

  let written = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      written += chunk.length;
      callback(null, chunk);
    },
  });
  // yazl makes it a PassThrough; @types/yazl types it as the bare NodeJS.ReadableStream.
  const output = zipfile.outputStream as PassThrough;
  output.pipe(stream);

  // The first failure: the archive is broken from there on.
  let failure: Error | null = null;
  let finishing = false;
  let ended = false;
  // Stream sources not yet read to the end, and how to reject the `add` waiting on each.
  const pending = new Map<Readable, (error: Error) => void>();
  const finishWaiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();

  const fail = (error: unknown): Error => {
    if (failure) return failure;
    failure = asError(error);
    // A stream that never got its turn, or was cut off, is not left open (an S3 body, a file).
    for (const [source, reject] of pending) {
      reject(failure);
      source.destroy();
    }
    pending.clear();
    for (const waiter of finishWaiters) waiter.reject(failure);
    finishWaiters.clear();
    output.unpipe(stream);
    output.destroy();
    return failure;
  };

  zipfile.on("error", (error: Error) => {
    fail(error);
    if (!stream.destroyed) stream.destroy(failure ?? error);
  });
  stream.on("close", () => {
    // Our own `abort` set the failure first; otherwise the reader closed it (a cancelled Web stream
    // destroys it with an AbortError).
    if (!ended) fail(new ZipArchiveClosedError(stream.errored));
  });
  output.on("end", () => {
    ended = true;
    for (const waiter of finishWaiters) waiter.resolve();
    finishWaiters.clear();
  });

  const addStream = (name: string, source: Readable): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      pending.set(source, reject);
      // Read when its turn comes; until then this keeps an early failure from being an uncaught
      // 'error' event, and fails the archive at once.
      source.on("error", (error: Error) => {
        // The reader is failed by the caller's `abort`, after its own cleanup.
        fail(error);
      });
      source.once("end", () => {
        pending.delete(source);
        resolve();
      });
      // A source destroyed without an error ends with 'close' alone: the entry would never finish.
      source.once("close", () => {
        if (pending.has(source)) fail(new Error(`The source of ${name} closed before it ended`));
      });
      try {
        zipfile.addReadStreamLazy(name, entryOptions, (callback) => {
          if (failure) return;
          callback(null, source);
        });
      } catch (error) {
        pending.delete(source);
        source.destroy();
        reject(asError(error));
      }
    });

  /** Refuses an entry; a stream source the caller already opened is not left open (an S3 body, a file). */
  const refuse = (source: TZipSource, error: Error): never => {
    if (source instanceof Readable) source.destroy();
    throw error;
  };

  const addEntry = async (name: string, source: TZipSource): Promise<void> => {
    if (finishing) refuse(source, new Error("The archive is already finished"));
    if (failure) refuse(source, failure);
    // yazl's own check for this throws a ReferenceError (3.3.1).
    if (Buffer.byteLength(name, "utf8") > MAX_NAME_BYTES) {
      refuse(source, new Error("A zip entry name is too long: at most 65,535 bytes"));
    }
    if (typeof source === "string" || source instanceof Uint8Array) {
      const bytes = typeof source === "string" ? Buffer.from(source, "utf8") : Buffer.from(source);
      zipfile.addBuffer(bytes, name, entryOptions);
      return;
    }
    await addStream(name, toReadable(source));
  };

  const add = (name: string, source: TZipSource): Promise<void> => {
    const added = addEntry(name, source);
    // A caller may queue an entry without awaiting it; its failure is also every later call's, so it
    // is not an unhandled rejection here.
    added.catch(() => undefined);
    return added;
  };

  const finish = (): Promise<void> => {
    if (failure) return Promise.reject(failure);
    const done = new Promise<void>((resolve, reject) => {
      if (ended) resolve();
      else finishWaiters.add({ resolve, reject });
    });
    if (!finishing) {
      finishing = true;
      // @types/yazl requires `comment`; an empty one writes none.
      zipfile.end({ forceZip64Format: zip64, comment: "" });
    }
    return done;
  };

  const abort = (error: unknown) => {
    const reason = fail(error);
    if (!stream.destroyed) stream.destroy(reason);
  };

  return { stream, add, finish, abort, bytesWritten: () => written };
};

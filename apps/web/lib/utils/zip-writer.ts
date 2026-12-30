import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32, createDeflateRaw } from "node:zlib";

/**
 * A streaming ZIP writer: entries go out one at a time as they are read, so memory holds a chunk, not
 * the archive. The output is a Node `Readable` that pulls: while nobody reads it, the entry being
 * written waits, and so does whatever feeds that entry (backpressure end to end).
 *
 * Why not fflate's `Zip`: it writes 32-bit sizes and offsets only, and the attachment export can pass
 * 4 GiB. The container is small enough to write here (APPNOTE 6.3.10), compression is Node's zlib
 * (native, off the event loop), and the layout follows what archiver wrote before (ENG-8655): a data
 * descriptor after every entry, UTF-8 names, UTC DOS timestamps, Unix file mode 0644, and with `zip64`
 * the Zip64 descriptor, extra fields and end records on every entry.
 */

export type TZipSource = string | Uint8Array | AsyncIterable<string | Uint8Array>;

export type TZipWriterOptions = {
  /** zlib level 1-9 deflates each entry; 0 stores it as is (for files that do not compress). */
  level: number;
  /** Writes Zip64 records, so the archive and its entries may pass 4 GiB and 65,535 entries. */
  zip64?: boolean;
};

export type TZipWriter = {
  /** The archive's bytes. Destroying it (a client that left) stops the entry being read. */
  stream: Readable;
  /**
   * Queues an entry and resolves once its last byte is in the stream. Entries are written in the order
   * they were added, one at a time, so a stream source is not read before its turn. A failure (the
   * source's own error, or the stream destroyed) rejects, and so does every later `add` and `finish`:
   * the archive is broken. The caller ends it with `abort`, after its own cleanup.
   */
  add: (name: string, source: TZipSource) => Promise<void>;
  /** Writes the central directory and ends the stream, after the entries already added. */
  finish: () => Promise<void>;
  /** Destroys the stream with `error`, so its reader fails, and stops the entry being read. */
  abort: (error: unknown) => void;
  /** Bytes handed to the stream so far: after `finish`, the archive's size. */
  bytesWritten: () => number;
};

export class ZipLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipLimitError";
  }
}

const SIGNATURE = {
  localHeader: 0x04034b50,
  dataDescriptor: 0x08074b50,
  centralHeader: 0x02014b50,
  zip64End: 0x06064b50,
  zip64Locator: 0x07064b50,
  end: 0x06054b50,
} as const;

const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
// Bit 3: sizes and CRC follow the data in a descriptor. Bit 11: the name is UTF-8.
const FLAGS = 0x0008 | 0x0800;
const VERSION_DEFAULT = 20;
const VERSION_ZIP64 = 45;
// Made by Unix (3), spec 4.5, as archiver wrote it.
const VERSION_MADE_BY = (3 << 8) | VERSION_ZIP64;
// A regular file, rw-r--r--.
const EXTERNAL_ATTRIBUTES = (0o100644 << 16) >>> 0;
const MAX_32 = 0xffffffff;
const MAX_16 = 0xffff;
const ZIP64_EXTRA_ID = 0x0001;

type TCentralRecord = {
  name: Buffer;
  method: number;
  dosTime: number;
  crc: number;
  compressedSize: number;
  size: number;
  offset: number;
};

/** DOS date and time in UTC, clamped to the range the format holds (1980 to 2107). */
const dosDateTime = (date: Date): number => {
  const year = date.getUTCFullYear();
  if (year < 1980) return (1 << 21) | (1 << 16);
  if (year > 2107) return 0xff9fbf7d;
  return (
    (((year - 1980) << 25) |
      ((date.getUTCMonth() + 1) << 21) |
      (date.getUTCDate() << 16) |
      (date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      Math.floor(date.getUTCSeconds() / 2)) >>>
    0
  );
};

/** The source as byte chunks: a string or bytes is one chunk, an iterable is read as it yields. */
async function* bytesOf(source: TZipSource): AsyncGenerator<Uint8Array> {
  if (typeof source === "string") {
    yield Buffer.from(source, "utf8");
    return;
  }
  if (source instanceof Uint8Array) {
    yield source;
    return;
  }
  for await (const chunk of source) {
    yield typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
  }
}

const localHeader = (record: TCentralRecord, zip64: boolean): Buffer => {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(SIGNATURE.localHeader, 0);
  header.writeUInt16LE(zip64 ? VERSION_ZIP64 : VERSION_DEFAULT, 4);
  header.writeUInt16LE(FLAGS, 6);
  header.writeUInt16LE(record.method, 8);
  header.writeUInt32LE(record.dosTime, 10);
  // CRC and sizes (14-25) stay zero: they follow in the data descriptor.
  header.writeUInt16LE(record.name.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, record.name]);
};

const dataDescriptor = (record: TCentralRecord, zip64: boolean): Buffer => {
  const descriptor = Buffer.alloc(zip64 ? 24 : 16);
  descriptor.writeUInt32LE(SIGNATURE.dataDescriptor, 0);
  descriptor.writeUInt32LE(record.crc, 4);
  if (zip64) {
    descriptor.writeBigUInt64LE(BigInt(record.compressedSize), 8);
    descriptor.writeBigUInt64LE(BigInt(record.size), 16);
  } else {
    descriptor.writeUInt32LE(record.compressedSize, 8);
    descriptor.writeUInt32LE(record.size, 12);
  }
  return descriptor;
};

const centralHeader = (record: TCentralRecord, zip64: boolean): Buffer => {
  const extra = zip64 ? Buffer.alloc(28) : Buffer.alloc(0);
  if (zip64) {
    extra.writeUInt16LE(ZIP64_EXTRA_ID, 0);
    extra.writeUInt16LE(24, 2);
    extra.writeBigUInt64LE(BigInt(record.size), 4);
    extra.writeBigUInt64LE(BigInt(record.compressedSize), 12);
    extra.writeBigUInt64LE(BigInt(record.offset), 20);
  }
  const header = Buffer.alloc(46);
  header.writeUInt32LE(SIGNATURE.centralHeader, 0);
  header.writeUInt16LE(VERSION_MADE_BY, 4);
  header.writeUInt16LE(zip64 ? VERSION_ZIP64 : VERSION_DEFAULT, 6);
  header.writeUInt16LE(FLAGS, 8);
  header.writeUInt16LE(record.method, 10);
  header.writeUInt32LE(record.dosTime, 12);
  header.writeUInt32LE(record.crc, 16);
  header.writeUInt32LE(zip64 ? MAX_32 : record.compressedSize, 20);
  header.writeUInt32LE(zip64 ? MAX_32 : record.size, 24);
  header.writeUInt16LE(record.name.length, 28);
  header.writeUInt16LE(extra.length, 30);
  // Comment length, disk number and internal attributes (32-37) stay zero.
  header.writeUInt32LE(EXTERNAL_ATTRIBUTES, 38);
  header.writeUInt32LE(zip64 ? MAX_32 : record.offset, 42);
  return Buffer.concat([header, record.name, extra]);
};

const endRecords = (count: number, directorySize: number, directoryOffset: number, zip64: boolean) => {
  const parts: Buffer[] = [];
  if (zip64) {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(SIGNATURE.zip64End, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(VERSION_MADE_BY, 12);
    record.writeUInt16LE(VERSION_ZIP64, 14);
    // This disk and the directory's disk (16-23) are zero.
    record.writeBigUInt64LE(BigInt(count), 24);
    record.writeBigUInt64LE(BigInt(count), 32);
    record.writeBigUInt64LE(BigInt(directorySize), 40);
    record.writeBigUInt64LE(BigInt(directoryOffset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(SIGNATURE.zip64Locator, 0);
    locator.writeBigUInt64LE(BigInt(directoryOffset + directorySize), 8);
    locator.writeUInt32LE(1, 16);
    parts.push(record, locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(SIGNATURE.end, 0);
  end.writeUInt16LE(zip64 ? MAX_16 : count, 8);
  end.writeUInt16LE(zip64 ? MAX_16 : count, 10);
  end.writeUInt32LE(zip64 ? MAX_32 : directorySize, 12);
  end.writeUInt32LE(zip64 ? MAX_32 : directoryOffset, 16);
  parts.push(end);
  return Buffer.concat(parts);
};

const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

export const createZipWriter = ({ level, zip64 = false }: TZipWriterOptions): TZipWriter => {
  const records: TCentralRecord[] = [];
  // The first failure: the archive is broken from there on.
  let failure: Error | null = null;
  let written = 0;
  let queue: Promise<void> = Promise.resolve();
  let finishing = false;
  // Set while an entry waits for the reader: `read` resolves it, `destroy` rejects it.
  let waiting: { resolve: () => void; reject: (error: Error) => void } | null = null;
  // The stream source being read, so a destroyed archive stops it even mid-read.
  let reading: { destroy: (error?: Error) => unknown } | null = null;

  const stream = new Readable({
    read() {
      const resumed = waiting;
      waiting = null;
      resumed?.resolve();
    },
    destroy(error, callback) {
      const reason = error ?? new Error("The archive was closed before it finished");
      // What the entry being written, and every later call, reports.
      failure ??= reason;
      const stopped = waiting;
      waiting = null;
      stopped?.reject(reason);
      reading?.destroy();
      callback(error);
    },
  });

  const assertOpen = () => {
    if (failure) throw failure;
    if (stream.destroyed) throw new Error("The archive was closed before it finished");
  };

  /** Hands bytes to the stream; waits while the reader has enough. */
  const emit = async (chunk: Uint8Array): Promise<void> => {
    assertOpen();
    if (chunk.length === 0) return;
    written += chunk.length;
    if (stream.push(chunk)) return;
    await new Promise<void>((resolve, reject) => {
      waiting = { resolve, reject };
    });
  };

  const checkClassicLimits = (record: TCentralRecord) => {
    if (zip64) return;
    if (record.size > MAX_32 - 1 || record.compressedSize > MAX_32 - 1 || written > MAX_32 - 1) {
      throw new ZipLimitError("A zip without Zip64 holds at most 4 GiB");
    }
  };

  const writeEntry = async (name: string, source: TZipSource): Promise<void> => {
    assertOpen();
    const encodedName = Buffer.from(name, "utf8");
    if (encodedName.length > MAX_16) throw new ZipLimitError("A zip entry name is at most 65,535 bytes");
    if (!zip64 && records.length >= MAX_16)
      throw new ZipLimitError("A zip without Zip64 holds 65,535 entries");

    const record: TCentralRecord = {
      name: encodedName,
      method: level === 0 ? METHOD_STORED : METHOD_DEFLATED,
      dosTime: dosDateTime(new Date()),
      crc: 0,
      compressedSize: 0,
      size: 0,
      offset: written,
    };
    await emit(localHeader(record, zip64));

    if (source instanceof Readable) reading = source;
    try {
      const counted = async function* () {
        for await (const chunk of bytesOf(source)) {
          record.crc = crc32(chunk, record.crc);
          record.size += chunk.length;
          yield chunk;
        }
      };

      if (record.method === METHOD_STORED) {
        for await (const chunk of counted()) {
          record.compressedSize += chunk.length;
          await emit(chunk);
        }
      } else {
        const deflate = createDeflateRaw({ level });
        const feeding = pipeline(Readable.from(counted(), { objectMode: false }), deflate);
        try {
          for await (const chunk of deflate as AsyncIterable<Buffer>) {
            record.compressedSize += chunk.length;
            await emit(chunk);
          }
          await feeding;
        } catch (error) {
          // A source that failed has already destroyed the deflate with its error, which is the one
          // thrown here. Otherwise the stream went away: stop feeding, and report that.
          deflate.destroy();
          await feeding.catch(() => undefined);
          throw error;
        }
      }
    } finally {
      reading = null;
    }

    checkClassicLimits(record);
    records.push(record);
    await emit(dataDescriptor(record, zip64));
  };

  const fail = (error: unknown): never => {
    failure ??= asError(error);
    throw failure;
  };

  const add = (name: string, source: TZipSource): Promise<void> => {
    if (finishing) return Promise.reject(new Error("The archive is already finished"));
    if (source instanceof Readable) {
      // Its error is read when its turn comes (the iterator throws it); until then this keeps an early
      // failure from being an uncaught 'error' event.
      source.on("error", () => undefined);
    }
    const entry = queue
      .then(() => writeEntry(name, source))
      .catch((error: unknown) => {
        // A stream that never got its turn, or was cut off, is not left open (an S3 body, a file).
        if (source instanceof Readable) source.destroy();
        return fail(error);
      });
    // The next entry waits for this one, settled either way: after a failure it rejects at once.
    queue = entry.catch(() => undefined);
    return entry;
  };

  const finish = (): Promise<void> => {
    finishing = true;
    return queue
      .then(async () => {
        assertOpen();
        const directoryOffset = written;
        for (const record of records) await emit(centralHeader(record, zip64));
        const directorySize = written - directoryOffset;
        if (!zip64 && written > MAX_32 - 1)
          throw new ZipLimitError("A zip without Zip64 holds at most 4 GiB");
        await emit(endRecords(records.length, directorySize, directoryOffset, zip64));
        stream.push(null);
      })
      .catch(fail);
  };

  const abort = (error: unknown) => {
    if (!stream.destroyed) stream.destroy(asError(error));
  };

  return { stream, add, finish, abort, bytesWritten: () => written };
};

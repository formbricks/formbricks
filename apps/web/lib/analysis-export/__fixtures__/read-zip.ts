/**
 * A tiny independent zip reader for tests: reads the central directory and inflates each entry with
 * Node's zlib, so a test does not trust the writer to read its own output back. Reads Zip64 sizes and
 * offsets too (the attachment export writes them), and checks each entry's CRC-32.
 */
import { crc32, inflateRawSync } from "node:zlib";

export type TZipEntry = { name: string; data: Buffer };

const ZIP64_EXTRA_ID = 0x0001;
const UNSET_32 = 0xffffffff;

/** Replaces the 32-bit fields set to 0xFFFFFFFF with the values of the entry's Zip64 extra field. */
const zip64Values = (
  extra: Buffer,
  fields: { size: number; compressedSize: number; localOffset: number }
): { size: number; compressedSize: number; localOffset: number } => {
  for (let at = 0; at + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(at);
    const length = extra.readUInt16LE(at + 2);
    if (id === ZIP64_EXTRA_ID) {
      let cursor = at + 4;
      const next = () => {
        const value = Number(extra.readBigUInt64LE(cursor));
        cursor += 8;
        return value;
      };
      // APPNOTE 4.5.3: only the fields that are 0xFFFFFFFF are present, in this order.
      const size = fields.size === UNSET_32 ? next() : fields.size;
      const compressedSize = fields.compressedSize === UNSET_32 ? next() : fields.compressedSize;
      const localOffset = fields.localOffset === UNSET_32 ? next() : fields.localOffset;
      return { size, compressedSize, localOffset };
    }
    at += 4 + length;
  }
  return fields;
};

/** Where the central directory starts and how many entries it holds, Zip64 or not. */
const centralDirectory = (zip: Buffer): { count: number; offset: number } => {
  let eocd = zip.length - 22;
  while (eocd >= 0 && zip.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("Not a zip: no end of central directory");
  const count = zip.readUInt16LE(eocd + 10);
  const offset = zip.readUInt32LE(eocd + 16);
  if (count !== 0xffff && offset !== UNSET_32) return { count, offset };
  // The Zip64 end of central directory locator sits right before the classic record.
  const locator = eocd - 20;
  if (zip.readUInt32LE(locator) !== 0x07064b50) throw new Error("Zip64 values without a Zip64 locator");
  const record = Number(zip.readBigUInt64LE(locator + 8));
  if (zip.readUInt32LE(record) !== 0x06064b50) throw new Error("Bad Zip64 end of central directory");
  return {
    count: Number(zip.readBigUInt64LE(record + 32)),
    offset: Number(zip.readBigUInt64LE(record + 48)),
  };
};

/** The entry whose central directory record starts at `offset`, and the length of that record. */
const readEntry = (zip: Buffer, offset: number): { entry: TZipEntry; recordLength: number } => {
  if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error("Bad central directory entry");
  const method = zip.readUInt16LE(offset + 10);
  const crc = zip.readUInt32LE(offset + 16);
  const nameLength = zip.readUInt16LE(offset + 28);
  const extraLength = zip.readUInt16LE(offset + 30);
  const commentLength = zip.readUInt16LE(offset + 32);
  const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
  const extra = zip.subarray(offset + 46 + nameLength, offset + 46 + nameLength + extraLength);
  const { compressedSize, size, localOffset } = zip64Values(extra, {
    size: zip.readUInt32LE(offset + 24),
    compressedSize: zip.readUInt32LE(offset + 20),
    localOffset: zip.readUInt32LE(offset + 42),
  });

  if (zip.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`Bad local header for ${name}`);
  const localNameLength = zip.readUInt16LE(localOffset + 26);
  const localExtraLength = zip.readUInt16LE(localOffset + 28);
  const start = localOffset + 30 + localNameLength + localExtraLength;
  const raw = zip.subarray(start, start + compressedSize);
  const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
  if (data.length !== size) throw new Error(`Wrong size for ${name}`);
  if (crc32(data) !== crc) throw new Error(`Wrong CRC-32 for ${name}`);
  return { entry: { name, data }, recordLength: 46 + nameLength + extraLength + commentLength };
};

export const readZip = (zip: Buffer): TZipEntry[] => {
  const directory = centralDirectory(zip);
  const entries: TZipEntry[] = [];
  let offset = directory.offset;
  for (let index = 0; index < directory.count; index++) {
    const { entry, recordLength } = readEntry(zip, offset);
    entries.push(entry);
    offset += recordLength;
  }
  return entries;
};

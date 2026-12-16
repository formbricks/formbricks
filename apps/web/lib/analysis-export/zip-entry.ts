import type { ZipArchive } from "archiver";
import type { Readable } from "node:stream";

/**
 * Adds a stream as an archive entry and ties the two ends together. Archiver forwards neither an error
 * of the stream it is reading nor its own destruction (the client left) to that stream, so without this
 * a failed read would hang the archive and a closed archive would keep reading rows for nobody.
 */
export const appendStreamedEntry = (archive: ZipArchive, source: Readable, name: string): void => {
  source.on("error", (error) => archive.destroy(error));
  archive.once("close", () => source.destroy());
  archive.append(source, { name });
};

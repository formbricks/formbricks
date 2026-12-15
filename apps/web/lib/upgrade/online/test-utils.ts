import type { readFile } from "node:fs/promises";

/** The path a mocked `readFile` was asked for: the code under test passes a string or a URL. */
export const pathOf = (file: Parameters<typeof readFile>[0]): string => {
  if (typeof file === "string") return file;
  if (file instanceof URL) return file.href;
  throw new Error("Expected readFile to be called with a string or a URL");
};

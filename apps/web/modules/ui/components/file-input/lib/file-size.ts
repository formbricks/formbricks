/**
 * The file input's size limit: a megabyte is 1,000,000 bytes, as the file size a visitor's system shows.
 * A server check that must take what the file input takes (a Pop-up's 5 MB images) uses the same rule.
 */
export const isOverFileSizeLimit = (sizeInBytes: number, maxSizeInMB?: number): boolean =>
  maxSizeInMB !== undefined && maxSizeInMB > 0 && sizeInBytes / 1_000_000 > maxSizeInMB;

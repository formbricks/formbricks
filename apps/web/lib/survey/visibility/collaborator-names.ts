/** The one order names of teams and people are listed in, on the server and in the dialog. */
export const compareNames = (left: string, right: string): number =>
  left.localeCompare(right, "en", { numeric: true, sensitivity: "base" });

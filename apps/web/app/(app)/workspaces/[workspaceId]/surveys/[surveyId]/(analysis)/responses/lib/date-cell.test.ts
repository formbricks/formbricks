import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { formatResponseDateCell } from "./date-cell";

// 13:25 UTC is 14:25 in Berlin, where the bug was seen (ENG-7069).
const CREATED_AT = "2026-11-10T13:25:00.000Z";

describe("formatResponseDateCell", () => {
  // The runtime's own zone must not leak into the cell: the server renders in one zone and the browser
  // hydrates in another, and a different text is React error #418. CI runs in UTC, which would hide that.
  /* eslint-disable turbo/no-undeclared-env-vars -- the zone under test, not app config */
  let originalTimeZone: string | undefined;
  beforeEach(() => {
    originalTimeZone = process.env.TZ;
    process.env.TZ = "Europe/Berlin";
  });
  afterEach(() => {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  });
  /* eslint-enable turbo/no-undeclared-env-vars */

  test("formats in the zone it is given, not the runtime's", () => {
    expect(formatResponseDateCell(CREATED_AT, "en-US", "UTC")).toEqual({
      text: "Nov 10, 2026, 1:25 PM",
      title: "November 10, 2026 at 1:25 PM",
    });
  });

  test("shows the viewer's local time once their zone is known", () => {
    expect(formatResponseDateCell(CREATED_AT, "en-US", "America/New_York")).toEqual({
      text: "Nov 10, 2026, 8:25 AM",
      title: "November 10, 2026 at 8:25 AM",
    });
  });

  test("keeps the user's locale", () => {
    expect(formatResponseDateCell(CREATED_AT, "de-DE", "UTC").text).toBe("10. Nov. 2026, 13:25");
  });
});

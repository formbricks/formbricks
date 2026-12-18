import { describe, expect, test } from "vitest";
import {
  type TCreatedAtOrder,
  type TCreatedAtPosition,
  compareCreatedAt,
} from "@/lib/utils/created-at-keyset";
import { mergeActivityPage } from "./activity-merge";

type TRow = TCreatedAtPosition & { kind: "response" | "display" };

const minute = (n: number) => new Date(Date.UTC(2026, 11, 1, 10, n));

// Ties within a table and across the two tables, as a burst of activity in one millisecond would leave.
const responses: TRow[] = [
  { kind: "response", createdAt: minute(5), id: "r5" },
  { kind: "response", createdAt: minute(3), id: "r3b" },
  { kind: "response", createdAt: minute(3), id: "r3d" },
  { kind: "response", createdAt: minute(1), id: "r1" },
  { kind: "response", createdAt: minute(0), id: "r0" },
];
const displays: TRow[] = [
  { kind: "display", createdAt: minute(4), id: "d4" },
  { kind: "display", createdAt: minute(3), id: "r3c" },
  { kind: "display", createdAt: minute(3), id: "r3a" },
  { kind: "display", createdAt: minute(2), id: "d2" },
  { kind: "display", createdAt: minute(0), id: "d0" },
];

/** What one table's keyset read returns: `take` rows strictly after `after`, in `order`. */
const readTable = (rows: TRow[], order: TCreatedAtOrder, after: TCreatedAtPosition | null, take: number) => {
  const compare = compareCreatedAt(order);
  return [...rows]
    .sort(compare)
    .filter((row) => !after || compare(row, after) > 0)
    .slice(0, take);
};

/** Every page, followed from the first by each page's `next`, as "Load more" does. */
const walk = (order: TCreatedAtOrder, limit: number) => {
  const pages: string[][] = [];
  let after: TCreatedAtPosition | null = null;
  do {
    const page: ReturnType<typeof mergeActivityPage<TRow, TRow>> = mergeActivityPage({
      responses: readTable(responses, order, after, limit + 1),
      displays: readTable(displays, order, after, limit + 1),
      limit,
      order,
    });
    pages.push([...page.responses, ...page.displays].sort(compareCreatedAt(order)).map((row) => row.id));
    after = page.next;
  } while (after && pages.length < 20);
  return pages;
};

const newestFirst = ["r5", "d4", "r3d", "r3c", "r3b", "r3a", "d2", "r1", "r0", "d0"];

describe("mergeActivityPage (ENG-7962)", () => {
  test("pages walk every item of both tables once, newest first, ties broken on id", () => {
    const pages = walk("desc", 3);

    expect(pages).toEqual([["r5", "d4", "r3d"], ["r3c", "r3b", "r3a"], ["d2", "r1", "r0"], ["d0"]]);
  });

  test("oldest first walks the same items in the exact reverse order", () => {
    expect(walk("asc", 4).flat()).toEqual([...newestFirst].reverse());
  });

  test("a page that holds everything has no next page", () => {
    const page = mergeActivityPage({ responses, displays, limit: 10, order: "desc" });

    expect(page.next).toBeNull();
    expect(page.responses).toHaveLength(5);
    expect(page.displays).toHaveLength(5);
  });

  test("the next position is the page's last item, whichever table it came from", () => {
    const page = mergeActivityPage({
      responses: readTable(responses, "desc", null, 4),
      displays: readTable(displays, "desc", null, 4),
      limit: 3,
      order: "desc",
    });

    expect(page.responses.map((row) => row.id)).toEqual(["r5", "r3d"]);
    expect(page.displays.map((row) => row.id)).toEqual(["d4"]);
    expect(page.next).toEqual({ createdAt: minute(3), id: "r3d" });
  });

  test("a contact with no activity has an empty page and no next page", () => {
    expect(mergeActivityPage({ responses: [], displays: [], limit: 25, order: "desc" })).toEqual({
      responses: [],
      displays: [],
      next: null,
    });
  });
});

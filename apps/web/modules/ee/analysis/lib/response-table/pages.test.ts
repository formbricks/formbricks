import { expect, test } from "vitest";
import { type TResponseTablePage, joinResponseTablePages } from "./pages";

const page = (...ids: string[]) =>
  ({ rows: ids.map((id) => ({ nps: id })), table: { rowIds: ids } }) as unknown as TResponseTablePage;

test("a response both pages hold is shown once, where it first stood", () => {
  const rows = joinResponseTablePages([page("a", "b", "c"), page("c", "d")]);
  expect(rows.map(({ id }) => id)).toEqual(["a", "b", "c", "d"]);
  expect(rows[3].cells).toEqual({ nps: "d" });
});

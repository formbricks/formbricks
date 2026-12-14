import {
  type TCreatedAtOrder,
  type TCreatedAtPosition,
  compareCreatedAt,
} from "@/lib/utils/created-at-keyset";

/** How many items, responses and displays combined, one page of a contact's activity holds. */
export const CONTACT_ACTIVITY_PAGE_SIZE = 25;

/**
 * One page of a contact's activity: up to `limit` items of two tables, in `order`. Each table is read for
 * `limit + 1` rows after the same position, so the first `limit` of their merge are the page, and a row left
 * over means there is a next page, starting after the page's last item (`next`).
 */
export const mergeActivityPage = <TResponse extends TCreatedAtPosition, TDisplay extends TCreatedAtPosition>({
  responses,
  displays,
  limit,
  order,
}: {
  responses: readonly TResponse[];
  displays: readonly TDisplay[];
  limit: number;
  order: TCreatedAtOrder;
}): { responses: TResponse[]; displays: TDisplay[]; next: TCreatedAtPosition | null } => {
  const items = [
    ...responses.map((data) => ({ type: "response" as const, data })),
    ...displays.map((data) => ({ type: "display" as const, data })),
  ];
  const compare = compareCreatedAt(order);
  items.sort((a, b) => compare(a.data, b.data));

  const page = items.slice(0, limit);
  const last = page.at(-1);
  return {
    responses: page.flatMap((item) => (item.type === "response" ? [item.data] : [])),
    displays: page.flatMap((item) => (item.type === "display" ? [item.data] : [])),
    next: items.length > limit && last ? { createdAt: last.data.createdAt, id: last.data.id } : null,
  };
};

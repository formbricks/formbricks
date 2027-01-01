import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ColumnDef, type SortingState, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { fn } from "storybook/test";
import { SharedFilterChip } from "./components/shared-filter-chip";
import { ListTable } from "./index";

const data = Array.from({ length: 100 }, (_, index) => ({
  id: String(index + 1),
  answer: index % 5 === 0 ? "A longer response that wraps across multiple lines. ".repeat(4) : "Short answer",
}));
const columns = [
  { accessorKey: "id", header: "Response", size: 90 },
  { accessorKey: "answer", header: "Answer", size: 300 },
];

const SORTABLE_COLUMNS = [
  { accessorKey: "id", header: "Number", size: 90 },
  { accessorKey: "answer", header: "Answer", size: 300, enableSorting: false },
];

const READING_COLUMNS: ColumnDef<(typeof data)[number]>[] = [
  { id: "name", accessorFn: (row) => `Response ${row.id}`, header: "Response", size: 130 },
  { accessorKey: "id", header: "Score", size: 90, meta: { align: "right" } },
  { accessorKey: "answer", header: "Answer", size: 260, meta: { isFluid: true, wraps: true } },
];

const Example = (props: Readonly<{ shouldVirtualizeRows: boolean; isExpanded: boolean }>) => {
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => row.id,
  });
  return (
    <div className="h-96 max-w-xl overflow-y-auto">
      <ListTable {...props} table={table} isLoading={false} hasFilters={false} onClearFilters={fn()} />
    </div>
  );
};

const meta = {
  title: "UI/ListTable",
  component: Example,
  args: { shouldVirtualizeRows: false, isExpanded: false },
  argTypes: {
    shouldVirtualizeRows: { table: { category: "Behavior" } },
    isExpanded: { table: { category: "Appearance" } },
  },
} satisfies Meta<typeof Example>;

export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const Virtualized: Story = { args: { shouldVirtualizeRows: true, isExpanded: true } };

const SortableExample = () => {
  const [sorting, setSorting] = useState<SortingState>([{ id: "id", desc: true }]);
  const table = useReactTable({
    data: useMemo(() => {
      const [sort] = sorting;
      return data.slice(0, 8).sort((a, b) => (Number(a.id) - Number(b.id)) * (sort?.desc ? -1 : 1));
    }, [sorting]),
    columns: SORTABLE_COLUMNS,
    state: { sorting },
    onSortingChange: setSorting,
    manualSorting: true,
    enableSortingRemoval: false,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => row.id,
  });
  return (
    <ListTable
      table={table}
      isLoading={false}
      hasFilters={false}
      onClearFilters={fn()}
      hasNextPage
      onLoadMore={fn()}
    />
  );
};

/** `manualSorting` makes a header sort; `enableSorting: false` keeps a column's header plain. */
export const Sortable: Story = { render: () => <SortableExample /> };

const ReadingExample = () => {
  const table = useReactTable({
    data,
    columns: READING_COLUMNS,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => row.id,
  });
  return (
    <div className="h-96 max-w-xl overflow-auto rounded-lg border border-slate-200">
      <ListTable
        table={table}
        variant="embedded"
        isLoading={false}
        hasFilters={false}
        onClearFilters={fn()}
        hasNextPage
        onLoadMore={fn()}
        pinnedColumnIds={["name"]}
        hasStickyHeader
        footer={<p className="text-xs text-slate-500">100 of 312 responses</p>}
      />
    </div>
  );
};

/** For reading long tables in a box of their own: the header and the first column stay in sight, numbers sit on
 * the right (`meta.align`), and text takes the width left over (`meta.isFluid`) on two lines (`meta.wraps`). */
export const StickyHeader: Story = { render: () => <ReadingExample /> };

/** A pinned filter's chip as an editor sees it, off its default; open it to change its values or who sees it. */
export const PinnedFilter: Story = {
  render: () => (
    <SharedFilterChip
      scope="open"
      property={{
        id: "channel",
        label: "Channel",
        valueType: "string",
        ruleOperators: ["equals"],
        options: ["App", "Email", "Web"].map((value) => ({ value, label: value })),
      }}
      filter={{ property: "channel", operator: "equals", values: ["Web"] }}
      getParts={(property) => ({
        label: `${property.label} is`,
        value: "Web",
        accessibleName: "Channel is Web",
      })}
      defaultValues={["App"]}
      hint="Pinned for everyone. Your picks stay yours until you set them as default."
      onChange={fn()}
      onRemove={fn()}
      onMakeDefault={fn()}
      onChangeScope={fn()}
    />
  ),
};

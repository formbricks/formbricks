import type { Meta, StoryObj } from "@storybook/react-vite";
import { type SortingState, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { fn } from "storybook/test";
import { OpenFilterChip } from "./components/open-filter-chip";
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

/** An Open filter's chip as an editor sees it; open it to change the values or make them the default. */
export const OpenFilter: Story = {
  render: () => (
    <OpenFilterChip
      openFilter={{
        id: "channel",
        property: {
          id: "channel",
          label: "Channel",
          valueType: "string",
          ruleOperators: ["equals"],
          options: ["App", "Email", "Web"].map((value) => ({ value, label: value })),
        },
        filter: { property: "channel", operator: "equals", values: ["Web"] },
        defaultValues: ["App"],
      }}
      hint="Pinned for everyone. Your choice only changes your view."
      onChange={fn()}
      onRemove={fn()}
      onMakeDefault={fn()}
    />
  ),
};

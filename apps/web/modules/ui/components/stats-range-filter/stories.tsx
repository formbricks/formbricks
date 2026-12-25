import { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { type TStatsRangeSelection, resolveStatsRangeSelection } from "@/lib/stats-range";
import { StatsRangeFilter } from "./index";

type StoryProps = React.ComponentProps<typeof StatsRangeFilter>;

// A fixed day, so the named range is the same on every run.
const NOW = new Date("2026-06-15T12:00:00.000Z");

const meta: Meta<StoryProps> = {
  title: "UI/StatsRangeFilter",
  component: StatsRangeFilter,
  tags: ["autodocs"],
  parameters: {
    layout: "padded",
    controls: { include: [] },
    docs: {
      description: {
        component:
          "The **StatsRangeFilter** picks the date range of a page's numbers: a preset or a custom range of whole UTC days. The button names both the preset and the days it stands for. The creative summary and a distribution's page use it; the selection is the caller's, and `resolveStatsRangeSelection` turns it into days.",
      },
    },
  },
  args: { selection: { preset: "last 30 days" }, now: NOW },
  render: function Render(args) {
    const [selection, setSelection] = useState<TStatsRangeSelection>(args.selection);
    return (
      <StatsRangeFilter
        selection={selection}
        range={resolveStatsRangeSelection(selection, args.now)}
        now={args.now}
        onChange={setSelection}
      />
    );
  },
};

export default meta;

type Story = StoryObj<StoryProps>;

export const Default: Story = {};

export const CustomRange: Story = {
  args: { selection: { preset: null, from: new Date(2026, 4, 4), to: new Date(2026, 4, 17) } },
};

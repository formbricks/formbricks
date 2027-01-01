import type { Meta, StoryObj } from "@storybook/react-vite";
import { Bar, BarChart, XAxis } from "recharts";
import { fn } from "storybook/test";
import { type ChartConfig, ChartContainer, ChartLegend, ChartLegendContent } from "./index";

const data = [
  { month: "Jan", app: 12, web: 8 },
  { month: "Feb", app: 9, web: 11 },
  { month: "Mar", app: 15, web: 10 },
];
const config: ChartConfig = {
  app: { label: "App", color: "#00C4B8" },
  web: { label: "Web", color: "#2874D7" },
};

const Example = (props: Pick<React.ComponentProps<typeof ChartLegendContent>, "renderLabel">) => (
  <ChartContainer config={config} className="h-64 w-96">
    <BarChart data={data}>
      <XAxis dataKey="month" />
      <Bar dataKey="app" fill="#00C4B8" />
      <Bar dataKey="web" fill="#2874D7" />
      <ChartLegend content={<ChartLegendContent {...props} />} />
    </BarChart>
  </ChartContainer>
);

const meta: Meta<typeof Example> = {
  title: "UI/Chart",
  component: Example,
  tags: ["autodocs"],
  parameters: { layout: "centered", controls: { sort: "requiredFirst" } },
};

export default meta;

type Story = StoryObj<typeof Example>;

export const Default: Story = {};

const onPick = fn<(dataKey: string) => void>();

/** Entries that do something: each label is drawn as a button. */
export const ClickableLegend: Story = {
  args: {
    renderLabel: (dataKey, label) => (
      <button type="button" className="hover:underline" onClick={() => onPick(dataKey)}>
        {label}
      </button>
    ),
  },
};

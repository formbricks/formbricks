import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { MultiSelect } from "./index";

const OPTIONS = ["App", "Email", "Web"].map((value) => ({ value, label: value }));

const Example = ({ label, placeholder }: Readonly<{ label: string; placeholder: string }>) => {
  const [value, setValue] = useState<string[]>(["App"]);
  return (
    <div className="max-w-sm">
      <MultiSelect
        options={OPTIONS}
        value={value}
        onChange={setValue}
        label={label}
        placeholder={placeholder}
      />
    </div>
  );
};

const meta = {
  title: "UI/MultiSelect",
  component: Example,
  args: { label: "Channels", placeholder: "Select channels…" },
} satisfies Meta<typeof Example>;

export default meta;
type Story = StoryObj<typeof meta>;

/** `label` names the input for screen readers. */
export const Default: Story = {};

import { Meta, StoryObj } from "@storybook/react-vite";
import { useId, useState } from "react";
import { ColorPicker } from "@/modules/ui/components/color-picker";
import { Label } from "@/modules/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { OverridableField } from "./index";

type StoryProps = React.ComponentProps<typeof OverridableField>;

const INHERITED_COLOR = "#0f62fe";

const meta: Meta<StoryProps> = {
  title: "UI/OverridableField",
  component: OverridableField,
  tags: ["autodocs"],
  parameters: {
    layout: "centered",
    controls: { sort: "alpha", exclude: ["children", "htmlFor", "onReset"] },
    docs: {
      description: {
        component:
          "The **OverridableField** wraps a control whose value is inherited until it is set here, such as a brand kit's email colors following its survey style, or a creative following the workspace look. While the field follows the inherited value, a muted hint sits beside the label and is read with it; the control shows the inherited value (a color picker as its placeholder). Once the field holds its own value, the hint becomes a ghost reset button, reachable by Tab and named by `resetLabel`, that hands the field back. Pass `htmlFor` for a single control; without it the field is a group named by its label. The control brings no label of its own.",
      },
    },
  },
  argTypes: {
    label: {
      control: "text",
      description: "The field's name, on the left",
      table: { category: "Content", type: { summary: "string" } },
    },
    hint: {
      control: "text",
      description: "Where the value comes from, shown and read with the label while the field inherits it",
      table: { category: "Content", type: { summary: "string" } },
    },
    resetLabel: {
      control: "text",
      description: "The reset button's name and tooltip: what clicking it does",
      table: { category: "Content", type: { summary: "string" } },
    },
    onReset: {
      description: "Present while the field holds its own value; shows the reset button in place of the hint",
      table: { category: "Behavior", type: { summary: "() => void" } },
    },
    htmlFor: {
      description: "The id of the one control the label names; without it the field is a named group",
      table: { category: "Behavior", type: { summary: "string" } },
    },
  },
  args: {
    label: "Brand",
    hint: "From survey style",
    resetLabel: "Use survey style",
  },
  decorators: [
    (Story) => (
      <div className="w-72">
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<StoryProps>;

/** A color that follows the inherited one until it is set, as the brand kit's Email tab uses it. */
const ColorFieldStory = ({
  initialColor,
  disabled,
  ...args
}: Readonly<StoryProps & { initialColor: string | null; disabled?: boolean }>) => {
  const id = useId();
  const [color, setColor] = useState(initialColor);
  return (
    <fieldset disabled={disabled} className="min-w-0 disabled:opacity-60">
      <OverridableField {...args} htmlFor={id} onReset={color === null ? undefined : () => setColor(null)}>
        <ColorPicker
          id={id}
          color={color ?? ""}
          placeholderColor={INHERITED_COLOR}
          onChange={(value) => setColor(value)}
          disabled={disabled}
        />
      </OverridableField>
    </fieldset>
  );
};

export const Default: Story = {
  render: (args) => <ColorFieldStory {...args} initialColor={null} />,
  parameters: {
    docs: {
      description: {
        story: "Inherited: the hint beside the label, the inherited color as the picker's placeholder.",
      },
    },
  },
};

export const Overridden: Story = {
  render: (args) => <ColorFieldStory {...args} initialColor="#e11d48" />,
  parameters: {
    docs: {
      description: {
        story: "Set here: the reset button replaces the hint; clicking it brings back the inherited color.",
      },
    },
  },
};

export const Disabled: Story = {
  render: (args) => <ColorFieldStory {...args} initialColor="#e11d48" disabled />,
  parameters: {
    docs: {
      description: {
        story: "Inside a disabled fieldset, the control and the reset button are both disabled.",
      },
    },
  },
};

const FONT_WEIGHT_LABELS: Record<string, string> = {
  inherited: "Workspace setting (Medium)",
  "400": "Regular",
  "600": "Semibold",
  "700": "Bold",
};

const SelectStory = (args: StoryProps) => {
  const id = useId();
  const [weight, setWeight] = useState<string | null>(null);
  return (
    <OverridableField {...args} htmlFor={id} onReset={weight === null ? undefined : () => setWeight(null)}>
      <Select value={weight ?? "inherited"} onValueChange={(value) => setWeight(value)}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(FONT_WEIGHT_LABELS).map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </OverridableField>
  );
};

export const WithSelect: Story = {
  render: SelectStory,
  args: { label: "Font weight", hint: "Workspace setting", resetLabel: "Use workspace setting" },
  parameters: {
    docs: {
      description: { story: "Any control fits: here a select, named by the label through `htmlFor`." },
    },
  },
};

const LOGO_CHOICES = [
  { value: "survey", label: "Survey logo" },
  { value: "custom", label: "Own logo" },
  { value: "none", label: "No logo" },
];

const GroupStory = (args: StoryProps) => {
  const ids = useId();
  const [choice, setChoice] = useState<string | null>(null);
  return (
    <OverridableField {...args} onReset={choice === null ? undefined : () => setChoice(null)}>
      <RadioGroup value={choice ?? "survey"} onValueChange={setChoice}>
        {LOGO_CHOICES.map(({ value, label }) => (
          <div key={value} className="flex items-center gap-2">
            <RadioGroupItem id={`${ids}-${value}`} value={value} />
            <Label htmlFor={`${ids}-${value}`}>{label}</Label>
          </div>
        ))}
      </RadioGroup>
    </OverridableField>
  );
};

export const Group: Story = {
  render: GroupStory,
  args: { label: "Logo" },
  parameters: {
    docs: {
      description: {
        story:
          "Without `htmlFor` the field is a group named by its label and hint, for a control of several parts such as a logo slot.",
      },
    },
  },
};

export const LongHint: Story = {
  render: (args) => <ColorFieldStory {...args} initialColor={null} />,
  args: { label: "Canvas background", hint: "From the survey style of the Retail Banking kit" },
  parameters: {
    docs: {
      description: { story: "A hint too long for the row is cut short; its tooltip shows all of it." },
    },
  },
};

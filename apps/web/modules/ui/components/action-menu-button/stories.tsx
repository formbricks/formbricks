import { Meta, StoryObj } from "@storybook/react-vite";
import { RefreshCwIcon, RotateCcwIcon } from "lucide-react";
import { fn } from "storybook/test";
import { AiIcon } from "../ai";
import { ActionMenuButton } from "./index";

const meta: Meta<typeof ActionMenuButton> = {
  title: "UI/ActionMenuButton",
  component: ActionMenuButton,
  tags: ["autodocs"],
  parameters: {
    layout: "centered",
    docs: {
      description: {
        component:
          "The **ActionMenuButton** is one button for a few variants of one action. It opens a menu where each variant has an icon tile, a label and a one-line description, instead of a row of sibling buttons.",
      },
    },
  },
  argTypes: {
    variant: { control: "select", table: { category: "Appearance" } },
    disabled: { control: "boolean", table: { category: "Behavior" } },
    loading: { control: "boolean", table: { category: "Behavior" } },
  },
  args: {
    label: "Regenerate",
    variant: "ai-primary",
    icon: <AiIcon tone="ai-light" />,
    items: [
      {
        id: "refresh",
        icon: <RefreshCwIcon className="size-4" />,
        label: "Refresh topics",
        description: "Keeps your edits, adds new feedback",
        onSelect: fn(),
      },
      {
        id: "start-over",
        icon: <RotateCcwIcon className="size-4" />,
        label: "Start over",
        description: "Builds a fresh tree as a draft",
        onSelect: fn(),
      },
    ],
  },
} satisfies Meta<typeof ActionMenuButton>;

export default meta;

type Story = StoryObj<typeof meta>;

/** Two variants of one AI action, as on the Topics page. */
export const Default: Story = {};

export const Disabled: Story = { args: { disabled: true } };
export const WithoutIcon: Story = { args: { icon: undefined } };
export const WithIcon: Story = { args: { icon: <AiIcon tone="ai-light" /> } };
export const Variants: Story = {
  render: (args) => (
    <div className="flex flex-wrap gap-3">
      {(
        [
          "default",
          "secondary",
          "destructive",
          "outline",
          "ghost",
          "link",
          "ai-primary",
          "ai-secondary",
        ] as const
      ).map((variant) => (
        <ActionMenuButton key={variant} {...args} variant={variant} label={variant} />
      ))}
    </div>
  ),
};

/** One variant can't run now: it stays listed, disabled. */
export const WithDisabledItem: Story = {
  args: {
    items: [
      {
        id: "refresh",
        icon: <RefreshCwIcon className="size-4" />,
        label: "Refresh topics",
        description: "Keeps your edits, adds new feedback",
        disabled: true,
        onSelect: fn(),
      },
      {
        id: "start-over",
        icon: <RotateCcwIcon className="size-4" />,
        label: "Start over",
        description: "Builds a fresh tree as a draft",
        onSelect: fn(),
      },
    ],
  },
};

/** While the action starts, the button shows a spinner and can't be opened. */
export const Loading: Story = {
  args: { loading: true },
};

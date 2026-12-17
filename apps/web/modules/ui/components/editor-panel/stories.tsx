import { Meta, StoryObj } from "@storybook/react-vite";
import { MessageSquareTextIcon, ZapIcon } from "lucide-react";
import { useState } from "react";
import { EditorPanel } from "./index";

type StoryProps = React.ComponentProps<typeof EditorPanel>;

const meta: Meta<StoryProps> = {
  title: "UI/EditorPanel",
  component: EditorPanel,
  tags: ["autodocs"],
  parameters: {
    layout: "padded",
    controls: { sort: "alpha", exclude: ["children", "icon", "onOpenChange", "open", "id", "triggerId"] },
    docs: {
      description: {
        component:
          'The **EditorPanel** is every folding card of an editor: the survey editor\'s Settings and Styling tabs, the Embedded data card, Creatives and the brand kit editor. The header holds an icon, the title in sentence case, an attention dot and, while folded, a one-line summary of the panel\'s values; the summary names the default when nothing is set ("Workspace default", "Off"), so a folded panel never looks empty. The description sits at the top of the open panel. There is no check mark: the dot marks a warning (amber) or an error (red), and the editor opens the panel when a save or publish is refused for something in it. The open state is the caller\'s.',
      },
    },
  },
  argTypes: {
    title: { control: "text", table: { category: "Content", type: { summary: "string" } } },
    summary: {
      control: "text",
      description: "The panel's values in one line while folded, or the default by name",
      table: { category: "Content", type: { summary: "ReactNode" } },
    },
    description: {
      control: "text",
      description: "What the panel is for, at the top of the open panel",
      table: { category: "Content", type: { summary: "ReactNode" } },
    },
    attention: {
      control: "select",
      options: [undefined, "warning", "error"],
      table: { category: "Appearance", type: { summary: '"warning" | "error"' } },
    },
  },
  args: {
    title: "Response options",
    icon: MessageSquareTextIcon,
    summary: "Closes at 500 responses · Spam protection",
    description: "Response limits, redirections and more.",
  },
  render: function Render(args) {
    const [open, setOpen] = useState(false);
    return (
      <div className="max-w-xl">
        <EditorPanel {...args} open={open} onOpenChange={setOpen}>
          <p className="text-sm text-slate-700">The fields of the panel.</p>
        </EditorPanel>
      </div>
    );
  },
};

export default meta;

type Story = StoryObj<StoryProps>;

export const Default: Story = {};

export const DefaultNamed: Story = {
  args: { title: "Survey placement", summary: "Workspace default", description: undefined },
};

export const WithError: Story = {
  args: {
    title: "Survey trigger",
    icon: ZapIcon,
    summary: "No trigger",
    attention: "error",
    description: "Choose the actions which trigger the survey.",
  },
};

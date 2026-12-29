import { Meta, StoryObj } from "@storybook/react-vite";
import { MakeVisibleToWorkspaceButton, RoleAccessMarker } from "./index";

const meta: Meta<typeof RoleAccessMarker> = {
  title: "Survey/Visibility/RoleAccessMarker",
  component: RoleAccessMarker,
  tags: ["autodocs"],
  parameters: {
    layout: "centered",
    docs: {
      description: {
        component:
          "The detail after a restricted survey's name, next to its restricted marker: `role` when the viewer sees it only through their organization role, `author_gone` when its author no longer has an account (the row turns amber and, for someone who can change visibility, offers Make visible).",
      },
    },
  },
  argTypes: {
    kind: {
      control: "select",
      options: ["role", "author_gone"],
      description: "Why the row is marked",
      table: { category: "Appearance", type: { summary: '"role" | "author_gone"' } },
    },
  },
  render: (args) => (
    <div className="flex items-center text-sm text-slate-600">
      <span>Customer interviews Q3</span>
      <RoleAccessMarker {...args} />
    </div>
  ),
};

export default meta;
type Story = StoryObj<typeof RoleAccessMarker>;

export const Default: Story = {
  args: { kind: "role" },
};

export const AuthorGone: Story = {
  args: { kind: "author_gone" },
  render: (args) => (
    <div className="flex items-center gap-4 rounded-xl border border-slate-200 bg-amber-50 p-4 text-sm text-slate-600">
      <span className="flex items-center">
        <span>Customer interviews Q3</span>
        <RoleAccessMarker {...args} />
      </span>
      <MakeVisibleToWorkspaceButton onClick={() => undefined} />
    </div>
  ),
};

export const AuthorGoneReadOnly: Story = {
  args: { kind: "author_gone" },
};

export const MakeVisibleLoading: Story = {
  args: { kind: "author_gone" },
  render: () => <MakeVisibleToWorkspaceButton loading onClick={() => undefined} />,
};

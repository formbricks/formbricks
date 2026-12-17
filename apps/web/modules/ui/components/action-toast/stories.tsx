import { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "../button";
import { ToasterClient } from "../toaster-client";
import { ToastMessage, actionToast } from "./index";

type StoryProps = React.ComponentProps<typeof ToastMessage>;

const meta: Meta<StoryProps> = {
  title: "UI/ActionToast",
  component: ToastMessage,
  tags: ["autodocs"],
  parameters: {
    layout: "centered",
    controls: { sort: "alpha", exclude: ["action", "toastId"] },
    docs: {
      description: {
        component:
          'A toast says one line of text and offers at most one action ("Undo", "Try again", "Reload page"), drawn as a `secondary` `sm` button beside the text; acting on it closes the toast. Show one with `actionToast.success(message, { action })` or `actionToast.error(message, { action })`. An action either runs in place (`onClick`) or goes somewhere (`href`: an app path opens in place, a web address in a new tab). A toast without an action stays a plain `toast.success(message)`. A toast never has a second line.',
      },
    },
  },
  argTypes: {
    message: {
      control: "text",
      description: "What happened, on one line",
      table: { category: "Content", type: { summary: "string" } },
    },
  },
  args: {
    message: "Response deleted",
    toastId: "story",
    action: { label: "Undo", onClick: () => {} },
  },
  render: (args) => (
    <div className="rounded-lg bg-white px-4 py-3 text-sm text-slate-800 shadow-md">
      <ToastMessage {...args} />
    </div>
  ),
};

export default meta;

type Story = StoryObj<StoryProps>;

export const WithAction: Story = {};

export const WithoutAction: Story = {
  args: { message: "Survey paused", action: undefined },
};

export const ActionGoesSomewhere: Story = {
  args: {
    message: "File uploads are not configured",
    action: { label: "Learn more", href: "https://formbricks.com/docs" },
  },
};

export const Live: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div className="flex gap-2">
      <ToasterClient />
      <Button
        variant="secondary"
        onClick={() =>
          actionToast.success("Response deleted", { action: { label: "Undo", onClick: () => {} } })
        }>
        Success with action
      </Button>
      <Button
        variant="secondary"
        onClick={() =>
          actionToast.error("Could not save the survey", {
            action: { label: "Try again", onClick: () => {} },
          })
        }>
        Error with action
      </Button>
    </div>
  ),
};

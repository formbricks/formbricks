import type { Meta, StoryObj } from "@storybook/react-vite";
import { LinkedItemsAlert } from "./index";

const meta: Meta<typeof LinkedItemsAlert> = {
  title: "UI/LinkedItemsAlert",
  component: LinkedItemsAlert,
  tags: ["autodocs"],
  parameters: {
    layout: "centered",
    docs: {
      description: {
        component:
          "Names the items that depend on what a confirmation dialog changes: what links them, what happens to them or what to do first, then their names. Used in the body of `confirmation-modal` and `delete-dialog`.",
      },
    },
  },
};

export default meta;
type Story = StoryObj<typeof LinkedItemsAlert>;

export const ArchiveSurvey: Story = {
  args: {
    title: "Creatives open or show this survey",
    description:
      "They show as Paused while the survey is archived, and lose it if it's deleted after 30 days:",
    names: ["Open Enrollment sign-up"],
  },
};

export const DeleteBlocked: Story = {
  args: {
    title: "Creatives open this Pop-up",
    description: "Point their button at something else, or delete them, before you delete this Pop-up:",
    names: ["Enrollment banner", "Help feedback button"],
  },
};

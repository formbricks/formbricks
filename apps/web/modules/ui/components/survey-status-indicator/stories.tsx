import { Meta, StoryObj } from "@storybook/react-vite";
import { CircleCheckIcon } from "lucide-react";
import { fn } from "storybook/test";
import { StatusActionButton, StatusBadge } from "./index";
import type { TStatusBadgeStatus } from "./lib/status-badge";

const STATUSES: TStatusBadgeStatus[] = [
  "active",
  "scheduled",
  "paused",
  "closed",
  "draft",
  "archived",
  "enabled",
  "disabled",
  "complete",
  "notCompleted",
  "lowQuality",
];

const meta: Meta<typeof StatusBadge> = {
  title: "UI/StatusBadge",
  component: StatusBadge,
  tags: ["autodocs"],
  parameters: {
    layout: "centered",
    docs: {
      description: {
        component:
          "The **StatusBadge** shows where a survey, creative, workflow or response stands, with the same word and colour on every screen. Each feature names its own status as one of the shared statuses. Where the status can change, a **StatusActionButton** beside it names the change.",
      },
    },
  },
  argTypes: {
    status: { control: "select", options: STATUSES, table: { category: "Content" } },
    size: { control: "select", options: ["tiny", "normal"], table: { category: "Appearance" } },
  },
  args: { status: "active", size: "tiny" },
} satisfies Meta<typeof StatusBadge>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Beside a page title. */
export const Normal: Story = { args: { size: "normal" } };

/** Every shared status: live is green, paused and low quality are amber, the rest gray. */
export const AllStatuses: Story = {
  render: (args) => (
    <div className="flex flex-wrap gap-2">
      {STATUSES.map((status) => (
        <StatusBadge key={status} {...args} status={status} />
      ))}
    </div>
  ),
};

/** An active survey's summary: the badge, and a button that names the change, with Close behind its arrow. */
export const WithStatusAction: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <StatusBadge status="active" size="normal" />
      <StatusActionButton
        actions={[
          { id: "pause", label: "Pause survey", onSelect: fn() },
          { id: "close", label: "Close survey", icon: CircleCheckIcon, onSelect: fn() },
        ]}
      />
    </div>
  ),
};

/** A closed survey offers one change, so the button has no arrow. */
export const StatusActionSingle: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <StatusBadge status="closed" size="normal" />
      <StatusActionButton actions={[{ id: "reopen", label: "Reopen survey", onSelect: fn() }]} />
    </div>
  ),
};

/** In an editor header, whose buttons are all `sm`. */
export const StatusActionSmall: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <StatusBadge status="paused" />
      <StatusActionButton
        size="sm"
        actions={[
          { id: "resume", label: "Resume creative", onSelect: fn() },
          { id: "close", label: "Close creative", icon: CircleCheckIcon, onSelect: fn() },
        ]}
      />
    </div>
  ),
};

export const StatusActionLoading: Story = {
  render: () => (
    <StatusActionButton loading actions={[{ id: "pause", label: "Pause survey", onSelect: fn() }]} />
  ),
};

import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { surveyKeys } from "@/modules/survey/list/lib/query";
import { MAX_SURVEY_COLLABORATORS } from "@/modules/survey/visibility/lib/constants";
import type {
  TSurveyCollaborator,
  TSurveyCollaboratorCandidate,
  TSurveyVisibilityState,
} from "@/modules/survey/visibility/types";
import { CollaborateModal } from "./index";

const SURVEY_ID = "story-survey";

const baseState: TSurveyVisibilityState = {
  id: SURVEY_ID,
  visibility: "restricted",
  owner: { name: "Ada Lovelace" },
  access: { via: "owner", canManageVisibility: true },
  callerIsOwner: true,
  collaborators: [],
  blockers: [],
  impact: { memberCount: 12, responseCount: 348 },
  pending: null,
  version: 1,
  allowedTargets: ["restricted", "workspace"],
};

const teams: TSurveyCollaboratorCandidate[] = [
  { type: "team", id: "compliance", name: "Compliance", memberCount: 4, workspaceAccess: "read" },
  { type: "team", id: "mortgages", name: "Mortgages", memberCount: 8, workspaceAccess: "write" },
];
const candidates: TSurveyCollaboratorCandidate[] = [
  ...teams,
  {
    type: "user",
    id: "ada",
    name: "Ada Lovelace",
    email: "ada@example.com",
    workspaceAccess: "write",
    isSurveyOwner: true,
  },
  {
    type: "user",
    id: "lee",
    name: "Lee Park",
    email: "lee@example.com",
    workspaceAccess: "write",
    isSurveyOwner: false,
  },
];
const collaborators: TSurveyCollaborator[] = [
  {
    type: "team",
    id: "compliance",
    name: "Compliance",
    memberCount: 4,
    workspaceAccess: "read",
    permission: "write",
  },
  {
    type: "team",
    id: "mortgages",
    name: "Mortgages",
    memberCount: 8,
    workspaceAccess: "write",
    permission: "write",
  },
  {
    type: "user",
    id: "lee",
    name: "Lee Park",
    email: "lee@example.com",
    workspaceAccess: "write",
    permission: "read",
  },
];

/** Seeds the queries so the story renders without a backend. */
const withVisibilityState = (state: TSurveyVisibilityState | null): Decorator => {
  const WithVisibilityState: Decorator = (Story) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    if (state) queryClient.setQueryData(surveyKeys.visibility(SURVEY_ID), state);
    queryClient.setQueryData(surveyKeys.collaboratorCandidates(SURVEY_ID, ""), candidates);
    queryClient.setQueryData(surveyKeys.suggestedCollaborators(SURVEY_ID), teams);
    return (
      <QueryClientProvider client={queryClient}>
        <Story />
      </QueryClientProvider>
    );
  };
  return WithVisibilityState;
};

const meta: Meta<typeof CollaborateModal> = {
  title: "Survey/Visibility/CollaborateModal",
  component: CollaborateModal,
  tags: ["autodocs"],
  parameters: {
    layout: "centered",
    docs: {
      description: {
        component:
          "Who can see a survey: Restricted, shared with teams and people at Read or Write, or visible to the workspace. Restricting opens the confirmation; every other change saves directly.",
      },
    },
  },
  argTypes: {
    open: {
      control: "boolean",
      description: "Whether the modal is open",
      table: { category: "Behavior", type: { summary: "boolean" } },
    },
    setOpen: { action: "setOpen", table: { category: "Behavior" } },
    onVisibilityChanged: { action: "visibilityChanged", table: { category: "Behavior" } },
    onVisibilityNotEnabled: { action: "visibilityNotEnabled", table: { category: "Behavior" } },
    listQueryKey: { control: false, table: { category: "Behavior" } },
    surveyId: { control: false, table: { category: "Behavior", type: { summary: "string" } } },
    activation: {
      control: false,
      description: "Set while the dialog asks who can see a draft that is about to go live",
      table: { category: "Behavior" },
    },
  },
};

export default meta;
type Story = StoryObj<typeof CollaborateModal>;

const baseArgs = {
  open: true,
  setOpen: () => undefined,
  onVisibilityNotEnabled: () => undefined,
  surveyId: SURVEY_ID,
};

export const Default: Story = { args: baseArgs, decorators: [withVisibilityState(baseState)] };

/** Compliance only has Read on the workspace, so its Write shows as Read with the reason in a tooltip. */
export const WithCollaborators: Story = {
  args: baseArgs,
  decorators: [withVisibilityState({ ...baseState, collaborators })],
};

export const CollaboratorLimitReached: Story = {
  args: baseArgs,
  decorators: [
    withVisibilityState({
      ...baseState,
      collaborators: Array.from({ length: MAX_SURVEY_COLLABORATORS }, (_, index) => ({
        type: "user",
        id: `person-${index}`,
        name: `Person ${index + 1}`,
        email: `person-${index + 1}@example.com`,
        workspaceAccess: "write",
        permission: "read",
      })),
    }),
  ],
};

/** The survey owner activates a Restricted draft: their teams start on the list, at Write. */
export const Activation: Story = {
  args: {
    ...baseArgs,
    activation: { isScheduling: false, isActivating: false, onActivate: () => Promise.resolve() },
  },
  decorators: [withVisibilityState(baseState)],
};

export const VisibleToWorkspace: Story = {
  args: baseArgs,
  decorators: [
    withVisibilityState({
      ...baseState,
      visibility: "workspace",
      access: { via: "workspace", canManageVisibility: true },
    }),
  ],
};

export const ManagerViewingSomeoneElsesSurvey: Story = {
  args: baseArgs,
  decorators: [
    withVisibilityState({ ...baseState, access: { via: "organizationRole", canManageVisibility: true } }),
  ],
};

export const AuthorGoneCannotRestrict: Story = {
  args: baseArgs,
  decorators: [
    withVisibilityState({
      ...baseState,
      visibility: "workspace",
      owner: null,
      access: { via: "workspace", canManageVisibility: true },
      allowedTargets: ["workspace"],
    }),
  ],
};

/**
 * Connections hold the survey visible. Restricted stays selectable; picking it lists the blocking
 * connections under the select and keeps Save disabled, and picking Visible again hides the list.
 */
export const BlockedByConnections: Story = {
  args: baseArgs,
  parameters: {
    docs: {
      description: {
        story:
          "Open the select and pick Restricted: the blocking connections appear below it and Save stays disabled.",
      },
    },
  },
  decorators: [
    withVisibilityState({
      ...baseState,
      visibility: "workspace",
      access: { via: "workspace", canManageVisibility: true },
      allowedTargets: ["workspace"],
      blockers: [
        { id: "i1", name: "Google Sheets", type: "integration" },
        { id: "w1", name: "CRM sync", type: "webhook" },
      ],
    }),
  ],
};

export const PendingGrant: Story = {
  args: baseArgs,
  decorators: [withVisibilityState({ ...baseState, pending: "workspace", version: 2 })],
};

export const PendingRestriction: Story = {
  args: baseArgs,
  decorators: [
    withVisibilityState({ ...baseState, visibility: "workspace", pending: "restricted", version: 2 }),
  ],
};

export const Loading: Story = { args: baseArgs, decorators: [withVisibilityState(null)] };

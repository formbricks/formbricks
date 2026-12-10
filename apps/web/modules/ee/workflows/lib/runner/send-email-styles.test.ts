import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TWorkflowExecutableDefinition } from "@formbricks/workflows";
import type { TBrandKitEmailSource } from "@/modules/brand-kits/lib/email-source";
import { loadSendEmailStyles } from "./send-email-styles";

const { mockGetUsable, mockGetDefault, mockGetBranding, mockWarn } = vi.hoisted(() => ({
  mockGetUsable: vi.fn(),
  mockGetDefault: vi.fn(),
  mockGetBranding: vi.fn(),
  mockWarn: vi.fn(),
}));

vi.mock("@/modules/brand-kits/lib/email-source", () => ({
  getUsableBrandKitEmailSources: mockGetUsable,
  getWorkspaceDefaultBrandKitEmailSource: mockGetDefault,
}));
vi.mock("@/modules/brand-kits/lib/respondent-email-branding", () => ({
  getShowFormbricksBrandingInRespondentEmails: mockGetBranding,
}));
vi.mock("@formbricks/logger", () => ({ logger: { warn: mockWarn, info: vi.fn(), error: vi.fn() } }));

const kit = (id: string, brandColor: string): TBrandKitEmailSource => ({
  id,
  styling: { allowStyleOverwrite: true, brandColor: { light: brandColor } },
  logo: null,
  email: {
    logo: null,
    brand: null,
    brandText: null,
    cardBackground: null,
    cardText: null,
    canvasBackground: null,
    canvasText: null,
    footer: null,
    font: null,
    styleSurveyEmails: null,
  },
});

const PICKED = kit("clkitpicked00000000000001", "#0f766e");
const DEFAULT = kit("clkitdefault0000000000002", "#be123c");

const emailStep = (id: string, brandKitId?: string) => ({
  id,
  type: "action" as const,
  actionType: "send_email" as const,
  config: {
    to: "jane@example.com",
    from: "team@example.com",
    replyTo: [],
    subject: "Hi",
    body: "<p>Hi</p>",
    attachResponseData: false,
    ...(brandKitId ? { brandKitId } : {}),
  },
});

const definitionWith = (...nodes: ReturnType<typeof emailStep>[]) =>
  ({
    schemaVersion: 1,
    trigger: { id: "trigger", type: "trigger", triggerType: "webhook", config: {} },
    nodes,
    edges: [],
    entryNodeId: "trigger",
  }) as unknown as TWorkflowExecutableDefinition;

const load = (definition: TWorkflowExecutableDefinition) =>
  loadSendEmailStyles({ workflowId: "wf", workspaceId: "ws", organizationId: "org", definition });

describe("loadSendEmailStyles (ADR 0096)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUsable.mockResolvedValue(new Map([[PICKED.id, PICKED]]));
    mockGetDefault.mockResolvedValue(DEFAULT);
    mockGetBranding.mockResolvedValue(true);
  });

  test("a step uses its kit's style even when the kit keeps its survey emails in Formbricks' look", async () => {
    const classic = { ...PICKED, email: { ...PICKED.email, styleSurveyEmails: false } };
    mockGetUsable.mockResolvedValue(new Map([[classic.id, classic]]));

    const styles = await load(definitionWith(emailStep("email", classic.id)));

    expect(styles.get("email")?.brandColor).toBe("#0f766e");
  });

  test("each step sends in its own kit, and the Workspace default kit is not read", async () => {
    const styles = await load(definitionWith(emailStep("email", PICKED.id)));

    expect(styles.get("email")?.brandColor).toBe("#0f766e");
    expect(mockGetUsable).toHaveBeenCalledWith("ws", [PICKED.id]);
    expect(mockGetDefault).not.toHaveBeenCalled();
    expect(mockWarn).not.toHaveBeenCalled();
  });

  test("a step whose kit is gone or unavailable sends in the Workspace default kit, and says so in the log", async () => {
    const styles = await load(
      definitionWith(emailStep("gone", "clkitgone0000000000000003"), emailStep("none"))
    );

    expect(styles.get("gone")?.brandColor).toBe("#be123c");
    expect(styles.get("none")?.brandColor).toBe("#be123c");
    expect(mockWarn).toHaveBeenCalledWith(
      expect.objectContaining({ workflowId: "wf", stepId: "gone", brandKitId: "clkitgone0000000000000003" }),
      expect.stringMatching(/Workspace default kit/)
    );
    expect(mockWarn).toHaveBeenCalledTimes(2);
  });

  test("the organization's respondent-email branding setting reaches every style", async () => {
    mockGetBranding.mockResolvedValue(false);

    const styles = await load(definitionWith(emailStep("email", PICKED.id)));

    expect(styles.get("email")?.showFormbricksBranding).toBe(false);
    expect(mockGetBranding).toHaveBeenCalledWith("org");
  });

  test("a run without a Send email step reads no kit", async () => {
    expect((await load(definitionWith())).size).toBe(0);
    expect(mockGetUsable).not.toHaveBeenCalled();
    expect(mockGetBranding).not.toHaveBeenCalled();
  });
});

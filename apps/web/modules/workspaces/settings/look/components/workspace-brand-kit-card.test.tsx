import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type TWorkspace } from "@formbricks/types/workspace";
import { type TBrandKitOption } from "@/modules/brand-kits/lib/kit-look";
import { WorkspaceBrandKitCard } from "./workspace-brand-kit-card";

const mutate = vi.fn();
let isPending = false;
const kit = (id: string): TBrandKitOption =>
  ({
    id,
    name: id,
    isWorkspaceDefault: id === "kit-a",
    styling: {},
    logo: null,
  }) as unknown as TBrandKitOption;

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("react-hot-toast", () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/app/lib/templates", () => ({ previewSurvey: () => ({}) }));
vi.mock("@/modules/api/lib/v3-client", () => ({ getV3ApiErrorMessage: () => "error" }));
vi.mock("@/modules/ui/components/theme-styling-preview-survey", () => ({
  ThemeStylingPreviewSurvey: () => <div />,
}));
vi.mock("@/modules/brand-kits/hooks/use-workspace-brand-kits", () => ({
  useWorkspaceBrandKits: () => ({ data: [kit("kit-a"), kit("kit-b")], isError: false }),
  useSetWorkspaceDefaultBrandKit: () => ({ mutate, isPending }),
}));
vi.mock("@/modules/brand-kits/components/brand-kit-picker", () => ({
  BrandKitPicker: ({
    kits,
    value,
    onChange,
    disabled,
  }: Readonly<{
    kits: TBrandKitOption[];
    value: string;
    onChange: (id: string) => void;
    disabled: boolean;
  }>) => (
    <div role="radiogroup" data-value={value} data-disabled={String(disabled)}>
      {kits.map((kit: TBrandKitOption) => (
        <button key={kit.id} type="button" onClick={() => onChange(kit.id)}>
          {kit.name}
        </button>
      ))}
    </div>
  ),
}));

const renderCard = (canManage = true) =>
  render(
    <WorkspaceBrandKitCard
      workspace={{ id: "ws", name: "WS", organizationId: "org" } as unknown as TWorkspace}
      defaultBrandKit={kit("kit-a")}
      canManage={canManage}
      canEditBrandKits={false}
      publicDomain="https://x.test"
    />
  );

describe("WorkspaceBrandKitCard", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    isPending = false;
  });

  test("picking a kit does not save until Save is pressed and confirmed", () => {
    renderCard();
    const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "common.save" });
    expect(save().disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "kit-b" }));
    expect(mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("radiogroup").getAttribute("data-value")).toBe("kit-b");
    expect(save().disabled).toBe(false);

    fireEvent.click(save());
    expect(mutate).not.toHaveBeenCalled();
    expect(screen.getByText("workspace.look.workspace_default_kit_confirm_description")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "workspace.look.workspace_default_kit_confirm" }));
    expect(mutate).toHaveBeenCalledWith("kit-b", expect.any(Object));
  });

  test("cancelling the confirmation keeps the old default", () => {
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "kit-b" }));
    fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: "common.save" }));
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(mutate).not.toHaveBeenCalled();
  });

  test("picking the saved default back leaves nothing to save", () => {
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "kit-b" }));
    fireEvent.click(screen.getByRole("button", { name: "kit-a" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "common.save" }).disabled).toBe(true);
  });

  test("the group stays enabled while a save is pending", () => {
    isPending = true;
    renderCard();
    expect(screen.getByRole("radiogroup").getAttribute("data-disabled")).toBe("false");
  });

  test("hides Save and disables the group without manage access", () => {
    renderCard(false);
    expect(screen.queryByRole("button", { name: "common.save" })).toBeNull();
    expect(screen.getByRole("radiogroup").getAttribute("data-disabled")).toBe("true");
  });
});

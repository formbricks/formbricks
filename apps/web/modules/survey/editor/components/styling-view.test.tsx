import { cleanup, render } from "@testing-library/react";
import { type ComponentProps, useEffect, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { StylingView } from "./styling-view";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: () => null,
}));
vi.mock("react-hot-toast", () => ({ default: { success: vi.fn() } }));
vi.mock("next/link", () => ({ default: () => null }));
vi.mock("@/modules/brand-kits/components/brand-kit-picker", () => ({
  BrandKitPicker: () => <div data-testid="picker" />,
}));
vi.mock("@/modules/brand-kits/components/editor/styling-panels", () => ({ StylingPanels: () => null }));
vi.mock("@/modules/ui/components/advanced-option-toggle", () => ({ AdvancedOptionToggle: () => null }));
vi.mock("@/modules/ui/components/alert-dialog", () => ({ AlertDialog: () => null }));

type TViewProps = ComponentProps<typeof StylingView>;
type TKit = TViewProps["selectedBrandKit"];

const kit = (id: string, brandColor: string) =>
  ({
    id,
    name: id,
    isWorkspaceDefault: false,
    styling: { brandColor: { light: brandColor }, allowStyleOverwrite: true },
  }) as unknown as TKit;

let latestSurvey: TSurvey;

const Harness = ({ selected }: Readonly<{ selected: TKit }>) => {
  const [survey, setSurvey] = useState({ type: "link", styling: null } as unknown as TSurvey);
  useEffect(() => {
    latestSurvey = survey;
  }, [survey]);
  return (
    <StylingView
      workspaceId="ws"
      workspace={
        { id: "ws", organizationId: "org", styling: selected.styling } as unknown as TViewProps["workspace"]
      }
      brandKits={[selected]}
      selectedBrandKit={selected}
      onBrandKitChange={vi.fn()}
      isBrandKitListFailed={false}
      canEditBrandKits={false}
      localSurvey={survey}
      setLocalSurvey={setSurvey}
      colors={[]}
      styling={null}
      setStyling={vi.fn()}
      localStylingChanges={null}
      setLocalStylingChanges={vi.fn()}
      isUnsplashConfigured={false}
      isCxMode={false}
      isStorageConfigured
      customCssEditor={{} as unknown as TViewProps["customCssEditor"]}
      customCssValidation={{} as unknown as TViewProps["customCssValidation"]}
      savedCustomCss={null}
    />
  );
};

describe("StylingView kit switch", () => {
  afterEach(cleanup);

  test("keeps the picker mounted and does not write the kit's values into the survey", () => {
    const { rerender, getByTestId } = render(<Harness selected={kit("a", "#111111")} />);
    const pickerNode = getByTestId("picker");

    rerender(<Harness selected={kit("b", "#222222")} />);

    expect(getByTestId("picker")).toBe(pickerNode);
    expect(latestSurvey.styling).toBeNull();
  });
});

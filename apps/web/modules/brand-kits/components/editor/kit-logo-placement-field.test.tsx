import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { KitLogoPlacementField } from "./kit-logo-placement-field";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("KitLogoPlacementField", () => {
  afterEach(cleanup);

  test("offers the four placements in one labelled group, with the kit's checked", () => {
    render(<KitLogoPlacementField value="topCenter" onChange={vi.fn()} />);

    const group = screen.getByRole("radiogroup", {
      name: "workspace.settings.brand_kits.editor.logo_placement",
    });
    expect(group).toBeInTheDocument();
    expect(screen.getAllByRole("radio")).toHaveLength(4);
    expect(
      screen.getByRole("radio", { name: "workspace.settings.brand_kits.editor.logo_placement_top_center" })
    ).toBeChecked();
    expect(
      screen.getByRole("radio", { name: "workspace.settings.brand_kits.editor.logo_placement_top_left" })
    ).not.toBeChecked();
    expect(
      screen.getByRole("radio", { name: "workspace.settings.brand_kits.editor.logo_placement_top_right" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: "workspace.settings.brand_kits.editor.logo_placement_card" })
    ).toBeInTheDocument();
  });

  test("reports the placement picked by its label", () => {
    const onChange = vi.fn();
    render(<KitLogoPlacementField value="topLeft" onChange={onChange} />);

    fireEvent.click(screen.getByText("workspace.settings.brand_kits.editor.logo_placement_card"));

    expect(onChange).toHaveBeenCalledWith("card");
  });
});

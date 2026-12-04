import { act, renderHook } from "@testing-library/react";
import { useController, useForm } from "react-hook-form";
import { describe, expect, test } from "vitest";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { toFormStyling } from "./editor-form";

/** The kit editor's form as it opens, with the Font field (a controlled `pageFont`) registered. */
const openEditorForm = (styling: TWorkspaceStyling) =>
  renderHook(() => {
    const form = useForm<TWorkspaceStyling>({ defaultValues: toFormStyling(styling) });
    useController({ control: form.control, name: "pageFont" });
    return form;
  });

describe("toFormStyling", () => {
  test("an upgraded kit, saved without pageFont, opens with no unsaved changes", async () => {
    const { result } = openEditorForm({ allowStyleOverwrite: true, brandColor: { light: "#7c3aed" } });
    await act(async () => {});

    expect(result.current.formState.isDirty).toBe(false);
    expect(result.current.getValues("pageFont")).toBe(false);
  });

  test("keeps a kit's own pageFont", () => {
    expect(toFormStyling({ allowStyleOverwrite: true, pageFont: true }).pageFont).toBe(true);
  });

  test("drops nullish values so the defaults stay", () => {
    const values = toFormStyling({ allowStyleOverwrite: true, roundness: null });
    expect(values.roundness).not.toBeNull();
  });
});

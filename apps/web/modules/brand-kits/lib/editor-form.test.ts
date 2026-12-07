/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from "@testing-library/react";
import { useController, useForm } from "react-hook-form";
import { describe, expect, test } from "vitest";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { ZWorkspaceStyling } from "@formbricks/types/workspace";
import { isSameFormStyling, toFormStyling } from "./editor-form";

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

describe("isSameFormStyling", () => {
  test("the form's values match the schema's parsed copy, whose keys come in another order", () => {
    const formValues = toFormStyling({ brandColor: { light: "#123456" } } as TWorkspaceStyling);
    const parsed = ZWorkspaceStyling.parse(formValues);
    expect(JSON.stringify(parsed)).not.toBe(JSON.stringify(formValues));
    expect(isSameFormStyling(formValues, parsed)).toBe(true);
  });

  test("an edit made while the save was pending counts as a difference", () => {
    const submitted = toFormStyling({ brandColor: { light: "#123456" } } as TWorkspaceStyling);
    const edited = { ...submitted, brandColor: { light: "#654321" } };
    expect(isSameFormStyling(edited, submitted)).toBe(false);
  });
});

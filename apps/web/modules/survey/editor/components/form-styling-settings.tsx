"use client";

import * as Collapsible from "@radix-ui/react-collapsible";
import { CheckIcon, SparklesIcon } from "lucide-react";
import React, { useState } from "react";
import { UseFormReturn } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { TSurveyStyling } from "@formbricks/types/surveys/types";
import { TWorkspaceStyling } from "@formbricks/types/workspace";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import { useStylingAppearance } from "@/modules/ui/components/styling-appearance";
import {
  ColorField,
  DimensionInput,
  NumberField,
  PageFontField,
  StylingSection,
  TextField,
} from "@/modules/ui/components/styling-fields";
import { useColorFieldFocusKey } from "@/modules/ui/components/styling-fields/color-field-attention";

type FormStylingSettingsProps = {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  isSettingsPage?: boolean;
  disabled?: boolean;
  form: UseFormReturn<TWorkspaceStyling | TSurveyStyling>;
  onSuggestColorsClick?: () => void;
  /** Rendered right under the brand color, e.g. its dark contrast warnings. */
  brandColorNotice?: React.ReactNode;
  /**
   * Shows the Font field (ENG-3864), for app surveys only: link surveys always use the survey font. The
   * value is what the survey renders in while its own styling has no Page font yet: the workspace's.
   */
  pageFontFallback?: boolean;
  /** Only the settings, open and without this card's header: a folding panel of its own holds them. */
  embedded?: boolean;
};

// The folding section each color field a contrast warning can name sits in.
const SECTION_OF: Partial<Record<string, "headlines" | "inputs" | "buttons" | "options">> = {
  elementHeadlineColor: "headlines",
  elementDescriptionColor: "headlines",
  elementUpperLabelColor: "headlines",
  inputTextColor: "inputs",
  buttonBgColor: "buttons",
  buttonTextColor: "buttons",
  optionLabelColor: "options",
};

const getSectionOf = (key: string | null) => (key ? SECTION_OF[key] : undefined);

/**
 * A styling panel's field grid. Each field fills its cell as a column and its description takes the spare
 * height, so a row's titles line up at the top and its inputs at the bottom when a description wraps.
 */
// `:not(.hidden)` keeps a hidden placeholder hidden instead of turning it into an empty cell.
const STYLING_FIELD_GRID = "grid gap-4 [&>*:not(.hidden)]:flex [&>*]:flex-col [&>*>p:nth-child(2)]:flex-1";

export const FormStylingSettings = ({
  open,
  isSettingsPage = false,
  disabled = false,
  setOpen,
  form,
  onSuggestColorsClick,
  brandColorNotice,
  pageFontFallback,
  embedded = false,
}: Readonly<FormStylingSettingsProps>) => {
  const { t } = useTranslation();
  const fieldGridCols = embedded ? "grid-cols-3" : "grid-cols-2";
  // In Dark the brand color field shows an "Automatic" hint under the input; the button keeps the
  // same bottom offset so it stays level with the input instead of the hint.
  const appearance = useStylingAppearance();

  const [headlinesOpen, setHeadlinesOpen] = useState(false);
  const [inputsOpen, setInputsOpen] = useState(false);
  const [buttonsOpen, setButtonsOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);

  // A contrast warning entry asking for a field in a folded section opens that section; the field then
  // takes focus as it renders. Adjusted while rendering when the request changes, not in an effect.
  const focusKey = useColorFieldFocusKey();
  const [seenFocusKey, setSeenFocusKey] = useState(focusKey);
  if (focusKey !== seenFocusKey) {
    setSeenFocusKey(focusKey);
    const section = getSectionOf(focusKey);
    if (section) {
      const openSection = {
        headlines: setHeadlinesOpen,
        inputs: setInputsOpen,
        buttons: setButtonsOpen,
        options: setOptionsOpen,
      };
      openSection[section](true);
    }
  }

  return (
    <Collapsible.Root
      open={embedded || open}
      onOpenChange={(openState) => {
        if (disabled) return;
        setOpen(openState);
      }}
      className={cn(
        "w-full rounded-lg border border-slate-300 bg-white",
        embedded && "border-none bg-transparent [&>div>div]:px-0"
      )}>
      <Collapsible.CollapsibleTrigger
        asChild
        hidden={embedded}
        disabled={disabled}
        className={cn(
          "w-full cursor-pointer rounded-lg hover:bg-slate-50",
          disabled && "cursor-not-allowed opacity-60 hover:bg-white"
        )}>
        <div className="inline-flex px-4 py-4">
          {!isSettingsPage && (
            <div className="flex items-center pr-5 pl-2">
              <CheckIcon
                strokeWidth={3}
                className="size-7 rounded-full border border-green-300 bg-green-100 p-1.5 text-green-600"
              />
            </div>
          )}

          <div>
            <p className={cn("font-semibold text-slate-800", isSettingsPage ? "text-sm" : "text-base")}>
              {t("workspace.surveys.edit.survey_styling")}
            </p>
            <p className={cn("mt-1 text-slate-500", isSettingsPage ? "text-xs" : "text-sm")}>
              {t("workspace.surveys.edit.style_the_question_texts_descriptions_and_input_fields")}
            </p>
          </div>
        </div>
      </Collapsible.CollapsibleTrigger>

      <Collapsible.CollapsibleContent className="flex flex-col overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
        <hr className={cn("py-1 text-slate-600", embedded && "hidden")} />

        <div className="flex flex-col gap-6 p-6">
          {!isSettingsPage && (
            <div className="grid grid-cols-2 items-end gap-4">
              <ColorField
                form={form}
                name="brandColor.light"
                label={t("workspace.surveys.edit.brand_color")}
                description={t("workspace.surveys.edit.brand_color_description")}
              />
              <Button
                type="button"
                variant="default"
                className={cn("h-10 justify-center gap-1", appearance === "dark" && "mb-5")}
                onClick={onSuggestColorsClick}
                disabled={disabled || !onSuggestColorsClick}>
                <SparklesIcon className="mr-2 size-4" />
                {t("workspace.look.suggest_colors")}
              </Button>
            </div>
          )}
          {!isSettingsPage && brandColorNotice}

          {pageFontFallback !== undefined && (
            <PageFontField
              form={form}
              description={t("workspace.look.font_survey_description")}
              fallback={pageFontFallback}
              disabled={disabled}
            />
          )}

          {/* Headlines & Descriptions */}
          <StylingSection
            title={t("workspace.look.advanced_styling_section_headlines")}
            open={headlinesOpen}
            setOpen={setHeadlinesOpen}>
            <div className={cn(STYLING_FIELD_GRID, fieldGridCols)}>
              <ColorField
                form={form}
                name="elementHeadlineColor.light"
                label={t("workspace.look.advanced_styling_field_headline_color")}
                description={t("workspace.look.advanced_styling_field_headline_color_description")}
              />
              <ColorField
                form={form}
                name="elementDescriptionColor.light"
                label={t("workspace.look.advanced_styling_field_description_color")}
                description={t("workspace.look.advanced_styling_field_description_color_description")}
              />
              <DimensionInput
                form={form}
                name="elementHeadlineFontSize"
                label={t("workspace.look.advanced_styling_field_headline_size")}
                description={t("workspace.look.advanced_styling_field_headline_size_description")}
              />
              <DimensionInput
                form={form}
                name="elementDescriptionFontSize"
                label={t("workspace.look.advanced_styling_field_description_size")}
                description={t("workspace.look.advanced_styling_field_description_size_description")}
              />
              <NumberField
                form={form}
                name="elementHeadlineFontWeight"
                label={t("workspace.look.advanced_styling_field_headline_weight")}
                description={t("workspace.look.advanced_styling_field_headline_weight_description")}
                step={100}
                min={100}
                max={900}
              />
              <NumberField
                form={form}
                name="elementDescriptionFontWeight"
                label={t("workspace.look.advanced_styling_field_description_weight")}
                description={t("workspace.look.advanced_styling_field_description_weight_description")}
                step={100}
                min={100}
                max={900}
              />
              <div className={cn(embedded && "col-start-3 row-start-1")}>
                <ColorField
                  form={form}
                  name="elementUpperLabelColor.light"
                  label={t("workspace.look.advanced_styling_field_upper_label_color")}
                  description={t("workspace.look.advanced_styling_field_upper_label_color_description")}
                />
              </div>
              <div className={cn(embedded && "col-start-3 row-start-2")}>
                <DimensionInput
                  form={form}
                  name="elementUpperLabelFontSize"
                  label={t("workspace.look.advanced_styling_field_upper_label_size")}
                  description={t("workspace.look.advanced_styling_field_upper_label_size_description")}
                />
              </div>
              <div className={cn(embedded && "col-start-3 row-start-3")}>
                <NumberField
                  form={form}
                  name="elementUpperLabelFontWeight"
                  label={t("workspace.look.advanced_styling_field_upper_label_weight")}
                  description={t("workspace.look.advanced_styling_field_upper_label_weight_description")}
                  step={100}
                  min={100}
                  max={900}
                />
              </div>
            </div>
          </StylingSection>

          {/* Inputs */}
          <StylingSection
            title={t("workspace.look.advanced_styling_section_inputs")}
            open={inputsOpen}
            setOpen={setInputsOpen}>
            <div className={cn(STYLING_FIELD_GRID, fieldGridCols)}>
              <ColorField
                form={form}
                name="inputBgColor.light"
                label={t("workspace.surveys.edit.input_color")}
                description={t("workspace.surveys.edit.input_color_description")}
              />
              <ColorField
                form={form}
                name="inputBorderColor.light"
                label={t("workspace.surveys.edit.input_border_color")}
                description={t("workspace.surveys.edit.input_border_color_description")}
              />
              <ColorField
                form={form}
                name="inputTextColor.light"
                label={t("workspace.look.advanced_styling_field_input_text")}
                description={t("workspace.look.advanced_styling_field_input_text_description")}
              />
              <div className="hidden" /> {/* Spacer if needed, or remove for auto flow */}
              <DimensionInput
                form={form}
                name="inputBorderRadius"
                label={t("workspace.look.advanced_styling_field_border_radius")}
                description={t("workspace.look.advanced_styling_field_input_border_radius_description")}
              />
              <DimensionInput
                form={form}
                name="inputHeight"
                label={t("workspace.look.advanced_styling_field_height")}
                description={t("workspace.look.advanced_styling_field_input_height_description")}
              />
              <DimensionInput
                form={form}
                name="inputFontSize"
                label={t("workspace.look.advanced_styling_field_font_size")}
                description={t("workspace.look.advanced_styling_field_input_font_size_description")}
              />
              <DimensionInput
                form={form}
                name="inputPaddingX"
                label={t("workspace.look.advanced_styling_field_padding_x")}
                description={t("workspace.look.advanced_styling_field_input_padding_x_description")}
              />
              <DimensionInput
                form={form}
                name="inputPaddingY"
                label={t("workspace.look.advanced_styling_field_padding_y")}
                description={t("workspace.look.advanced_styling_field_input_padding_y_description")}
              />
              <NumberField
                form={form}
                name="inputPlaceholderOpacity"
                label={t("workspace.look.advanced_styling_field_placeholder_opacity")}
                description={t("workspace.look.advanced_styling_field_input_placeholder_opacity_description")}
                step={0.1}
                max={1}
              />
              <TextField
                form={form}
                name="inputShadow"
                label={t("workspace.look.advanced_styling_field_shadow")}
                description={t("workspace.look.advanced_styling_field_input_shadow_description")}
                // A shadow value (`0 1px 2px 0 rgb(0 0 0 / 0.05)`) doesn't fit one column.
                className="col-span-2"
              />
            </div>
          </StylingSection>

          {/* Buttons */}
          <StylingSection
            title={t("workspace.look.advanced_styling_section_buttons")}
            open={buttonsOpen}
            setOpen={setButtonsOpen}>
            <div className={cn(STYLING_FIELD_GRID, fieldGridCols)}>
              <ColorField
                form={form}
                name="buttonBgColor.light"
                label={t("workspace.look.advanced_styling_field_button_bg")}
                description={t("workspace.look.advanced_styling_field_button_bg_description")}
              />
              <ColorField
                form={form}
                name="buttonTextColor.light"
                label={t("workspace.look.advanced_styling_field_button_text")}
                description={t("workspace.look.advanced_styling_field_button_text_description")}
              />
              <DimensionInput
                form={form}
                name="buttonBorderRadius"
                label={t("workspace.look.advanced_styling_field_border_radius")}
                description={t("workspace.look.advanced_styling_field_button_border_radius_description")}
              />
              <DimensionInput
                form={form}
                name="buttonHeight"
                label={t("workspace.look.advanced_styling_field_height")}
                description={t("workspace.look.advanced_styling_field_button_height_description")}
              />
              <DimensionInput
                form={form}
                name="buttonFontSize"
                label={t("workspace.look.advanced_styling_field_font_size")}
                description={t("workspace.look.advanced_styling_field_button_font_size_description")}
              />
              <NumberField
                form={form}
                name="buttonFontWeight"
                label={t("workspace.look.advanced_styling_field_font_weight")}
                description={t("workspace.look.advanced_styling_field_button_font_weight_description")}
                step={100}
                min={100}
                max={900}
              />
              <DimensionInput
                form={form}
                name="buttonPaddingX"
                label={t("workspace.look.advanced_styling_field_padding_x")}
                description={t("workspace.look.advanced_styling_field_button_padding_x_description")}
              />
              <DimensionInput
                form={form}
                name="buttonPaddingY"
                label={t("workspace.look.advanced_styling_field_padding_y")}
                description={t("workspace.look.advanced_styling_field_button_padding_y_description")}
              />
            </div>
          </StylingSection>

          {/* Options */}
          <StylingSection
            title={t("workspace.look.advanced_styling_section_options")}
            open={optionsOpen}
            setOpen={setOptionsOpen}>
            <div className={cn(STYLING_FIELD_GRID, fieldGridCols)}>
              <ColorField
                form={form}
                name="optionBgColor.light"
                label={t("workspace.look.advanced_styling_field_option_bg")}
                description={t("workspace.look.advanced_styling_field_option_bg_description")}
              />
              <ColorField
                form={form}
                name="optionLabelColor.light"
                label={t("workspace.look.advanced_styling_field_option_label")}
                description={t("workspace.look.advanced_styling_field_option_label_description")}
              />
              <ColorField
                form={form}
                name="optionBorderColor.light"
                label={t("workspace.look.advanced_styling_field_option_border")}
                description={t("workspace.look.advanced_styling_field_option_border_description")}
              />
              <DimensionInput
                form={form}
                name="optionBorderRadius"
                label={t("workspace.look.advanced_styling_field_border_radius")}
                description={t("workspace.look.advanced_styling_field_option_border_radius_description")}
              />
              <DimensionInput
                form={form}
                name="optionPaddingX"
                label={t("workspace.look.advanced_styling_field_padding_x")}
                description={t("workspace.look.advanced_styling_field_option_padding_x_description")}
              />
              <DimensionInput
                form={form}
                name="optionPaddingY"
                label={t("workspace.look.advanced_styling_field_padding_y")}
                description={t("workspace.look.advanced_styling_field_option_padding_y_description")}
              />
              <DimensionInput
                form={form}
                name="optionFontSize"
                label={t("workspace.look.advanced_styling_field_font_size")}
                description={t("workspace.look.advanced_styling_field_option_font_size_description")}
              />
            </div>
          </StylingSection>
        </div>
      </Collapsible.CollapsibleContent>
    </Collapsible.Root>
  );
};

"use client";

import * as Collapsible from "@radix-ui/react-collapsible";
import { CheckIcon } from "lucide-react";
import { UseFormReturn } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { TSurveyStyling } from "@formbricks/types/surveys/types";
import { TWorkspaceStyling } from "@formbricks/types/workspace";
import { cn } from "@/lib/cn";
import type { TBackgroundImageUpload } from "@/modules/survey/editor/components/image-survey-bg";
import { SurveyBgSelectorTab } from "@/modules/ui/components/background-styling-card/survey-bg-selector-tab";
import { Badge } from "@/modules/ui/components/badge";
import { ColorPicker } from "@/modules/ui/components/color-picker";
import { FormControl, FormDescription, FormField, FormItem, FormLabel } from "@/modules/ui/components/form";
import { Slider } from "@/modules/ui/components/slider";
import { useColorFieldAttention } from "@/modules/ui/components/styling-fields/color-field-attention";

interface BackgroundStylingCardProps {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  colors: string[];
  isSettingsPage?: boolean;
  disabled?: boolean;
  /** Shown under the description while the card is disabled, saying why. */
  disabledReason?: string;
  workspaceId: string;
  isUnsplashConfigured: boolean;
  form: UseFormReturn<TWorkspaceStyling | TSurveyStyling>;
  isStorageConfigured: boolean;
  /** Only the settings, open and without this card's header: a folding panel of its own holds them. */
  embedded?: boolean;
  /** Where an uploaded background goes instead of the workspace's storage (a brand kit's own uploads). */
  imageUpload?: TBackgroundImageUpload;
}

export const BackgroundStylingCard = ({
  open,
  setOpen,
  colors,
  isSettingsPage = false,
  disabled,
  disabledReason,
  workspaceId,
  isUnsplashConfigured,
  form,
  isStorageConfigured = true,
  embedded = false,
  imageUpload,
}: Readonly<BackgroundStylingCardProps>) => {
  const { t } = useTranslation();
  const footerLinkAttention = useColorFieldAttention("footerLinkColor");

  return (
    <Collapsible.Root
      open={embedded || open}
      onOpenChange={(openState) => {
        if (disabled) return;
        setOpen(openState);
      }}
      className={cn(
        // No hover effect while disabled: the card cannot be opened.
        open || disabled ? "" : "hover:bg-slate-50",
        "w-full space-y-2 rounded-lg border border-slate-300 bg-white",
        embedded && "border-none bg-transparent [&>div>div]:px-0"
      )}>
      <Collapsible.CollapsibleTrigger
        asChild
        hidden={embedded}
        disabled={disabled}
        data-testid="background-styling-card-trigger"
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
          <div className="flex flex-col">
            <div className="flex items-center gap-2">
              <p className={cn("font-semibold text-slate-800", isSettingsPage ? "text-sm" : "text-base")}>
                {t("workspace.surveys.edit.background_styling")}
              </p>
              {isSettingsPage && <Badge type="gray" size="normal" text={t("common.link_surveys")} />}
            </div>
            <p className={cn("mt-1 text-slate-500", isSettingsPage ? "text-xs" : "text-sm")}>
              {t("workspace.surveys.edit.change_the_background_to_a_color_image_or_animation")}
            </p>
            {disabled && disabledReason && (
              <p className={cn("mt-1 text-slate-600", isSettingsPage ? "text-xs" : "text-sm")}>
                {disabledReason}
              </p>
            )}
          </div>
        </div>
      </Collapsible.CollapsibleTrigger>
      <Collapsible.CollapsibleContent className="flex flex-col overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
        <hr className={cn("pt-1 text-slate-600", embedded && "hidden")} />
        <div className="flex flex-col gap-6 p-6 pt-2">
          <FormField
            control={form.control}
            name="background"
            render={({ field }) => (
              <FormItem>
                <div>
                  <FormLabel>{t("workspace.surveys.edit.change_background")}</FormLabel>
                  <FormDescription>
                    {t("workspace.surveys.edit.pick_a_background_from_our_library_or_upload_your_own")}
                  </FormDescription>
                </div>

                <FormControl>
                  <SurveyBgSelectorTab
                    bg={field.value?.bg ?? ""}
                    handleBgChange={(bg: string, bgType: string) => {
                      field.onChange({
                        ...field.value,
                        bg,
                        bgType,
                        brightness: 100,
                      });
                    }}
                    colors={colors}
                    bgType={field.value?.bgType ?? "color"}
                    workspaceId={workspaceId}
                    isUnsplashConfigured={isUnsplashConfigured}
                    isStorageConfigured={isStorageConfigured}
                    imageUpload={imageUpload}
                  />
                </FormControl>
              </FormItem>
            )}
          />

          <div className="flex flex-col justify-center">
            <div className="flex flex-col gap-4">
              <div className="flex flex-col justify-center">
                <FormField
                  control={form.control}
                  name="background.brightness"
                  render={({ field }) => (
                    <FormItem>
                      <div>
                        <FormLabel>{t("workspace.surveys.edit.brightness")}</FormLabel>
                        <FormDescription>
                          {t("workspace.surveys.edit.darken_or_lighten_background_of_your_choice")}
                        </FormDescription>
                      </div>

                      <FormControl>
                        <div className="rounded-lg border bg-slate-50 p-6">
                          <Slider
                            value={[field.value ?? 100]}
                            max={200}
                            onValueChange={(value) => {
                              field.onChange(value[0]);
                            }}
                          />
                        </div>
                      </FormControl>
                    </FormItem>
                  )}
                />
              </div>
            </div>
          </div>

          <FormField
            control={form.control}
            name="footerLinkColor"
            render={({ field }) => (
              <FormItem ref={footerLinkAttention.ref} className="space-y-1">
                <FormLabel>{t("workspace.look.advanced_styling_field_link_color")}</FormLabel>
                <FormDescription>
                  {t("workspace.look.advanced_styling_field_link_color_description")}
                </FormDescription>
                <FormControl>
                  <ColorPicker
                    color={field.value?.light ?? ""}
                    onChange={(color) => {
                      // A cleared picker means "auto-adjust": store undefined instead of an
                      // empty string so the strict ZColor schema keeps validating.
                      field.onChange(color ? { light: color } : undefined);
                    }}
                    containerClass="w-full"
                    placeholder={t("workspace.look.advanced_styling_field_link_color_placeholder")}
                    hasWarning={footerLinkAttention.message !== undefined}
                  />
                </FormControl>
                {footerLinkAttention.message && (
                  <p className="text-xs text-amber-700">{footerLinkAttention.message}</p>
                )}
              </FormItem>
            )}
          />
        </div>
      </Collapsible.CollapsibleContent>
    </Collapsible.Root>
  );
};

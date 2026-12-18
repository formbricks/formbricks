"use client";

import { UseFormReturn, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { TActionClassInput } from "@formbricks/types/action-classes";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { FormControl, FormField, FormItem } from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";

interface InnerHtmlSelectorProps {
  readonly form: UseFormReturn<TActionClassInput>;
  readonly disabled: boolean;
}

export const InnerHtmlSelector = ({ form, disabled }: InnerHtmlSelectorProps) => {
  const { control } = form;
  const { t } = useTranslation();
  // useWatch, not field.value: a Controller's value falls back to the initial selector once it is set
  // to undefined, so an existing selector could never be switched off. Not watch() either: the React
  // Compiler caches a watch() call on a form passed in as a prop.
  const innerHtml = useWatch({ control, name: "noCodeConfig.elementSelector.innerHtml" });
  return (
    <FormField
      control={control}
      name="noCodeConfig.elementSelector.innerHtml"
      render={({ field, fieldState: { error } }) => (
        <FormItem>
          <FormControl>
            <AdvancedOptionToggle
              disabled={disabled}
              htmlId="InnerText"
              isChecked={innerHtml !== undefined}
              onToggle={(checked) => {
                field.onChange(checked ? "" : undefined);
              }}
              title={t("workspace.actions.inner_text")}
              description={t("workspace.actions.if_a_user_clicks_a_button_with_a_specific_text")}
              childBorder={true}>
              <div className="w-full rounded-lg border border-slate-100 p-4">
                <div className="grid grid-cols-3 gap-x-8">
                  <div className="col-span-3 flex items-end">
                    <Input
                      type="text"
                      disabled={disabled}
                      className="bg-white"
                      placeholder={t("workspace.actions.eg_install_app")}
                      {...field}
                      isInvalid={!!error}
                    />
                  </div>
                </div>
              </div>
            </AdvancedOptionToggle>
          </FormControl>
        </FormItem>
      )}
    />
  );
};

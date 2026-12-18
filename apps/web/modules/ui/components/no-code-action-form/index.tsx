"use client";

import { InfoIcon } from "lucide-react";
import { UseFormReturn, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { TActionClassInput } from "@formbricks/types/action-classes";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { FormControl, FormError, FormField, FormItem } from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { TabToggle } from "@/modules/ui/components/tab-toggle";
import { CssSelector } from "./components/css-selector";
import { InnerHtmlSelector } from "./components/inner-html-selector";
import { PageUrlSelector } from "./components/page-url-selector";

interface NoCodeActionFormProps {
  readonly form: UseFormReturn<TActionClassInput>;
  readonly isReadOnly: boolean;
}

export const NoCodeActionForm = ({ form, isReadOnly }: NoCodeActionFormProps) => {
  const { control } = form;
  // useWatch, not watch(): the React Compiler caches a watch() call on a form passed in as a prop.
  const type = useWatch({ control, name: "noCodeConfig.type" });
  const { t } = useTranslation();
  return (
    <div data-testid="no-code-action-form">
      {/* Mobile SDKs only fire code actions (ENG-3877), so a no-code action never triggers in an app. */}
      <Alert variant="info" size="small" className="mb-4">
        <AlertDescription>{t("workspace.actions.no_code_actions_websites_only")}</AlertDescription>
      </Alert>
      <FormField
        name={`noCodeConfig.type`}
        control={control}
        render={({ field }) => (
          <FormItem>
            <FormControl>
              <div>
                <Label>{t("workspace.actions.what_is_the_user_doing")}</Label>
                <TabToggle
                  disabled={isReadOnly}
                  id="userAction"
                  {...field}
                  defaultSelected={field.value}
                  options={[
                    { value: "click", label: t("workspace.actions.click") },
                    { value: "pageView", label: t("workspace.actions.page_view") },
                    { value: "exitIntent", label: t("workspace.actions.exit_intent") },
                    { value: "fiftyPercentScroll", label: t("workspace.actions.fifty_percent_scroll") },
                    { value: "pageDwell", label: t("workspace.actions.time_on_page") },
                  ]}
                />
              </div>
            </FormControl>
          </FormItem>
        )}
      />

      <div className="mt-2">
        {type === "click" && (
          <FormField
            control={control}
            name="noCodeConfig.elementSelector"
            render={() => (
              <FormItem>
                <FormControl>
                  <div>
                    <CssSelector form={form} disabled={isReadOnly} />
                    <InnerHtmlSelector form={form} disabled={isReadOnly} />
                  </div>
                </FormControl>
                <FormError />
              </FormItem>
            )}
          />
        )}
        {type === "pageView" && (
          <Alert>
            <InfoIcon className="size-4" />
            <AlertTitle>{t("workspace.actions.page_view")}</AlertTitle>
            <AlertDescription>
              {t("workspace.actions.this_action_will_be_triggered_when_the_page_is_loaded")}
            </AlertDescription>
          </Alert>
        )}
        {type === "exitIntent" && (
          <Alert>
            <InfoIcon className="size-4" />
            <AlertTitle>{t("workspace.actions.exit_intent")}</AlertTitle>
            <AlertDescription>
              {t("workspace.actions.this_action_will_be_triggered_when_the_user_tries_to_leave_the_page")}
            </AlertDescription>
          </Alert>
        )}
        {type === "fiftyPercentScroll" && (
          <Alert>
            <InfoIcon className="size-4" />
            <AlertTitle>{t("workspace.actions.fifty_percent_scroll")}</AlertTitle>
            <AlertDescription>
              {t(
                "workspace.actions.this_action_will_be_triggered_when_the_user_scrolls_50_percent_of_the_page"
              )}
            </AlertDescription>
          </Alert>
        )}
        {type === "pageDwell" && (
          <div className="flex flex-col gap-2">
            <Alert>
              <InfoIcon className="size-4" />
              <AlertTitle>{t("workspace.actions.time_on_page")}</AlertTitle>
              <AlertDescription>
                {t("workspace.actions.this_action_will_be_triggered_after_user_stays_on_page")}
              </AlertDescription>
            </Alert>
            <FormField
              control={control}
              name="noCodeConfig.timeInSeconds"
              render={({ field }) => (
                <FormItem>
                  <Label>{t("workspace.actions.time_in_seconds")}</Label>
                  <FormControl>
                    <Input
                      type="number"
                      min={1}
                      max={3600}
                      placeholder={t("workspace.actions.time_in_seconds_placeholder")}
                      disabled={isReadOnly}
                      {...field}
                      value={field.value ?? ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        field.onChange(val === "" ? undefined : Number(val));
                      }}
                    />
                  </FormControl>
                  <FormError />
                </FormItem>
              )}
            />
          </div>
        )}
        <PageUrlSelector form={form} isReadOnly={isReadOnly} />
      </div>
    </div>
  );
};

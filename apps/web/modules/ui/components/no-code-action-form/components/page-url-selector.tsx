"use client";

import { TFunction } from "i18next";
import { PlusIcon, TrashIcon } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Control,
  FieldArrayWithId,
  UseFieldArrayRemove,
  UseFormReturn,
  useFieldArray,
  useWatch,
} from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import {
  ACTION_CLASS_PAGE_URL_RULES,
  TActionClassInput,
  TActionClassPageUrlRule,
} from "@formbricks/types/action-classes";
import { cn } from "@/lib/cn";
import { testURLmatch } from "@/lib/utils/url";
import { Button } from "@/modules/ui/components/button";
import { FormControl, FormError, FormField, FormItem } from "@/modules/ui/components/form";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { TabToggle } from "@/modules/ui/components/tab-toggle";

const getRuleLabel = (rule: TActionClassPageUrlRule, t: TFunction): string => {
  switch (rule) {
    case "exactMatch":
      return t("workspace.actions.exactly_matches");
    case "contains":
      return t("workspace.actions.contains");
    case "startsWith":
      return t("workspace.actions.starts_with");
    case "endsWith":
      return t("workspace.actions.ends_with");
    case "notMatch":
      return t("workspace.actions.does_not_exactly_match");
    case "notContains":
      return t("workspace.actions.does_not_contain");
    case "matchesRegex":
      return t("workspace.actions.matches_regex");
    default:
      return rule;
  }
};

interface PageUrlSelectorProps {
  readonly form: UseFormReturn<TActionClassInput>;
  readonly isReadOnly: boolean;
}

export const PageUrlSelector = ({ form, isReadOnly }: PageUrlSelectorProps) => {
  const [testUrl, setTestUrl] = useState("");
  const [isMatch, setIsMatch] = useState<boolean | null>(null);
  const { t } = useTranslation();
  // useWatch, not watch(): the React Compiler caches a watch() call on a form passed in as a prop.
  const urlFilters = useWatch({ control: form.control, name: "noCodeConfig.urlFilters" });
  const urlFiltersConnector =
    useWatch({ control: form.control, name: "noCodeConfig.urlFiltersConnector" }) ?? "or";
  const filterType = urlFilters?.length ? "specific" : "all";

  const setFilterType = (value: string) => {
    form.setValue("noCodeConfig.urlFilters", value === "all" ? [] : [{ rule: "exactMatch", value: "" }]);
  };

  const handleMatchClick = () => {
    try {
      const connector = urlFiltersConnector ?? "or";
      let match = false;

      if (connector === "and") {
        match =
          urlFilters?.every((urlFilter) => {
            return testURLmatch(testUrl, urlFilter.value, urlFilter.rule, t);
          }) || false;
      } else {
        match =
          urlFilters?.some((urlFilter) => {
            return testURLmatch(testUrl, urlFilter.value, urlFilter.rule, t);
          }) || false;
      }

      setIsMatch(match);
      if (match) toast.success(t("workspace.actions.your_survey_would_be_shown_on_this_url"));
      if (!match) toast.error(t("workspace.actions.your_survey_would_not_be_shown"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unknown error occurred");
    }
  };

  const matchClass = useMemo(() => {
    if (isMatch === null) return "border-slate-200";
    return isMatch ? "border-green-500 bg-green-50" : "border-red-200 bg-red-50";
  }, [isMatch]);

  const {
    fields,
    append: appendUrlRule,
    remove: removeUrlRule,
  } = useFieldArray({
    control: form.control,
    name: "noCodeConfig.urlFilters",
  });

  const handleAddMore = () => {
    appendUrlRule({ rule: "exactMatch", value: "" });
  };

  return (
    <>
      <div className="mt-4 w-4/5">
        <FormField
          control={form.control}
          name="noCodeConfig.urlFilters"
          render={() => (
            <div>
              <Label className="font-semibold">{t("workspace.actions.page_filter")}</Label>
              <p className="text-xs font-normal text-slate-500">
                {t("workspace.actions.limit_the_pages_on_which_this_action_gets_captured")}
              </p>
              <TabToggle
                disabled={isReadOnly}
                id="filter"
                onChange={(value) => {
                  setFilterType(value);
                }}
                options={[
                  { value: "all", label: t("workspace.actions.on_all_pages") },
                  { value: "specific", label: t("workspace.actions.limit_to_specific_pages") },
                ]}
                defaultSelected={filterType}
              />
            </div>
          )}
        />
      </div>
      {filterType === "specific" && (
        <div className="mt-4 mb-2 w-full space-y-3 pe-2">
          <Label>{t("workspace.actions.url")}</Label>
          <UrlInput
            control={form.control}
            fields={fields}
            removeUrlRule={removeUrlRule}
            disabled={isReadOnly}
            connector={urlFiltersConnector}
            onConnectorChange={(value) => {
              form.setValue("noCodeConfig.urlFiltersConnector", value as "or" | "and");
            }}
          />
          <Button variant="secondary" size="sm" type="button" onClick={handleAddMore} disabled={isReadOnly}>
            <PlusIcon className="mr-2 size-4" />
            {t("workspace.actions.add_url")}
          </Button>
          <div className="mt-4">
            <Label className="font-semibold">{t("workspace.actions.test_your_url")}</Label>
            <p className="text-xs font-normal text-slate-500">
              {t("workspace.actions.enter_a_url_to_see_if_a_user_visiting_it_would_be_tracked")}
            </p>
            <div className="rounded-sm">
              <div className="mt-1 flex items-end">
                <Input
                  type="text"
                  value={testUrl}
                  name="noCodeConfig.urlFilters.testUrl"
                  onChange={(e) => {
                    setTestUrl(e.target.value);
                    setIsMatch(null);
                  }}
                  className={cn(matchClass)}
                  placeholder="e.g. https://app.com/dashboard"
                />
                <Button
                  type="button"
                  variant="secondary"
                  className="ml-2 whitespace-nowrap"
                  onClick={() => {
                    handleMatchClick();
                  }}>
                  {t("workspace.actions.test_match")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

const UrlInput = ({
  control,
  fields,
  removeUrlRule,
  disabled,
  connector,
  onConnectorChange,
}: {
  readonly control: Control<TActionClassInput>;
  readonly fields: FieldArrayWithId<TActionClassInput, "noCodeConfig.urlFilters">[];
  readonly removeUrlRule: UseFieldArrayRemove;
  readonly disabled: boolean;
  readonly connector: "or" | "and";
  readonly onConnectorChange: (value: string) => void;
}) => {
  const { t } = useTranslation();

  // Watch all rule values to determine placeholders
  const ruleValues = useWatch({
    control,
    name: "noCodeConfig.urlFilters",
  });
  return (
    <div className="flex w-full flex-col gap-2">
      {fields.map((field, index) => (
        <div key={field.id} className="ml-1 flex items-start gap-x-2">
          {index !== 0 && (
            <Select value={connector} onValueChange={onConnectorChange} disabled={disabled}>
              <SelectTrigger className="h-[40px] w-[80px] bg-white">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-white">
                <SelectItem value="or">{t("workspace.actions.or")}</SelectItem>
                <SelectItem value="and">{t("workspace.actions.and")}</SelectItem>
              </SelectContent>
            </Select>
          )}
          <FormField
            name={`noCodeConfig.urlFilters.${index}.rule`}
            control={control}
            render={({ field: { onChange, value, name } }) => (
              <FormItem>
                <FormControl>
                  <Select onValueChange={onChange} value={value} name={name} disabled={disabled}>
                    <SelectTrigger className="h-[40px] w-[250px] bg-white">
                      <SelectValue placeholder={t("workspace.actions.select_match_type")} />
                    </SelectTrigger>
                    <SelectContent className="bg-white">
                      {ACTION_CLASS_PAGE_URL_RULES.map((rule) => (
                        <SelectItem key={rule} value={rule}>
                          {getRuleLabel(rule, t)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FormControl>
              </FormItem>
            )}
          />
          <FormField
            control={control}
            name={`noCodeConfig.urlFilters.${index}.value`}
            render={({ field: valueField, fieldState: { error } }) => {
              const ruleValue = ruleValues[index]?.rule;

              return (
                <FormItem className="flex-1">
                  <FormControl>
                    <Input
                      type="text"
                      className="bg-white"
                      disabled={disabled}
                      {...valueField}
                      placeholder={
                        ruleValue === "matchesRegex"
                          ? t("workspace.actions.add_regular_expression_here")
                          : t("workspace.actions.enter_url")
                      }
                      autoComplete="off"
                      isInvalid={!!error?.message}
                    />
                  </FormControl>

                  <FormError />
                </FormItem>
              );
            }}
          />

          {fields.length > 1 && (
            <Button
              variant="secondary"
              size="tall"
              type="button"
              onClick={() => {
                removeUrlRule(index);
              }}>
              <TrashIcon className="size-4" />
            </Button>
          )}
        </div>
      ))}
    </div>
  );
};

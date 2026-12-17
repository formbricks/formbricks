import { useEffect, useMemo, useState } from "preact/hooks";
import { useTranslation } from "react-i18next";
import { MultiSelect, type MultiSelectOption } from "@formbricks/survey-ui";
import { type TResponseChoiceIds, type TResponseData, type TResponseTtc } from "@formbricks/types/responses";
import type { TSurveyMultipleChoiceElement } from "@formbricks/types/surveys/elements";
import { choiceIdsForSelection, resolveChoiceSelection } from "@/lib/choice-selection";
import { htmlToPlainText } from "@/lib/html-utils";
import { getLocalizedValue } from "@/lib/i18n";
import { getUpdatedTtc, useTtc } from "@/lib/ttc";
import { getShuffledChoicesIds } from "@/lib/utils";

interface MultipleChoiceMultiElementProps {
  element: TSurveyMultipleChoiceElement;
  value: string[];
  onChange: (responseData: TResponseData, choiceIds?: TResponseChoiceIds) => void;
  collectedChoiceIds?: TResponseChoiceIds[string];
  languageCode: string;
  ttc: TResponseTtc;
  setTtc: (ttc: TResponseTtc) => void;
  autoFocusEnabled: boolean;
  currentElementId: string;
  dir?: "ltr" | "rtl" | "auto";
  errorMessage?: string;
}

export function MultipleChoiceMultiElement({
  element,
  value,
  onChange,
  collectedChoiceIds,
  languageCode,
  ttc,
  setTtc,
  currentElementId,
  dir = "auto",
  errorMessage,
}: Readonly<MultipleChoiceMultiElementProps>) {
  const [startTime, setStartTime] = useState(() => performance.now());
  const [otherValue, setOtherValue] = useState("");
  const isCurrent = element.id === currentElementId;
  const isRequired = element.required;
  const { t } = useTranslation();
  useTtc(element.id, ttc, setTtc, startTime, setStartTime, isCurrent);

  // Reshuffle only when the options themselves change, not their labels: piped "Other" text (ENG-7427)
  // swaps the "other" id for the piped option's id as the respondent types.
  const choiceIdsKey = JSON.stringify(element.choices.map((choice) => choice.id));

  const shuffledChoicesIds = useMemo(() => {
    if (element.shuffleOption) {
      return getShuffledChoicesIds(element.choices, element.shuffleOption);
    }
    return element.choices.map((choice) => choice.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reshuffle only when the option ids change
  }, [element.shuffleOption, choiceIdsKey]);

  const elementChoices = useMemo(() => {
    if (!element.choices) {
      return [];
    }
    if (element.shuffleOption === "none" || element.shuffleOption === undefined) return element.choices;
    return shuffledChoicesIds.map((choiceId) => {
      const choice = element.choices.find((currentChoice) => {
        return currentChoice.id === choiceId;
      });
      return choice;
    });
  }, [element.choices, element.shuffleOption, shuffledChoicesIds]);

  const otherOption = useMemo(
    () => element.choices.find((choice) => choice.id === "other"),
    [element.choices]
  );

  const noneOption = useMemo(() => element.choices.find((choice) => choice.id === "none"), [element.choices]);

  // Convert element choices to MultiSelect options
  const options: MultiSelectOption[] = useMemo(() => {
    return elementChoices
      .filter((choice) => choice && choice.id !== "other" && choice.id !== "none")
      .map((choice) => ({
        id: choice!.id,
        label: getLocalizedValue(choice!.label, languageCode),
      }));
  }, [elementChoices, languageCode]);

  // Add "none" option if it exists
  const allOptions: MultiSelectOption[] = useMemo(() => {
    if (noneOption) {
      return [
        ...options,
        {
          id: noneOption.id,
          label: getLocalizedValue(noneOption.label, languageCode),
        },
      ];
    }
    return options;
  }, [options, noneOption, languageCode]);

  const selection = useMemo(
    () => resolveChoiceSelection(value, allOptions, otherOption?.id, collectedChoiceIds, true),
    [value, allOptions, otherOption?.id, collectedChoiceIds]
  );
  useEffect(() => {
    setOtherValue(selection.otherValue);
  }, [selection.otherValue]);

  const handleOtherValueChange = (newOtherValue: string) => {
    setOtherValue(newOtherValue);
    const regularIds = selection.selectedIds.filter((id) => id !== otherOption?.id);
    const regularOptions = regularIds.flatMap((id) => {
      const option = allOptions.find((candidate) => candidate.id === id);
      return option ? [option] : [];
    });
    const nextIds = [...regularOptions.map((option) => option.id), "other"];
    onChange(
      { [element.id]: [...regularOptions.map((option) => option.label), newOtherValue] },
      { [element.id]: choiceIdsForSelection(selection, nextIds, "other") }
    );
  };

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    // Update TTC when form is submitted (for TTC collection)
    const updatedTtcObj = getUpdatedTtc(ttc, element.id, performance.now() - startTime);
    setTtc(updatedTtcObj);
  };

  const selectedValues = selection.selectedIds;

  // Handle selection changes - store labels directly instead of IDs
  const handleMultiSelectChange = (selectedIds: string[]) => {
    const nextLabels: string[] = [];
    const nextIds: string[] = [];
    const isOtherNowSelected = Boolean(otherOption) && selectedIds.includes(otherOption!.id);

    selectedIds.forEach((id) => {
      if (id === otherOption?.id) return;
      const matchingOption = allOptions.find((opt) => opt.id === id);
      if (matchingOption) {
        nextLabels.push(matchingOption.label);
        nextIds.push(matchingOption.id);
      }
    });

    if (isOtherNowSelected) {
      nextLabels.push(otherValue);
      nextIds.push("other");
    } else if (otherValue) {
      // If other was deselected, clear any stale other value
      setOtherValue("");
    }

    onChange({ [element.id]: nextLabels }, { [element.id]: choiceIdsForSelection(selection, nextIds) });

    const updatedTtcObj = getUpdatedTtc(ttc, element.id, performance.now() - startTime);
    setTtc(updatedTtcObj);
  };

  return (
    <form
      key={element.id}
      onSubmit={handleSubmit}
      className="w-full"
      aria-label={htmlToPlainText(getLocalizedValue(element.headline, languageCode))}>
      <MultiSelect
        elementId={element.id}
        inputId={element.id}
        headline={getLocalizedValue(element.headline, languageCode)}
        description={element.subheader ? getLocalizedValue(element.subheader, languageCode) : undefined}
        options={allOptions}
        value={selectedValues}
        onChange={handleMultiSelectChange}
        required={isRequired}
        requiredLabel={t("common.required")}
        errorMessage={errorMessage}
        dir={dir}
        placeholder={t("common.select_options")}
        variant={element.displayType ?? "list"}
        otherOptionId={otherOption?.id}
        otherOptionLabel={otherOption ? getLocalizedValue(otherOption.label, languageCode) : undefined}
        otherOptionPlaceholder={
          element.otherOptionPlaceholder && getLocalizedValue(element.otherOptionPlaceholder, languageCode)
            ? getLocalizedValue(element.otherOptionPlaceholder, languageCode)
            : undefined
        }
        otherValue={otherValue}
        onOtherValueChange={handleOtherValueChange}
        exclusiveOptionIds={noneOption ? [noneOption.id] : []}
        imageUrl={element.imageUrl}
        imageAltText={getLocalizedValue(element.imageAltText, languageCode)}
        videoUrl={element.videoUrl}
        searchPlaceholder={t("common.search")}
        searchNoResultsText={t("common.no_results_found")}
      />
    </form>
  );
}

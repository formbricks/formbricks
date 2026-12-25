import { VisuallyHidden } from "@radix-ui/react-visually-hidden";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  type Ref,
  startTransition,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { TResponse } from "@formbricks/types/responses";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { TUser, TUserLocale } from "@formbricks/types/user";
import { getResponseDialogText } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/lib/response-dialog";
import {
  isNavigationInFlight,
  navigatingFromIdAfterSelect,
} from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/responses/lib/response-navigation";
import { SingleResponseCard } from "@/modules/analysis/components/SingleResponseCard";
import type { TOutcomeActions } from "@/modules/analysis/response-outcome/lib/outcome";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";

/** How the table opens a response in the modal. */
export interface TResponseCardModalHandle {
  open: (responseId: string) => void;
}

interface ResponseCardModalProps {
  /**
   * The modal owns which response is open, so opening one or moving next/back re-renders only the
   * modal, not the table and its cells (ENG-3800). The table opens a response through this handle.
   */
  readonly handleRef: Ref<TResponseCardModalHandle>;
  readonly responses: TResponse[];
  readonly matchCount: number | null;
  readonly listedCount: number | null;
  readonly survey: TSurvey;
  readonly user?: TUser;
  readonly environmentTags: TTag[];
  readonly updateResponse: (responseId: string, updatedResponse: TResponse) => void;
  readonly updateResponseList: (responseIds: string[]) => void;
  readonly isReadOnly: boolean;
  readonly locale: TUserLocale;
  readonly outcomeActions?: TOutcomeActions;
  /** The response open on load: the one a response link opened (ADR 0089). */
  readonly initialResponseId?: string | null;
  /** Called whenever the open response is cleared: the modal closed, or its response was deleted. */
  readonly onResponseClosed?: () => void;
}

export const ResponseCardModal = ({
  handleRef,
  responses,
  matchCount,
  listedCount,
  survey,
  user,
  environmentTags,
  updateResponse,
  updateResponseList,
  isReadOnly,
  locale,
  outcomeActions,
  initialResponseId = null,
  onResponseClosed,
}: ResponseCardModalProps) => {
  const { t } = useTranslation();
  const [selectedResponseId, setSelectedResponseId] = useState<string | null>(initialResponseId);
  const moveSelection = useCallback((id: string | null) => {
    startTransition(() => setSelectedResponseId(id));
  }, []);
  // The response a Next/Back click left from. Navigation is in flight until the selection moves off it.
  const [navigatingFromId, setNavigatingFromId] = useState<string | null>(null);

  const idToIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < responses.length; i++) {
      map.set(responses[i].id, i);
    }
    return map;
  }, [responses]);

  const currentIndex = selectedResponseId === null ? null : (idToIndexMap.get(selectedResponseId) ?? -1);
  const isNavigating = isNavigationInFlight(navigatingFromId, selectedResponseId);

  // Every selection change goes through here, including the card's own (it clears the selection after
  // deleting the open response), so clearing it always ends navigation.
  const selectResponse = (id: string | null) => {
    setNavigatingFromId((current) => navigatingFromIdAfterSelect(current, id));
    if (id === null) onResponseClosed?.();
    moveSelection(id);
  };

  const handleNext = () => {
    if (currentIndex !== null && currentIndex < responses.length - 1) {
      setNavigatingFromId(selectedResponseId);
      moveSelection(responses[currentIndex + 1].id);
    }
  };

  const handleBack = () => {
    if (currentIndex !== null && currentIndex > 0) {
      setNavigatingFromId(selectedResponseId);
      moveSelection(responses[currentIndex - 1].id);
    }
  };

  // The dialog opens imperatively, so Radix has no DialogTrigger to restore focus to.
  const focusTargets = useRef<HTMLElement[]>([]);
  useImperativeHandle(handleRef, () => ({
    open: (responseId) => {
      // Deleting the open response removes its row. Prefer the next record, then the previous one.
      const row = document.activeElement?.closest("tr");
      focusTargets.current = [
        row,
        row?.nextElementSibling,
        row?.previousElementSibling,
        row?.closest("table"),
      ].filter(
        (target): target is HTMLElement =>
          target instanceof HTMLTableElement ||
          (target instanceof HTMLTableRowElement && target.tabIndex === 0)
      );
      selectResponse(responseId);
    },
  }));

  const handleClose = (open: boolean) => {
    if (!open) {
      selectResponse(null);
    }
  };

  // If no response is selected or the selected one is no longer in `responses` (it was just deleted),
  // do not render the modal. `responses[currentIndex]` would be `undefined` and `SingleResponseCard`
  // throws reading `response.finished`, replacing the page with the error screen instead of the empty
  // state (ENG-2130).
  if (
    selectedResponseId === null ||
    currentIndex === null ||
    currentIndex < 0 ||
    currentIndex >= responses.length
  )
    return null;

  const { title, description } = getResponseDialogText({
    currentIndex,
    loadedCount: responses.length,
    listedCount,
    matchCount,
    t,
  });

  return (
    <Dialog open onOpenChange={handleClose}>
      <DialogContent
        width="wide"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          focusTargets.current.find((target) => target.isConnected)?.focus();
          focusTargets.current = [];
        }}>
        <VisuallyHidden asChild>
          <DialogTitle>{title}</DialogTitle>
        </VisuallyHidden>
        <VisuallyHidden asChild>
          <DialogDescription>{description}</DialogDescription>
        </VisuallyHidden>
        <DialogBody>
          <div className="my-3">
            <SingleResponseCard
              survey={survey}
              response={responses[currentIndex]}
              user={user}
              environmentTags={environmentTags}
              isReadOnly={isReadOnly}
              updateResponse={updateResponse}
              updateResponseList={updateResponseList}
              setSelectedResponseId={selectResponse}
              locale={locale}
              outcomeActions={outcomeActions}
            />
          </div>
        </DialogBody>
        <DialogFooter>
          <TooltipRenderer tooltipContent={t("workspace.surveys.responses.previous_response")}>
            <Button
              onClick={handleBack}
              disabled={currentIndex === 0 || isNavigating}
              variant="outline"
              size="icon"
              aria-label={t("workspace.surveys.responses.previous_response")}>
              <ChevronLeft />
            </Button>
          </TooltipRenderer>
          <TooltipRenderer tooltipContent={t("workspace.surveys.responses.next_response")}>
            <Button
              onClick={handleNext}
              disabled={currentIndex === responses.length - 1 || isNavigating}
              variant="outline"
              size="icon"
              aria-label={t("workspace.surveys.responses.next_response")}>
              <ChevronRight />
            </Button>
          </TooltipRenderer>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

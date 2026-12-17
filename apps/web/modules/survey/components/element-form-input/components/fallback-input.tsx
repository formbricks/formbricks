import { ReactNode, useRef } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { getRecallItemDisplayLabel } from "@/lib/utils/recall-item-display-label";
import { Button } from "@/modules/ui/components/button";
import { Input } from "@/modules/ui/components/input";
import { Label } from "@/modules/ui/components/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/modules/ui/components/popover";
import { focusOnOpen } from "@/modules/ui/lib/focus-on-open";

interface FallbackInputProps {
  readonly filteredRecallItems: (TSurveyRecallItem | undefined)[];
  readonly fallbacks: { [type: string]: string };
  readonly setFallbacks: (fallbacks: { [type: string]: string }) => void;
  readonly addFallback: () => void;
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly triggerButton?: ReactNode;
  /** The recall item whose field takes focus on open (a clicked chip); else the newest one's. */
  readonly focusItemId?: string;
  /** A fallback may be left empty (workflow Variables): Done and Enter close the popover regardless. */
  readonly isOptional?: boolean;
}

export const FallbackInput = ({
  filteredRecallItems,
  fallbacks,
  setFallbacks,
  addFallback,
  open,
  setOpen,
  triggerButton,
  focusItemId,
  isOptional = false,
}: FallbackInputProps) => {
  const { t } = useTranslation();
  // The newest recall item's fallback, which is the one the user just inserted.
  const lastInputRef = useRef<HTMLInputElement>(null);
  const containsEmptyFallback = () => {
    if (isOptional) return false;
    const fallBacksList = Object.values(fallbacks);
    return fallBacksList.length === 0 || fallBacksList.map((value) => value.trim()).includes("");
  };

  return (
    // Closing by clicking outside or Escape keeps what was typed: every field is applied to its
    // Variable, an empty one too (it stays without a fallback, which the editor's own checks catch).
    // Kept only in this popover's state, typing would be lost on the editor's next update.
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) addFallback();
        setOpen(next);
      }}>
      <PopoverTrigger asChild>
        {open || !triggerButton ? <div className="z-10 h-0 w-full cursor-pointer" /> : triggerButton}
      </PopoverTrigger>

      <PopoverContent
        // Never taller than the room the screen has: the title and the button stay, the fields scroll.
        className="flex max-h-[var(--radix-popover-content-available-height)] w-auto flex-col border border-slate-300 bg-slate-50 p-3 text-xs shadow-lg"
        align="start"
        side="bottom"
        sideOffset={4}
        collisionPadding={8}
        // Closes on a click outside or Escape, never on focus leaving: the recall picker that opens
        // this popover hands focus back to the editor as it closes, which would close it at once.
        onFocusOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) =>
          focusOnOpen(
            event,
            (focusItemId ? document.getElementById(`fallback-${focusItemId}`) : null) ?? lastInputRef.current
          )
        }>
        <p className="shrink-0 font-medium">
          {isOptional
            ? t("workspace.surveys.edit.add_fallback_placeholder_optional")
            : t("workspace.surveys.edit.add_fallback_placeholder")}
        </p>

        {/* `-mx-1 px-1` keeps the inputs' focus rings inside the scrolling box. */}
        <div className="-mx-1 mt-2 min-h-0 flex-1 space-y-3 overflow-y-auto px-1 pb-1">
          {filteredRecallItems.map((recallItem, idx) => {
            if (!recallItem) return null;
            const displayLabel = getRecallItemDisplayLabel(recallItem);
            const inputId = `fallback-${recallItem.id}`;
            return (
              <div key={recallItem.id} className="flex flex-col gap-1">
                <Label
                  htmlFor={inputId}
                  title={displayLabel.title}
                  className="max-w-80 truncate text-xs font-medium text-slate-700">
                  {displayLabel.text}
                </Label>
                <Input
                  className="h-9 bg-white"
                  id={inputId}
                  ref={idx === filteredRecallItems.length - 1 ? lastInputRef : undefined}
                  value={fallbacks[recallItem.id]?.replaceAll("nbsp", " ") || ""}
                  placeholder={t("workspace.surveys.edit.enter_fallback_value")}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (containsEmptyFallback()) {
                        toast.error(t("workspace.surveys.edit.fallback_missing"));
                        return;
                      }
                      addFallback();
                      setOpen(false);
                    }
                  }}
                  onChange={(e) => {
                    const newFallbacks = { ...fallbacks };
                    newFallbacks[recallItem.id] = e.target.value;
                    setFallbacks(newFallbacks);
                  }}
                />
              </div>
            );
          })}
        </div>

        <div className="flex w-full shrink-0 justify-end">
          <Button
            className="mt-2 h-9"
            disabled={containsEmptyFallback()}
            onClick={(e) => {
              e.preventDefault();
              addFallback();
              setOpen(false);
            }}>
            {isOptional ? t("common.done") : t("common.save")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};

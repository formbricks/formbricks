import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { JSX } from "react";
import { FB_PART } from "@formbricks/survey-ui/parts";
import { type TPlacement } from "@formbricks/types/common";
import { type TJsWorkspaceStateSurvey } from "@formbricks/types/js";
import { type TCardArrangementOptions } from "@formbricks/types/styling";
import { TSurveyStyling } from "@formbricks/types/surveys/types";
import { type TWorkspaceStyling } from "@formbricks/types/workspace";
import { getArrangementResetBlockId } from "@/lib/card-arrangement-reset";
import { initialCardStack, moveCardStack } from "@/lib/card-stack";
import { isEndSlotEmpty, isSlotRendered } from "@/lib/end-slot";
import { cn } from "@/lib/utils";
import { StackedCard } from "./stacked-card";

// offset = 0 -> Current block card
// offset < 0 -> Block cards that are already answered
// offset > 0 -> Blocks that aren't answered yet
interface StackedCardsContainerProps {
  cardArrangement: TCardArrangementOptions;
  currentBlockId: string;
  survey: TJsWorkspaceStateSurvey;
  getCardContent: (blockIdx: number, offset: number) => JSX.Element | undefined;
  styling: TWorkspaceStyling | TSurveyStyling;
  setBlockId: (blockId: string) => void;
  shouldResetBlockId?: boolean;
  fullSizeCards: boolean;
  placement?: TPlacement;
  hasError: boolean;
  /**
   * Drawn inside a frame the caller owns (`embedded`, ADR 0107): the current card only, with no surface
   * of its own (no border, background or card styling hook). The caller passes the "simple" arrangement.
   */
  embedded?: boolean;
}

export function StackedCardsContainer({
  cardArrangement,
  currentBlockId,
  survey,
  getCardContent,
  styling,
  setBlockId,
  shouldResetBlockId = true,
  fullSizeCards,
  placement = "bottomRight",
  hasError,
  embedded = false,
}: Readonly<StackedCardsContainerProps>) {
  const [hovered, setHovered] = useState(false);
  // The resolved look the survey renders with (the survey's own styling only when its kit allows it, or
  // a look the caller passed), never `survey.styling`, so the borders always match the theme.
  const highlightBorderColor = styling.highlightBorderColor?.light;
  const cardBorderColor = styling.cardBorderColor?.light;
  const cardElementsRef = useRef<(HTMLDivElement | null)[]>([]);
  const resizeObserver = useRef<ResizeObserver | null>(null);
  const [cardHeight, setCardHeight] = useState("auto");
  const [cardWidth, setCardWidth] = useState<number>(0);
  const isCardless = cardArrangement === "cardless";
  // No card surface: a cardless link survey, or a survey drawn in its caller's frame.
  const hasCardSurface = !isCardless && !embedded;

  const blockIdxTemp = useMemo(() => {
    if (currentBlockId === "start") return survey.welcomeCard.enabled ? -1 : 0;

    if (!survey.blocks.map((block) => block.id).includes(currentBlockId)) {
      return survey.blocks.length;
    }

    return survey.blocks.findIndex((block) => block.id === currentBlockId);
  }, [currentBlockId, survey]);

  const endSlotInput = {
    blockCount: survey.blocks.length,
    endingCount: survey.endings.length,
    blockIdx: blockIdxTemp,
    hasError,
  };
  // A finished survey without an ending card collapses instead of leaving a blank card (ENG-4069)
  const endSlotEmpty = isEndSlotEmpty(endSlotInput);

  const [cardStack, setCardStack] = useState(() => initialCardStack(blockIdxTemp));
  const { prevBlockIdx, currentBlockIdx, nextBlockIdx } = cardStack;

  useEffect(() => {
    setCardStack((stack) => moveCardStack(stack, blockIdxTemp));
  }, [blockIdxTemp]);

  const borderStyles = useMemo(() => {
    const baseStyle = {
      border: "1px solid",
      borderRadius: "var(--fb-border-radius)",
    };
    // Determine borderColor based on the survey type and availability of highlightBorderColor
    // Read through variables so the dark palette can replace the colors; light mode falls back to
    // the same literal values as before (ENG-2939).
    const cardBorder = cardBorderColor ? `var(--fb-card-border-color, ${cardBorderColor})` : undefined;
    const borderColor =
      survey.type === "link" || !highlightBorderColor
        ? cardBorder
        : `var(--fb-highlight-border-color, ${highlightBorderColor})`;
    return {
      ...baseStyle,
      borderColor,
    };
  }, [survey.type, cardBorderColor, highlightBorderColor]);

  // UseEffect to handle the resize of current block card and set cardHeight accordingly
  useEffect(() => {
    let resizeTimeout: NodeJS.Timeout;

    const handleDebouncedResize = (entries: ResizeObserverEntry[]) => {
      clearTimeout(resizeTimeout);
      resizeTimeout = setTimeout(() => {
        for (const entry of entries) {
          setCardHeight(`${entry.contentRect.height.toString()}px`);
          setCardWidth(entry.contentRect.width);
        }
      }, 50); // 50ms debounce
    };

    const timer = setTimeout(() => {
      const currentElement = cardElementsRef.current[blockIdxTemp];
      if (currentElement) {
        if (resizeObserver.current) {
          resizeObserver.current.disconnect();
        }

        resizeObserver.current = new ResizeObserver((entries) => {
          handleDebouncedResize(entries);
        });
        resizeObserver.current.observe(currentElement);
      }
    }, 0);

    return () => {
      resizeObserver.current?.disconnect();
      clearTimeout(timer);
      clearTimeout(resizeTimeout);
    };
    // hasError: the end slot of a survey without an ending card only mounts once an error shows
  }, [blockIdxTemp, cardArrangement, cardElementsRef, hasError]);

  // Reset block progress when the card arrangement changes; never on mount (see the helper).
  const previousArrangementRef = useRef<TCardArrangementOptions | undefined>(undefined);
  useEffect(() => {
    const resetBlockId = getArrangementResetBlockId(previousArrangementRef.current, cardArrangement, survey);
    previousArrangementRef.current = cardArrangement;
    if (shouldResetBlockId && resetBlockId) {
      setBlockId(resetBlockId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only update when cardArrangement changes
  }, [cardArrangement]);

  return (
    <div // NOSONAR - hover handlers are for visual feedback on card animation, not interactive content
      data-testid="stacked-cards-container"
      className={cn("relative flex justify-center", hasCardSurface ? "h-full items-center" : "w-full")}
      onMouseEnter={() => {
        setHovered(true);
      }}
      onMouseLeave={() => {
        setHovered(false);
      }}>
      {(cardArrangement === "straight" || cardArrangement === "casual") && (
        <div style={{ height: endSlotEmpty ? 0 : cardHeight }} />
      )}
      {cardArrangement === "simple" || isCardless
        ? !endSlotEmpty && (
            <div
              id={`questionCard-${blockIdxTemp.toString()}`}
              data-testid={`questionCard-${blockIdxTemp.toString()}`}
              // Public styling hook (ENG-3554). A cardless or embedded survey has no card surface to style.
              data-fb-part={hasCardSurface ? FB_PART.card : undefined}
              className={cn(
                "w-full",
                hasCardSurface && "bg-survey-bg overflow-hidden",
                fullSizeCards && hasCardSurface ? "h-full" : ""
              )}
              style={hasCardSurface ? borderStyles : undefined}>
              {getCardContent(blockIdxTemp, 0)}
            </div>
          )
        : [prevBlockIdx, currentBlockIdx, nextBlockIdx, nextBlockIdx + 1].map((dynamicBlockIndex, index) => {
            // Check for hiding extra card
            if (!isSlotRendered(dynamicBlockIndex, endSlotInput)) return undefined;
            const offset = index - 1;
            return (
              <StackedCard
                key={dynamicBlockIndex}
                cardElementsRef={cardElementsRef}
                dynamicQuestionIndex={dynamicBlockIndex}
                offset={offset}
                fullSizeCards={fullSizeCards}
                borderStyles={borderStyles}
                getCardContent={getCardContent}
                cardHeight={cardHeight}
                survey={survey}
                cardWidth={cardWidth}
                hovered={hovered}
                cardArrangement={cardArrangement}
                placement={placement}
              />
            );
          })}
    </div>
  );
}

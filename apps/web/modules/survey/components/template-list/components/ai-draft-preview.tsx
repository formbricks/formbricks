"use client";

import type React from "react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isSurveyElementType } from "@formbricks/types/surveys/constants";
import { cn } from "@/lib/cn";
import {
  type TAiDraftQuestion,
  type TAiDraftState,
  groupAiDraftByBlock,
} from "@/modules/survey/components/template-list/lib/ai-draft-reducer";
import {
  getGenerationScrollAction,
  isPinnedToBottom,
  shouldFollowNewQuestions,
} from "@/modules/survey/components/template-list/lib/ai-draft-scroll";
import { getElementIconMap, getElementNameMap } from "@/modules/survey/lib/elements";
import { AiActivityBar } from "@/modules/ui/components/ai";
import { Skeleton } from "@/modules/ui/components/skeleton";

const PENDING_ROW_COUNT = 3;
/** Above this many rows the list is windowed: only the rows near the viewport are mounted (ENG-3478). */
export const DRAFT_PREVIEW_VIRTUALIZE_THRESHOLD = 50;
const OVERSCAN_ROWS = 8;
const CHOICE_ELEMENT_TYPES = new Set(["multipleChoiceSingle", "multipleChoiceMulti", "ranking", "matrix"]);

type AiDraftRowProps = {
  question: TAiDraftQuestion;
  iconMap: ReturnType<typeof getElementIconMap>;
  nameMap: ReturnType<typeof getElementNameMap>;
  t: (key: string, options?: Record<string, unknown>) => string;
  /** The windowed list mounts only some rows, so each says where it sits in the whole list. */
  virtualPosition?: { index: number; total: number };
};

/**
 * Memoised, and the reducer guarantees an unchanged question keeps its object identity — together
 * that is what stops every row re-rendering on each snapshot.
 */
const AiDraftRow = memo(({ question, iconMap, nameMap, t, virtualPosition }: Readonly<AiDraftRowProps>) => {
  const type = isSurveyElementType(question.type) ? question.type : undefined;
  const icon = type && iconMap[type];
  const typeName = type && nameMap[type];
  const showsOptionCount = question.type ? CHOICE_ELEMENT_TYPES.has(question.type) : false;
  const optionCount =
    showsOptionCount && question.choiceCount
      ? t("workspace.surveys.ai_create.option_count", { count: question.choiceCount })
      : undefined;

  return (
    <li
      className={cn(
        // Reserve both lines, padding and divider while a streamed headline is still a skeleton.
        "flex min-h-[calc(4rem+1px)] items-start gap-3 px-4 py-3",
        virtualPosition ? "border-b border-slate-100" : "animate-fadeIn"
      )}
      aria-posinset={virtualPosition ? virtualPosition.index + 1 : undefined}
      aria-setsize={virtualPosition?.total}>
      <span className="mt-0.5 flex shrink-0 items-center text-slate-600">{icon}</span>
      <div className="min-w-0 flex-1">
        {question.headline ? (
          // Semibold, primary ink: the question is the content, so it has to outweigh everything
          // else in the row. truncate, never wrap — a headline growing character by character
          // extends rightwards and clips, so the row height is fixed from the moment it mounts.
          <h3 className="truncate text-sm font-semibold text-slate-800">{question.headline}</h3>
        ) : (
          // Same height as the text it becomes, and no fade on the swap — a transition on every
          // keystroke-sized update is exactly what reads as flicker.
          <Skeleton className="my-1 h-3.5 w-48 rounded-md" />
        )}
        {/*
          Muted plain text rather than a pill: a chip carries a border and a fill, which made the
          metadata louder than the question it describes. The weight gap against the semibold
          headline is what stops this reading as an answer to it. Matches the row the survey editor
          already uses for the same job, down to the token.
        */}
        <p className="mt-1 truncate text-xs text-slate-500">
          {typeName ?? "\u00a0"}
          {optionCount ? ` · ${optionCount}` : ""}
        </p>
      </div>
    </li>
  );
});

AiDraftRow.displayName = "AiDraftRow";

/**
 * Lands focus on the draft list when the review opens, so Space and the arrow keys scroll it, without
 * drawing the list's focus ring: the user did not move there. The mark clears on blur.
 */
export const landFocusOnDraft = (element: HTMLElement | null, options?: FocusOptions) => {
  if (!element) return;
  element.dataset.landed = "";
  element.focus(options);
};

type AiDraftPreviewProps = {
  draft: TAiDraftState;
  isGenerating: boolean;
  className?: string;
  /** The scroll container, exposed so a finished generation can land focus where scrolling works. */
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
};

export const AiDraftPreview = ({
  draft,
  isGenerating,
  className,
  scrollContainerRef,
}: Readonly<AiDraftPreviewProps>) => {
  const { t } = useTranslation();
  // The same glyphs and labels the editor uses two seconds later, so the draft reads as the product
  // rather than as a bespoke preview.
  const iconMap = useMemo(() => getElementIconMap(t), [t]);
  const nameMap = useMemo(() => getElementNameMap(t), [t]);

  const blocks = useMemo(() => groupAiDraftByBlock(draft.questions), [draft.questions]);
  const showsBlockNames = blocks.length > 1;

  const scrollRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const lastPinnedTopRef = useRef<number | null>(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [rowHeight, setRowHeight] = useState(0);
  const isVirtualized = draft.questions.length > DRAFT_PREVIEW_VIRTUALIZE_THRESHOLD;

  useLayoutEffect(() => {
    const element = scrollRef.current;
    const list = listRef.current;
    if (!isVirtualized || !element || !list) return undefined;
    // A root font change can resize the rows without resizing the viewport. Observe the list,
    // which stays mounted as its equal-height, single-line rows scroll in and out of the window.
    const update = () => {
      const row = list.firstElementChild;
      // Measure layout before the dialog's opening transform, retaining fractional pixels.
      if (row) setRowHeight(Number.parseFloat(getComputedStyle(row).height));
      setViewportHeight(element.clientHeight);
      setScrollTop(element.scrollTop);
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(element);
    observer?.observe(list);
    return () => observer?.disconnect();
  }, [isVirtualized]);

  // While generating, the list follows new questions down. Once it is done, the review starts at the
  // first question, so a finished draft (or an import that lands all at once) is read from the top.
  // Declared before the follow effect, so a new generation re-pins before the first question lands.
  const wasGeneratingRef = useRef(isGenerating);
  useEffect(() => {
    const wasGenerating = wasGeneratingRef.current;
    wasGeneratingRef.current = isGenerating;
    const action = getGenerationScrollAction(wasGenerating, isGenerating);
    if (action === "repin") lastPinnedTopRef.current = 0;
    if (action === "scroll_to_top") scrollRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [isGenerating]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !shouldFollowNewQuestions(isGenerating, lastPinnedTopRef.current !== null)) return;

    // The CSS reduced-motion kill-switch cannot reach a JS scroll option, so check it here.
    const prefersReducedMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    element.scrollTo({ top: element.scrollHeight, behavior: prefersReducedMotion ? "auto" : "smooth" });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new question is the trigger to follow it down
  }, [draft.questions.length, isGenerating]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;

    lastPinnedTopRef.current = isPinnedToBottom(element, lastPinnedTopRef.current) ? element.scrollTop : null;
    if (isVirtualized) setScrollTop(element.scrollTop);
  };

  // Plain windowing for long imports: the rows are equal-height, so the visible slice is arithmetic.
  // Block headers are dropped in this mode; a 150-question review is a list to scan, not to navigate.
  const rowWindow = useMemo(() => {
    if (!isVirtualized) return null;
    const total = draft.questions.length;
    const firstVisible = rowHeight ? Math.floor(scrollTop / rowHeight) : 0;
    const first = Math.max(0, Math.min(total, firstVisible) - OVERSCAN_ROWS);
    const visibleCount = rowHeight ? Math.ceil(viewportHeight / rowHeight) : 0;
    const last = Math.min(total, first + visibleCount + OVERSCAN_ROWS * 2);
    return { first, last, total };
  }, [draft.questions.length, isVirtualized, rowHeight, scrollTop, viewportHeight]);

  return (
    <div
      className={cn(
        "relative flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white",
        className
      )}>
      {isGenerating ? <AiActivityBar /> : null}

      <div className="shrink-0 border-b border-slate-200 px-4 py-3">
        {draft.name ? (
          <p className="truncate text-sm font-semibold text-slate-800">{draft.name}</p>
        ) : (
          <Skeleton className="my-0.5 h-4 w-56 rounded-md" />
        )}
      </div>

      {/*
        The focus target is the scroll container itself, not the card around it: a tabIndex on a
        non-scrolling ancestor gives a keyboard user a tab stop that cannot scroll anything (WCAG
        2.1.1 — only Firefox makes overflow containers focusable on its own). One stop, on the
        element that moves, which is also where the finished generation lands focus.
      */}
      <section
        ref={(node) => {
          scrollRef.current = node;
          if (scrollContainerRef) scrollContainerRef.current = node;
        }}
        onScroll={handleScroll}
        // A scroll container that cannot take focus cannot be scrolled from the keyboard, which is
        // the WCAG 2.1.1 failure this exists to fix — so the tabIndex stays on a non-interactive
        // element on purpose. `<section>` with an accessible name is a region natively, which is why
        // there is no `role` here.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see above
        tabIndex={0} // NOSONAR
        aria-label={t("workspace.surveys.ai_create.draft_survey")}
        aria-busy={isGenerating}
        // Focus that the review put here (`landFocusOnDraft`) shows no ring: the textarea before it
        // makes every scripted focus "visible", so a mouse user would get a frame around the list.
        // Tabbing back in clears the mark, and the ring shows as usual.
        onBlur={(event) => {
          delete event.currentTarget.dataset.landed;
        }}
        className="min-h-0 flex-1 overflow-y-auto focus-visible:ring-slate-400 focus-visible:outline-hidden focus-visible:ring-inset [&:focus-visible:not([data-landed])]:ring-1">
        {rowWindow ? (
          // Long imports arrive all at once. Fade the list once, keeping remounted rows opaque.
          <ul
            ref={listRef}
            className="animate-fadeIn"
            style={{
              paddingTop: rowWindow.first * rowHeight,
              paddingBottom: (rowWindow.total - rowWindow.last) * rowHeight,
            }}>
            {draft.questions.slice(rowWindow.first, rowWindow.last).map((question, index) => (
              <AiDraftRow
                key={question.key}
                question={question}
                iconMap={iconMap}
                nameMap={nameMap}
                t={t}
                virtualPosition={{ index: rowWindow.first + index, total: rowWindow.total }}
              />
            ))}
          </ul>
        ) : null}
        {!rowWindow &&
          blocks.map((block) => (
            <section key={block.key} className="group/block -mt-px first:mt-0">
              {/*
              The model is asked to name every block, so show that structure rather than flattening
              it into one list — but only when there is more than one, since a lone header over the
              whole draft is chrome that says nothing.

              Sticky so the section you are reading stays named while you scroll through it. The
              band is opaque, so rows pass cleanly behind it rather than showing through.
            */}
              {showsBlockNames && (
                // The first band sits right under the name's line: no second line on top of it.
                <h4 className="sticky top-0 z-10 border-y border-slate-200 bg-slate-50 px-4 py-1.5 text-xs font-medium text-slate-500 group-first/block:border-t-0">
                  {block.name ?? (
                    <Skeleton className="my-0.5 inline-block h-3 w-24 rounded-md align-middle" />
                  )}
                </h4>
              )}
              <ul className="divide-y divide-slate-100">
                {block.questions.map((question) => (
                  <AiDraftRow
                    key={question.key}
                    question={question}
                    iconMap={iconMap}
                    nameMap={nameMap}
                    t={t}
                  />
                ))}
              </ul>
            </section>
          ))}

        {isGenerating ? (
          <ul className="divide-y divide-slate-100">
            {Array.from({ length: PENDING_ROW_COUNT }, (_, index) => (
              <li key={`pending-${index}`} className="flex items-start gap-3 px-4 py-3">
                <Skeleton className="mt-0.5 size-4 shrink-0 rounded-md" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3.5 w-44 rounded-md" />
                  <Skeleton className="h-2.5 w-16 rounded-md" />
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
};

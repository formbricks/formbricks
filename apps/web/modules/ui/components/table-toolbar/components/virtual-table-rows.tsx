import { getScrollableAncestors } from "@dnd-kit/core";
import { type Row } from "@tanstack/react-table";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import {
  Fragment,
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

export interface VirtualRowProps {
  "data-index": number;
  "aria-rowindex": number;
  ref: (node: HTMLTableRowElement | null) => void;
  onFocus: () => void;
}

type RenderRow = (index: number, props: VirtualRowProps) => ReactNode;

// A scroll changes the range, but only the rows entering it need to render their cells.
// Changes to selection, columns or data supply a fresh renderRow from ListTable.
const MeasuredRow = memo(function MeasuredRow({
  index,
  renderRow,
  measure,
  onFocus,
}: Readonly<{
  index: number;
  renderRow: RenderRow;
  measure: VirtualRowProps["ref"];
  onFocus: (index: number) => void;
}>) {
  return renderRow(index, {
    "data-index": index,
    "aria-rowindex": index + 2,
    ref: measure,
    onFocus: () => onFocus(index),
  });
});

const spacer = (height: number) => height > 0 && <tr aria-hidden="true" style={{ height }} />;

/**
 * Render a window of single-row records and spacer rows inside the supplied table body.
 * Measure mounted rows against the estimate and observe the vertical scroller outside
 * the table container, leaving horizontal scrolling and sticky cells to the native table.
 */
export const VirtualTableRows = <TData,>({
  rows,
  renderRow,
  containerRef,
  bodyRef,
  estimatedHeight,
}: Readonly<{
  rows: Row<TData>[];
  renderRow: RenderRow;
  containerRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLTableSectionElement | null>;
  estimatedHeight: number;
}>) => {
  const [scroller, setScroller] = useState<Element | null>(null);
  const [margin, setMargin] = useState(0);
  const focusedIndex = useRef<number | null>(null);

  const rememberFocus = useCallback((index: number) => {
    focusedIndex.current = index;
  }, []);

  useEffect(() => {
    // Start outside the horizontal scroll wrappers. The toolbar and header precede the first row.
    const [parent] = getScrollableAncestors(containerRef.current, 1);
    const body = bodyRef.current;
    if (!parent || !body) return undefined;
    setScroller(parent);
    const update = () =>
      setMargin(body.getBoundingClientRect().top - parent.getBoundingClientRect().top + parent.scrollTop);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    if (parent.firstElementChild) observer.observe(parent.firstElementChild);
    return () => observer.disconnect();
  }, [bodyRef, containerRef]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller,
    scrollMargin: margin,
    // Give the server and the first client render the same small slice before measurement.
    initialRect: { width: 0, height: estimatedHeight * 12 },
    estimateSize: () => estimatedHeight,
    getItemKey: useCallback((index: number) => rows[index].id, [rows]),
    overscan: 4,
    rangeExtractor: (range) => {
      const visible = defaultRangeExtractor(range);
      // A wheel scroll can leave focus outside the window. Keep its neighbours too so
      // Tab and Shift+Tab still reach the adjacent record and scroll it into view.
      const focus = focusedIndex.current;
      if (focus === null || focus >= range.count) return visible;
      for (const index of [focus - 1, focus, focus + 1]) {
        if (index >= 0 && index < range.count && !visible.includes(index)) visible.push(index);
      }
      return visible.sort((a, b) => a - b);
    },
  });

  const items = virtualizer.getVirtualItems();
  return (
    <>
      {items.map((item, i) => (
        <Fragment key={item.key}>
          {spacer(item.start - (items[i - 1]?.end ?? margin))}
          <MeasuredRow
            index={item.index}
            renderRow={renderRow}
            measure={virtualizer.measureElement}
            onFocus={rememberFocus}
          />
        </Fragment>
      ))}
      {spacer(virtualizer.getTotalSize() + margin - (items.at(-1)?.end ?? margin))}
    </>
  );
};

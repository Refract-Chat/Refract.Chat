import { useCallback, useEffect, useRef, useState } from "react";

export interface ElementSize {
  width: number;
  height: number;
}

/** content box: the padding-excluded area that children actually get to use */
function contentSize(element: HTMLElement): ElementSize {
  const style = getComputedStyle(element);
  const horizontal = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  const vertical = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  return { width: element.clientWidth - horizontal, height: element.clientHeight - vertical };
}

/**
 * Track an element's content box.
 *
 * Returns a callback ref rather than a ref object, so measuring starts whenever
 * the element mounts. An effect keyed on mount alone never saw an element that
 * first rendered after the component did, such as a call grid that appears once
 * the first participant arrives, and left the size at zero for good.
 *
 * Returns `{ width: 0, height: 0 }` until the element exists; callers should
 * treat that as "not measured yet" rather than "zero sized".
 */
export function useElementSize<T extends HTMLElement>(): [(element: T | null) => void, ElementSize] {
  const [size, setSize] = useState<ElementSize>({ width: 0, height: 0 });
  const observerRef = useRef<ResizeObserver | null>(null);

  const applySize = useCallback((next: ElementSize) => {
    // skip sub-pixel churn, which would otherwise re-render on every frame of
    // a CSS transition on an ancestor
    setSize((previous) =>
      Math.abs(previous.width - next.width) < 1 && Math.abs(previous.height - next.height) < 1 ? previous : next,
    );
  }, []);

  const ref = useCallback(
    (element: T | null) => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      if (!element) return;

      applySize(contentSize(element));

      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => applySize(contentSize(element)));
      observer.observe(element);
      observerRef.current = observer;
    },
    [applySize],
  );

  useEffect(() => () => observerRef.current?.disconnect(), []);

  return [ref, size];
}

import { useCallback, useState } from "react";

/** Measures an element, so an SVG can be drawn at real pixel size and keep its text legible. */
export function useWidth<T extends Element>(initial = 640): [(el: T | null) => (() => void) | void, number] {
  const [width, setWidth] = useState(initial);
  const ref = useCallback((el: T | null) => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry!.contentRect.width);
      if (next > 0) setWidth(next);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

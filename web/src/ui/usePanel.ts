import { useCallback, useEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router";

/** The state of a link that names a player or team. The page then opens at his panel, which a phone has below the chart. */
export const NAMED = { named: true };

/** The panel about whoever is selected, on a page with a chart and a table. */
export function usePanel() {
  const ref = useRef<HTMLElement>(null);
  const { key, state } = useLocation();
  const type = useNavigationType();

  /** From far down the table, or on a phone, the panel can be off screen. */
  const isFar = useCallback(() => {
    const top = ref.current?.getBoundingClientRect().top ?? 0;
    return top < 0 || top > window.innerHeight * 0.7;
  }, []);
  const show = useCallback((calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches) => {
    ref.current?.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
  }, []);

  // Back keeps the place that the browser remembers.
  const named = type !== "POP" && (state as Partial<typeof NAMED> | null)?.named === true;
  useEffect(() => {
    if (!named) return;
    // By the next frame the chart above has its size.
    const frame = requestAnimationFrame(() => {
      if (isFar()) show(true);
      ref.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [named, key, isFar, show]);

  return { ref, isFar, show };
}

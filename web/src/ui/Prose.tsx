import { useLayoutEffect, useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import css from "./Prose.module.css";

interface Props {
  /** Markdown. Raw HTML in it is shown as text, never rendered. */
  text: string;
  /** Heading level for the top headings in the text, so they fit the page outline. */
  level: 3 | 4;
  /** Lines to show before "Show all". Leave out to always show everything. */
  lines?: number;
  /** What "Show all" opens, for screen readers. */
  about?: string;
}

// The writing model may open with #, ## or ###, so all three are the top level.
const HEADINGS: Record<Props["level"], Components> = {
  3: { h1: "h3", h2: "h3", h3: "h3", h4: "h4", h5: "h4", h6: "h4" },
  4: { h1: "h4", h2: "h4", h3: "h4", h4: "h5", h5: "h5", h6: "h5" },
};

export function Prose({ text, level, lines, about }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const clamped = lines !== undefined && !open;

  useLayoutEffect(() => {
    const el = ref.current;
    // Only the clamped box can tell whether anything is hidden.
    if (!el || !clamped) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [clamped, text]);

  return (
    <div>
      <div ref={ref} className={clamped ? `${css.prose} ${css.clamped}` : css.prose} style={clamped ? { WebkitLineClamp: lines } : undefined}>
        {/* Images are left out so that a report can't load anything from another site. */}
        <Markdown components={HEADINGS[level]} disallowedElements={["img"]}>{text}</Markdown>
      </div>
      {lines !== undefined && overflows && (
        <button type="button" className={css.toggle} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show all"}
          {about && <>{" "}<span className="sr-only">of {about}</span></>}
        </button>
      )}
    </div>
  );
}

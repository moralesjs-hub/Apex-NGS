import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { TOUR_STEPS } from "./steps";
import { markTourDone } from "./storage";
import css from "./Tour.module.css";

interface Rect { top: number; left: number; width: number; height: number }

const WAIT_MS = 5000;
const PAD = 6;
const GAP = 14;
const CARD_WIDTH = 360;
const CARD_EST_HEIGHT = 230;

function readRect(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return {
    top: Math.max(4, r.top - PAD),
    left: Math.max(4, r.left - PAD),
    width: Math.min(window.innerWidth - 8, r.width + PAD * 2),
    height: Math.min(window.innerHeight - 8, r.height + PAD * 2),
  };
}

function placeCard(rect: Rect | null): { top: number; left: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const centered = { top: Math.max(16, (vh - CARD_EST_HEIGHT) / 2), left: Math.max(12, (vw - CARD_WIDTH) / 2) };
  // Full-viewport targets like /blitz leave no room beside them, so center the card inside the viewport.
  if (!rect || rect.height > vh * 0.72 || rect.width > vw * 0.85) return centered;
  const spaceRight = vw - (rect.left + rect.width) - GAP;
  const spaceLeft = rect.left - GAP;
  let left: number;
  let top: number;
  if (spaceRight >= CARD_WIDTH) {
    left = rect.left + rect.width + GAP;
    top = Math.min(Math.max(12, rect.top), Math.max(12, vh - CARD_EST_HEIGHT - 12));
  } else if (spaceLeft >= CARD_WIDTH) {
    left = rect.left - CARD_WIDTH - GAP;
    top = Math.min(Math.max(12, rect.top), Math.max(12, vh - CARD_EST_HEIGHT - 12));
  } else {
    left = Math.min(Math.max(12, rect.left), Math.max(12, vw - CARD_WIDTH - 12));
    const below = rect.top + rect.height + GAP;
    top = below + CARD_EST_HEIGHT < vh ? below : Math.max(12, rect.top - CARD_EST_HEIGHT - GAP);
  }
  top = Math.min(Math.max(12, top), Math.max(12, vh - CARD_EST_HEIGHT - 12));
  left = Math.min(Math.max(12, left), Math.max(12, vw - CARD_WIDTH - 12));
  return { top, left };
}

interface TourProps {
  /** Index of the active step, or null when closed. */
  stepIndex: number | null;
  onStep: (next: number) => void;
  onClose: (returnHome: boolean) => void;
  /** Element that launched the tour, so focus returns there on exit. */
  opener?: HTMLElement | null;
}

/** Interactive walkthrough over the real app. It never changes data, answers a question, or sends a message. */
export function Tour({ stepIndex, onStep, onClose, opener }: TourProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const titleId = useId();
  const textId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const originRef = useRef<string | null>(null);
  const finishedRef = useRef(false);
  const [rect, setRect] = useState<Rect | null>(null);
  const step = stepIndex !== null ? TOUR_STEPS[stepIndex] : undefined;

  if (stepIndex !== null && originRef.current === null) {
    originRef.current = `${location.pathname}${location.search}`;
    finishedRef.current = false;
  }
  if (stepIndex === null) originRef.current = null;

  // Put the walkthrough in the browser top layer so it always sits above embedded frames like /blitz.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || stepIndex === null) return;
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    return () => {
      if (typeof dialog.close === "function" && dialog.open) dialog.close();
    };
  }, [stepIndex !== null]);

  const finish = useCallback((restoreUrl = true) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const returnTo = originRef.current ?? "/";
    markTourDone();
    onClose(returnTo === "/");
    if (restoreUrl && `${location.pathname}${location.search}` !== returnTo) {
      void navigate(returnTo, { replace: true });
    }
    const restore = opener?.isConnected ? opener : previousFocus.current;
    requestAnimationFrame(() => {
      const target = restore?.isConnected ? restore : document.querySelector<HTMLElement>("[data-tour-opener]");
      target?.focus?.();
    });
  }, [location.pathname, location.search, navigate, onClose, opener]);

  // Remember focus when the tour starts.
  useEffect(() => {
    if (stepIndex !== null && !previousFocus.current) {
      previousFocus.current = document.activeElement as HTMLElement | null;
    }
    if (stepIndex === null) previousFocus.current = null;
  }, [stepIndex]);

  // Navigate to the step's page without pushing 17 history entries, and move focus to the dialog card.
  useEffect(() => {
    if (!step) return;
    if (location.pathname !== step.path || location.search) {
      void navigate(step.path, { replace: true });
    }
    requestAnimationFrame(() => cardRef.current?.focus({ preventScroll: true }));
  }, [step, stepIndex, navigate]);

  // Browser Back exits the tour cleanly instead of fighting history.
  useEffect(() => {
    if (stepIndex === null) return;
    const onPop = () => finish(false);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [stepIndex, finish]);

  // Wait up to 5 s for the highlighted target to mount, then keep its outline synced on scroll/resize.
  useLayoutEffect(() => {
    if (!step || !step.target) {
      setRect(null);
      return;
    }
    const selector = `[data-tour="${step.target}"]`;
    let active = true;
    let currentEl: Element | null = null;
    const update = () => {
      if (!active || !currentEl) return;
      setRect(readRect(currentEl));
    };
    const attach = (el: Element) => {
      currentEl = el;
      if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest", inline: "nearest" });
      update();
      window.addEventListener("resize", update);
      window.addEventListener("scroll", update, { passive: true });
    };

    let poll: number | undefined;
    const existing = document.querySelector(selector);
    if (existing) {
      attach(existing);
    } else {
      setRect(null);
      const started = Date.now();
      poll = window.setInterval(() => {
        const found = document.querySelector(selector);
        if (found) {
          window.clearInterval(poll);
          poll = undefined;
          attach(found);
        } else if (Date.now() - started >= WAIT_MS) {
          window.clearInterval(poll);
          poll = undefined;
          if (active) setRect(null);
        }
      }, 100);
    }

    return () => {
      active = false;
      if (poll !== undefined) window.clearInterval(poll);
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update);
    };
  }, [step, stepIndex]);

  // Keyboard navigation: Escape skips, ArrowRight/ArrowLeft step.
  useEffect(() => {
    if (stepIndex === null || !step) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        if (stepIndex + 1 < TOUR_STEPS.length) onStep(stepIndex + 1);
        else finish();
      } else if (event.key === "ArrowLeft" && stepIndex > 0) {
        event.preventDefault();
        onStep(stepIndex - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stepIndex, step, onStep, finish]);

  if (stepIndex === null || !step) return null;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === TOUR_STEPS.length - 1;
  const fullTarget = rect && (rect.height > window.innerHeight * 0.72 || rect.width > window.innerWidth * 0.85);
  const pos = placeCard(fullTarget ? null : rect);

  return (
    <dialog
      ref={dialogRef}
      className={css.layer}
      data-tour-overlay="true"
      aria-labelledby={titleId}
      aria-describedby={textId}
      onCancel={(e) => { e.preventDefault(); finish(); }}
    >
      {rect && !fullTarget ? (
        <div
          className={css.ring}
          aria-hidden="true"
          style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
        />
      ) : (
        <div className={css.dim} aria-hidden="true" />
      )}
      <div
        ref={cardRef}
        className={css.card}
        tabIndex={-1}
        style={{ top: pos.top, left: pos.left }}
      >
        <p className={css.progress} aria-live="polite">
          {stepIndex + 1} of {TOUR_STEPS.length}
        </p>
        <h2 id={titleId} className={css.title}>{step.title}</h2>
        <p id={textId} className={css.text}>{step.text}</p>
        <div className={css.controls}>
          <button type="button" className={css.skip} onClick={() => finish()}>Skip tour</button>
          <button
            type="button"
            className={`button ${css.navBtn}`}
            disabled={isFirst}
            onClick={() => onStep(stepIndex - 1)}
          >
            Back
          </button>
          <button
            type="button"
            className={`button primary ${css.navBtn}`}
            onClick={() => (isLast ? finish() : onStep(stepIndex + 1))}
          >
            {isLast ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </dialog>
  );
}

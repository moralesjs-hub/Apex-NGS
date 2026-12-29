import { type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Maximize2, X, Zap } from "lucide-react";
import { Link } from "react-router";
import { Message } from "../ui/Message";
import { loadPlace, moved, type Place, placeAt, savePlace, snapped } from "./place";
import { BlitzContext, useBlitz, useKeyboard } from "./state";
import css from "./Blitz.module.css";

/** Blitz is a site of its own, https://github.com/moralesjs-hub/sports-llm-web, proxied under /blitz on the same domain. */
export const BLITZ_URL = ((import.meta.env.VITE_BLITZ_URL as string | undefined) || "/blitz").replace(/\/+$/, "") || "/blitz";
const originOf = () =>
  new URL(BLITZ_URL, typeof window === "undefined" ? "https://apex-ngs-ecru.vercel.app" : window.location.origin).origin;
const ORIGIN = originOf();
/** How long Blitz may take to say that it is there, in ms. */
const PATIENCE = 15_000;
const ICON = { size: 18, strokeWidth: 1.75, "aria-hidden": true } as const;

const PHONE = "(max-width: 760px)";
const watchPhone = (changed: () => void) => {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener("change", changed);
  return () => query?.removeEventListener("change", changed);
};

interface Props { off: boolean; page: string; children: ReactNode }

/** Keeps the one frame, so the chat goes on while the visitor moves between pages. A game takes it away, and with it an answer that is on its way. */
export function BlitzProvider({ off, page, children }: Props) {
  const full = page === "/blitz";
  const [open, setOpen] = useState(false);
  /** Whether the frame is there. It loads on first use and then stays, hidden while the popup is closed. */
  const [wanted, setWanted] = useState(false);
  const [place, setPlace] = useState(loadPlace);
  /** Waits here until Blitz is there to take it. */
  const [question, setQuestion] = useState<string | null>(null);
  const ask = useCallback((text: string) => { setQuestion(text); setOpen(true); }, []);
  const sent = useCallback(() => setQuestion(null), []);

  // The full page is the chat, and a game has none.
  if (open && (off || full)) setOpen(false);
  if (off && question !== null) setQuestion(null);
  if (wanted ? off : !off && (open || full)) setWanted(!wanted);

  // Until December 2026 Blitz was part of this site and kept its chats here. Nothing can show or delete them any more.
  useEffect(() => {
    try {
      for (const key of ["apex-ngs.blitz-chats", "apex-ngs.blitz-preferences"]) window.localStorage.removeItem(key);
    } catch {
      // This browser keeps nothing.
    }
  }, []);

  return (
    <BlitzContext value={{ off, open, setOpen, ask, place, setPlace }}>
      {children}
      {wanted && <Frame full={full} question={question} onSent={sent} />}
    </BlitzContext>
  );
}

/** The Blitz site: beside the page on a computer, a sheet over it on a phone, or the whole page at /blitz. It is one element for all, because a frame that moves in the page starts over. */
function Frame({ full, question, onSent }: { full: boolean; question: string | null; onSent: () => void }) {
  const { open, setOpen, place } = useBlitz();
  const phone = useSyncExternalStore(watchPhone, () => window.matchMedia?.(PHONE).matches ?? false);
  const keyboard = useKeyboard();
  const [state, setState] = useState<"loading" | "ready" | "late">("loading");
  const [attempt, setAttempt] = useState(0);
  const box = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const shown = full || open;

  useLayoutEffect(() => {
    const dialog = box.current!;
    if (!shown) return;
    if (phone && !full) dialog.showModal();
    else dialog.show();
    return () => dialog.close();
  }, [shown, full, phone]);

  // Typing and Escape then go to Blitz. On a phone, that doesn't bring up the keyboard.
  useEffect(() => {
    if (state === "ready" && shown) frame.current?.focus();
  }, [state, shown, full]);

  useEffect(() => {
    if (state !== "ready" || question === null) return;
    frame.current?.contentWindow?.postMessage({ type: "blitz:ask", text: question }, ORIGIN);
    onSent();
  }, [state, question, onSent]);

  useEffect(() => {
    if (state !== "loading") return;
    const timer = setTimeout(() => setState("late"), PATIENCE);
    return () => clearTimeout(timer);
  }, [state, attempt]);

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.origin !== ORIGIN || event.source !== frame.current?.contentWindow) return;
      const type = (event.data as { type?: unknown } | null)?.type;
      if (type === "blitz:ready") setState("ready");
      if (type === "blitz:close") {
        // React gives the focus back to the frame while it hides it, and that would arrive after the button has it.
        frame.current?.blur();
        setOpen(false);
      }
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [setOpen]);

  return (
    <dialog
      ref={box}
      className={css.frame}
      data-full={full || undefined}
      data-tour={full ? "blitz-chat" : undefined}
      role={full ? "region" : undefined}
      aria-label="Blitz"
      style={{ "--x": place.x, "--y": place.y, "--top": `${keyboard.top}px`, "--keyboard": `${keyboard.height}px` } as CSSProperties}
      onKeyDown={(event) => { if (event.key === "Escape" && !full) { event.preventDefault(); setOpen(false); } }}
      // A phone's back gesture. Closing to open again in the other way also gets here, and then it is open.
      onClose={() => { if (!box.current?.open) setOpen(false); }}
    >
      {!full && (
        <div className={css.bar}>
          <Link to="/blitz" className={css.icon} aria-label="Open full page" title="Open full page"><Maximize2 {...ICON} /></Link>
          <button type="button" className={css.icon} aria-label="Close Blitz" title="Close" onClick={() => setOpen(false)}><X {...ICON} /></button>
        </div>
      )}
      <div className={css.site}>
        {state === "loading" && <Message title="Opening Blitz" busy>Your sports chat. Ask it about any player, team or fantasy pick.</Message>}
        {state === "late" && (
          <Message title="Blitz didn't load" onRetry={() => { setState("loading"); setAttempt(attempt + 1); }}>
            {full ? "Try again in a moment." : <>Try again, or <a href={BLITZ_URL} target="_blank" rel="noopener noreferrer">open Blitz in a new tab</a>.</>}
          </Message>
        )}
        <iframe
          key={attempt}
          ref={frame}
          src={BLITZ_URL}
          title="Chat with Blitz"
          data-ready={state === "ready" || undefined}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
          allow="clipboard-write"
        />
      </div>
    </dialog>
  );
}

/** How far a finger may slip on a press, in pixels. Anything more is a drag. */
const SLIP = 6;

/** The button that opens the popup. It can be dragged, or moved with the arrow keys, and stays at the side it was let go at. */
export function BlitzLauncher() {
  const { off, open, setOpen, place, setPlace } = useBlitz();
  const keyboard = useKeyboard();
  const [dragging, setDragging] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  /** Where the press began, where in the button, and where a drag has got to. */
  const press = useRef<{ x: number; y: number; left: number; top: number; to: Place | null } | null>(null);

  // Closing the popup brings the button back, and the focus with it.
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (wasOpen.current && !open) button.current?.focus();
    wasOpen.current = open;
  }, [open]);

  // Without this, Chrome takes a quick drag for a swipe of the page, and ignores a tap right after it.
  useEffect(() => {
    const hold = (event: TouchEvent) => event.preventDefault();
    const box = button.current;
    box?.addEventListener("touchmove", hold, { passive: false });
    return () => box?.removeEventListener("touchmove", hold);
  }, [off]);

  function settle(next: Place) {
    setPlace(next);
    savePlace(next);
  }

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    press.current = { x: event.clientX, y: event.clientY, left: event.clientX - box.left, top: event.clientY - box.top, to: null };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: PointerEvent<HTMLButtonElement>) {
    const from = press.current;
    if (!from || !area.current) return;
    if (!from.to && Math.hypot(event.clientX - from.x, event.clientY - from.y) <= SLIP) return;
    from.to = placeAt(event.clientX - from.left, event.clientY - from.top, event.currentTarget.getBoundingClientRect(), area.current.getBoundingClientRect());
    setDragging(true);
    setPlace(from.to);
  }

  function onPointerEnd() {
    if (press.current?.to) settle(snapped(press.current.to));
    setDragging(false);
    // The click that ends a drag comes right after this, and has to find it.
    setTimeout(() => { press.current = null; });
  }

  function onKeyDown(event: KeyboardEvent) {
    const next = moved(place, event.key);
    if (!next) return;
    event.preventDefault();
    settle(next);
  }

  if (off) return null;
  return (
    <div ref={area} className={css.area} style={{ "--x": place.x, "--y": place.y } as CSSProperties}>
      <button
        ref={button}
        type="button"
        className={css.launcher}
        // Out of the way of the field that someone is typing in.
        hidden={open || keyboard.height > 0}
        data-dragging={dragging || undefined}
        aria-haspopup="dialog"
        aria-describedby="blitz-move"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onKeyDown}
        onClick={() => { if (!press.current?.to) setOpen(true); }}
      >
        <Zap size={20} strokeWidth={1.75} aria-hidden="true" />
        <span>Ask Blitz</span>
      </button>
      <span id="blitz-move" hidden>Drag it, or use the arrow keys, to move it.</span>
    </div>
  );
}

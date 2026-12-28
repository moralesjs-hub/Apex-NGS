import { type ComponentType, lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, PointerEvent } from "react";
import { Zap } from "lucide-react";
import { Message as Notice } from "../ui/Message";
import { ask, ChatError, type Message, type Picture, withEvent } from "./chat";
import { type Chat, loadChats, loadPreferences, type Saved, saveChats, savePreferences, withChat } from "./history";
import { loadPlace, moved, type Place, placeAt, savePlace, snapped } from "./place";
import { BlitzContext, type Failure, useBlitz, useKeyboard } from "./state";
import css from "./Blitz.module.css";

/** The chat itself is its own download, because most visits never open it. */
const Popup = lazy((): Promise<{ default: ComponentType }> =>
  import("./Popup").then(
    ({ Popup }) => ({ default: Popup }),
    () => ({ default: () => <div className={css.waiting}><Notice title="Blitz didn't load" onRetry={() => window.location.reload()} /></div> }),
  ),
);

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

interface Props { off: boolean; page: string; children: ReactNode }

/** Holds the one conversation, so an answer goes on while the visitor moves between pages. */
export function BlitzProvider({ off, page, children }: Props) {
  const [chatId, setChatId] = useState(newId);
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [draft, setDraft] = useState("");
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [chats, setChats] = useState(() => loadChats());
  const [saved, setSaved] = useState<Saved>("all");
  const [preferences, setPreferences] = useState(loadPreferences);
  const [open, setOpen] = useState(false);
  /** The request that is running. Whatever else still arrives is ignored. */
  const running = useRef<AbortController | null>(null);
  /** The messages as of now, for the code that runs between two renders. */
  const latest = useRef(messages);
  /** The same for the chats, which an answer saves long after it was asked for. */
  const held = useRef({ chats, saved });
  held.current = { chats, saved };
  const field = useRef<HTMLTextAreaElement>(null);

  // The full page is the chat, and a game has none.
  if (open && (off || page === "/blitz")) setOpen(false);

  function show(next: Message[]) {
    latest.current = next;
    setMessages(next);
  }

  /** Another tab may have saved or deleted chats since this page loaded. What couldn't be saved is only here. */
  const stored = () => (held.current.saved === "none" ? held.current.chats : loadChats(held.current.chats));

  function store(next: Chat[]) {
    const kept = saveChats(next);
    const none = kept.length === 0 && next.length > 0;
    setChats(none ? next : kept);
    // Once old chats were dropped, that stays on screen until some are deleted.
    setSaved((now) => (none ? "none" : kept.length < next.length || now === "newest" ? "newest" : "all"));
  }

  const save = (id: string) => store(withChat(stored(), id, latest.current));

  function finish(id: string) {
    running.current = null;
    setBusy(false);
    save(id);
  }

  async function answer(asked: Message[]) {
    const control = new AbortController();
    running.current = control;
    setBusy(true);
    setFailure(null);
    let reply: Message = { role: "assistant", content: "" };
    show([...asked, reply]);
    save(chatId);
    try {
      for await (const event of ask(asked, preferences, page, control.signal)) {
        if (running.current !== control) return;
        if (event.type === "error") throw new ChatError(event.message);
        reply = withEvent(reply, event);
        show([...asked, reply]);
      }
      if (!reply.content.trim()) throw new ChatError("Blitz had no answer to that. Try again.");
    } catch (error) {
      if (running.current !== control) return;
      const { message, waitSeconds } = error instanceof ChatError ? error : new ChatError("Blitz had a problem. Try again.");
      setFailure({ text: message, after: waitSeconds && Date.now() + waitSeconds * 1000 });
      show([...asked, { ...reply, unfinished: true }]);
    }
    if (running.current === control) finish(chatId);
  }

  function stop() {
    if (!running.current) return;
    running.current.abort();
    show(latest.current.map((message, i, all) => (i === all.length - 1 ? { ...message, unfinished: true } : message)));
    finish(chatId);
  }

  function send(text: string, images: Picture[]) {
    if (off || running.current || (!text.trim() && images.length === 0)) return;
    void answer([...latest.current, { role: "user", content: text.trim(), ...(images.length ? { images } : {}) }]);
  }

  function retry() {
    if (off || running.current) return;
    const asked = latest.current.slice(0, latest.current.findLastIndex((message) => message.role === "user") + 1);
    if (asked.length > 0) void answer(asked);
  }

  function change(id: string, next: Message[]) {
    stop();
    setChatId(id);
    show(next);
    setFailure(null);
    setPictures([]);
  }

  function forget(id?: string) {
    if (!id || id === chatId) change(newId(), []);
    setSaved("all");
    store(id ? stored().filter((chat) => chat.id !== id) : []);
  }

  // A game stops an answer that is on its way, and so does leaving the site.
  const halt = useRef(stop);
  halt.current = stop;
  useEffect(() => {
    if (off) halt.current();
  }, [off]);
  useEffect(() => () => running.current?.abort(), []);

  return (
    <BlitzContext
      value={{
        off, chatId, messages, busy, failure, send, retry, stop, draft, setDraft, pictures, setPictures, field, chats, saved, forget, preferences, open, setOpen,
        startNew: () => change(newId(), []),
        openChat: (chat: Chat) => change(chat.id, chat.messages),
        setPreferences: (next) => { setPreferences(next); savePreferences(next); },
      }}
    >
      {children}
    </BlitzContext>
  );
}

/** How far a finger may slip on a press, in pixels. Anything more is a drag. */
const SLIP = 6;

/** The button that opens the popup. It can be dragged, or moved with the arrow keys, and stays at the side it was let go at. */
export function BlitzLauncher() {
  const { off, busy, open, setOpen } = useBlitz();
  const keyboard = useKeyboard();
  const [place, setPlace] = useState(loadPlace);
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
    <>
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
          {busy && <span className="sr-only">, answering</span>}
        </button>
        <span id="blitz-move" hidden>Drag it, or use the arrow keys, to move it.</span>
      </div>
      {open && (
        <div style={{ "--x": place.x, "--y": place.y, "--top": `${keyboard.top}px`, "--keyboard": `${keyboard.height}px` } as CSSProperties}>
          <Suspense fallback={<div className={css.waiting}><Notice title="Opening Blitz" busy /></div>}><Popup /></Suspense>
        </div>
      )}
    </>
  );
}

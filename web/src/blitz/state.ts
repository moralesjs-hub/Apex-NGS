import { createContext, type Dispatch, type RefObject, type SetStateAction, useContext, useEffect, useState } from "react";
import type { Message, Picture, Preferences } from "./chat";
import type { Chat, Saved } from "./history";

export interface Failure { text: string; /** When asking again is worth it. */ after?: number }

export interface Blitz {
  /** A game is on, so nothing can be asked. */
  off: boolean;
  chatId: string;
  messages: Message[];
  busy: boolean;
  failure: Failure | null;
  send: (text: string, images: Picture[]) => void;
  retry: () => void;
  stop: () => void;
  /** What is typed and not sent yet. It goes along from the popup to the full page. */
  draft: string;
  setDraft: (text: string) => void;
  pictures: Picture[];
  setPictures: Dispatch<SetStateAction<Picture[]>>;
  /** Where the question is typed. */
  field: RefObject<HTMLTextAreaElement | null>;
  chats: Chat[];
  /** How much of the chats the browser had room for. */
  saved: Saved;
  startNew: () => void;
  openChat: (chat: Chat) => void;
  /** Deletes one chat, or all of them. */
  forget: (id?: string) => void;
  preferences: Preferences;
  setPreferences: (preferences: Preferences) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}

export const BlitzContext = createContext<Blitz | null>(null);

export function useBlitz(): Blitz {
  const blitz = useContext(BlitzContext);
  if (!blitz) throw new Error("useBlitz must be used inside BlitzProvider");
  return blitz;
}

export const isTouch = () => window.matchMedia?.("(pointer: coarse)").matches ?? false;

/** Puts the focus on the field, or on a touch screen beside it, where it doesn't bring up the keyboard. */
export function focusField(field: HTMLTextAreaElement | null) {
  (isTouch() ? field?.form : field)?.focus({ preventScroll: true });
}

/** What brings up a phone's keyboard. */
const TYPED_IN = "textarea, input:not([type=button], [type=checkbox], [type=file], [type=radio], [type=range], [type=submit])";

/** What a phone's keyboard hides at the bottom, and how far the page moved up for it, in pixels. */
export function useKeyboard(): { height: number; top: number } {
  const [covered, setCovered] = useState({ height: 0, top: 0 });
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const measure = () => {
      // Zooming in makes the visible part smaller too, and so does a page that is too wide for a moment while it loads.
      const height = view.scale > 1.01 || !document.activeElement?.matches(TYPED_IN) ? 0 : Math.max(0, Math.round(window.innerHeight - view.offsetTop - view.height));
      const top = height ? Math.round(view.offsetTop) : 0;
      setCovered((now) => (now.height === height && now.top === top ? now : { height, top }));
    };
    // Once the page is laid out. Moving things while a button is being pressed could make the press miss it.
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    later();
    document.addEventListener("focusin", later);
    document.addEventListener("focusout", later);
    view.addEventListener("resize", measure);
    view.addEventListener("scroll", measure);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", later);
      document.removeEventListener("focusout", later);
      view.removeEventListener("resize", measure);
      view.removeEventListener("scroll", measure);
    };
  }, []);
  return covered;
}

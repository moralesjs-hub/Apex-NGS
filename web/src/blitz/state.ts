import { createContext, type Dispatch, type SetStateAction, useContext, useEffect, useState } from "react";
import type { Message, Picture, Preferences } from "./chat";
import type { Chat } from "./history";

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
  chats: Chat[];
  /** The browser didn't let the last chat be saved. */
  unsaved: boolean;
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

/** What a phone's keyboard hides at the bottom, and how far the page moved up for it, in pixels. */
export function useKeyboard(): { height: number; top: number } {
  const [covered, setCovered] = useState({ height: 0, top: 0 });
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const measure = () => {
      // Zooming in makes the visible part smaller too.
      const height = view.scale > 1.01 ? 0 : Math.max(0, Math.round(window.innerHeight - view.offsetTop - view.height));
      const top = height ? Math.round(view.offsetTop) : 0;
      setCovered((now) => (now.height === height && now.top === top ? now : { height, top }));
    };
    measure();
    view.addEventListener("resize", measure);
    view.addEventListener("scroll", measure);
    return () => {
      view.removeEventListener("resize", measure);
      view.removeEventListener("scroll", measure);
    };
  }, []);
  return covered;
}

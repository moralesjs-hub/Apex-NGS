import type { CSSProperties } from "react";
import { Chat } from "./Chat";
import { HistoryList } from "./HistoryList";
import { useKeyboard } from "./state";
import css from "./BlitzPage.module.css";

export function BlitzPage() {
  const keyboard = useKeyboard();
  return (
    <div className={css.page} style={{ "--top": `${keyboard.top}px`, "--keyboard": `${keyboard.height}px` } as CSSProperties}>
      <aside className={css.beside} aria-label="Your chats">
        <h2>Your chats</h2>
        <HistoryList />
      </aside>
      <Chat heading={<h1>Blitz</h1>} wide />
    </div>
  );
}

import { Trash2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { when } from "./history";
import { focusField, useBlitz } from "./state";
import css from "./HistoryList.module.css";

/** The saved chats. `onChoose` runs after one is opened. */
export function HistoryList({ onChoose }: { onChoose?: () => void }) {
  const { chats, chatId, openChat, forget, saved, field } = useBlitz();
  const [sure, setSure] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const all = useRef<HTMLButtonElement>(null);
  /** The row that was just deleted. The focus goes to the one that takes its place, and without any to the field. In a panel, the chat takes care of that. */
  const deleted = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (deleted.current === null) return;
    const rows = list.current?.children;
    if (rows) rows[Math.min(deleted.current, rows.length - 1)]!.querySelector("button")!.focus();
    else if (!onChoose) focusField(field.current);
    deleted.current = null;
  }, [chats, field, onChoose]);

  return (
    <div className={css.history}>
      {saved === "none" && <p className={css.note} role="status">This browser has no room to save your chats. Delete some, or they go when you close the page.</p>}
      {saved === "newest" && <p className={css.note} role="status">This browser ran out of room, so your oldest chats were removed.</p>}
      {chats.length === 0 ? (
        <p className={css.note}>No chats yet. They are kept in this browser only.</p>
      ) : (
        <>
          <ul ref={list} className={css.list}>
            {chats.map((chat, index) => (
              <li key={chat.id} className={css.row} data-current={chat.id === chatId || undefined}>
                <button
                  type="button"
                  className={css.open}
                  aria-current={chat.id === chatId || undefined}
                  onClick={() => { if (chat.id !== chatId) openChat(chat); onChoose?.(); }}
                >
                  <span className={css.title}>{chat.title}</span>
                  <span className={css.when}>{when(chat.updated)}</span>
                </button>
                <button type="button" className={css.delete} aria-label={`Delete chat: ${chat.title}`} title="Delete" onClick={() => { deleted.current = index; forget(chat.id); }}>
                  <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <div className={css.foot}>
            {sure ? (
              <>
                <button type="button" className="button" autoFocus onClick={() => { deleted.current = 0; forget(); setSure(false); }}>Delete all chats</button>
                <button type="button" className="button" onClick={() => { flushSync(() => setSure(false)); all.current?.focus(); }}>Keep them</button>
              </>
            ) : (
              <button ref={all} type="button" className={css.all} onClick={() => setSure(true)}>Delete all</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

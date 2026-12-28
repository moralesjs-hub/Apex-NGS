import { Trash2 } from "lucide-react";
import { useState } from "react";
import { when } from "./history";
import { useBlitz } from "./state";
import css from "./HistoryList.module.css";

/** The saved chats. `onChoose` runs after one is opened. */
export function HistoryList({ onChoose }: { onChoose?: () => void }) {
  const { chats, chatId, openChat, forget, unsaved } = useBlitz();
  const [sure, setSure] = useState(false);

  return (
    <div className={css.history}>
      {unsaved && <p className={css.note} role="status">This browser has no room to save your chats. Delete some, or they go when you close the page.</p>}
      {chats.length === 0 ? (
        <p className={css.note}>No chats yet. They are kept in this browser only.</p>
      ) : (
        <>
          <ul className={css.list}>
            {chats.map((chat) => (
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
                <button type="button" className={css.delete} aria-label={`Delete chat: ${chat.title}`} title="Delete" onClick={() => forget(chat.id)}>
                  <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <div className={css.foot}>
            {sure ? (
              <>
                <button type="button" className="button" autoFocus onClick={() => { forget(); setSure(false); }}>Delete all chats</button>
                <button type="button" className="button" onClick={() => setSure(false)}>Keep them</button>
              </>
            ) : (
              <button type="button" className={css.all} onClick={() => setSure(true)}>Delete all</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

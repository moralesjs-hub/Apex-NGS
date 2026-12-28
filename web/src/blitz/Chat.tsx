import { ArrowUp, Check, Copy, History, Image, ImagePlus, LoaderCircle, Plus, Square, Users, X } from "lucide-react";
import { type KeyboardEvent, memo, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Answer } from "./Answer";
import { badges, MAX_LETTERS, MAX_PICTURES, type Message } from "./chat";
import { HistoryList } from "./HistoryList";
import { MyTeams } from "./MyTeams";
import { PICTURE_TYPES, PictureError, picturesIn, shrink } from "./pictures";
import { focusField, useBlitz } from "./state";
import css from "./Chat.module.css";

const ICON = { size: 18, strokeWidth: 1.75, "aria-hidden": true } as const;
const SMALL = { ...ICON, size: 14 };

const STARTERS: [string, string][] = [
  ["Next Gen Stats", "Which receivers get the most separation this season?"],
  ["Start or sit", "Help me pick between two receivers this week"],
  ["Scores", "What are the latest NFL scores?"],
  ["Explain it", "What does completion percentage over expected tell me?"],
];

interface Props {
  heading: ReactNode;
  /** More buttons for the top row. */
  actions?: ReactNode;
  /** The full page, which has room for the history beside the chat. */
  wide?: boolean;
  /** Runs when a link in here goes to another page. */
  onLeave?: () => void;
}

export function Chat({ heading, actions, wide, onLeave }: Props) {
  const { messages, startNew, preferences, pictures, setPictures, field } = useBlitz();
  const [panel, setPanel] = useState<"history" | "teams" | null>(null);
  const history = useRef<HTMLButtonElement>(null);
  const teams = useRef<HTMLButtonElement>(null);
  const [over, setOver] = useState(false);
  const [adding, setAdding] = useState(false);
  const [problem, setProblem] = useState("");
  const section = useRef<HTMLElement>(null);
  /** What has the focus in here. */
  const focused = useRef<HTMLElement | null>(null);
  const chosen = preferences.teams.length > 0 || preferences.format !== "none";

  // A button that goes away or stops working takes the focus with it, such as Stop. So it moves to the panel's first button or the field.
  useLayoutEffect(() => {
    const from = focused.current;
    if (!from || (from.isConnected && !from.matches(":disabled"))) return;
    focused.current = null;
    if (document.activeElement !== from && document.activeElement !== document.body) return;
    const inPanel = section.current!.querySelector<HTMLElement>("[data-side] button");
    if (inPanel) inPanel.focus();
    else focusField(field.current);
  });

  // The browser would open a file that is dropped beside the chat, and leave the page.
  useEffect(() => {
    const refuse = (event: DragEvent) => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files") || (event.target as Element).matches?.("input[type=file]")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", refuse);
    window.addEventListener("drop", refuse);
    return () => {
      window.removeEventListener("dragover", refuse);
      window.removeEventListener("drop", refuse);
    };
  }, []);

  async function add(files: File[]) {
    if (files.length === 0 || adding) return;
    const room = MAX_PICTURES - pictures.length;
    setProblem(files.length > room ? `You can add ${MAX_PICTURES} pictures to a message.` : "");
    setAdding(true);
    for (const file of files.slice(0, room)) {
      try {
        const picture = await shrink(file);
        setPictures((now) => [...now, picture].slice(0, MAX_PICTURES));
      } catch (error) {
        setProblem(error instanceof PictureError ? error.message : "This picture can't be added. Try another one.");
      }
    }
    setAdding(false);
  }

  function close() {
    (panel === "history" ? history : teams).current?.focus();
    setPanel(null);
  }

  return (
    <section
      ref={section}
      className={css.chat}
      aria-label="Chat with Blitz"
      data-wide={wide}
      data-over={over || undefined}
      onFocus={(event) => { focused.current = event.target; }}
      onBlur={(event) => { if (document.activeElement !== event.target) focused.current = null; }}
      onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setOver(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(event) => {
        setOver(false);
        if (event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        // The field is behind an open panel.
        setPanel(null);
        const files = picturesIn(event.dataTransfer.files);
        if (files.length > 0) void add(files);
        else setProblem("Blitz can only read pictures. Add a PNG, JPEG or WebP.");
      }}
    >
      <header className={css.top}>
        {heading}
        <div className={css.tools}>
          <button ref={history} type="button" className={css.tool} data-history aria-label="Your chats" title="Your chats" aria-expanded={panel === "history"} onClick={() => setPanel(panel === "history" ? null : "history")}>
            <History {...ICON} /><span>Your chats</span>
          </button>
          <button ref={teams} type="button" className={css.tool} aria-label="My teams" title="My teams" aria-expanded={panel === "teams"} onClick={() => setPanel(panel === "teams" ? null : "teams")}>
            <Users {...ICON} /><span>My teams</span>
          </button>
          <button type="button" className={css.tool} aria-label="New chat" title="New chat" disabled={messages.length === 0} onClick={() => { startNew(); setPanel(null); }}>
            <Plus {...ICON} /><span>New chat</span>
          </button>
          {actions}
        </div>
      </header>
      <div className={css.body}>
        <Conversation inert={panel !== null} onLeave={onLeave} onTeams={chosen ? undefined : () => setPanel("teams")}>
          <Composer adding={adding} problem={problem} setProblem={setProblem} add={add} />
        </Conversation>
        {panel && (
          <>
            <div className={css.shade} onClick={close} />
            <Panel key={panel} side={panel === "history" ? "left" : "right"} title={panel === "history" ? "Your chats" : "My teams"} onClose={close}>
              {panel === "history" ? <HistoryList onChoose={close} /> : <MyTeams />}
            </Panel>
          </>
        )}
      </div>
    </section>
  );
}

function Panel({ side, title, onClose, children }: { side: "left" | "right"; title: string; onClose: () => void; children: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus(), []);
  return (
    <section
      className={css.panel}
      data-side={side}
      aria-label={title}
      // Escape closes only this, and not the popup it is in.
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose(); } }}
    >
      <div className={css.panelTop}>
        <h2>{title}</h2>
        <button ref={button} type="button" className={css.tool} aria-label={`Close ${title.toLowerCase()}`} title="Close" onClick={onClose}><X {...ICON} /></button>
      </div>
      {children}
    </section>
  );
}

function Conversation({ inert, onLeave, onTeams, children }: { inert: boolean; onLeave?: () => void; onTeams?: () => void; children: ReactNode }) {
  const { messages, busy, send, chatId } = useBlitz();
  const list = useRef<HTMLDivElement>(null);
  /** Whether to keep the newest text in view. Not while someone reads further up. */
  const follows = useRef(true);
  /** Whether there is a chat to follow. The examples are read from the top. */
  const started = useRef(false);
  started.current = messages.length > 0;

  useLayoutEffect(() => { follows.current = true; }, [chatId, messages.length]);
  const toNewest = () => {
    if (follows.current && list.current) list.current.scrollTop = started.current ? list.current.scrollHeight : 0;
  };
  useLayoutEffect(toNewest, [chatId, messages, busy]);
  // A phone's keyboard, a picture or a long question leaves less room for the messages.
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(toNewest);
    observer.observe(list.current!);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={css.conversation} inert={inert}>
      <div
        ref={list}
        className={css.messages}
        role="region"
        aria-label="Messages"
        tabIndex={0}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          follows.current = scrollHeight - scrollTop - clientHeight < 60;
        }}
      >
        {messages.length === 0 ? (
          <div className={css.start}>
            <h2>What do you want to know?</h2>
            <p className="muted">Blitz looks up Next Gen Stats, scores, injuries and fantasy projections, and explains them in plain words.</p>
            <ul>
              {STARTERS.map(([topic, question]) => (
                <li key={topic}>
                  <button type="button" onClick={() => send(question, [])}>
                    <span className={css.topic}>{topic}</span>
                    <span>{question}</span>
                  </button>
                </li>
              ))}
            </ul>
            {onTeams && <button type="button" className={css.link} onClick={onTeams}>Add your teams and fantasy scoring</button>}
          </div>
        ) : (
          <ol className={css.turns}>
            {messages.map((message, index) => <Turn key={index} message={message} coming={busy && index === messages.length - 1} />)}
          </ol>
        )}
        <Again />
      </div>
      <p role="status" className="sr-only">{busy ? "Blitz is answering" : messages.at(-1)?.role === "assistant" && !messages.at(-1)!.unfinished ? "Blitz answered" : ""}</p>
      {children}
      <p className={css.fine}>
        <span>AI can make mistakes · Not affiliated with ESPN</span>
        <span><Link to="/privacy" onClick={onLeave}>Privacy</Link> · <Link to="/terms" onClick={onLeave}>Terms</Link></span>
      </p>
    </div>
  );
}

const Turn = memo(({ message, coming }: { message: Message; coming: boolean }) => {
  const { role, content, images = [], tools = [] } = message;
  if (role === "user") {
    return (
      <li className={css.question}>
        <span className="sr-only">You asked:</span>
        {images.length > 0 && (
          <div className={css.pictures}>
            {images.map((image, index) =>
              image.url ? <img key={index} src={image.url} alt={image.name || "Your screenshot"} />
                : <span key={index} className={css.gone}><Image {...SMALL} />{image.name || "Screenshot"}, not kept</span>,
            )}
          </div>
        )}
        {content && <p>{content}</p>}
      </li>
    );
  }
  // A lookup that was cut short has no result to show.
  const used = badges(coming ? tools : tools.filter((tool) => tool.state !== "running"));
  if (!coming && !content && used.length === 0) return null;
  return (
    <li className={css.reply}>
      <span className="sr-only">Blitz:</span>
      {used.length > 0 && (
        <ul className={css.badges} aria-label="Looked up">
          {used.map(({ name, label, state }) => (
            <li key={name}>
              {state === "running" ? <LoaderCircle {...SMALL} className={css.spinner} /> : state === "done" ? <Check {...SMALL} className={css.done} /> : <X {...SMALL} />}
              {label}
              {state === "failed" && " didn't load"}
            </li>
          ))}
        </ul>
      )}
      {content && <Answer text={content} coming={coming || Boolean(message.unfinished)} />}
      {coming && !content && !used.some((tool) => tool.state === "running") && <p className={css.thinking}><LoaderCircle {...SMALL} className={css.spinner} />Thinking</p>}
      {!coming && content && <CopyButton text={content} />}
    </li>
  );
});

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState("");
  const copy = () => {
    // The clipboard is missing on pages without https.
    Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => setCopied("Copied"), () => setCopied("Your browser blocked copying"));
  };
  return (
    <>
      <button type="button" className={css.copy} onClick={copy}>
        {copied === "Copied" ? <Check {...SMALL} /> : <Copy {...SMALL} />}{copied || "Copy"}
      </button>
      {/* Not in the button, which would have no name in Chrome then. */}
      <span role="status" className="sr-only">{copied}</span>
    </>
  );
}

/** The longest wait that is counted down. After more than that, such as a day's limit, the message alone says when. */
const LONGEST_WAIT = 120;

/** What went wrong with the last answer, and a way to ask again. */
function Again() {
  const { messages, busy, failure, retry } = useBlitz();
  const [now, setNow] = useState(Date.now);
  const after = failure?.after;
  useEffect(() => {
    if (!after) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [after]);

  const last = messages.at(-1);
  if (busy || !last || (last.role === "assistant" && !last.unfinished)) return null;
  const wait = after ? Math.max(0, Math.ceil((after - now) / 1000)) : 0;
  return (
    <div className={css.again}>
      <p role={failure ? "alert" : undefined} data-failed={failure ? true : undefined}>{failure?.text ?? "This answer isn't finished."}</p>
      {wait <= LONGEST_WAIT && <button type="button" className="button" disabled={wait > 0} onClick={retry}>{wait > 0 ? `Try again in ${wait} s` : "Try again"}</button>}
    </div>
  );
}

interface ComposerProps { adding: boolean; problem: string; setProblem: (problem: string) => void; add: (files: File[]) => Promise<void> }

function Composer({ adding, problem, setProblem, add }: ComposerProps) {
  const { busy, send, stop, draft, setDraft, pictures, setPictures, field } = useBlitz();
  const file = useRef<HTMLInputElement>(null);
  const ready = !busy && !adding && (draft.trim() !== "" || pictures.length > 0);

  // As tall as its text, up to the limit in the stylesheet. Not a layout effect, because the popup has no size before it opens.
  useEffect(() => {
    const box = field.current!;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [draft, field]);

  function submit() {
    if (!ready) return;
    send(draft, pictures);
    setDraft("");
    setPictures([]);
    setProblem("");
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    <form className={css.composer} tabIndex={-1} onSubmit={(event) => { event.preventDefault(); submit(); }}>
      {problem && <p role="alert" className={css.problem}>{problem}</p>}
      <div className={css.box}>
        {(pictures.length > 0 || adding) && (
          <ul className={css.attached} aria-label="Pictures to send">
            {pictures.map((picture, index) => (
              <li key={index}>
                <img src={picture.url} alt={picture.name} />
                <button type="button" aria-label={`Remove ${picture.name}`} title="Remove" onClick={() => { setPictures(pictures.filter((p) => p !== picture)); setProblem(""); }}><X {...SMALL} /></button>
              </li>
            ))}
            {adding && <li role="status" aria-label="Adding your picture"><LoaderCircle {...ICON} className={css.spinner} /></li>}
          </ul>
        )}
        <div className={css.line}>
          <input ref={file} type="file" accept={PICTURE_TYPES.join(",")} multiple hidden aria-label="Pictures" onChange={(event) => { void add([...(event.target.files ?? [])]); event.target.value = ""; }} />
          <button type="button" className={css.attach} aria-label="Add a screenshot" title="Add a screenshot" disabled={adding || pictures.length >= MAX_PICTURES} onClick={() => file.current?.click()}><ImagePlus {...ICON} /></button>
          <textarea
            ref={field}
            rows={1}
            aria-label="Ask Blitz"
            placeholder={pictures.length > 0 ? "Ask about this picture" : "Ask about a player or game"}
            enterKeyHint="send"
            maxLength={MAX_LETTERS}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={(event) => {
              const files = picturesIn(event.clipboardData.files);
              if (files.length === 0) return;
              event.preventDefault();
              void add(files);
            }}
          />
          {busy ? (
            <button type="button" className={css.send} aria-label="Stop the answer" title="Stop" onClick={stop}><Square {...ICON} size={14} fill="currentColor" /></button>
          ) : (
            <button type="submit" className={css.send} aria-label="Send" title="Send" disabled={!ready}><ArrowUp {...ICON} /></button>
          )}
        </div>
      </div>
      {draft.length > MAX_LETTERS - 200 && <p className={css.left}>{MAX_LETTERS - draft.length} letters left</p>}
    </form>
  );
}

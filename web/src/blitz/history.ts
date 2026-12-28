import { FORMATS, type Format, type Message, type Picture, type Preferences, type Tool } from "./chat";

export interface Chat { id: string; title: string; updated: number; messages: Message[] }

const CHATS_KEY = "apex-ngs.blitz-chats";
const PREFERENCES_KEY = "apex-ngs.blitz-preferences";
export const MAX_CHATS = 25;
export const MAX_TEAMS = 12;
const MAX_TITLE = 42;

type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((v): v is Row => typeof v === "object" && v !== null) : []);
const text = (value: unknown, most = 120) => (typeof value === "string" ? value.slice(0, most) : "");

function read(key: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

/** A message as it is saved. Pictures would fill the browser's storage, so only their names stay, and lookups that never ended go. */
function cleaned(message: Row): Message[] {
  const { role, content } = message;
  if ((role !== "user" && role !== "assistant") || typeof content !== "string") return [];
  const images = rows(message.images).map((image): Picture => ({ name: text(image.name), type: text(image.type), url: "" }));
  const tools = rows(message.tools).flatMap((tool): Tool[] =>
    tool.state === "done" || tool.state === "failed" ? [{ id: text(tool.id), name: text(tool.name), state: tool.state }] : [],
  );
  if (!content.trim() && images.length === 0 && tools.length === 0) return [];
  return [{
    role,
    content,
    ...(images.length ? { images } : {}),
    ...(tools.length ? { tools } : {}),
    ...(message.unfinished ? { unfinished: true } : {}),
  }];
}

export function titleOf(messages: Message[]): string {
  const asked = messages.find((m) => m.role === "user" && m.content.trim())?.content.replace(/\s+/g, " ").trim();
  if (!asked) return messages.some((m) => m.images?.length) ? "Screenshot chat" : "New chat";
  if (asked.length <= MAX_TITLE) return asked;
  const start = asked.slice(0, MAX_TITLE - 1);
  const space = start.lastIndexOf(" ");
  return `${(space > 20 ? start.slice(0, space) : start).replace(/[\s,.;:!?-]+$/, "")}…`;
}

const newestFirst = (chats: Chat[]) => chats.sort((a, b) => b.updated - a.updated).slice(0, MAX_CHATS);

/** The saved chats, or `otherwise` when the browser doesn't let them be read. */
export function loadChats(otherwise: Chat[] = []): Chat[] {
  try {
    window.localStorage.getItem(CHATS_KEY);
  } catch {
    return otherwise;
  }
  const chats = rows(read(CHATS_KEY)).flatMap((row): Chat[] => {
    const messages = rows(row.messages).flatMap(cleaned);
    if (typeof row.id !== "string" || !Number.isFinite(row.updated) || messages.length === 0) return [];
    return [{ id: row.id, title: text(row.title) || titleOf(messages), updated: row.updated as number, messages }];
  });
  return newestFirst(chats);
}

/** All of them, only the newest, or none. */
export type Saved = "all" | "newest" | "none";

/** Saves what fits, leaving out the oldest chats when the browser's storage is full. Gives back the ones that were saved. */
export function saveChats(chats: Chat[]): Chat[] {
  let kept = chats;
  for (;;) {
    try {
      if (kept.length === 0) window.localStorage.removeItem(CHATS_KEY);
      else window.localStorage.setItem(CHATS_KEY, JSON.stringify(kept));
      return kept;
    } catch {
      if (kept.length <= 1) return [];
      kept = kept.slice(0, -1);
    }
  }
}

/** The list with this chat in it, as the newest. */
export function withChat(chats: Chat[], id: string, messages: Message[]): Chat[] {
  const saved = messages.flatMap((message) => cleaned({ ...message }));
  if (saved.length === 0) return chats;
  return newestFirst([{ id, title: titleOf(messages), updated: Date.now(), messages: saved }, ...chats.filter((chat) => chat.id !== id)]);
}

export function loadPreferences(): Preferences {
  const saved = read(PREFERENCES_KEY) as Partial<Record<keyof Preferences, unknown>> | null;
  const teams = (Array.isArray(saved?.teams) ? saved.teams : [])
    .filter((team): team is string => typeof team === "string")
    // Its name until 2025. The API only takes the new one.
    .map((team) => (team === "Utah Hockey Club" ? "Utah Mammoth" : team));
  return {
    teams: [...new Set(teams)].slice(0, MAX_TEAMS),
    format: typeof saved?.format === "string" && Object.hasOwn(FORMATS, saved.format) ? (saved.format as Format) : "none",
  };
}

export function savePreferences(preferences: Preferences) {
  try {
    window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // They still count until the page is closed.
  }
}

/** "5 min ago", "Yesterday" or "Dec 3". */
export function when(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(now) - midnight(time)) / 86_400_000);
  if (days <= 0) return `${Math.floor(minutes / 60)} h ago`;
  if (days === 1) return "Yesterday";
  return new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

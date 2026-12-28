/** One picture in a message. A saved chat keeps only its name, so `url` is then empty. */
export interface Picture { name: string; type: string; url: string }
export interface Tool { id: string; name: string; state: "running" | "done" | "failed" }
export interface Message {
  role: "user" | "assistant";
  content: string;
  images?: Picture[];
  tools?: Tool[];
  /** The answer was stopped or broke off. */
  unfinished?: true;
}

export const FORMATS = { none: "None", ppr: "PPR", half_ppr: "Half-PPR", standard: "Standard" };
export type Format = keyof typeof FORMATS;
export interface Preferences { teams: string[]; format: Format }

export type StreamEvent =
  | ({ type: "tool" } & Tool)
  | { type: "text"; text: string }
  | { type: "error"; message: string }
  | { type: "done" };

/** The API's limits, from docs/specs/blitz-integration.md. */
export const MAX_LETTERS = 2000;
export const MAX_PICTURES = 2;
const MAX_MESSAGES = 40;
const MAX_SENT_PICTURES = 4;

const CUT_OFF = "The answer was cut off. Try again.";
const BROKEN = "Blitz had a problem. Try again in a minute.";

/** With a sentence for the visitor, and how long to wait if the API said so. */
export class ChatError extends Error {
  constructor(message: string, readonly waitSeconds?: number) {
    super(message);
  }
}

/** The lines of an answer as they arrive. Throws when it ends without its last line. */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  let ended = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      rest += decoder.decode(value, { stream: !done });
      const lines = rest.split("\n");
      rest = done ? "" : lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        let event: StreamEvent;
        try {
          event = JSON.parse(line) as StreamEvent;
        } catch {
          throw new ChatError(CUT_OFF);
        }
        ended = event.type === "done" || event.type === "error";
        yield event;
        if (ended) return;
      }
      if (done) throw new ChatError(CUT_OFF);
    }
  } finally {
    // After the last line there is only the end to read. Without that, the browser logs the request as broken off.
    const rest = async () => { while (!(await reader.read()).done); };
    void (ended ? rest() : reader.cancel()).catch(() => {});
  }
}

/** What the API gets of a chat: the newest messages, starting with a question, and the newest pictures. */
export function outgoing(messages: Message[]) {
  const recent = messages.filter((m) => m.role === "user" || m.content.trim()).slice(-MAX_MESSAGES);
  while (recent[0]?.role === "assistant") recent.shift();
  let room = MAX_SENT_PICTURES;
  return recent
    .reverse()
    .map(({ role, content, images = [] }) => {
      const sent = images.filter((image) => image.url).slice(0, room);
      room -= sent.length;
      return {
        role,
        content: content || (sent.length ? "" : "(A screenshot that is no longer here)"),
        ...(sent.length ? { images: sent } : {}),
      };
    })
    .reverse();
}

/** Asks for the answer to the last message. Throws ChatError, or whatever an abort throws. */
export async function* ask(messages: Message[], preferences: Preferences, page: string, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  let response: Response;
  try {
    response = await fetch("/api/blitz/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: outgoing(messages),
        preferences: { favorite_teams: preferences.teams, fantasy_format: preferences.format },
        page,
      }),
      signal,
    });
  } catch {
    throw new ChatError("Blitz can't be reached. Check your connection.");
  }
  if (!response.ok || !response.body) {
    const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
    const wait = Number(response.headers.get("Retry-After"));
    throw new ChatError(typeof body?.detail === "string" ? body.detail : BROKEN, wait > 0 ? wait : undefined);
  }
  try {
    yield* readEvents(response.body);
  } catch (error) {
    throw error instanceof ChatError ? error : new ChatError(CUT_OFF);
  }
}

/** The answer with one more event in it. */
export function withEvent(answer: Message, event: StreamEvent): Message {
  if (event.type === "text") return { ...answer, content: answer.content + event.text };
  if (event.type === "tool") {
    const { id, name, state } = event;
    const tools = answer.tools ?? [];
    const known = tools.some((tool) => tool.id === id);
    return { ...answer, tools: known ? tools.map((tool) => (tool.id === id ? { id, name, state } : tool)) : [...tools, { id, name, state }] };
  }
  return answer;
}

const TOOLS: Record<string, string> = {
  get_live_scores: "Scores",
  get_game_summary: "Game summary",
  get_sports_news: "News",
  get_standings: "Standings",
  get_team_info: "Team",
  compare_teams: "Team comparison",
  get_team_schedule: "Schedule",
  get_team_roster: "Roster",
  get_injuries: "Injuries",
  search_players: "Player search",
  get_rankings: "Rankings",
  query_ngs_metrics: "Next Gen Stats",
  search_scouting_reports: "Scouting reports",
  get_fantasy_outlook: "Fantasy projections",
};

/** One badge for each kind of lookup, however often it ran. It is running while any of them is, and failed only when all did. */
export function badges(tools: Tool[]): { name: string; label: string; state: Tool["state"] }[] {
  return [...new Set(tools.map((tool) => tool.name))].map((name) => {
    const states = tools.filter((tool) => tool.name === name).map((tool) => tool.state);
    return {
      name,
      label: TOOLS[name] ?? "Lookup",
      state: states.find((s) => s === "running") ?? states.find((s) => s === "done") ?? "failed",
    };
  });
}

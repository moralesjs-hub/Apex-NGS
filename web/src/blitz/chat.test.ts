import { afterEach, expect, it, vi } from "vitest";
import { ask, badges, ChatError, type Message, outgoing, readEvents, type StreamEvent, withEvent } from "./chat";

/** A stream that brings the text in pieces of `size` bytes. */
function stream(text: string, size = text.length) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
}
async function collect(events: AsyncGenerator<StreamEvent>) {
  const all: StreamEvent[] = [];
  let error: unknown;
  try {
    for await (const event of events) all.push(event);
  } catch (problem) {
    error = problem;
  }
  return { all, error };
}
const lines = (...events: object[]) => events.map((event) => `${JSON.stringify(event)}\n`).join("");
const preferences = { teams: ["Kansas City Chiefs"], format: "ppr" as const };
const question: Message[] = [{ role: "user", content: "Hi" }];

afterEach(() => vi.unstubAllGlobals());

it("reads lines that are split anywhere, also inside a letter", async () => {
  const text = lines({ type: "text", text: "20–17, é" }, { type: "done" });
  for (const size of [1, 2, 7, 500]) {
    expect(await collect(readEvents(stream(text, size)))).toEqual({ all: [{ type: "text", text: "20–17, é" }, { type: "done" }], error: undefined });
  }
});

it("reads a last line without a line break, and nothing after the end", async () => {
  expect((await collect(readEvents(stream('{"type":"done"}')))).error).toBeUndefined();
  expect((await collect(readEvents(stream(lines({ type: "done" }, { type: "text", text: "more" }))))).all).toEqual([{ type: "done" }]);
});

it("reads on to the end after the last line, and only breaks off when nobody listens any more", async () => {
  const cancel = vi.fn();
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const open = () => new ReadableStream<Uint8Array>({ start(controller) { out = controller; controller.enqueue(new TextEncoder().encode(lines({ type: "text", text: "a" }, { type: "done" }))); }, cancel });
  await collect(readEvents(open()));
  expect(cancel).not.toHaveBeenCalled();
  out.close();
  for await (const _ of readEvents(open())) break;
  expect(cancel).toHaveBeenCalledOnce();
});

it("says when an answer was cut off, and keeps what came before", async () => {
  for (const end of ["", '{"type":"te', "<html>\n"]) {
    const { all, error } = await collect(readEvents(stream(lines({ type: "text", text: "The" }) + end)));
    expect(all).toEqual([{ type: "text", text: "The" }]);
    expect((error as Error).message).toBe("The answer was cut off. Try again.");
  }
});

it("sends what the API asks for", async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(lines({ type: "done" })));
  vi.stubGlobal("fetch", fetch);
  await collect(ask(question, preferences, "/receivers", new AbortController().signal));
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe("/api/blitz/chat");
  expect(JSON.parse(init.body as string)).toEqual({
    messages: [{ role: "user", content: "Hi" }],
    preferences: { favorite_teams: ["Kansas City Chiefs"], fantasy_format: "ppr" },
    page: "/receivers",
  });
});

it("passes on the API's sentence and how long to wait, and has one of its own for anything else", async () => {
  const failing = async (answer: () => Promise<Response>) => {
    vi.stubGlobal("fetch", answer);
    return (await collect(ask(question, preferences, "/", new AbortController().signal))).error as ChatError;
  };
  const limited = await failing(async () => Response.json({ detail: "Slow down.", code: "rate_limited" }, { status: 429, headers: { "Retry-After": "42" } }));
  expect([limited.message, limited.waitSeconds]).toEqual(["Slow down.", 42]);
  const broken = await failing(async () => new Response("<h1>Bad gateway</h1>", { status: 502 }));
  expect([broken.message, broken.waitSeconds]).toEqual(["Blitz had a problem. Try again in a minute.", undefined]);
  expect((await failing(async () => { throw new TypeError("Failed to fetch"); })).message).toBe("Blitz can't be reached. Check your connection.");
});

it("sends the newest messages and pictures only, starting with a question", () => {
  const picture = (name: string) => ({ name, type: "image/png", url: `data:image/png;base64,${name}` });
  const long = Array.from({ length: 45 }, (_, i): Message => ({ role: i % 2 ? "assistant" : "user", content: `${i}` }));
  const sent = outgoing(long);
  expect(sent.length).toBeLessThanOrEqual(40);
  expect(sent[0]).toEqual({ role: "user", content: "6" });
  expect(sent.at(-1)!.content).toBe("44");

  const chat: Message[] = [
    { role: "user", content: "", images: [picture("a"), picture("b")] },
    { role: "assistant", content: "", unfinished: true },
    { role: "user", content: "", images: [{ name: "old", type: "image/png", url: "" }] },
    { role: "user", content: "two", images: [picture("c"), picture("d")] },
    { role: "user", content: "three", images: [picture("e")] },
  ];
  expect(outgoing(chat).map((m) => [m.content, m.images?.map((i) => i.name)])).toEqual([
    ["", ["a"]], ["(A screenshot that is no longer here)", undefined], ["two", ["c", "d"]], ["three", ["e"]],
  ]);
});

it("shows one badge for a lookup that ran more than once", () => {
  const start: Message = { role: "assistant", content: "" };
  const event = (id: string, name: string, state: "running" | "done" | "failed") => ({ type: "tool" as const, id, name, state });
  const running = [event("1", "get_live_scores", "running"), event("2", "get_live_scores", "running"), event("3", "get_injuries", "running"), event("1", "get_live_scores", "done")].reduce(withEvent, start);
  expect(badges(running.tools!).map((b) => [b.label, b.state])).toEqual([["Scores", "running"], ["Injuries", "running"]]);
  const ended = [event("2", "get_live_scores", "failed"), event("3", "get_injuries", "failed")].reduce(withEvent, running);
  expect(badges(ended.tools!).map((b) => [b.label, b.state])).toEqual([["Scores", "done"], ["Injuries", "failed"]]);
});

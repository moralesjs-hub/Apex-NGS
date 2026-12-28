import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { BlitzLauncher, BlitzProvider } from "./Blitz";
import { BlitzPage } from "./BlitzPage";
import { type Chat, loadChats, saveChats } from "./history";

/** The requests that were made, and a way to answer each of them bit by bit. */
let calls: { body: { messages: { content: string }[]; page: string }; signal: AbortSignal; say: (...events: object[]) => Promise<void>; end: () => Promise<void> }[];
let refuse: Response | null;

beforeAll(() => {
  // jsdom has no way to open a dialog.
  HTMLDialogElement.prototype.show = HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
beforeEach(() => {
  window.localStorage.clear();
  calls = [];
  refuse = null;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    let out!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { out = controller; } });
    init.signal!.addEventListener("abort", () => { try { out.error(new DOMException("Stopped", "AbortError")); } catch { /* It had ended. */ } });
    calls.push({
      body: JSON.parse(init.body as string),
      signal: init.signal!,
      say: (...events) => act(async () => { for (const event of events) out.enqueue(new TextEncoder().encode(`${JSON.stringify(event)}\n`)); }),
      end: () => act(async () => { out.close(); }),
    });
    return refuse ?? new Response(body);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Site({ page }: { page: string }) {
  return (
    <BlitzProvider off={page === "/simulator"} page={page}>
      <p data-testid="address">{useLocation().pathname}</p>
      {page === "/blitz" ? <BlitzPage /> : <BlitzLauncher />}
    </BlitzProvider>
  );
}
function open(page = "/receivers") {
  const site = (at: string) => <MemoryRouter><Site page={at} /></MemoryRouter>;
  const { rerender } = render(site(page));
  return { user: userEvent.setup(), go: (to: string) => rerender(site(to)) };
}
const launcher = () => screen.getByRole("button", { name: /Ask Blitz/ });
const field = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Ask Blitz" });
const text = (words: string) => ({ type: "text", text: words });
const done = { type: "done" };

it("asks, shows lookups and the answer as they come, and saves the chat", async () => {
  const { user } = open();
  await user.click(launcher());
  await user.type(await field(), "Who won?{Enter}");
  expect(calls[0]!.body).toMatchObject({ page: "/receivers", messages: [{ role: "user", content: "Who won?" }] });
  await calls[0]!.say({ type: "tool", id: "1", name: "get_live_scores", state: "running" });
  expect(within(screen.getByRole("list", { name: "Looked up" })).getByText("Scores")).toBeTruthy();
  await calls[0]!.say({ type: "tool", id: "1", name: "get_live_scores", state: "done" }, text("The **Lio"));
  expect(screen.getByText("Lio").tagName).toBe("STRONG");
  await calls[0]!.say(text("ns**."), done);
  expect(screen.getByText("Lions").tagName).toBe("STRONG");
  expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  expect(loadChats()[0]).toMatchObject({ title: "Who won?", messages: [{ content: "Who won?" }, { content: "The **Lions**." }] });

  // The next question brings the chat along.
  await user.type(await field(), "And then?{Enter}");
  expect(calls[1]!.body.messages.map((m) => m.content)).toEqual(["Who won?", "The **Lions**.", "And then?"]);
});

it("goes on answering while the visitor moves to other pages and the full page", async () => {
  const { user, go } = open();
  await user.click(launcher());
  await user.type(await field(), "Hi{Enter}");
  go("/teams");
  await calls[0]!.say(text("One "));
  go("/blitz");
  expect(screen.queryByRole("dialog")).toBeNull();
  await calls[0]!.say(text("two"), done);
  expect(await screen.findByText("One two")).toBeTruthy();
  // The popup doesn't come back by itself.
  go("/teams");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("stops, closes and stays quiet when a game starts, and keeps the chat", async () => {
  const { user, go } = open();
  await user.click(launcher());
  await user.type(await field(), "Hi{Enter}");
  await calls[0]!.say(text("Half an"));
  go("/simulator");
  expect(calls[0]!.signal.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  go("/teams");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(launcher());
  expect(await screen.findByText("Half an")).toBeTruthy();
  expect(screen.getByText("This answer isn't finished.")).toBeTruthy();
  expect(calls).toHaveLength(1);
});

it("sends nothing while a game is on", async () => {
  render(<MemoryRouter><BlitzProvider off page="/go-long"><BlitzPage /></BlitzProvider></MemoryRouter>);
  await userEvent.type(await field(), "What's the answer?{Enter}");
  await userEvent.click(screen.getByRole("button", { name: "New chat" }));
  await userEvent.click(screen.getByRole("button", { name: /latest NFL scores/ }));
  expect(calls).toHaveLength(0);
});

it("can be stopped and asked again", async () => {
  const { user } = open("/blitz");
  await user.type(await field(), "Hi{Enter}");
  await calls[0]!.say(text("Half"));
  await user.click(screen.getByRole("button", { name: "Stop the answer" }));
  expect(calls[0]!.signal.aborted).toBe(true);
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(calls[1]!.body.messages.map((m) => m.content)).toEqual(["Hi"]);
  await calls[1]!.say(text("Whole"), done);
  expect(screen.queryByText("Half")).toBeNull();
  expect(screen.getByText("Whole")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("says what went wrong, and counts down when it has to wait", async () => {
  const { user } = open("/blitz");
  refuse = Response.json({ detail: "That's a lot of messages at once." }, { status: 429, headers: { "Retry-After": "30" } });
  await user.type(await field(), "Hi{Enter}");
  expect((await screen.findByRole("alert")).textContent).toBe("That's a lot of messages at once.");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Try again in \d+ s/ }).disabled).toBe(true);

  // A limit for the day: the sentence says when it ends.
  refuse = Response.json({ detail: "That was today's limit." }, { status: 429, headers: { "Retry-After": "40000" } });
  await user.type(await field(), "Hi{Enter}");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That was today's limit."));
  expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();

  refuse = null;
  await user.type(await field(), "Hi{Enter}");
  await calls[2]!.say(text("Some"));
  await calls[2]!.end();
  expect(screen.getByRole("alert").textContent).toBe("The answer was cut off. Try again.");
  expect(screen.getByText("Some")).toBeTruthy();
});

it("opens on a click but not at the end of a drag, and remembers where it was dropped", async () => {
  const { user } = open();
  const button = launcher();
  button.parentElement!.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
  button.getBoundingClientRect = () => new DOMRect(900, 550, 100, 50);
  button.setPointerCapture = () => {};
  fireEvent.pointerDown(button, { button: 0, clientX: 950, clientY: 575 });
  fireEvent.pointerMove(button, { clientX: 500, clientY: 300 });
  fireEvent.pointerMove(button, { clientX: 100, clientY: 300 });
  fireEvent.pointerUp(button, { clientX: 100, clientY: 300 });
  fireEvent.click(button);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(JSON.parse(window.localStorage.getItem("apex-ngs.blitz-button")!)).toEqual({ x: 0, y: 0.5 });

  // A press that slips a little is still a click.
  await act(() => new Promise((resolve) => { setTimeout(resolve); }));
  fireEvent.pointerDown(button, { button: 0, clientX: 50, clientY: 300 });
  fireEvent.pointerMove(button, { clientX: 53, clientY: 302 });
  fireEvent.pointerUp(button, { clientX: 53, clientY: 302 });
  await user.click(button);
  expect(await screen.findByRole("dialog", { name: "Blitz" })).toBeTruthy();
});

it("moves and opens with the keyboard, and gives the focus back", async () => {
  const { user } = open();
  launcher().focus();
  await user.keyboard("{ArrowLeft}{ArrowUp}");
  expect(JSON.parse(window.localStorage.getItem("apex-ngs.blitz-button")!)).toEqual({ x: 0, y: 0.9 });
  await user.keyboard("{Enter}");
  await waitFor(async () => expect(document.activeElement).toBe(await field()));

  // Escape closes the panel first, then the popup.
  await user.click(screen.getByRole("button", { name: "Your chats" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close your chats" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("button", { name: "Close your chats" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Your chats" }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(launcher());
});

it("opens and deletes saved chats", async () => {
  const { user } = open("/blitz");
  const beside = () => within(screen.getByRole("complementary", { name: "Your chats" }));
  for (const question of ["First", "Second"]) {
    await user.type(await field(), `${question}{Enter}`);
    await calls.at(-1)!.say(text(`${question} answer`), done);
    await user.click(screen.getByRole("button", { name: "New chat" }));
  }
  await user.click(beside().getByRole("button", { name: /^First/ }));
  expect(screen.getByText("First answer")).toBeTruthy();
  await user.click(beside().getByRole("button", { name: "Delete chat: First" }));
  expect(screen.queryByText("First answer")).toBeNull();
  expect(loadChats().map((c) => c.title)).toEqual(["Second"]);
  await user.click(beside().getByRole("button", { name: "Delete all" }));
  await user.click(beside().getByRole("button", { name: "Delete all chats" }));
  expect(loadChats()).toEqual([]);
  expect(beside().getByText(/No chats yet/)).toBeTruthy();
});

it("adds a team despite a typing mistake, and sends it along", async () => {
  const { user } = open("/blitz");
  await user.click(screen.getByRole("button", { name: "My teams" }));
  await user.type(screen.getByRole("combobox", { name: "Favorite teams" }), "Cheifs{Enter}");
  expect(screen.getByText('Added Kansas City Chiefs for "Cheifs".')).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Half-PPR" }));
  await user.click(screen.getByRole("button", { name: "Close my teams" }));
  await user.type(await field(), "Hi{Enter}");
  expect(calls[0]!.body).toMatchObject({ preferences: { favorite_teams: ["Kansas City Chiefs"], fantasy_format: "half_ppr" } });
  await user.click(screen.getByRole("button", { name: "Stop the answer" }));
});

it("says which pictures it can read", async () => {
  open("/blitz");
  fireEvent.paste(await field(), { clipboardData: { files: [new File(["x"], "a.heic", { type: "image/heic" })] } });
  expect((await screen.findByRole("alert")).textContent).toContain("PNG, JPEG and WebP");
});

const chat = (id: string, updated: number): Chat => ({ id, title: id, updated, messages: [{ role: "user", content: id }] });
const files = (...list: File[]) => ({ dataTransfer: { types: ["Files"], files: list, dropEffect: "copy" } });

it("only takes the lower part of a phone for a keyboard while something is typed", async () => {
  // A page that is too wide for a moment, or a keyboard, leaves the same numbers.
  vi.stubGlobal("visualViewport", Object.assign(new EventTarget(), { scale: 1, offsetTop: 0, height: 300 }));
  render(<MemoryRouter><input aria-label="Search" /><Site page="/teams" /></MemoryRouter>);
  const frame = () => act(() => new Promise((resolve) => { requestAnimationFrame(() => resolve(undefined)); }));
  await frame();
  expect(launcher().hidden).toBe(false);
  const button = launcher();
  act(() => screen.getByRole("textbox", { name: "Search" }).focus());
  await frame();
  expect(button.hidden).toBe(true);
  act(() => screen.getByRole("textbox", { name: "Search" }).blur());
  await frame();
  expect(button.hidden).toBe(false);
});

it("doesn't bring back chats that another tab deleted, and keeps those it couldn't save", async () => {
  saveChats([chat("Old", 1)]);
  const { user } = open("/blitz");
  const titles = () => within(screen.getByRole("complementary", { name: "Your chats" })).queryAllByRole("button", { name: /^Delete chat/ }).map((b) => b.getAttribute("aria-label"));
  expect(titles()).toEqual(["Delete chat: Old"]);
  window.localStorage.clear();
  await user.type(await field(), "New{Enter}");
  await calls[0]!.say(text("Yes"), done);
  expect(loadChats().map((c) => c.title)).toEqual(["New"]);

  const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
  await user.click(screen.getByRole("button", { name: "New chat" }));
  await user.type(await field(), "Unsaved{Enter}");
  await calls[1]!.say(text("Yes"), done);
  expect(titles()).toEqual(["Delete chat: Unsaved", "Delete chat: New"]);
  expect(screen.getByText(/no room to save your chats/)).toBeTruthy();
  set.mockRestore();
  await user.type(await field(), "More{Enter}");
  await calls[2]!.say(text("Yes"), done);
  expect(loadChats().map((c) => c.title)).toEqual(["Unsaved", "New"]);
});

it("shows only the chats that were kept when the storage is full, and says so", async () => {
  saveChats([chat("Second", 2), chat("First", 1)]);
  const { user } = open("/blitz");
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new DOMException("full", "QuotaExceededError"); });
  await user.type(await field(), "Third{Enter}");
  await calls[0]!.say(text("Yes"), done);
  expect(screen.queryByRole("button", { name: "Delete chat: First" })).toBeNull();
  expect(screen.getByRole("button", { name: "Delete chat: Second" })).toBeTruthy();
  expect(screen.getByText(/your oldest chats were removed/)).toBeTruthy();
});

it("keeps the focus near when a button goes away", async () => {
  saveChats([chat("C", 3), chat("B", 2), chat("A", 1)]);
  const { user } = open("/blitz");
  const focus = () => document.activeElement!;
  await user.type(await field(), "Hi{Enter}");
  await user.click(screen.getByRole("button", { name: "Stop the answer" }));
  expect(focus()).toBe(await field());
  await user.click(screen.getByRole("button", { name: "New chat" }));
  expect(focus()).toBe(await field());

  await user.click(screen.getByRole("button", { name: "Delete chat: C" }));
  expect(focus().textContent).toMatch(/^B/);
  await user.click(screen.getByRole("button", { name: "Delete chat: A" }));
  expect(focus().textContent).toMatch(/^B/);
  await user.click(screen.getByRole("button", { name: "Delete all" }));
  await user.click(screen.getByRole("button", { name: "Keep them" }));
  expect(focus()).toBe(screen.getByRole("button", { name: "Delete all" }));
  await user.click(focus());
  await user.click(screen.getByRole("button", { name: "Delete all chats" }));
  expect(focus()).toBe(await field());

  await user.click(screen.getByRole("button", { name: "My teams" }));
  const close = screen.getByRole("button", { name: "Close my teams" });
  const input = screen.getByRole("combobox", { name: "Favorite teams" });
  for (const team of ["Bears", "Lions", "Packers", "Vikings", "Cowboys", "Eagles", "Giants", "Commanders", "Saints", "Falcons", "Panthers"]) await user.type(input, `${team}{Enter}`);
  expect(focus()).toBe(input);
  await user.type(input, "Rams{Enter}");
  expect(focus()).toBe(close);
  await user.click(screen.getByRole("button", { name: "Remove Chicago Bears" }));
  expect(focus()).toBe(screen.getByRole("button", { name: "Remove Detroit Lions" }));
  for (const button of screen.getAllByRole("button", { name: /^Remove / })) await user.click(button);
  expect(focus()).toBe(close);
});

it("takes a file anywhere in the chat, and doesn't let one beside it leave the page", async () => {
  const { user } = open();
  await user.click(launcher());
  await field();
  const page = screen.getByTestId("address");
  expect(fireEvent.dragOver(page, files())).toBe(false);
  expect(fireEvent.drop(page, files(new File(["x"], "a.txt")))).toBe(false);
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(screen.getByRole("button", { name: "My teams" }));
  expect(fireEvent.drop(screen.getByRole("heading", { name: "Blitz" }), files(new File(["x"], "a.txt", { type: "text/plain" })))).toBe(false);
  expect(screen.getByRole("alert").textContent).toBe("Blitz can only read pictures. Add a PNG, JPEG or WebP.");
  expect(screen.queryByRole("button", { name: "Close my teams" })).toBeNull();
  // With the chat closed, the page is the browser's again.
  await user.click(screen.getByRole("button", { name: "Close Blitz" }));
  expect(fireEvent.drop(page, files(new File(["x"], "a.txt")))).toBe(true);
});

it("leaves the pictures behind when another chat opens", async () => {
  saveChats([chat("Old", 1)]);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1, close() {} }));
  const { user } = open("/blitz");
  const add = async () => {
    fireEvent.paste(await field(), { clipboardData: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    await screen.findByRole("button", { name: "Remove a.png" });
  };
  await add();
  await user.click(screen.getByRole("button", { name: /^Old/ }));
  expect(screen.queryByRole("button", { name: "Remove a.png" })).toBeNull();
  await add();
  await user.click(screen.getByRole("button", { name: "New chat" }));
  expect(screen.queryByRole("button", { name: "Remove a.png" })).toBeNull();
});

it("says when the browser blocks copying", async () => {
  const { user } = open("/blitz");
  await user.type(await field(), "Hi{Enter}");
  await calls[0]!.say(text("Yes"), done);
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("no"));
  await user.click(screen.getByRole("button", { name: "Copy" }));
  expect(await screen.findByRole("button", { name: "Your browser blocked copying" })).toBeTruthy();
  expect(screen.getByText("Your browser blocked copying", { selector: "[role=status]" }).closest("button")).toBeNull();
});

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AskBlitz } from "./AskBlitz";
import { BLITZ_URL, BlitzLauncher, BlitzProvider } from "./Blitz";

beforeAll(() => {
  // jsdom has no way to open a dialog.
  HTMLDialogElement.prototype.show = HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const Site = ({ page }: { page: string }) => (
  <BlitzProvider off={page === "/simulator"} page={page}>
    {page !== "/blitz" && <BlitzLauncher />}
    <AskBlitz question="What does the box score miss?">About this player</AskBlitz>
  </BlitzProvider>
);
function open(page = "/receivers") {
  const site = (at: string) => <MemoryRouter><Site page={at} /></MemoryRouter>;
  const { rerender } = render(site(page));
  return { user: userEvent.setup(), go: (to: string) => rerender(site(to)) };
}
const launcher = () => screen.getByRole("button", { name: /Ask Blitz/ });
const frame = () => screen.queryByTitle<HTMLIFrameElement>("Chat with Blitz");
const BLITZ_ORIGIN = new URL(BLITZ_URL, window.location.origin).origin;
/** A message as the Blitz site sends it. */
const say = (type: string, from: Partial<MessageEventInit> = {}) =>
  act(async () => { window.dispatchEvent(new MessageEvent("message", { data: { type }, origin: BLITZ_ORIGIN, source: frame()!.contentWindow, ...from })); });

it("loads the Blitz site on first use, and keeps the same frame while the visitor moves around", async () => {
  const { user, go } = open();
  expect(frame()).toBeNull();
  await user.click(launcher());
  const first = frame()!;
  expect(first.getAttribute("src")).toBe(BLITZ_URL);
  await say("blitz:ready");
  expect(screen.queryByRole("status")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Close Blitz" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  go("/teams");
  go("/blitz");
  expect(screen.getByRole("region", { name: "Blitz" }).contains(first)).toBe(true);
  // The popup doesn't come back by itself.
  go("/teams");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(frame()).toBe(first);
});

it("hands over a question once Blitz is there to take it, and only once", async () => {
  const { user, go } = open();
  await user.click(screen.getByRole("button", { name: "About this player" }));
  const send = vi.spyOn(frame()!.contentWindow!, "postMessage");
  expect(send).not.toHaveBeenCalled();
  await say("blitz:ready");
  expect(send.mock.calls).toEqual([[{ type: "blitz:ask", text: "What does the box score miss?" }, BLITZ_ORIGIN]]);
  await user.click(screen.getByRole("button", { name: "Close Blitz" }));
  await user.click(launcher());
  expect(send).toHaveBeenCalledTimes(1);
  // The same question again is a new one.
  await user.click(screen.getByRole("button", { name: "About this player" }));
  expect(send).toHaveBeenCalledTimes(2);
  go("/simulator");
  expect(screen.queryByRole("button", { name: "About this player" })).toBeNull();
});

it("takes Blitz away when a game starts", async () => {
  const { user, go } = open();
  await user.click(launcher());
  go("/simulator");
  expect(frame()).toBeNull();
  expect(screen.queryByRole("button", { name: /Blitz/ })).toBeNull();
  go("/teams");
  expect(frame()).toBeNull();
  expect(launcher()).toBeTruthy();
});

it("closes at Escape, here or in Blitz, but not for another site", async () => {
  const { user } = open();
  await user.click(launcher());
  await say("blitz:close", { origin: "https://evil.example" });
  await say("blitz:close", { source: window });
  expect(screen.getByRole("dialog", { name: "Blitz" })).toBeTruthy();
  await say("blitz:close");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(launcher());
  await user.click(launcher());
  screen.getByRole("button", { name: "Close Blitz" }).focus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("removes the chats that this site used to keep", () => {
  window.localStorage.setItem("apex-ngs.blitz-chats", "[]");
  open();
  expect(window.localStorage.getItem("apex-ngs.blitz-chats")).toBeNull();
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

it("moves with the arrow keys", async () => {
  const { user } = open();
  launcher().focus();
  await user.keyboard("{ArrowLeft}{ArrowUp}");
  expect(JSON.parse(window.localStorage.getItem("apex-ngs.blitz-button")!)).toEqual({ x: 0, y: 0.9 });
});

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

// Last, because jsdom draws no more frames after its timers were replaced.
it("says when Blitz doesn't load, and tries again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  open("/blitz");
  expect(screen.getByRole("status").textContent).toContain("Opening Blitz");
  await act(async () => { vi.advanceTimersByTime(15_000); });
  expect(screen.getByRole("alert").textContent).toContain("Blitz didn't load");
  const first = frame();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(frame()).not.toBe(first);
  expect(screen.getByRole("status")).toBeTruthy();
  await say("blitz:ready");
  await act(async () => { vi.advanceTimersByTime(15_000); });
  expect(screen.queryByRole("alert")).toBeNull();
});

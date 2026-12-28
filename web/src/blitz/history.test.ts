import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Message } from "./chat";
import { type Chat, loadChats, loadPreferences, MAX_CHATS, saveChats, savePreferences, titleOf, when, withChat } from "./history";

const KEY = "apex-ngs.blitz-chats";
const chat = (id: string, updated: number): Chat => ({ id, title: id, updated, messages: [{ role: "user", content: id }] });
beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

it("saves a chat without its pictures and without lookups that never ended", () => {
  const messages: Message[] = [
    { role: "user", content: "", images: [{ name: "box.png", type: "image/png", url: "data:image/png;base64,AAAA" }] },
    { role: "assistant", content: "Half", unfinished: true, tools: [{ id: "1", name: "get_injuries", state: "running" }, { id: "2", name: "get_live_scores", state: "done" }] },
    { role: "assistant", content: "" },
  ];
  saveChats(withChat([], "a", messages));
  expect(window.localStorage.getItem(KEY)).not.toContain("base64");
  const [saved] = loadChats();
  expect(saved!.title).toBe("Screenshot chat");
  expect(saved!.messages).toEqual([
    { role: "user", content: "", images: [{ name: "box.png", type: "image/png", url: "" }] },
    { role: "assistant", content: "Half", unfinished: true, tools: [{ id: "2", name: "get_live_scores", state: "done" }] },
  ]);
});

it("ignores what isn't a chat", () => {
  for (const text of ["{", "null", '"x"', '[1,{"id":"a"},{"id":"a","updated":1,"messages":[{"role":"system","content":"x"}]}]']) {
    window.localStorage.setItem(KEY, text);
    expect(loadChats()).toEqual([]);
  }
  window.localStorage.setItem(KEY, JSON.stringify([chat("good", 1), null, { id: 3 }]));
  expect(loadChats().map((c) => c.id)).toEqual(["good"]);
});

it("keeps the newest chats and moves a chat that goes on to the top", () => {
  const many = Array.from({ length: MAX_CHATS }, (_, i) => chat(`${i}`, i));
  const next = withChat(many, "0", [{ role: "user", content: "again" }]);
  expect(next[0]).toMatchObject({ id: "0", title: "again" });
  expect(withChat(next, "new", [{ role: "user", content: "x" }])).toHaveLength(MAX_CHATS);
  expect(withChat(many, "empty", [])).toBe(many);
});

it("drops the oldest chats when the storage is full, and says when nothing fits", () => {
  const set = vi.spyOn(Storage.prototype, "setItem");
  const full = () => { throw new DOMException("full", "QuotaExceededError"); };
  set.mockImplementationOnce(full);
  expect(saveChats([chat("new", 2), chat("old", 1)]).map((c) => c.id)).toEqual(["new"]);
  expect(loadChats().map((c) => c.id)).toEqual(["new"]);
  set.mockImplementation(full);
  expect(saveChats([chat("newer", 3)])).toEqual([]);
  expect(loadChats().map((c) => c.id)).toEqual(["new"]);
});

it("names a chat after its first question", () => {
  expect(titleOf([{ role: "user", content: "  Who\n won?" }])).toBe("Who won?");
  const long = titleOf([{ role: "user", content: "Which receivers get the most separation, and why does it matter?" }]);
  expect(long).toBe("Which receivers get the most separation…");
});

it("remembers teams and scoring, and ignores damaged ones", () => {
  savePreferences({ teams: ["Chicago Bears"], format: "half_ppr" });
  expect(loadPreferences()).toEqual({ teams: ["Chicago Bears"], format: "half_ppr" });
  window.localStorage.setItem("apex-ngs.blitz-preferences", '{"teams":[1,"Chicago Bears"],"format":"toString"}');
  expect(loadPreferences()).toEqual({ teams: ["Chicago Bears"], format: "none" });
  window.localStorage.setItem("apex-ngs.blitz-preferences", '{"teams":["Utah Hockey Club"]}');
  expect(loadPreferences().teams).toEqual(["Utah Mammoth"]);
});

it("says when a chat was, in short", () => {
  const now = new Date(2026, 11, 28, 12, 0).getTime();
  expect([0, 5, 180, 60 * 20, 60 * 24 * 9].map((minutes) => when(now - minutes * 60_000, now))).toEqual(["Just now", "5 min ago", "3 h ago", "Yesterday", "Dec 19"]);
});

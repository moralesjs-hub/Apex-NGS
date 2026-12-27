import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Player } from "../api";
import { findPlayers, PlayerPicker } from "./PlayerPicker";

afterEach(cleanup);

const players: Player[] = [
  { player_id: "3", player_name: "Tyreek Hill", team: "MIA" },
  { player_id: "1", player_name: "A.J. Brown", team: "PHI" },
  { player_id: "2", player_name: "Jaylen Waddle", team: "MIA" },
  { player_id: "4", player_name: "Amon-Ra St. Brown", team: "DET" },
];
const names = (list: Player[]) => list.map((p) => p.player_name);

function setup(initial: string | undefined = "2") {
  const onChange = vi.fn();
  function Host() {
    const [value, setValue] = useState(initial);
    return (
      <>
        <PlayerPicker label="Receiver" players={players} value={value} onChange={(id) => { onChange(id); setValue(id); }} />
        <button>After</button>
      </>
    );
  }
  render(<Host />);
  return { onChange, user: userEvent.setup(), input: screen.getByRole<HTMLInputElement>("combobox", { name: "Receiver" }) };
}
const active = (input: HTMLElement) => document.getElementById(input.getAttribute("aria-activedescendant") ?? "")?.textContent;

test("finds by name or team, ignores punctuation, sorts by name", () => {
  expect(names(findPlayers(players, ""))).toEqual(["A.J. Brown", "Amon-Ra St. Brown", "Jaylen Waddle", "Tyreek Hill"]);
  expect(names(findPlayers(players, "aj"))).toEqual(["A.J. Brown"]);
  expect(names(findPlayers(players, "mia"))).toEqual(["Jaylen Waddle", "Tyreek Hill"]);
  expect(names(findPlayers(players, "brown det"))).toEqual(["Amon-Ra St. Brown"]);
});

test("finds by city, nickname and other codes, with names ahead of teams", () => {
  const more: Player[] = [
    { player_id: "1", player_name: "Brock Purdy", team: "QB, SF" },
    { player_id: "2", player_name: "Miles Sanders", team: "RB, DAL" },
    { player_id: "3", player_name: "Davante Adams", team: "WR, LA" },
    { player_id: "4", player_name: "Sam LaPorta", team: "TE, DET" },
    { player_id: "5", player_name: "Breece Hall", team: "RB, NYJ" },
    { player_id: "6", player_name: "Ladd McConkey", team: "WR, LAC" },
    { player_id: "7", player_name: "CeeDee Lamb", team: "WR, DAL" },
  ];
  expect(names(findPlayers(more, "san"))).toEqual(["Miles Sanders", "Brock Purdy"]);
  expect(names(findPlayers(more, "la"))).toEqual(["CeeDee Lamb", "Ladd McConkey", "Sam LaPorta", "Davante Adams"]);
  expect(names(findPlayers(more, "LAR"))).toEqual(["Davante Adams"]);
  expect(names(findPlayers(more, "la rams"))).toEqual(["Davante Adams"]);
  expect(names(findPlayers(more, "new york"))).toEqual(["Breece Hall"]);
  expect(names(findPlayers(more, "Cowboys rb"))).toEqual(["Miles Sanders"]);
  expect(findPlayers(more, "chiefs")).toEqual([]);
});

test("clears to search on focus and gets the current player back on blur", async () => {
  const { user, input, onChange } = setup();
  expect(input.value).toBe("Jaylen Waddle, MIA");
  await user.click(input);
  expect(input.value).toBe("");
  expect(active(input)).toContain("Jaylen Waddle");
  await user.type(input, "hill");
  await user.tab();
  expect(input.value).toBe("Jaylen Waddle, MIA");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

test("picks with the keyboard, and Home, End and wrapping move the active option", async () => {
  const { user, input, onChange } = setup();
  await user.click(input);
  await user.keyboard("{End}");
  expect(active(input)).toContain("Tyreek Hill");
  await user.keyboard("{ArrowDown}");
  expect(active(input)).toContain("A.J. Brown");
  await user.keyboard("{ArrowUp}{Home}{ArrowDown}{Enter}");
  expect(onChange).toHaveBeenCalledExactlyOnceWith("4");
  expect(input.value).toBe("Amon-Ra St. Brown, DET");
  expect(input.getAttribute("aria-expanded")).toBe("false");
  // Focus is still here: typing starts a new search.
  await user.keyboard("hill{Enter}");
  expect(onChange).toHaveBeenLastCalledWith("3");
});

test("picks with a click, and Escape closes without a change", async () => {
  const { user, input, onChange } = setup();
  await user.click(input);
  await user.keyboard("aj{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(input.value).toBe("Jaylen Waddle, MIA");
  await user.click(input);
  await user.click(screen.getByRole("option", { name: /A\.J\. Brown/ }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith("1");
});

test("says when nothing matches, and Enter then does nothing", async () => {
  const { user, input, onChange } = setup("gone");
  expect(input.value).toBe("");
  await user.type(input, "zzz{Enter}");
  expect(screen.getByRole("status").textContent).toContain('"zzz"');
  expect(onChange).not.toHaveBeenCalled();
});

test("lets go of the input after a choice by touch, so a phone's keyboard closes, but not after a mouse click", async () => {
  const { user, input } = setup();
  await user.click(input);
  await user.click(screen.getByRole("option", { name: /Tyreek Hill/ }));
  expect(document.activeElement).toBe(input);
  await user.pointer({ keys: "[TouchA]", target: input });
  await user.pointer({ keys: "[TouchA]", target: screen.getByRole("option", { name: /A\.J\. Brown/ }) });
  expect(input.value).toBe("A.J. Brown, PHI");
  expect(document.activeElement).not.toBe(input);
});

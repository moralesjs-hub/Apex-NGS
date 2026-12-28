import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Leaderboard } from "./Leaderboard";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("scrolls a table in its box, until it has room to stick its header to the page", () => {
  let measure = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { measure = callback; }
    observe() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(1100);
  const room = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(900);
  render(
    <Leaderboard
      rows={[{ player_id: "1", player_name: "Denzel Ward", team: "CLE" }]} columns={[]} sort={{ key: "team", dir: "asc" }} caption="Corners"
      selectedId="1" highlightId={null} onSort={() => {}} onHighlight={() => {}} onSelect={() => {}}
    />,
  );
  const box = screen.getByRole("table").parentElement!;
  expect(box.hasAttribute("data-fits")).toBe(false);
  act(() => measure());
  expect(box.hasAttribute("data-fits")).toBe(false);
  room.mockReturnValue(1100);
  act(() => measure());
  expect(box.hasAttribute("data-fits")).toBe(true);
  room.mockReturnValue(900);
  act(() => measure());
  expect(box.hasAttribute("data-fits")).toBe(false);
});

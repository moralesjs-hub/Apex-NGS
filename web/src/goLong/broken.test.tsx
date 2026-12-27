import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { GoLongGate } from "./GoLong";

vi.mock("./data/players.json", () => { throw new Error("The site was updated since this page loaded"); });

it("lets people in when the game doesn't load", async () => {
  const onEnter = vi.fn();
  render(<GoLongGate onEnter={onEnter} />);
  expect((await screen.findByRole("alert")).textContent).toContain("Today's game didn't load");
  expect(onEnter).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Open Apex-NGS" }));
  expect(onEnter).toHaveBeenCalledOnce();
});

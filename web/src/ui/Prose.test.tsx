import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { Prose } from "./Prose";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("puts headings at the level asked for, whichever level the text uses", () => {
  render(<Prose level={4} text={"# One\n\n### Two\n\n#### Three"} />);
  expect(screen.getByRole("heading", { level: 4, name: "One" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 4, name: "Two" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 5, name: "Three" })).toBeTruthy();
});

it("never renders raw HTML or images", () => {
  const { container } = render(<Prose level={3} text={'<b id="x">hi</b>\n\n![a](https://example.com/a.png)'} />);
  expect(container.querySelector("b, img")).toBeNull();
});

it("offers Show all only when text is hidden", async () => {
  const { rerender } = render(<Prose level={3} lines={4} text="Short" />);
  expect(screen.queryByRole("button")).toBeNull();

  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(500);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(90);
  rerender(<Prose level={3} lines={4} text="Long" about="the report" />);
  await userEvent.click(screen.getByRole("button", { name: "Show all of the report" }));
  await userEvent.click(screen.getByRole("button", { name: "Show less of the report" }));
  expect(screen.getByRole("button", { name: "Show all of the report" })).toBeTruthy();
});

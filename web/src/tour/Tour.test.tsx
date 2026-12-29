import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useState } from "react";
import { TOUR_STEPS } from "./steps";
import { shouldAutoStartTour, TOUR_KEY } from "./storage";
import { Tour } from "./Tour";

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Harness({ start = 0 }: { start?: number | null }) {
  const [step, setStep] = useState<number | null>(start);
  const { pathname } = useLocation();
  return (
    <>
      <button type="button" onClick={() => setStep(0)}>Take the tour</button>
      <div data-tour="daily-question">Daily question</div>
      <p data-testid="path">{pathname}</p>
      <Tour stepIndex={step} onStep={setStep} onClose={() => setStep(null)} />
    </>
  );
}

test("saves done state after skipping and never auto-starts again", async () => {
  expect(shouldAutoStartTour()).toBe(true);
  render(<MemoryRouter initialEntries={["/"]}><Harness /></MemoryRouter>);
  expect(screen.getByRole("dialog", { name: "Welcome to Apex" })).toBeTruthy();
  expect(screen.getByText("1 of 17")).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByRole("dialog", { name: "One question a day" })).toBeTruthy();
  expect(screen.getByText("2 of 17")).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("dialog", { name: "Welcome to Apex" })).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Skip tour" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByTestId("path").textContent).toBe("/");
  expect(JSON.parse(window.localStorage.getItem(TOUR_KEY)!)).toEqual({ version: 1, done: true });
  expect(shouldAutoStartTour()).toBe(false);
});

test("Escape skips the tour and returns to origin", async () => {
  render(<MemoryRouter initialEntries={["/quarterbacks"]}><Harness start={2} /></MemoryRouter>);
  expect(screen.getByRole("dialog", { name: "The two dots" })).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByTestId("path").textContent).toBe("/quarterbacks");
  expect(shouldAutoStartTour()).toBe(false);
});

test("replays from Take the tour and completes cleanly at step 17", async () => {
  window.localStorage.setItem(TOUR_KEY, JSON.stringify({ version: 1, done: true }));
  expect(shouldAutoStartTour()).toBe(false);
  render(<MemoryRouter initialEntries={["/"]}><Harness start={null} /></MemoryRouter>);
  expect(screen.queryByRole("dialog")).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "Take the tour" }));
  expect(screen.getByRole("dialog", { name: "Welcome to Apex" })).toBeTruthy();

  for (let i = 0; i < TOUR_STEPS.length - 1; i++) {
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
  }
  expect(screen.getByText("17 of 17")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByTestId("path").textContent).toBe("/");
});

test("shows the card without crashing when a target is missing", () => {
  render(<MemoryRouter initialEntries={["/this-week"]}><Harness start={7} /></MemoryRouter>);
  expect(screen.getByRole("dialog", { name: "This week" })).toBeTruthy();
  expect(screen.getByText("8 of 17")).toBeTruthy();
});

test("does not auto-start when localStorage is blocked", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Blocked", "SecurityError");
  });
  expect(shouldAutoStartTour()).toBe(false);
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "node_modules" || name === "data" ? [] : walk(full);
    return /\.(ts|tsx)$/.test(name) && !name.includes(".test.") ? [full] : [];
  });
}

test("every data-tour target in steps.ts exists in the app source", () => {
  const source = walk(join(import.meta.dirname, ".."))
    .filter((file) => !file.includes("tour"))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  const targets = [...new Set(TOUR_STEPS.map((s) => s.target).filter((t): t is string => t !== null))];
  for (const target of targets) {
    expect(source, `Missing data-tour="${target}"`).toContain(target);
  }
});

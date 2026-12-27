import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { lazy, Suspense, useEffect } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, expect, it } from "vitest";
import { ScreenLink } from "./ui/ScreenLink";
import { useUrlState } from "./state";

afterEach(cleanup);

let url: ReturnType<typeof useUrlState>;
let navigate: ReturnType<typeof useNavigate>;
let at: string;
function Old() {
  url = useUrlState();
  return <><ScreenLink path="/next">Next</ScreenLink><ScreenLink path="/next" extra={{ wr: "7" }}>Seven</ScreenLink></>;
}
function Spy() {
  navigate = useNavigate();
  const { pathname, search } = useLocation();
  useEffect(() => { at = pathname + search; });
  return null;
}

function open() {
  let arrive!: () => void;
  const Next = lazy(() => new Promise<{ default: () => null }>((resolve) => { arrive = () => resolve({ default: () => null }); }));
  render(
    <MemoryRouter initialEntries={["/old?wr=1"]}>
      <Spy />
      <Suspense><Routes><Route path="/old" element={<Old />} /><Route path="/next" element={<Next />} /></Routes></Suspense>
    </MemoryRouter>,
  );
  return () => act(async () => arrive());
}

it("keeps both of two writes in the same tick", () => {
  open();
  act(() => { url.set({ q: "a" }); url.set({ min: 5 }); });
  expect(at).toBe("/old?wr=1&q=a&min=5");
});

it("passes only the shared keys on to a screen that is still downloading", async () => {
  const arrive = open();
  await act(async () => navigate("/next?wr=1&order=win"));
  expect(at).toBe("/old?wr=1");
  act(() => url.set({ q: "late", season: 2025 }));
  act(() => url.set({ order: null }));
  await arrive();
  expect(at).toBe("/next?wr=1&order=win&season=2025");
});

it("a pick made while another screen downloads doesn't add a step after the click", async () => {
  const arrive = open();
  await act(async () => navigate("/next?wr=1"));
  act(() => url.set({ wr: 2 }, { push: true }));
  await arrive();
  expect(at).toBe("/next?wr=2");
  await act(async () => navigate(-1));
  expect(at).toBe("/old?wr=1");
});

it("ignores a write from a screen that is gone", async () => {
  const arrive = open();
  const { set } = url;
  await act(async () => navigate("/next"));
  await arrive();
  act(() => set({ q: "late" }));
  expect(at).toBe("/next");
});

it("links carry a season chosen on the way to another screen, and still name their own player", async () => {
  const arrive = open();
  await act(async () => navigate("/next?wr=1&order=win"));
  act(() => url.set({ season: 2025, wr: 2 }));
  await act(async () => { fireEvent.click(screen.getByText("Next")); });
  await arrive();
  expect(at).toBe("/next?season=2025&wr=2");
  cleanup();

  const arriveAgain = open();
  await act(async () => navigate("/next?wr=1"));
  act(() => url.set({ season: 2025 }));
  await act(async () => { fireEvent.click(screen.getByText("Seven")); });
  await arriveAgain();
  expect(at).toBe("/next?season=2025&wr=7");
});

it("leaves a click for a new tab to the browser", async () => {
  open();
  await act(async () => navigate("/next"));
  act(() => url.set({ season: 2025 }));
  // True means that nothing called preventDefault.
  expect(fireEvent.click(screen.getByText("Next"), { ctrlKey: true })).toBe(true);
});

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlayClock } from "./clock";
import type { Field3DProps } from "./Field3D";
import { simulate } from "./motion";
import { Stage } from "./Stage";
import { PLAY } from "./testing";

/** What the field was last asked to draw. While `fails`, it doesn't load. */
const field = vi.hoisted(() => ({ fails: false, props: {} }) as { fails: boolean; props: Field3DProps });
vi.mock("./Field3D", () => ({
  get Field3D() {
    if (field.fails) throw new TypeError("Failed to fetch");
    return (props: Field3DProps) => { field.props = props; return <div role="img" aria-label={props.summary} />; };
  },
}));

let clock: PlayClock;
const onStop = vi.fn();
beforeEach(() => {
  field.fails = false;
  clock = new PlayClock();
  onStop.mockReset();
});
afterEach(() => {
  cleanup();
  page = undefined;
  vi.unstubAllGlobals();
});

let page: ReturnType<typeof render> | undefined;
/** Shows the play, on the same stage if there is one. */
async function show({ blind }: { blind?: boolean } = {}, Shown = Stage) {
  const simulation = simulate(PLAY, PLAY.setup, 2);
  clock.setEnd(simulation.end);
  const stage = <Shown play={PLAY} simulation={simulation} clock={clock} zones={[]} layers={{ zones: false, paths: true }} summary="Love to Williams" note="Not real" blind={blind} onStop={onStop} />;
  if (page) page.rerender(stage); else page = render(stage);
  if (!field.fails) await screen.findByRole("img", { name: "Love to Williams" });
  return simulation;
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("runs the play, stops it and starts it again", async () => {
  await show();
  press("Play");
  expect([clock.playing, onStop.mock.lastCall]).toEqual([true, [false]]);
  act(() => clock.tick(1));
  press("Pause");
  expect([clock.playing, clock.time, onStop.mock.lastCall]).toEqual([false, 1, [true]]);
  press("Play");
  act(() => clock.tick(99));
  // Over, but nobody stopped it.
  expect([clock.playing, onStop.mock.lastCall]).toEqual([false, [false]]);
  press("Play again");
  expect([clock.playing, clock.time]).toEqual([true, 0]);
});

it("goes to the moment on the slider and stays there", async () => {
  const { release, arrival } = await show();
  const slider = screen.getByRole<HTMLInputElement>("slider", { name: "Time in the play" });
  press("Play");
  for (const [to, says] of [[1, "before the throw"], [(release + arrival) / 2, "the ball is in the air"], [arrival + 0.1, "the ball has arrived"]] as const) {
    fireEvent.change(slider, { target: { value: String(to) } });
    expect([clock.playing, onStop.mock.lastCall]).toEqual([false, [true]]);
    expect(clock.time).toBeCloseTo(to, 1);
    expect(slider.getAttribute("aria-valuetext")).toBe(`${clock.time.toFixed(1)} seconds, ${says}`);
  }
});

it("goes round the cameras with one button", async () => {
  await show();
  const seen = [field.props.view];
  for (const name of ["Camera: broadcast. Change to sideline", "Camera: sideline. Change to above", "Camera: above. Change to broadcast"]) {
    press(name);
    seen.push(field.props.view);
  }
  expect(seen).toEqual(["broadcast", "sideline", "above", "broadcast"]);
});

it("has nothing that tells how the play ends before the guess", async () => {
  await show({ blind: true });
  expect(field.props.blind).toBe(true);
  expect(screen.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(["Play"]);
  expect(screen.queryByRole("slider")).toBeNull();
  expect(screen.getByText("Not real")).toBeTruthy();
});

it("shows the next question as the first one, whatever camera the last answer was seen with", async () => {
  await show();
  press("Camera: broadcast. Change to sideline");
  expect(field.props.view).toBe("sideline");
  await show({ blind: true });
  expect(field.props.view).toBe("broadcast");
  await show();
  expect(screen.getByRole("button", { name: "Camera: broadcast. Change to sideline" })).toBeTruthy();
});

it("says when the field doesn't load, and loads the page again", async () => {
  field.fails = true;
  vi.resetModules();
  await show({}, (await import("./Stage")).Stage);
  expect(await screen.findByText("The field didn't load")).toBeTruthy();
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  press("Try again");
  expect(reload).toHaveBeenCalledOnce();
});

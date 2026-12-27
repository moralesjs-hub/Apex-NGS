import { type CSSProperties, lazy, Suspense, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Message } from "../ui/Message";
import { type PlayClock, useClockPlaying } from "./clock";
import css from "./Stage.module.css";
import type { Layers, Play, Simulation, View, Zone } from "./types";

/** Asking again for a file that didn't load can get the same answer from the browser's memory, and after an update of the site the file is gone. */
const reload = () => window.location.reload();

/** The 3D library is large, so the rest of the page doesn't wait for it. */
const Field3D = lazy(async () => {
  try {
    return { default: (await import("./Field3D")).Field3D };
  } catch {
    return { default: () => <div className={css.waiting}><Message title="The field didn't load" onRetry={reload}>The rest still works.</Message></div> };
  }
});

const VIEWS: View[] = ["broadcast", "sideline", "above"];
const ICONS = {
  Play: "M7 3.5v17L21 12z",
  Pause: "M6 4h4.5v16H6zM13.5 4H18v16h-4.5z",
  Again: "M12 5V1L6.5 6 12 11V7.4a5.6 5.6 0 1 1-5.6 5.6H4a8 8 0 1 0 8-8z",
  Down: "M5.3 8.3 12 15l6.7-6.7 1.4 1.4-8.1 8.1-8.1-8.1z",
  Camera: "M4 6h10a2 2 0 0 1 2 2v2.2L21 7v10l-5-3.2V16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z",
};
export const Icon = ({ name, size }: { name: keyof typeof ICONS; size: number }) => <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true"><path d={ICONS[name]} /></svg>;

interface StageProps {
  play: Play;
  simulation: Simulation;
  clock: PlayClock;
  zones: Zone[];
  layers: Layers;
  /** What the picture shows, in words. */
  summary: string;
  /** What is real about it. On the picture itself, so that nobody takes the movement for real. It has one line, which on a small phone ends after about 30 letters. */
  note: string;
  /** Before the guess: nothing on the field or in the controls tells how it ends. */
  blind?: boolean;
  /** For the same game: the camera goes with the ball, and once it is down only the man who has it stands out. */
  close?: boolean;
  /** The visitor stopped the play to look at a moment, or lets it go on. */
  onStop?: (stopped: boolean) => void;
}

/** The field, and on it all that runs the play. As high as `--field`, which whoever uses it sets. */
export function Stage({ play, simulation, clock, zones, layers, summary, note, blind = false, close, onStop }: StageProps) {
  const [view, setView] = useState<View>("broadcast");
  // Without the button for it nobody could change it back.
  if (blind && view !== "broadcast") setView("broadcast");
  const playing = useClockPlaying(clock);
  const over = useSyncExternalStore(clock.subscribe, () => clock.time >= clock.end);
  const next = VIEWS[(VIEWS.indexOf(view) + 1) % VIEWS.length]!;
  const [icon, action] = playing ? ["Pause", "Pause"] as const : over ? ["Again", "Play again"] as const : ["Play", "Play"] as const;
  return (
    <div className={css.stage}>
      <Suspense fallback={<div className={css.waiting}><Message title="Loading the field" busy /></div>}>
        <Field3D play={play} simulation={simulation} clock={clock} zones={zones} layers={layers} view={view} summary={summary} blind={blind} close={close} />
      </Suspense>
      <div className={css.controls}>
        <button type="button" aria-label={action} onClick={() => { onStop?.(playing); if (playing) clock.pause(); else clock.play(); }}><Icon name={icon} size={22} /></button>
        <p className={css.note}>{note}</p>
        {!blind && <Time clock={clock} simulation={simulation} onStop={onStop} />}
        {!blind && <button type="button" className={css.camera} aria-label={`Camera: ${view}. Change to ${next}`} title="Change the camera" onClick={() => setView(next)}><Icon name="Camera" size={22} /></button>}
      </div>
    </div>
  );
}

const STEP = 0.05;

function Time({ clock, simulation, onStop }: Pick<StageProps, "clock" | "simulation" | "onStop">) {
  const { release, arrival, end } = simulation;
  const slider = useRef<HTMLInputElement>(null);
  /** A little less than so many equal parts of the play, so that the knob gets to its very end. */
  const step = end / Math.ceil(end / STEP) - 1e-9;

  // Not with React: drawing every moment of a running play that way would keep it from ever getting to a new simulation.
  useLayoutEffect(() => {
    const show = () => {
      const { time } = clock;
      const phase = time < release ? "before the throw" : time < arrival ? "the ball is in the air" : "the ball has arrived";
      slider.current!.value = String(time);
      slider.current!.setAttribute("aria-valuetext", `${time.toFixed(1)} seconds, ${phase}`);
      slider.current!.style.setProperty("--at", String(Math.min(1, time / end)));
    };
    show();
    return clock.subscribe(show);
  }, [clock, release, arrival, end]);

  // The last step falls just short of the end. The one before it has to stay where it is, or the arrow keys could not leave the end.
  const jump = (at: number) => { onStop?.(true); clock.pause(); clock.seek(end - at < step / 2 ? end : at); };
  return <input type="range" ref={slider} className={css.time} aria-label="Time in the play" min={0} max={end} step={step} defaultValue={0} style={{ "--at": 0 } as CSSProperties} onChange={(e) => jump(Number(e.target.value))} />;
}

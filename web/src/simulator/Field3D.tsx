import { useEffect, useRef, useState } from "react";
import type { PlayClock } from "./clock";
import css from "./Field3D.module.css";
import { lastName } from "./field3d/names";
import { FieldScene } from "./field3d/scene";
import { stolen } from "./field3d/shot";
import { type Layers, type Play, type Simulation, spaceText, type View, type Zone } from "./types";

export interface Field3DProps {
  play: Play;
  simulation: Simulation;
  clock: PlayClock;
  zones: Zone[];
  layers: Layers;
  view: View;
  /** What the picture shows, in words. */
  summary: string;
  /** Before the ball lands in the guessing game: nothing tells who gets it, neither the picture nor the text in it. */
  blind?: boolean;
  /** For the same game: the camera goes with the ball, and once it is down only the man who has it stands out. */
  close?: boolean;
}

/** Seconds. After a pause of the browser the play goes on from where it was, and doesn't jump. */
const LONGEST_STEP = 0.1;
/** Radians for dragging across the whole width. */
const TURN = 1.4;
const calm = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How far apart the target and the closest defender are when the ball arrives. The simulation puts them as far apart as the estimate says. */
const gapAt = (simulation: Simulation, target: number) => {
  const { attackers, defenders } = simulation.at(simulation.arrival);
  const [catcher, defender] = [attackers[target]!, defenders[simulation.nearest]!];
  return Math.hypot(catcher.x - defender.x, catcher.y - defender.y);
};

/** The simulated play on a 3D field. It fills the width of its parent, and moves the clock while the play runs. */
export function Field3D({ play, simulation, clock, zones, layers, view, summary, blind = false, close = false }: Field3DProps) {
  const host = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const tags = { passer: useRef<HTMLSpanElement>(null), target: useRef<HTMLSpanElement>(null), nearest: useRef<HTMLSpanElement>(null), gap: useRef<HTMLSpanElement>(null) };
  const scene = useRef<FieldScene | null>(null);
  /** Asks for a new picture. Many times before the next one costs nothing. */
  const redraw = useRef(() => {});
  const [state, setState] = useState<"working" | "lost" | "none">("working");

  // One loop for the clock and the picture, which rests when there is nothing to do.
  useEffect(() => {
    const field = FieldScene.open({ passer: tags.passer.current!, target: tags.target.current!, nearest: tags.nearest.current!, gap: tags.gap.current! });
    const element = host.current!;
    scene.current = field;
    setState(field ? "working" : "none");

    let frame = 0;
    let last = 0;
    let visible = true;
    const next = () => { if (!frame && visible) frame = requestAnimationFrame(step); };
    const step = (now: number) => {
      frame = 0;
      const seconds = last ? Math.min(LONGEST_STEP, (now - last) / 1000) : 0;
      clock.tick(seconds);
      const moving = field?.draw(clock.time, seconds, !calm()) ?? false;
      last = clock.playing || moving ? now : 0;
      if (last) next();
    };
    redraw.current = next;
    const unsubscribe = clock.subscribe(next);
    const stop = () => { cancelAnimationFrame(frame); unsubscribe(); redraw.current = () => {}; };
    next();
    if (!field) return stop;

    picture.current!.prepend(field.canvas);
    const lost = () => setState("lost");
    const back = () => { setState("working"); next(); };
    field.canvas.addEventListener("webglcontextlost", lost);
    field.canvas.addEventListener("webglcontextrestored", back);
    const size = new ResizeObserver(() => { field.setSize(element.clientWidth, element.clientHeight); next(); });
    size.observe(element);
    const sight = new IntersectionObserver((entries) => {
      visible = entries.at(-1)!.isIntersecting;
      last = 0;
      if (visible) next();
    });
    sight.observe(element);
    // Without the font the numbers stay as they are.
    field.loadFont().then((changed) => { if (changed) next(); }, () => {});

    return () => {
      stop();
      size.disconnect();
      sight.disconnect();
      field.canvas.removeEventListener("webglcontextlost", lost);
      field.canvas.removeEventListener("webglcontextrestored", back);
      scene.current = null;
      field.dispose();
    };
  }, [clock]);

  // A new clock makes a new scene, so it is a dependency of all that the scene has to be told.
  useEffect(() => { scene.current?.setGame(blind, close); redraw.current(); }, [clock, blind, close]);
  useEffect(() => { scene.current?.setPlay(play, simulation); redraw.current(); }, [clock, play, simulation]);
  useEffect(() => { scene.current?.setZones(zones); redraw.current(); }, [clock, zones]);
  useEffect(() => { scene.current?.setLayers(layers); redraw.current(); }, [clock, layers]);
  useEffect(() => { scene.current?.setView(view); redraw.current(); }, [clock, view]);

  const drag = useRef<number | null>(null);
  const taken = stolen(play, simulation);
  /** In the game nobody of the defense matters, unless he ends up with the ball. */
  const [rival, space] = [!blind && (!close || taken), !blind && !close && !taken];
  const names = { passer: play.attackers[play.passer]!, target: play.attackers[play.target]!, nearest: play.defenders[simulation.nearest]! };

  return (
    <div
      ref={host} className={css.field} data-state={state}
      onPointerDown={(event) => {
        if (event.button !== 0 || state !== "working") return;
        drag.current = event.clientX;
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current === null) return;
        scene.current?.turn(((drag.current - event.clientX) / event.currentTarget.clientWidth) * TURN);
        drag.current = event.clientX;
        redraw.current();
      }}
      onPointerUp={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
    >
      <div ref={picture} className={css.picture} role="img" aria-label={summary}>
        <span ref={tags.passer} className={css.offense}>{lastName(names.passer.name)}</span>
        <span ref={tags.target} className={css.offense}>{lastName(names.target.name)}</span>
        <span ref={tags.nearest} className={css.defense} hidden={!rival}>{rival && lastName(names.nearest.name)}</span>
        <span ref={tags.gap} className={css.gap} hidden={!space}>{space && spaceText(gapAt(simulation, play.target))}</span>
      </div>
      {state !== "working" && (
        <p className={css.message}>
          {state === "none" ? "The 3D field needs WebGL, which this browser doesn't have or has turned off. The rest still works." : "The 3D field stopped, because the graphics card was needed elsewhere. The rest still works."}
        </p>
      )}
    </div>
  );
}

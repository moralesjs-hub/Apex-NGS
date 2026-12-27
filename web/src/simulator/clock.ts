import { useSyncExternalStore } from "react";

/**
 * The time of the simulated play. The 3D field reads it for every frame without React, and moves it with `tick`.
 * Everything else subscribes, and shows the running time without React too: drawing each moment with it would hold up everything else.
 */
export class PlayClock {
  time = 0;
  playing = false;
  end = 1;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private changed() {
    for (const listener of this.listeners) listener();
  }

  /** For a new simulation. Keeps the time, as far as it fits. */
  setEnd(end: number) {
    this.end = end;
    if (this.time > end) this.time = end;
    this.changed();
  }
  seek(time: number) {
    this.time = Math.max(0, Math.min(this.end, time));
    this.changed();
  }
  /** From the start again if the play is over. */
  play() {
    if (this.time >= this.end) this.time = 0;
    this.playing = true;
    this.changed();
  }
  pause() {
    this.playing = false;
    this.changed();
  }
  /** Moves the play on by this many seconds, if it is running. */
  tick(seconds: number) {
    if (!this.playing) return;
    this.time = Math.min(this.end, this.time + seconds);
    if (this.time >= this.end) this.playing = false;
    this.changed();
  }
}

export const useClockPlaying = (clock: PlayClock) => useSyncExternalStore(clock.subscribe, () => clock.playing);

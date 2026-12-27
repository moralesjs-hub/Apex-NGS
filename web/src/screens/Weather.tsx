import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { GameWeather, PickPlayer } from "../fantasy";
import css from "./Weather.module.css";

const cloud = "M5 9h6.2a2.6 2.6 0 0 0 .3-5.2A3.7 3.7 0 0 0 4.4 4.5 2.3 2.3 0 0 0 5 9Z";
const roof = "M2 8 8 3l6 5M4 7v6h8V7";
export const SYMBOL: Record<GameWeather["kind"], ReactNode> = {
  fair: <><circle cx="8" cy="8" r="2.8" /><path d="M8 1.5v1.4M8 13.1v1.4M1.5 8h1.4M13.1 8h1.4M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" /></>,
  wind: <path d="M1.5 6h8a2 2 0 1 0-1.9-2.6M1.5 8.7h11a1.9 1.9 0 1 1-1.8 2.5M1.5 11.4h5.3a1.6 1.6 0 1 1-1.5 2.1" />,
  rain: <path d={`${cloud}M5.6 11.3l-.7 2M8.6 11.3l-.7 2M11.6 11.3l-.7 2`} />,
  snow: <path d={`${cloud}M5 12h.01M8 12h.01M11 12h.01M6.5 14h.01M9.5 14h.01`} />,
  cold: <path d="M8 1.5v13M2.4 4.75l11.2 6.5M2.4 11.25l11.2-6.5M6.4 2.6 8 4.1l1.6-1.5M6.4 13.4 8 11.9l1.6 1.5" />,
  indoors: <path d={roof} />,
  roof: <path d="M2 8 7 3.8M9.6 4.3 14 8M4 7v6h8V7" />,
  later: <><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.2l2 1.3" /></>,
};

/** Half PPR points compared with calm games, against the player's own average, in games from 2012 to 2025. */
const IN_WIND: Record<string, string> = {
  QB: "Wind like this has cost quarterbacks about 1.8 points a game, which the projection leaves out",
  WR: "Wind like this has cost receivers and tight ends about 0.7 points a game, which the projection leaves out",
  RB: "Wind like this has made little difference to running backs",
};
IN_WIND.TE = IN_WIND.WR!;

/** What does something of its own when it is tapped. */
const CONTROL = "a, button, input, select, textarea, label, summary, [role=option]";

/** Calls `close` on Escape and on a tap outside `inside`. */
function useClose(open: boolean, inside: (target: Element) => boolean, close: () => void) {
  const latest = useRef({ inside, close });
  useEffect(() => { latest.current = { inside, close }; });
  useEffect(() => {
    if (!open) return;
    const listen = (e: Event) => {
      if (!(e.target instanceof Element) || latest.current.inside(e.target)) return;
      // Closing moves what is below, so a control has to get its click first. Anything else has no click on an iPhone.
      if (e.type === "pointerup" && e.target.closest(CONTROL)) return;
      latest.current.close();
    };
    const press = (e: KeyboardEvent) => { if (e.key === "Escape") latest.current.close(); };
    document.addEventListener("pointerup", listen, true);
    document.addEventListener("click", listen, true);
    document.addEventListener("keydown", press);
    return () => {
      document.removeEventListener("pointerup", listen, true);
      document.removeEventListener("click", listen, true);
      document.removeEventListener("keydown", press);
    };
  }, [open]);
}

/** When a player's game starts, with a symbol for the weather there that says more when tapped. */
export function Kickoff({ player, time, weather }: { player: PickPlayer; time: string; weather?: GameWeather }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const note = useRef<HTMLSpanElement>(null);
  useClose(open, (target) => button.current?.contains(target) === true || note.current?.contains(target) === true, () => setOpen(false));
  if (!weather) return <span>{time}</span>;
  const { kind, text } = weather;
  return (
    <>
      <span className={css.kickoff}>
        {time}
        <button
          ref={button}
          type="button"
          className={css.symbol}
          data-matters={["wind", "rain", "snow", "cold"].includes(kind) || undefined}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={`Weather for ${player.player_name}`}
          title={text}
          onClick={() => setOpen(!open)}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">{SYMBOL[kind]}</svg>
        </button>
      </span>
      {open && <span ref={note} id={id} role="status" className={css.detail}>{text}.{kind === "wind" && ` ${IN_WIND[player.position] ?? ""}.`}</span>}
    </>
  );
}

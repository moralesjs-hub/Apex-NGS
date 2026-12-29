import { Clock, CloudRain, CloudSnow, House, type LucideIcon, Snowflake, Sun, Warehouse, Wind } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { GameWeather, PickPlayer } from "../fantasy";
import css from "./Weather.module.css";

export const SYMBOL: Record<GameWeather["kind"], LucideIcon> = {
  fair: Sun, wind: Wind, rain: CloudRain, snow: CloudSnow, cold: Snowflake, indoors: House, roof: Warehouse, later: Clock,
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
  const Symbol = SYMBOL[kind];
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
          <Symbol size={16} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </span>
      {open && <span ref={note} id={id} role="status" className={css.detail}>{text}.{kind === "wind" && ` ${IN_WIND[player.position] ?? ""}.`}</span>}
    </>
  );
}

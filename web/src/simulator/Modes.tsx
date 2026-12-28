import type { ReactNode, RefObject } from "react";
import { Link, useLocation } from "react-router";
import { screenLink } from "../state";
import css from "./Modes.module.css";

const NAMES = { change: "Change a play", guess: "Caught or picked?" };
export type Mode = keyof typeof NAMES;
/** What the address of each part has beside the shared keys, as it was last left. */
export type ModeLinks = Record<Mode, Record<string, string>>;
export interface ModesProps { now: Mode; links: ModeLinks; /** Where the focus goes when it has nowhere else to be. */ title: RefObject<HTMLHeadingElement | null>; children?: ReactNode }

/** The top of the page: the two things to do here, and beside them what goes with the one on screen. Each has its own address, so they are links. */
export function Modes({ now, links, title, children }: ModesProps) {
  const { search, pathname } = useLocation();
  return (
    <div className={css.top}>
      <h1 className="sr-only" ref={title} tabIndex={-1}>Play simulator: {NAMES[now]}</h1>
      <nav className={`segmented ${css.modes}`} aria-label="What to do">
        {(Object.keys(NAMES) as Mode[]).map((mode) => (
          <Link key={mode} to={screenLink(search, pathname, links[mode])} preventScrollReset aria-current={mode === now ? "page" : undefined}>{NAMES[mode]}</Link>
        ))}
      </nav>
      {children}
    </div>
  );
}

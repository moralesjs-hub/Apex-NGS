import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import type { Player } from "../api";
import css from "./PlayerPicker.module.css";

export interface PlayerPickerProps {
  label: string;
  players: Player[];
  value: string | undefined;
  onChange: (playerId: string) => void;
  /** Colour key for the player this picker controls. */
  tone?: "offense" | "defense";
  /** For adding several players one after another: focus stays here on a touch screen too. */
  adding?: boolean;
}

/** Ignores accents and punctuation, so "aj" finds "A.J." and "st brown" finds "St. Brown". */
const plain = (text: string) =>
  text.normalize("NFD").replace(/[\u0300-\u036f.'’]/g, "").replace(/-/g, " ").toLowerCase();

/** Players whose name or team contains every typed word, by name. */
export function findPlayers(players: Player[], query: string): Player[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return players
    .filter((p) => {
      const text = plain(`${p.player_name} ${p.team}`);
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => a.player_name.localeCompare(b.player_name));
}

const MAX_HEIGHT = 340;

export function PlayerPicker({ label, players, value, onChange, tone, adding }: PlayerPickerProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const touched = useRef(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState({ above: false, height: MAX_HEIGHT });

  const matches = useMemo(() => findPlayers(players, query), [players, query]);
  const current = players.find((p) => p.player_id === value);
  const shown = current ? `${current.player_name}, ${current.team}` : "";
  const activeIndex = Math.min(active, matches.length - 1);
  const optionId = (index: number) => `${id}-${index}`;

  function show(text = "") {
    setOpen(true);
    setQuery(text);
    setActive(text ? 0 : Math.max(0, findPlayers(players, "").findIndex((p) => p.player_id === value)));
  }

  function choose(player: Player | undefined) {
    if (!player) return;
    setOpen(false);
    if (player.player_id !== value) onChange(player.player_id);
    if (adding) return;
    // On a touch screen, leaving the input puts the keyboard away. A mouse or keyboard user can go on typing.
    if (touched.current || window.matchMedia?.("(pointer: coarse)").matches) input.current?.blur();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter") {
        event.preventDefault();
        show();
      }
      return;
    }
    const last = matches.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: activeIndex >= last ? 0 : activeIndex + 1,
      ArrowUp: activeIndex <= 0 ? last : activeIndex - 1,
      Home: 0,
      End: last,
    };
    const next = moves[event.key];
    if (next !== undefined) {
      event.preventDefault();
      setActive(Math.max(0, next));
    } else if (event.key === "Enter") {
      event.preventDefault();
      choose(matches[activeIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
    }
  }

  // Opens with the current player in the middle of the list.
  useLayoutEffect(() => {
    const box = list.current;
    const option = box?.children[activeIndex];
    if (open && box && option instanceof HTMLElement) box.scrollTop = option.offsetTop - (box.clientHeight - option.offsetHeight) / 2;
    // Later moves only scroll as far as they need to.
  }, [open]);

  // Scrolls the list itself. scrollIntoView would also move the page.
  useLayoutEffect(() => {
    const box = list.current;
    const option = box?.children[activeIndex];
    if (!open || !box || !(option instanceof HTMLElement)) return;
    const top = option.offsetTop;
    const bottom = top + option.offsetHeight;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  }, [open, activeIndex, matches, place.height]);

  // Fits the popup in the visible part of the page, which shrinks when a phone's keyboard opens.
  useLayoutEffect(() => {
    if (!open) return;
    const view = window.visualViewport;
    const fit = () => {
      const box = input.current?.getBoundingClientRect();
      if (!box) return;
      // The sticky top bar covers the page, and is taller on a phone.
      const bar = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
      const top = Math.max(view?.offsetTop ?? 0, bar);
      const below = (view ? view.offsetTop + view.height : window.innerHeight) - box.bottom - 16;
      const over = box.top - top - 16;
      const above = below < 220 && over > below;
      setPlace({ above, height: Math.max(140, Math.min(MAX_HEIGHT, above ? over : below)) });
    };
    fit();
    view?.addEventListener("resize", fit);
    window.addEventListener("scroll", fit, { passive: true });
    return () => {
      view?.removeEventListener("resize", fit);
      window.removeEventListener("scroll", fit);
    };
  }, [open]);

  // With the name selected, typing after a choice starts a new search instead of adding to the name.
  useLayoutEffect(() => {
    if (!open && document.activeElement === input.current) input.current?.select();
  }, [open, shown]);

  return (
    <div className={css.picker}>
      <label htmlFor={`${id}-input`} className={css.label}>
        {tone && <span className={css.dot} data-tone={tone} aria-hidden="true" />}
        {label}
      </label>
      {/* Read here because Safari doesn't say on a click whether it was a finger. */}
      <div className={css.control} onPointerDown={(e) => { touched.current = e.pointerType === "touch"; }}>
        <input
          ref={input}
          id={`${id}-input`}
          className={`input ${css.input}`}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && matches.length > 0 ? optionId(activeIndex) : undefined}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={shown || "Type a name or team"}
          value={open ? query : shown}
          onChange={(e) => show(e.target.value)}
          onFocus={() => show()}
          onClick={() => { if (!open) show(); }}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        <svg className={css.chevron} width="12" height="8" viewBox="0 0 12 8" aria-hidden="true">
          <path d="M1 1.5 6 6.5 11 1.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        {open && (
          <div
            className={css.popup}
            data-above={place.above || undefined}
            style={{ "--popup-height": `${place.height}px` } as CSSProperties}
            // Keeps focus in the input, so a click on an option is not a blur.
            onMouseDown={(e) => e.preventDefault()}
          >
            <ul ref={list} id={`${id}-list`} role="listbox" tabIndex={-1} aria-label={label} className={css.list}>
              {matches.map((player, index) => (
                <li
                  key={player.player_id}
                  id={optionId(index)}
                  role="option"
                  aria-selected={player.player_id === value}
                  data-active={index === activeIndex || undefined}
                  className={css.option}
                  onMouseMove={() => { if (index !== activeIndex) setActive(index); }}
                  onClick={() => choose(player)}
                >
                  <span>{player.player_name}</span>
                  <span className={css.team}>{player.team}</span>
                </li>
              ))}
            </ul>
            {matches.length === 0 && (
              <p role="status" className={css.empty}>
                {query.trim() ? `No player or team matches "${query.trim()}".` : "No players in this season."}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import type { Player } from "../api";
import css from "./Combobox.module.css";

interface Props<T> {
  /** The input's, for its label. */
  id: string;
  /** Names the list. */
  label: string;
  placeholder: string;
  /** Everything that fits a text, the best first. */
  find: (text: string) => T[];
  /** For a list too long to scroll: shows this many at once. */
  limit?: number;
  /** What stands beside each name. */
  detail: (option: T) => string;
  /** Said above the list, such as that nothing fits. */
  note: (text: string, found: T[]) => string | null;
  /** The option chosen now, and what the input says of it while the list is closed. */
  value?: string;
  shown?: string;
  onChoose: (option: T) => void;
  /** For adding several one after another: focus stays here on a touch screen too. */
  adding?: boolean;
  /** Stands in the input, such as an icon. */
  children: ReactNode;
}

const MAX_HEIGHT = 340;

/** An input with a list of names under it. PlayerPicker chooses from it, and NameBox goes where a name leads. */
export function Combobox<T extends Player>(props: Props<T>) {
  const { id, label, placeholder, find, limit = Infinity, detail, note, value, shown = "", onChoose, adding, children } = props;
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const touched = useRef(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState({ above: false, height: MAX_HEIGHT });

  const found = useMemo(() => find(query), [find, query]);
  const matches = found.slice(0, limit);
  const said = note(query.trim(), found);
  const popup = open && (matches.length > 0 || said !== null);
  const activeIndex = Math.min(active, matches.length - 1);
  const optionId = (index: number) => `${id}-${index}`;

  function show(text = "") {
    setOpen(true);
    setQuery(text);
    setActive(text ? 0 : Math.max(0, find("").slice(0, limit).findIndex((option) => option.player_id === value)));
  }

  function choose(option: T | undefined) {
    if (!option) return;
    setOpen(false);
    onChoose(option);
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

  // Opens with the current one in the middle of the list.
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
  }, [open, activeIndex, found, place.height]);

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
    // Read here because Safari doesn't say on a click whether it was a finger.
    <div className={css.control} onPointerDown={(e) => { touched.current = e.pointerType === "touch"; }}>
      <input
        ref={input}
        id={id}
        className={`input ${css.input}`}
        role="combobox"
        aria-expanded={popup}
        aria-controls={popup ? `${id}-list` : undefined}
        aria-autocomplete="list"
        aria-activedescendant={popup && matches.length > 0 ? optionId(activeIndex) : undefined}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder={placeholder}
        value={open ? query : shown}
        onChange={(e) => show(e.target.value)}
        onFocus={() => show()}
        onClick={() => { if (!open) show(); }}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {children}
      {popup && (
        <div
          className={css.popup}
          data-above={place.above || undefined}
          style={{ "--popup-height": `${place.height}px` } as CSSProperties}
          // Keeps focus in the input, so a click on an option is not a blur.
          onMouseDown={(e) => e.preventDefault()}
        >
          {said !== null && <p role="status" className={css.note}>{said}</p>}
          <ul ref={list} id={`${id}-list`} role="listbox" tabIndex={-1} aria-label={label} className={css.list}>
            {matches.map((option, index) => (
              <li
                key={option.player_id}
                id={optionId(index)}
                role="option"
                aria-selected={value !== undefined ? option.player_id === value : popup && index === activeIndex}
                data-active={index === activeIndex || undefined}
                className={css.option}
                onMouseMove={() => { if (index !== activeIndex) setActive(index); }}
                onClick={() => choose(option)}
              >
                <span>{option.player_name}</span>
                <span className={css.detail}>{detail(option)}</span>
              </li>
            ))}
          </ul>
          {found.length > matches.length && <p className={css.more}>{(found.length - matches.length).toLocaleString("en-US")} more. Type a name to find them.</p>}
        </div>
      )}
    </div>
  );
}

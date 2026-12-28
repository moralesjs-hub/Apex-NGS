import { X } from "lucide-react";
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { type Format, FORMATS } from "./chat";
import { MAX_TEAMS } from "./history";
import { useBlitz } from "./state";
import { findTeams } from "./teams";
import css from "./MyTeams.module.css";

/** The visitor's teams and fantasy scoring, which Blitz keeps in mind. */
export function MyTeams() {
  const { preferences, setPreferences } = useBlitz();
  const { teams, format } = preferences;
  const id = useId();
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [note, setNote] = useState("");
  const found = findTeams(typed, teams);
  const full = teams.length >= MAX_TEAMS;
  const chosen = useRef<HTMLUListElement>(null);
  /** The row that was just removed. The focus goes to the one that takes its place. */
  const removed = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (removed.current === null) return;
    const rows = chosen.current?.children;
    if (rows) rows[Math.min(removed.current, rows.length - 1)]!.querySelector("button")!.focus();
    removed.current = null;
  }, [teams]);

  function add(name: string) {
    const known = name.toLowerCase().includes(typed.trim().toLowerCase());
    setNote(known ? `Added ${name}.` : `Added ${name} for "${typed.trim()}".`);
    setPreferences({ ...preferences, teams: [...teams, name] });
    setTyped("");
    setActive(0);
    setOpen(false);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (found[active]) add(found[active].name);
    } else if (event.key === "Escape" && open && typed) {
      event.preventDefault();
      setOpen(false);
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && found.length > 0) {
      event.preventDefault();
      setOpen(true);
      if (open) setActive((active + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
    }
  }

  const listed = open && typed.trim() !== "";
  return (
    <div className={css.teams}>
      <p className="muted">Blitz keeps these in mind when it answers.</p>
      <div>
        <label htmlFor={`${id}-input`} className={css.label}>Favorite teams</label>
        <input
          id={`${id}-input`}
          className="input"
          role="combobox"
          aria-expanded={listed && found.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={listed && found.length > 0 ? `${id}-${active}` : undefined}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={full ? "Remove a team to add another" : "Type a team, such as Chiefs"}
          disabled={full}
          value={typed}
          onChange={(event) => { setTyped(event.target.value); setActive(0); setOpen(true); setNote(""); }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
        {listed && found.length > 0 && (
          // Keeps focus in the input, so a click on a team is not a blur.
          <ul id={`${id}-list`} role="listbox" aria-label="Teams" className={css.list} onMouseDown={(event) => event.preventDefault()}>
            {found.map((team, index) => (
              <li
                key={team.name}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === active}
                data-active={index === active || undefined}
                className={css.option}
                onMouseMove={() => { if (index !== active) setActive(index); }}
                onClick={() => add(team.name)}
              >
                <span>{team.name}</span>
                <span className={css.league}>{team.league}</span>
              </li>
            ))}
          </ul>
        )}
        <p role="status" className={css.note}>{listed && found.length === 0 ? `No team matches "${typed.trim()}".` : note}</p>
        {teams.length > 0 && (
          <ul ref={chosen} className={css.chosen} aria-label="Your teams">
            {teams.map((team, index) => (
              <li key={team}>
                <span>{team}</span>
                <button type="button" aria-label={`Remove ${team}`} title="Remove" onClick={() => { removed.current = index; setPreferences({ ...preferences, teams: teams.filter((t) => t !== team) }); setNote(`Removed ${team}.`); }}>
                  <X size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <fieldset className={css.formats}>
        <legend className={css.label}>Fantasy scoring</legend>
        <div className="segmented">
          {(Object.keys(FORMATS) as Format[]).map((key) => (
            <button key={key} type="button" aria-pressed={key === format} onClick={() => setPreferences({ ...preferences, format: key })}>{FORMATS[key]}</button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

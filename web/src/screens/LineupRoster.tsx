import { useEffect, useId, useRef, useState } from "react";
import type { FantasyPlayer } from "../fantasy";
import { countPlayers, describeSlots, exampleRoster, MAX_ROSTER, SLOTS, USUAL_SLOTS, writeSlots, type Slot, type Slots } from "../lineup";
import { readPasted, type PastedRoster } from "../rosterText";
import { PlayerPicker } from "../ui/PlayerPicker";
import { Cross, useListed } from "./StartSitShared";
import css from "./Lineup.module.css";

const ORDER = ["QB", "RB", "WR", "TE"];
/** "A", "A and B" or "A, B and C". */
const listed = (names: string[]) => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** Whether the roster stands beside the lineup instead of above it. */
export const isWide = () => window.matchMedia?.("(min-width: 1001px)").matches ?? true;

interface Props {
  /** Every player there is. */
  all: FantasyPlayer[];
  roster: string[];
  /** What the last change was, and how to take it back. */
  undo: { text: string; run: () => void } | null;
  /** Whether the list of names is open when the page opens. */
  open: boolean;
  /** `said` is for screen readers, and `undo` for a change that can be taken back. */
  onChange: (update: (roster: string[]) => string[], said: string, undo?: string) => void;
  onExample: (roster: string[]) => void;
}

export function LineupRoster({ all, roster, undo, open, onChange, onExample }: Props) {
  const root = useRef<HTMLElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const pasteButton = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState(open);
  const [pasting, setPasting] = useState(false);
  const pasteId = useId();

  const list = useListed(all);
  const free = list.filter((p) => !roster.includes(p.player_id));
  const known = new Map(all.map((p) => [p.player_id, p]));
  const nameOf = (id: string) => known.get(id)?.player_name ?? "Unknown player";
  const rank = (id: string) => (ORDER.indexOf(known.get(id)?.position ?? "") + ORDER.length + 1) % (ORDER.length + 1);
  const shownRoster = [...roster].sort((a, b) => rank(a) - rank(b));
  const example = roster.length === 0 ? exampleRoster(all) : [];
  const full = roster.length >= MAX_ROSTER;

  // A button that is pressed can go away with the change it makes. Focus moves on once `gone` has left the screen.
  const wanted = useRef<{ gone: string; find: () => HTMLElement | null | undefined } | null>(null);
  useEffect(() => {
    if (!wanted.current || roster.includes(wanted.current.gone)) return;
    wanted.current.find()?.focus();
    wanted.current = null;
  });

  /** On a phone a whole roster at once would push the lineup far down. */
  const makeRoom = () => { if (!isWide()) setShown(false); };

  function remove(id: string) {
    const at = shownRoster.indexOf(id);
    onChange((now) => now.filter((other) => other !== id), `${nameOf(id)} removed.`, `Removed ${nameOf(id)}.`);
    wanted.current = {
      gone: id,
      find: () => {
        const buttons = root.current?.querySelectorAll<HTMLElement>("[data-remove]");
        return buttons?.[Math.min(at, buttons.length - 1)] ?? undoButton.current;
      },
    };
  }

  function clear() {
    onChange(() => [], "Roster cleared.", `Cleared ${countPlayers(roster.length)}.`);
    wanted.current = { gone: roster[0]!, find: () => undoButton.current };
  }

  return (
    <section ref={root} className={`panel ${css.roster}`} aria-labelledby="roster-title">
      <div className={css.rosterHead}>
        <h2 id="roster-title">Your roster</h2>
        <span className="muted">{roster.length} of {MAX_ROSTER}</span>
      </div>
      {full ? (
        <p className="muted">That's the most this page can take. Remove someone to add another player.</p>
      ) : (
        <PlayerPicker
          label="Add a player"
          players={free}
          value={undefined}
          adding
          onChange={(id) => onChange((now) => [...now, id], `${nameOf(id)} added.`)}
        />
      )}
      <div className={css.actions}>
        <button ref={pasteButton} type="button" className="button" aria-expanded={pasting} aria-controls={pasteId} onClick={() => setPasting(!pasting)}>
          Paste a roster
        </button>
        {example.length >= 8 && <button type="button" className="button" onClick={() => { onExample(example); makeRoom(); pasteButton.current?.focus(); }}>Try an example roster</button>}
        {roster.length > 0 && <button type="button" className="button" onClick={clear}>Clear</button>}
      </div>
      <div id={pasteId} hidden={!pasting}>
        {pasting && (
          <Paste
            all={all}
            roster={roster}
            onChange={onChange}
            onAdded={makeRoom}
            onDone={() => { setPasting(false); pasteButton.current?.focus(); }}
          />
        )}
      </div>
      {undo && (
        <p className={css.undo}>
          <span>{undo.text}</span>
          <button ref={undoButton} type="button" className="button" onClick={() => { undo.run(); pasteButton.current?.focus(); }}>Undo</button>
        </p>
      )}
      {roster.length > 0 && (
        <details className={css.names} open={shown} onToggle={(e) => setShown(e.currentTarget.open)}>
          <summary>{shown ? "Hide names" : `Show ${countPlayers(roster.length)}`}</summary>
          <ul>
            {shownRoster.map((id) => (
              <li key={id}>
                <span className={css.position}>{known.get(id)?.position ?? ""}</span>
                <span>{nameOf(id)} <span className="muted">{known.get(id)?.team}</span></span>
                <button type="button" data-remove className={`button ${css.icon}`} aria-label={`Remove ${nameOf(id)}`} onClick={() => remove(id)}>
                  <Cross />
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className={`muted ${css.fine}`}>Kickers and defenses aren't covered. Your roster is saved on this device only.</p>
    </section>
  );
}

interface PasteProps {
  all: FantasyPlayer[];
  roster: string[];
  onChange: Props["onChange"];
  onAdded: () => void;
  /** Everybody was added and there is nothing left to say here. */
  onDone: () => void;
}

function Paste({ all, roster, onChange, onAdded, onDone }: PasteProps) {
  const id = useId();
  const [text, setText] = useState("");
  const [result, setResult] = useState<(PastedRoster & { added: number; already: number; over: FantasyPlayer[] }) | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  function read() {
    const pasted = readPasted(text, all);
    const fresh = pasted.found.filter((p) => !roster.includes(p.player_id));
    const added = fresh.slice(0, MAX_ROSTER - roster.length);
    setResult({ ...pasted, added: added.length, already: pasted.found.length - fresh.length, over: fresh.slice(added.length) });
    // What couldn't be read stays, to be corrected.
    setText(pasted.missing.join("\n"));
    if (added.length > 0) onChange((now) => [...now, ...added.map((p) => p.player_id)], `${countPlayers(added.length)} added.`, `Added ${countPlayers(added.length)}.`);
    const clean = added.length > 0 && added.length === pasted.found.length;
    const toSay = pasted.read.length + pasted.unclear.length + pasted.missing.length + pasted.uncovered.length;
    if (clean && toSay === 0) onDone();
    else if (pasted.missing.length > 0) box.current?.focus();
    if (added.length > 0) onAdded();
  }

  function settle(at: number, player: FantasyPlayer | null) {
    if (!result) return;
    setResult({ ...result, unclear: result.unclear.filter((_, i) => i !== at) });
    if (player && !roster.includes(player.player_id)) onChange((now) => [...now, player.player_id], `${player.player_name} added.`);
    box.current?.focus({ preventScroll: true });
  }

  const nothing = result && result.found.length + result.unclear.length + result.missing.length + result.uncovered.length === 0;
  return (
    <form className={css.paste} onSubmit={(e) => { e.preventDefault(); read(); }}>
      <label htmlFor={id}>Names, on separate lines or with commas between them</label>
      <textarea
        ref={box}
        id={id}
        className={`input ${css.text}`}
        rows={6}
        maxLength={5000}
        spellCheck={false}
        autoComplete="off"
        placeholder={"Josh Allen\nBijan Robinson\nJa'Marr Chase"}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" className="button primary">Add these players</button>
      <div role="status" className={css.pasted}>
        {nothing && <p>There are no names in the box yet.</p>}
        {result && !nothing && (
          <>
            {result.added === 0 && result.unclear.length === 0 && result.already === 0 && <p>Nobody was added.</p>}
            {result.already > 0 && <p>{countPlayers(result.already)} {result.already === 1 ? "was" : "were"} already on the roster.</p>}
            {result.read.length > 0 && (
              <p>Read {listed(result.read.map(({ text: written, player: p }) => `"${written}" as ${p.player_name} (${p.position}, ${p.team})`))}. Remove anyone who is wrong.</p>
            )}
            {result.over.length > 0 && <p>No room for {listed(result.over.map((p) => p.player_name))}. A roster can have {MAX_ROSTER} players.</p>}
            {result.missing.length > 0 && <p><strong>Not found:</strong> {result.missing.join(", ")}. Correct the spelling above and add them again.</p>}
            {result.uncovered.length > 0 && <p><strong>Left out:</strong> {result.uncovered.join(", ")}. Kickers and defenses aren't covered.</p>}
          </>
        )}
      </div>
      {result?.unclear.map(({ text: written, options }, at) => (
        <fieldset key={`${written}-${options[0]!.player_id}`} className={css.unclear}>
          <legend>{options.length > 1 ? `Which player is "${written}"?` : `Is "${written}" this player?`}</legend>
          {options.map((p) => {
            const on = roster.includes(p.player_id);
            return (
              <button
                key={p.player_id}
                type="button"
                className="button"
                aria-disabled={(!on && roster.length >= MAX_ROSTER) || undefined}
                onClick={() => { if (on || roster.length < MAX_ROSTER) settle(at, p); }}
              >
                {p.player_name}, {p.position}, {p.team}{on && " (added)"}
              </button>
            );
          })}
          <button type="button" className="button" onClick={() => settle(at, null)}>{options.length > 1 ? "None of them" : "No"}</button>
        </fieldset>
      ))}
    </form>
  );
}

interface SpotsProps { slots: Slots; onStep: (slot: Slot, by: number) => void; onReset: () => void }

/** The lineup spots of the visitor's league. */
export function LineupSpots({ slots, onStep, onReset }: SpotsProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const total = SLOTS.reduce((sum, { slot }) => sum + slots[slot], 0);
  return (
    <div className={css.spots}>
      <button type="button" className={`button ${css.spotsButton}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span><span className="muted">Lineup spots:</span> {describeSlots(slots)}</span>
        <svg width="12" height="8" viewBox="0 0 12 8" aria-hidden="true">
          <path d="M1 1.5 6 6.5 11 1.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div id={id} hidden={!open} className={`panel ${css.steppers}`}>
        {SLOTS.map(({ slot, label, most, takes }) => {
          const count = slots[slot];
          const step = (by: number, allowed: boolean) => (
            // It keeps focus at the end of its range, which a disabled button would lose.
            <button
              type="button"
              className={`button ${css.icon}`}
              aria-label={`${by > 0 ? "More" : "Fewer"} ${label} spots`}
              aria-disabled={!allowed || undefined}
              onClick={() => { if (allowed) onStep(slot, by); }}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                <path d={by > 0 ? "M1 6h10M6 1v10" : "M1 6h10"} stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
              </svg>
            </button>
          );
          return (
            <div key={slot} className={css.stepper} role="group" aria-label={`${label} spots`}>
              <span>{label}{takes.length > 1 && <span className="muted">{listed(takes).replace("and", "or")}</span>}</span>
              {step(-1, count > 0 && total > 1)}
              <b>{count}</b>
              {step(1, count < most)}
            </div>
          );
        })}
        {writeSlots(slots) !== writeSlots(USUAL_SLOTS) && (
          <button type="button" className="button" onClick={onReset}>Back to the usual spots</button>
        )}
      </div>
    </div>
  );
}

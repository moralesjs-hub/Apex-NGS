import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import type { FantasyPlayer } from "../fantasy";
import { countPlayers, describeSlots, exampleRoster, MAX_ROSTER, SLOTS, USUAL_SLOTS, writeSlots, type Slot, type Slots } from "../lineup";
import { ReadingError } from "../readingError";
import { readScreenshots, type ReadPictures } from "../rosterImage";
import { readPasted, type PastedRoster, type Unclear } from "../rosterText";
import { PlayerPicker } from "../ui/PlayerPicker";
import { Cross, useListed } from "./StartSitShared";
import css from "./Lineup.module.css";

/** The longest pause within a double tap, in milliseconds. */
const DOUBLE_TAP = 350;
const ORDER = ["QB", "RB", "WR", "TE"];
/** "A", "A and B" or "A, B and C". */
const listed = (names: string[]) => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

const wide = () => window.matchMedia?.("(min-width: 1001px)");
/** Whether the roster stands beside the lineup. On a phone it is only there while it is being changed. */
export const useWide = () =>
  useSyncExternalStore((onChange) => {
    const query = wide();
    query?.addEventListener("change", onChange);
    return () => query?.removeEventListener("change", onChange);
  }, () => wide()?.matches ?? true);

interface Props {
  /** Every player there is. */
  all: FantasyPlayer[];
  roster: string[];
  /** What the last change was, and how to take it back. */
  undo: { text: string; run: () => void } | null;
  /** Reads a team from Sleeper. */
  sleeper: ReactNode;
  /** The league's lineup spots, which belong to the roster. */
  spots: ReactNode;
  /** `said` is for screen readers, and `undo` for a change that can be taken back. */
  onChange: (update: (roster: string[]) => string[], said: string, undo?: string) => void;
  onExample: (roster: string[]) => void;
  /** The roster is complete, and the visitor wants to see the lineup. */
  onDone: () => void;
}

export function LineupRoster({ all, roster, undo, sleeper, spots, onChange, onExample, onDone }: Props) {
  const root = useRef<HTMLElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const [reading, setReading] = useState(false);
  /** After someone is removed the list moves up, so the second half of a double tap would land on something else. */
  const quietUntil = useRef(0);
  const quiet = () => performance.now() < quietUntil.current;
  const keepQuiet = () => { quietUntil.current = performance.now() + DOUBLE_TAP; };
  const pasteButton = useRef<HTMLButtonElement>(null);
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

  function remove(id: string) {
    if (quiet()) return;
    keepQuiet();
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
    keepQuiet();
    onChange(() => [], "Roster cleared.", `Cleared ${countPlayers(roster.length)}.`);
    wanted.current = { gone: roster[0]!, find: () => undoButton.current };
  }

  return (
    <section ref={root} className={`panel ${css.roster}`} aria-labelledby="roster-title">
      <div className={css.rosterHead}>
        <h2 id="roster-title" tabIndex={-1}>{roster.length === 0 ? "Add your players" : "Your roster"}</h2>
        {roster.length > 0 && <span className="muted">{countPlayers(roster.length)}</span>}
      </div>
      {sleeper}
      <Screenshots all={all} roster={roster} onChange={onChange} onBusy={setReading} />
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
        {example.length >= 8 && <button type="button" className="button" onClick={() => { if (!quiet()) { onExample(example); onDone(); } }}>See an example</button>}
        {roster.length > 0 && <button type="button" className="button" onClick={clear}>Clear</button>}
      </div>
      <div id={pasteId} hidden={!pasting}>
        {pasting && (
          <Paste
            all={all}
            roster={roster}
            onChange={onChange}
            onDone={() => { setPasting(false); pasteButton.current?.focus(); onDone(); }}
          />
        )}
      </div>
      {undo && <UndoLine undo={undo} button={undoButton} onDone={() => { quietUntil.current = 0; pasteButton.current?.focus(); }} />}
      {roster.length > 0 && (
        <ul className={css.names} aria-label="Players on your roster">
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
      )}
      {roster.length > 0 && spots}
      <p className={`muted ${css.fine}`}>Kickers and defenses aren't covered. Your roster is kept in this browser and in this page's address.</p>
      {roster.length > 0 && (
        <div className={css.done}>
            {/* Leaving now would throw away what is being read. */}
            <button type="button" className="button primary" aria-disabled={reading || undefined} onClick={() => { if (!reading) onDone(); }}>
              {reading ? "Reading your screenshot" : "See my lineup"}
            </button>
          </div>
      )}
    </section>
  );
}

interface UndoProps { undo: { text: string; run: () => void }; button?: RefObject<HTMLButtonElement | null>; onDone?: () => void }

export function UndoLine({ undo, button, onDone }: UndoProps) {
  return (
    <p className={css.undo}>
      <span>{undo.text}</span>
      <button ref={button} type="button" className="button" onClick={() => { undo.run(); onDone?.(); }}>Undo</button>
    </p>
  );
}

interface WhichProps { unclear: Unclear[]; roster: string[]; onChange: Props["onChange"]; onSettled: (at: number) => void }

/** Asks about names that can be several players. */
function WhichOne({ unclear, roster, onChange, onSettled }: WhichProps) {
  function settle(at: number, player: FantasyPlayer | null) {
    onSettled(at);
    if (player && !roster.includes(player.player_id)) onChange((now) => [...now, player.player_id], `${player.player_name} added.`);
  }
  return unclear.map(({ text: written, options }, at) => (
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
  ));
}

type Reading = { state: "reading"; share: number } | { state: "failed"; why: string } | ({ state: "read"; added: number } & ReadPictures);

/** The quickest way in on a phone, where fantasy apps don't let anyone copy a team. */
function Screenshots({ all, roster, onChange, onBusy }: Pick<Props, "all" | "roster" | "onChange"> & { onBusy: (busy: boolean) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const busy = reading?.state === "reading";
  // The roster can change while a picture is being read.
  const latest = useRef({ roster, onChange });
  useEffect(() => { latest.current = { roster, onChange }; });
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  async function read(files: File[]) {
    if (files.length === 0) return;
    setReading({ state: "reading", share: 0 });
    onBusy(true);
    try {
      const result = await readScreenshots(files, all, (share) => { if (here.current) setReading({ state: "reading", share }); });
      if (!here.current) return;
      const now = latest.current;
      const added = result.found.filter((p) => !now.roster.includes(p.player_id)).slice(0, MAX_ROSTER - now.roster.length);
      if (added.length > 0) now.onChange((ids) => [...ids, ...added.map((p) => p.player_id)], `${countPlayers(added.length)} added.`, `Added ${countPlayers(added.length)}.`);
      setReading({ state: "read", added: added.length, ...result });
    } catch (error) {
      console.error(error);
      if (here.current) setReading({ state: "failed", why: error instanceof ReadingError ? error.message : "That didn't work." });
    } finally {
      onBusy(false);
    }
  }

  return (
    <div className={css.shots}>
      <input
        ref={file}
        type="file"
        accept="image/*"
        multiple
        hidden
        aria-label="Screenshots of your team"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          // Or choosing the same picture again would do nothing.
          e.target.value = "";
          void read(files);
        }}
      />
      <button ref={button} type="button" className="button" aria-disabled={busy || undefined} onClick={() => { if (!busy) file.current?.click(); }}>
        {busy ? (reading.share === 0 ? "Getting the reader ready" : `Reading, ${Math.round(reading.share * 100)}%`) : "Add from a screenshot"}
      </button>
      {roster.length === 0 && !reading && (
        <p className="muted">For any other app. The screenshot is read on your device and never uploaded.</p>
      )}
      <div role="status" className={css.pasted}>
        {busy && <p className="muted">Reading your screenshot. The first time, this downloads about 7 MB.</p>}
        {reading?.state === "failed" && <p>{reading.why} You can also type the names below.</p>}
        {reading?.state === "read" && (
          reading.found.length + reading.unclear.length === 0 ? (
            <p>No players were found. Use a screenshot of your own team's page, or type the names below.</p>
          ) : (
            <p>
              <strong>Found {countPlayers(reading.found.length)}.</strong>{" "}
              {reading.added < reading.found.length && `${reading.added === 0 ? "Nobody" : `Only ${reading.added}`} had to be added. `}
              {reading.unread > 0 && `${reading.unread === 1 ? "One file" : `${reading.unread} files`} couldn't be opened. `}
              Check the names below. If someone is missing, add another screenshot or type the name.
            </p>
          )
        )}
      </div>
      {reading?.state === "read" && (
        <WhichOne
          unclear={reading.unclear}
          roster={roster}
          onChange={onChange}
          onSettled={(at) => {
            setReading({ ...reading, unclear: reading.unclear.filter((_, i) => i !== at) });
            button.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

interface PasteProps {
  all: FantasyPlayer[];
  roster: string[];
  onChange: Props["onChange"];
  /** Everybody was added and there is nothing left to say here. */
  onDone: () => void;
}

function Paste({ all, roster, onChange, onDone }: PasteProps) {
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
  }

  function settle(at: number) {
    if (result) setResult({ ...result, unclear: result.unclear.filter((_, i) => i !== at) });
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
        maxLength={50_000}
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
      {result && <WhichOne unclear={result.unclear} roster={roster} onChange={onChange} onSettled={settle} />}
    </form>
  );
}

interface SpotsProps { slots: Slots; onStep: (slot: Slot, by: number) => void; onReset: () => void }

/** The lineup spots of the visitor's league. */
export function LineupSpots({ slots, onStep, onReset }: SpotsProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const total = SLOTS.reduce((sum, { slot }) => sum + slots[slot], 0);
  return (
    <div className={css.spots}>
      <button ref={toggle} type="button" className={`button ${css.spotsButton}`} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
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
          <button type="button" className="button" onClick={() => { onReset(); toggle.current?.focus(); }}>Back to the usual spots</button>
        )}
      </div>
    </div>
  );
}

import { type ReactNode, startTransition, useEffect, useEffectEvent, useRef, useState } from "react";
import { useLocation } from "react-router";
import { ApiError } from "../api";
import { readScoring, rememberScoring, useFantasyPlayers, useFantasyStatus } from "../fantasy";
import {
  countPlayers, describeSlots, exampleRoster, MAX_ROSTER, readRoster, readSaved, readSlots, readStored, sameRoster, save, slotInfo,
  slotsParam, spotsFilled, SLOTS, useLineup, useLineupHistory, USUAL_SLOTS, writeRoster, writeSlots, type Saved,
} from "../lineup";
import { changesFor, loadTeam, readSynced, saveSynced, type SleeperLeague, type SleeperUser, type Synced } from "../sleeper";
import { useAddressNow, useUrlState } from "../state";
import { Message } from "../ui/Message";
import { LineupHistoryCard } from "./LineupHistory";
import { LineupCalls, LineupResult } from "./LineupResult";
import { LineupRoster, LineupSpots, useWide } from "./LineupRoster";
import { SleeperBar, SleeperChanges, SleeperForm } from "./LineupSleeper";
import { askedFor, DataFooter, isStatus, NotLoaded, Settings, WeekNotice } from "./StartSitShared";
import css from "./Lineup.module.css";

/** How much of the lineup has to be filled before replaying the season says anything. */
const MOST = 2 / 3;

/** Sleeper itself answers from a copy that can be a minute old. */
const RECHECK_AFTER = 45_000;

interface State extends Saved { started: string[] }

/** The URL wins. Without a roster there, the visitor gets his own back. */
function readState(get: (key: string) => string | null, saved: Saved): State & { linked: string[] } {
  const linked = readRoster(get("roster"));
  const roster = linked.length > 0 ? linked : saved.roster;
  return {
    linked,
    roster,
    slots: readSlots(get("slots")) ?? (linked.length > 0 ? USUAL_SLOTS : saved.slots),
    started: readRoster(get("started")).filter((id) => roster.includes(id)),
  };
}

export function Lineup() {
  const { get, set } = useUrlState();
  const status = useFantasyStatus();
  const players = useFantasyPlayers();

  const [saved, setSaved] = useState(readSaved);
  const { linked, roster, slots, started: marked } = readState(get, saved);
  const [synced, setSynced] = useState(readSynced);
  const scoring = readScoring(get("scoring"));
  const { week, askedWeek, unknown } = askedFor(get("week"), status.data);

  /** Once the visitor changes the roster here, it is no longer the one in Sleeper. */
  const inSync = synced !== null && sameRoster(roster, synced.roster);
  // Sleeper's starters are for its current week. Those whose games have begun are then locked without asking.
  const started = inSync && synced.week === (week ?? status.data?.week) ? synced.starters : marked;

  const lineup = useLineup(roster, slots, started, week, scoring);
  const fresh = lineup.data && !lineup.isPlaceholderData ? lineup.data : null;

  const positions = roster.flatMap((id) => players.data?.find((p) => p.player_id === id)?.position ?? []);
  const spots = SLOTS.reduce((sum, { slot }) => sum + slots[slot], 0);
  const enough = spotsFilled(positions, slots) / spots >= MOST;
  // It takes longer than the lineup, so it waits until that is on screen.
  const history = useLineupHistory(roster, slots, scoring, enough && fresh !== null);

  // Completes the URL, so that it opens the same lineup for someone else.
  const pinRoster = linked.length === 0 && roster.length > 0;
  const pinWeek = fresh && askedWeek === null ? fresh.week : null;
  const pinScoring = fresh !== null && get("scoring") !== scoring;
  useEffect(() => {
    if (pinRoster) set({ roster: writeRoster(roster), slots: slotsParam(slots) });
    else if (roster.length > 0 && (pinWeek !== null || pinScoring)) set({ scoring, ...(pinWeek !== null && { week: pinWeek }) });
  });

  const wide = useWide();
  /** Only matters on a phone, where the lineup comes first and the roster is closed until it is asked for. */
  const [editing, setEditing] = useState(false);
  const rosterOpen = wide || editing || roster.length === 0;
  const [turnTo, setTurnTo] = useState<"lineup" | "roster" | null>(null);
  useEffect(() => {
    if (turnTo === null) return;
    // The lineup of a new roster takes a moment to load.
    const title = document.getElementById(`${turnTo}-title`);
    if (!title) return;
    title.focus({ preventScroll: true });
    if (!wide) window.scrollTo({ top: 0 });
    setTurnTo(null);
  });
  function editRoster() {
    setEditing(true);
    setTurnTo("roster");
  }
  function finishRoster() {
    setEditing(false);
    setTurnTo("lineup");
  }

  const [said, setSaid] = useState("");
  const [undo, setUndo] = useState<{ text: string; run: () => void } | null>(null);

  // The address is ahead of the screen for a moment after each change. The next change must build on the address,
  // or the first of two players added quickly would be lost.
  const addressNow = useAddressNow();
  const { pathname } = useLocation();
  const savedNow = useRef(saved);
  const [storedFirst] = useState(readStored);
  const stored = useRef(storedFirst);

  /** Takes over what another tab has saved, also on screen when that shows the saved roster. */
  function catchUp() {
    const latest = readStored();
    if (latest === null || latest === stored.current) return;
    stored.current = latest;
    const [before, own] = [savedNow.current, readSaved()];
    savedNow.current = own;
    startTransition(() => setSaved(own));
    const address = addressNow();
    if (address.pathname !== pathname) return;
    const params = new URLSearchParams(address.search);
    const shown = readState((key) => params.get(key), before);
    if (sameRoster(shown.roster, before.roster)) {
      show({ ...shown, roster: own.roster, slots: writeSlots(shown.slots) === writeSlots(before.slots) ? own.slots : shown.slots });
    }
  }
  const onStorage = useEffectEvent(catchUp);
  useEffect(() => {
    const listen = () => onStorage();
    window.addEventListener("storage", listen);
    return () => window.removeEventListener("storage", listen);
  }, []);

  const now = (): State => {
    catchUp();
    const address = addressNow();
    if (address.pathname !== pathname) return { roster, slots, started };
    const params = new URLSearchParams(address.search);
    return readState((key) => params.get(key), savedNow.current);
  };
  const keep = (own: Saved) => {
    save(own);
    stored.current = readStored();
    savedNow.current = own;
    // Together with the address, or the roster would look like someone else's for a moment.
    startTransition(() => setSaved(own));
  };
  const show = (next: State) =>
    set({
      roster: writeRoster(next.roster),
      slots: slotsParam(next.slots),
      started: writeRoster(next.started.filter((id) => next.roster.includes(id))),
    });
  /** Every change here is the visitor's own, so from now on it is his roster that is on screen. */
  function change(next: State) {
    keep({ roster: next.roster, slots: next.slots });
    show(next);
  }

  function changeRoster(update: (roster: string[]) => string[], text: string, undoText?: string) {
    const before = now();
    const savedBefore = savedNow.current;
    const next = [...new Set(update(before.roster))].slice(0, MAX_ROSTER);
    change({ ...before, roster: next });
    setEditing(true);
    setSaid(`${text} ${countPlayers(next.length)} on the roster.`);
    setUndo(undoText ? {
      text: undoText,
      run: () => {
        // Only this change is taken back. Players added since, spots and who has started stay as they are.
        const current = now();
        const added = next.filter((id) => !before.roster.includes(id));
        const rest = current.roster.filter((id) => !added.includes(id));
        const lost = before.roster.filter((id) => !next.includes(id));
        const back = [...before.roster.filter((id) => rest.includes(id) || lost.includes(id)), ...rest.filter((id) => !before.roster.includes(id))]
          .slice(0, MAX_ROSTER);
        const wasOwn = sameRoster(before.roster, savedBefore.roster);
        // Someone else's roster goes back to being that, unless another tab has saved something new.
        keep(!wasOwn && sameRoster(savedNow.current.roster, next) ? savedBefore : { roster: back, slots: current.slots });
        show({ ...current, roster: back });
        setUndo(null);
        setSaid(`Undone. ${countPlayers(back.length)} on the roster.`);
      },
    } : null);
  }

  // An example isn't his roster, so it isn't saved until he changes it.
  function showExample(ids: string[]) {
    show({ ...now(), roster: ids, started: [] });
    setUndo(null);
    setSaid(`Example roster of ${ids.length} players added.`);
  }

  function markStarted(id: string, on: boolean, name: string) {
    const current = now();
    set({ started: writeRoster(on ? [...current.started, id] : current.started.filter((other) => other !== id)) });
    setSaid(on ? `${name} is locked in.` : `${name} is no longer locked in.`);
  }

  function applyTeam(next: Synced) {
    setSynced(next);
    saveSynced(next);
  }

  /** Loads a team the visitor has chosen, with the spots and scoring of its league. */
  async function importTeam(user: SleeperUser, league: SleeperLeague) {
    const team = await loadTeam(user, league);
    const before = now();
    applyTeam({ ...team, user, league, at: Date.now() });
    change({ roster: team.roster, slots: league.slots, started: [] });
    rememberScoring(league.scoring);
    set({ scoring: league.scoring, week: null });
    setUndo(before.roster.length > 0 && !sameRoster(before.roster, team.roster) ? {
      text: `Replaced your roster with ${league.name}.`,
      run: () => { change(before); setUndo(null); setSaid("Your earlier roster is back."); },
    } : null);
    setSaid(`${countPlayers(team.roster.length)} loaded from ${league.name}.`);
    finishRoster();
  }

  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const checkingNow = useRef(false);
  /** Reads the same team again. Without being asked, it never replaces a roster that was changed here. */
  async function checkSleeper(asked: boolean) {
    if (!synced || checkingNow.current) return;
    checkingNow.current = true;
    setChecking(true);
    try {
      const team = await loadTeam(synced.user, synced.league);
      takeTeam({ ...synced, ...team, at: Date.now() }, asked);
      setCheckError(null);
    } catch (error) {
      // What was read earlier is still on screen, with its time.
      if (asked) setCheckError(error instanceof Error ? error.message : "Sleeper didn't answer. Try again.");
    } finally {
      checkingNow.current = false;
      setChecking(false);
    }
  }
  const takeTeam = useEffectEvent((next: Synced, asked: boolean) => {
    if (!synced || synced.league.league_id !== next.league.league_id) return;
    const current = now();
    if (!asked && !sameRoster(current.roster, synced.roster)) return;
    applyTeam(next);
    if (!sameRoster(current.roster, next.roster)) {
      change({ ...current, roster: next.roster });
      setUndo(null);
    }
    if (asked) setSaid("Checked Sleeper.");
  });

  // Someone who changes the lineup in Sleeper and comes back here sees it without asking.
  const onReturn = useEffectEvent(() => {
    if (inSync && document.visibilityState === "visible" && Date.now() - synced.at > RECHECK_AFTER) void checkSleeper(false);
  });
  const ready = status.data !== undefined;
  useEffect(() => {
    if (!ready) return;
    onReturn();
    const listen = () => onReturn();
    document.addEventListener("visibilitychange", listen);
    return () => document.removeEventListener("visibilitychange", listen);
  }, [ready]);

  const queries = [status, players, lineup];
  if (status.data?.loaded === false || queries.some((q) => q.data === undefined && isStatus(q.error, 503))) {
    return (
      <>
        <h1>Set my lineup</h1>
        <NotLoaded onRetry={() => queries.forEach((q) => q.isEnabled && void q.refetch())} />
      </>
    );
  }

  const isExample = players.data !== undefined && roster.length > 0 && sameRoster(roster, exampleRoster(players.data));
  const foreign = roster.length > 0 && saved.roster.length > 0 && !sameRoster(roster, saved.roster);

  const season = status.data?.season;
  const sleeperForm = season ? <SleeperForm key={synced?.league.league_id} season={season} synced={synced} first={roster.length === 0} onImport={importTeam} /> : null;

  const spotsEditor = (
    <LineupSpots
      slots={slots}
      onStep={(slot, by) => {
        const current = now();
        const count = Math.min(slotInfo(slot).most, Math.max(0, current.slots[slot] + by));
        const next = { ...current.slots, [slot]: count };
        if (Object.values(next).every((n) => n === 0)) return;
        change({ ...current, slots: next });
        setUndo(null);
        setSaid(`${count} ${slotInfo(slot).label}`);
      }}
      onReset={() => {
        change({ ...now(), slots: USUAL_SLOTS });
        setUndo(null);
        setSaid(describeSlots(USUAL_SLOTS));
      }}
    />
  );

  const changes = inSync && lineup.data ? changesFor(lineup.data, synced) : null;
  let answer: ReactNode = null;
  if (roster.length === 0) {
    // The first step stands alone.
  } else if (lineup.data) {
    answer = (
      <div className={css.answer} aria-busy={lineup.isPlaceholderData}>
        {lineup.error && (
          <p className={css.caution}>
            {lineup.error.message} This is the last lineup that loaded.{" "}
            <button type="button" className={css.link} onClick={() => void lineup.refetch()}>Try again</button>
          </p>
        )}
        {/* While another lineup loads this is still the last one, so it can't be used. */}
        <div className={css.answer} inert={lineup.isPlaceholderData}>
          <LineupResult
            lineup={lineup.data}
            started={started}
            onStarted={markStarted}
            changes={changes && synced ? <SleeperChanges lineup={lineup.data} team={synced} changes={changes} /> : undefined}
          />
          <LineupCalls lineup={lineup.data} scoring={lineup.data.scoring} />
        </div>
      </div>
    );
  } else if (lineup.error) {
    const temporary = lineup.error instanceof ApiError && (lineup.error.status === 0 || lineup.error.status >= 500);
    answer = (
      <Message title={lineup.error.message} onRetry={temporary ? () => void lineup.refetch() : undefined}>
        {temporary ? "The lineup didn't load. Your roster is still here." : "Change your roster or choose another week."}
      </Message>
    );
  } else {
    answer = <div className={`panel ${css.waiting}`} role="status" aria-busy="true"><h2>Setting your lineup</h2></div>;
  }

  return (
    <>
      <header className={css.top}>
        <h1>Set my lineup</h1>
        {roster.length > 0 ? (
          <Settings
            status={status.data}
            week={week}
            scoring={scoring}
            // Who has started is about one week.
            onWeek={(next) => set({ week: next, started: null })}
            onScoring={(next) => { rememberScoring(next); set({ scoring: next }); }}
          />
        ) : (
          <p className={css.promise}>Add your players once and get your best lineup every week, the close calls, and how this tool would have done with your team.</p>
        )}
      </header>
      <p role="status" className="sr-only">{said}</p>
      <WeekNotice
        status={status.data}
        week={week}
        unknown={unknown ? askedWeek : null}
        shown={fresh?.week}
        subject="lineup"
        onWeek={(next) => set({ week: next, started: null })}
      />
      {(foreign || isExample) && (
        <div className={css.foreign}>
          <p>
            {isExample ? "This is an example roster." : "This isn't the roster saved on this device."}{" "}
            {foreign ? "The saved one is kept until you change this one." : "Clear it to enter your own."}
          </p>
          {foreign && (
            <button
              type="button"
              className="button"
              onClick={() => {
                show({ ...saved, started: [] });
                setUndo(null);
                setSaid("Your saved roster is back.");
              }}
            >
              Show my saved roster
            </button>
          )}
        </div>
      )}
      {synced && roster.length > 0 && !foreign && (
        <SleeperBar synced={synced} inSync={inSync} checking={checking} error={checkError} onCheck={() => void checkSleeper(true)} onEdit={rosterOpen ? undefined : editRoster} />
      )}
      {!rosterOpen && (!inSync || foreign) && (
        <div className={css.bar}>
          <p><b>{countPlayers(roster.length)}</b> <span className="muted">{describeSlots(slots)}</span></p>
          <button type="button" className="button" onClick={editRoster}>Edit roster</button>
        </div>
      )}
      <div className={css.layout} data-alone={roster.length === 0 || undefined}>
        {rosterOpen && <div className={css.side}>
          {players.data ? (
            <LineupRoster
              all={players.data}
              roster={roster}
              undo={undo}
              sleeper={sleeperForm}
              spots={spotsEditor}
              onChange={changeRoster}
              onExample={showExample}
              onDone={finishRoster}
            />
          ) : players.error ? (
            <Message title={players.error.message} onRetry={() => void players.refetch()}>The list of players didn't load.</Message>
          ) : (
            <div className={`panel ${css.waiting}`} role="status" aria-busy="true"><h2>Your roster</h2><p className="muted">Loading players</p></div>
          )}
        </div>}
        {answer}
      </div>
      {roster.length > 0 && players.data && (lineup.data || !enough) && (
        <LineupHistoryCard
          history={history.data}
          stale={history.isPlaceholderData}
          error={history.error}
          enough={enough}
          onRetry={() => void history.refetch()}
        />
      )}
      <DataFooter updatedAt={status.data?.updated_at} />
    </>
  );
}

import { type ReactNode, startTransition, useEffect, useEffectEvent, useRef, useState } from "react";
import { useLocation } from "react-router";
import { ApiError } from "../api";
import { readScoring, rememberScoring, useFantasyPlayers, useFantasyStatus, type Scoring } from "../fantasy";
import {
  countPlayers, describeSlots, MAX_ROSTER, readRoster, readSaved, readSlots, readStarted, readStored, sameRoster, save, saveStarted, slotInfo,
  slotsParam, spotsFilled, SLOTS, useExampleLineup, useLineup, useLineupHistory, USUAL_SLOTS, writeRoster, writeSlots, type Example, type Saved,
} from "../lineup";
import { changesFor, loadTeam, readSynced, saveSynced, storedSynced, useLeagues, type SleeperLeague, type SleeperTeam, type SleeperUser, type Synced } from "../sleeper";
import { useAddressNow, useUrlState } from "../state";
import { Message } from "../ui/Message";
import { LineupHistoryCard } from "./LineupHistory";
import { LineupCalls, LineupResult } from "./LineupResult";
import { LineupRoster, LineupSpots, UndoLine, useWide } from "./LineupRoster";
import { SleeperBar, SleeperChanges, SleeperForm } from "./LineupSleeper";
import { askedFor, DataFooter, isStatus, NotLoaded, Settings, WeekNotice } from "./StartSitShared";
import css from "./Lineup.module.css";

/** How much of the lineup has to be filled before replaying the season says anything. */
const MOST = 2 / 3;

/** Sleeper itself answers from a copy that can be a minute old. */
const RECHECK_AFTER = 45_000;

interface State extends Saved { started: string[] }
interface Undo {
  text: string;
  run: () => void;
  /** Also shown while the roster is closed, because the whole roster was replaced. */
  whole?: boolean;
}

const sameSpots = (a: Saved["slots"], b: Saved["slots"]) => writeSlots(a) === writeSlots(b);
/** Whether this is the Sleeper team as it was last read, in the lineup spots of its league. */
const isTeam = (shown: Saved, team: Synced) => sameRoster(shown.roster, team.roster) && sameSpots(shown.slots, team.league.slots);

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
  // The address is ahead of the screen for a moment after each change. The next change must build on the address,
  // or the first of two players added quickly would be lost.
  const addressNow = useAddressNow();
  const { pathname, search } = useLocation();
  const status = useFantasyStatus();
  const players = useFantasyPlayers();

  const [saved, setSaved] = useState(readSaved);
  const { linked, roster, slots, started: marked } = readState(get, saved);
  const [team, setTeam] = useState(readSynced);
  // Last year's league has another id this year, so it has to be chosen again.
  const synced = team && (status.data?.season ?? team.season) === team.season ? team : null;
  const { week, askedWeek, unknown } = askedFor(get("week"), status.data);

  /** Once the visitor changes the roster or the spots here, it is no longer the team in Sleeper. */
  const inSync = synced !== null && isTeam({ roster, slots }, synced);
  // A choice made for another league, on another page, isn't one for this league.
  const { leagues, remember } = useLeagues(synced?.user, status.data?.season);
  const scoring = readScoring(get("scoring") ?? (inSync ? synced.league.scoring : null));
  // Sleeper's starters are for its current week. Those whose games have begun are then locked without asking.
  const known = inSync && synced.week === (week ?? status.data?.week);
  const started = known ? synced.starters : marked;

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
  const locked = known && fresh ? fresh.starters.flatMap((s) => (s.locked && s.player ? s.player.player_id : [])) : marked;
  const pinStarted = !sameRoster(locked, marked);
  const season = status.data?.season;
  const shownWeek = week ?? status.data?.week;
  /** Each Sleeper team has its own players who have started, so that two leagues never mix. */
  const marksOf = (state: Saved) => (synced && isTeam(state, synced) ? synced.league.league_id : null);
  /** Whether this page opened with the visitor's own roster, so that who he started is still to be brought back. */
  const recall = useRef(linked.length === 0 && get("started") === null);
  useEffect(() => {
    // A change is on its way to the screen, and this must not write over it.
    if (addressNow().search !== search) return;
    if (pinRoster) set({ roster: writeRoster(roster), slots: slotsParam(slots) });
    else if (recall.current && roster.length > 0 && season && shownWeek) {
      recall.current = false;
      if (!known) set({ started: writeRoster(readStarted(season, shownWeek, marksOf({ roster, slots })).filter((id) => roster.includes(id))) });
    } else if (pinStarted) set({ started: writeRoster(locked) });
    else if (roster.length > 0 && (pinWeek !== null || pinScoring)) set({ scoring, ...(pinWeek !== null && { week: pinWeek }) });
  });

  const wide = useWide();
  /** Only matters on a phone, where the lineup comes first and the roster is closed until it is asked for. */
  const [editing, setEditing] = useState(false);
  const rosterOpen = wide || editing || roster.length === 0;
  const [turnTo, setTurnTo] = useState<"lineup" | "roster" | null>(null);
  useEffect(() => {
    if (turnTo !== null && !wide) window.scrollTo({ top: 0 });
  }, [turnTo, wide]);
  useEffect(() => {
    if (turnTo === null || addressNow().search !== search) return;
    // The lineup of a new roster takes a moment to load. Until then the last one is there, but can't be used.
    const title = document.getElementById(`${turnTo}-title`);
    const waiting = !title || title.closest("[inert]") !== null;
    if (waiting && !lineup.isError) return;
    if (!waiting) title.focus({ preventScroll: true });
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
  const [undo, setUndo] = useState<Undo | null>(null);

  const savedNow = useRef(saved);
  const [storedFirst] = useState(readStored);
  const stored = useRef(storedFirst);
  const [teamFirst] = useState(storedSynced);
  const storedTeam = useRef(teamFirst);
  /** False once the visitor has gone to another page, where a late answer must not change anything. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  const stillHere = () => here.current && addressNow().pathname === pathname;

  /** Takes over what another tab has saved, also on screen when that shows the saved roster. */
  function catchUp() {
    let league: SleeperLeague | null = null;
    const latestTeam = storedSynced();
    if (latestTeam !== null && latestTeam !== storedTeam.current) {
      storedTeam.current = latestTeam;
      const other = readSynced();
      if (other) startTransition(() => setTeam(other));
      if (other && other.league.league_id !== synced?.league.league_id) league = other.league;
    }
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
      show({ ...shown, roster: own.roster, slots: sameSpots(shown.slots, before.slots) ? own.slots : shown.slots });
      if (league) set({ scoring: league.scoring });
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
      example: null,
    });
  /** Every change here is the visitor's own, so from now on it is his roster that is on screen. */
  function change(next: State) {
    keep({ roster: next.roster, slots: next.slots });
    show(next);
  }

  const paramNow = (key: string) => new URLSearchParams(addressNow().search).get(key);
  const weekNow = () => paramNow("week");

  function changeRoster(update: (roster: string[]) => string[], text: string, undoText?: string) {
    const before = now();
    const savedBefore = savedNow.current;
    const weekBefore = weekNow();
    const exampleBefore = paramNow("example");
    const next = [...new Set(update(before.roster))].slice(0, MAX_ROSTER);
    const wasOwn = sameRoster(before.roster, savedBefore.roster);
    change({ ...before, roster: next });
    // The example can be about next week. The visitor's own team starts with this one.
    if (exampleBefore && next.length === 0) set({ week: null });
    setEditing(true);
    setSaid(`${text} ${countPlayers(next.length)} on the roster.`);
    // Without an undo, the saved roster would be lost to someone else's.
    const offer = undoText ?? (!wasOwn && savedBefore.roster.length > 0 ? "This roster has replaced your saved one." : undefined);
    setUndo(offer ? {
      text: offer,
      run: () => {
        // Only this change is taken back. Players added since, spots and who has started stay as they are.
        const current = now();
        const added = next.filter((id) => !before.roster.includes(id));
        const rest = current.roster.filter((id) => !added.includes(id));
        const lost = before.roster.filter((id) => !next.includes(id));
        const back = [...before.roster.filter((id) => rest.includes(id) || lost.includes(id)), ...rest.filter((id) => !before.roster.includes(id))]
          .slice(0, MAX_ROSTER);
        // Who has started is about one week.
        const again = weekNow() === weekBefore ? before.started.filter((id) => lost.includes(id)) : [];
        const marks = [...new Set([...current.started, ...again])];
        // Someone else's roster goes back to being that, unless another tab has saved something new.
        keep(!wasOwn && sameRoster(savedNow.current.roster, next) ? savedBefore : { roster: back, slots: current.slots });
        show({ ...current, roster: back, started: marks });
        if (exampleBefore && sameRoster(back, before.roster)) set({ example: exampleBefore, week: weekBefore });
        setUndo(null);
        setSaid(`Undone. ${countPlayers(back.length)} on the roster.`);
      },
    } : null);
  }

  function changeSpots(before: State, slots: Saved["slots"]) {
    const savedBefore = savedNow.current;
    const replaces = savedBefore.roster.length > 0 && !sameRoster(before.roster, savedBefore.roster);
    change({ ...before, slots });
    setUndo(replaces ? {
      text: "This roster has replaced your saved one.",
      run: () => {
        now();
        if (sameRoster(savedNow.current.roster, before.roster)) keep(savedBefore);
        show(before);
        setUndo(null);
        setSaid("Undone.");
      },
    } : null);
  }

  // An example isn't his roster, so it isn't saved until he changes it.
  const example = useExampleLineup(status.data?.loaded === true && roster.length === 0);
  function showExample({ week, roster }: Example) {
    // Back returns to the empty roster.
    set({ roster: writeRoster(roster), slots: slotsParam(now().slots), started: null, week, example: 1 }, { push: true });
    setUndo(null);
    setSaid(`Example roster of ${roster.length} players added.`);
  }

  const isOwn = (state: State) => sameRoster(state.roster, savedNow.current.roster);
  /** Who has started is about one week. For the visitor's own roster it is remembered on this device. */
  const startedIn = (state: State, week: number) =>
    season && isOwn(state) ? writeRoster(readStarted(season, week, marksOf(state)).filter((id) => state.roster.includes(id))) : null;
  const changeWeek = (next: number) => set({ week: next, started: startedIn(now(), next) });

  function markStarted(id: string, on: boolean, name: string) {
    const current = now();
    const next = on ? [...current.started, id] : current.started.filter((other) => other !== id);
    set({ started: writeRoster(next) });
    if (season && shownWeek && isOwn(current)) saveStarted(season, shownWeek, marksOf(current), next);
    setSaid(on ? `${name} is locked in.` : `${name} is no longer locked in.`);
  }

  function applyTeam(next: Synced) {
    setTeam(next);
    saveSynced(next);
    storedTeam.current = storedSynced();
  }

  /**
   * Puts a Sleeper team on screen with the spots and scoring of its league, in place of whatever is there.
   * A switch between leagues stays in the same week and leaves the focus where it is.
   */
  function putTeam(next: Synced, text: string, isSwitch = false) {
    const before = now();
    const savedBefore = savedNow.current;
    const teamBefore = team;
    const scoringBefore: Scoring = scoring;
    const [weekBefore, exampleBefore] = [weekNow(), paramNow("example")];
    const nextWeek = (isSwitch ? week : null) ?? status.data?.week;
    applyTeam(next);
    // For the week Sleeper is in, its own starters count.
    const marks = nextWeek && nextWeek !== next.week ? readStarted(next.season, nextWeek, next.league.league_id) : [];
    change({ roster: next.roster, slots: next.league.slots, started: marks });
    rememberScoring(next.league.scoring);
    set({ scoring: next.league.scoring, ...(!isSwitch && { week: null }) });
    setUndo(before.roster.length > 0 && !isTeam(before, next) ? {
      text,
      whole: true,
      run: () => {
        // A league that is still on its way was chosen before this.
        lastSwitch.current++;
        setSwitching(null);
        if (teamBefore) applyTeam(teamBefore);
        // Unless another tab has saved something new.
        now();
        if (sameRoster(savedNow.current.roster, next.roster)) keep(savedBefore);
        show(before);
        rememberScoring(scoringBefore);
        // Who has started is about one week.
        set({ scoring: scoringBefore, week: weekBefore, example: exampleBefore });
        setCheckError(null);
        setUndo(null);
        setSaid("Your earlier roster is back.");
        setTurnTo(before.roster.length > 0 && !editing && !wide ? "lineup" : null);
      },
    } : null);
    setSaid(`${countPlayers(next.roster.length)} loaded from ${next.league.name}.`);
    if (!isSwitch) finishRoster();
  }

  /** Loads a team the visitor has chosen, with the spots and scoring of its league. */
  async function importTeam(user: SleeperUser, league: SleeperLeague, leagues: SleeperLeague[]) {
    const season = status.data!.season!;
    const loaded = await loadTeam(user, league);
    if (!stillHere()) return;
    lastSwitch.current++;
    setSwitching(null);
    remember(user, leagues);
    onLoaded({ ...loaded, user, league, season, at: Date.now() });
  }
  const onLoaded = useEffectEvent((next: Synced) => putTeam(next, `Replaced your roster with ${next.league.name}.`));

  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  /** With the arrow keys someone can pass several leagues. Only the last one counts. */
  const lastSwitch = useRef(0);
  async function switchLeague(league: SleeperLeague) {
    if (!synced) return;
    const turn = ++lastSwitch.current;
    setCheckError(null);
    if (league.league_id === synced.league.league_id) {
      setSwitching(null);
      return;
    }
    setSwitching(league.league_id);
    try {
      const loaded = await loadTeam(synced.user, league);
      if (turn === lastSwitch.current && stillHere()) onSwitched({ ...loaded, user: synced.user, league, season: synced.season, at: Date.now() });
    } catch (error) {
      // The team that was there still is.
      if (turn === lastSwitch.current) setCheckError(error instanceof Error ? error.message : "Sleeper didn't answer. Try again.");
    } finally {
      if (turn === lastSwitch.current) setSwitching(null);
    }
  }
  const onSwitched = useEffectEvent((next: Synced) => putTeam(next, `Switched to ${next.league.name}.`, true));
  const checkingNow = useRef(false);
  /** Reads the same team again. Only "replace" may put it in place of a roster that was changed here. */
  async function checkSleeper(how: "quietly" | "again" | "replace") {
    if (!synced || checkingNow.current) return;
    checkingNow.current = true;
    setChecking(true);
    try {
      const loaded: SleeperTeam = await loadTeam(synced.user, synced.league);
      if (stillHere()) takeTeam({ ...synced, ...loaded, at: Date.now() }, how);
      setCheckError(null);
    } catch (error) {
      // What was read earlier is still on screen, with its time.
      if (how !== "quietly") setCheckError(error instanceof Error ? error.message : "Sleeper didn't answer. Try again.");
    } finally {
      checkingNow.current = false;
      setChecking(false);
    }
  }
  const takeTeam = useEffectEvent((next: Synced, how: "quietly" | "again" | "replace") => {
    if (!synced || synced.league.league_id !== next.league.league_id) return;
    if (how === "replace") {
      putTeam(next, `Replaced your roster with ${next.league.name}.`);
      return;
    }
    const current = now();
    // It can have been changed while Sleeper answered, or be on screen from a link while another one is saved.
    if (!isTeam(current, synced) || !sameRoster(current.roster, savedNow.current.roster)) return;
    applyTeam(next);
    if (!sameRoster(current.roster, next.roster)) {
      change({ ...current, roster: next.roster });
      setUndo(null);
    }
    if (how === "again") setSaid("Checked Sleeper.");
  });

  // Someone who changes the lineup in Sleeper and comes back here sees it without asking.
  const onReturn = useEffectEvent(() => {
    if (inSync && document.visibilityState === "visible" && Date.now() - synced.at > RECHECK_AFTER) void checkSleeper("quietly");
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

  const isExample = get("example") !== null && roster.length > 0 && !sameRoster(roster, saved.roster);
  const foreign = roster.length > 0 && saved.roster.length > 0 && !sameRoster(roster, saved.roster);

  const sleeperForm = season ? <SleeperForm key={synced?.league.league_id} season={season} synced={synced} first={roster.length === 0} onImport={importTeam} /> : null;

  const spotsEditor = (
    <LineupSpots
      slots={slots}
      onStep={(slot, by) => {
        const current = now();
        const count = Math.min(slotInfo(slot).most, Math.max(0, current.slots[slot] + by));
        const next = { ...current.slots, [slot]: count };
        if (Object.values(next).every((n) => n === 0)) return;
        changeSpots(current, next);
        setSaid(`${count} ${slotInfo(slot).label}`);
      }}
      onReset={() => {
        changeSpots(now(), USUAL_SLOTS);
        setSaid(describeSlots(USUAL_SLOTS));
      }}
    />
  );

  // The last lineup, still on screen while the next one loads, belongs to another roster.
  const changes = inSync && fresh ? changesFor(fresh, synced) : null;
  let answer: ReactNode = null;
  if (roster.length === 0) {
    // The first step stands alone.
  } else if (lineup.data) {
    answer = (
      <div className={css.answer} aria-busy={lineup.isPlaceholderData}>
        {lineup.error && (
          <p className="callout">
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
            changes={changes && synced ? <SleeperChanges lineup={lineup.data} team={synced} changes={changes} /> : known ? <></> : undefined}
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
      <header className="head">
        <div>
          <h1>Set my lineup</h1>
          {roster.length === 0 && <p className="lede">Add your players once and get your best lineup every week, the close calls, and how this tool would have done with your team.</p>}
        </div>
        {roster.length > 0 && (
          <Settings
            status={status.data}
            week={week}
            scoring={scoring}
            onWeek={changeWeek}
            onScoring={(next) => { rememberScoring(next); set({ scoring: next }); }}
          />
        )}
      </header>
      <p role="status" className="sr-only">{said}</p>
      <WeekNotice
        status={status.data}
        week={week}
        unknown={unknown ? askedWeek : null}
        shown={fresh?.week}
        subject="lineup"
        onWeek={changeWeek}
      />
      {(foreign || isExample) && (
        <div className="callout">
          <p>
            {isExample ? "This is an example roster." : "This isn't the roster saved on this device."}{" "}
            {foreign ? "The saved one is kept until you change this one." : rosterOpen ? "Clear it to enter your own." : "Choose Edit roster to enter your own."}
          </p>
          {foreign && (
            <button
              type="button"
              className="button"
              onClick={() => {
                show({ ...saved, started: season && shownWeek ? readStarted(season, shownWeek, marksOf(saved)) : [] });
                // The link brought its own.
                set({ scoring: null });
                setUndo(null);
                setTurnTo("lineup");
                setSaid("Your saved roster is back.");
              }}
            >
              Show my saved roster
            </button>
          )}
        </div>
      )}
      {synced && roster.length > 0 && !foreign && !(isExample && !inSync) && (
        <SleeperBar
          synced={synced}
          leagues={leagues}
          inSync={inSync}
          checking={checking}
          switching={switching}
          error={checkError}
          onCheck={() => void checkSleeper(inSync ? "again" : "replace")}
          onSwitch={(league) => void switchLeague(league)}
          onEdit={rosterOpen ? undefined : editRoster}
        />
      )}
      {!rosterOpen && undo?.whole && <UndoLine undo={undo} />}
      {!rosterOpen && (!inSync || foreign) && (
        <div className={css.bar} data-tour={!rosterOpen ? "lineup-roster" : undefined}>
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
              onExample={example && (() => showExample(example))}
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

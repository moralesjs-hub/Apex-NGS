"""Builds the best legal lineup from a roster, and grades earlier lineups on that same roster.

The projections, availability and sentences are those of picks.py. Nothing is saved.

Past weeks are chosen without hindsight. A player the injury report ruled out (Out or Doubtful) is left out, because
that was known before kickoff. A player who sat out for any other reason stays a candidate and counts zero.
"""
from collections import Counter
from datetime import datetime
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from sqlalchemy.orm import Session

from src.db.models import FantasyProjection, FantasyWeek
from src.fantasy import picks
from src.fantasy.formula import HALF_LIFE
from src.fantasy.picks import Calendar, Candidate, Passers, Stored
from src.fantasy.scoring import fantasy_points

MAX_CALLS = 3
MAX_REASONS = 2
FLEX = ("RB", "WR", "TE")
SLOTS = ("QB", *FLEX, "FLEX", "SUPERFLEX")  # in the order they are shown
BENCH_ORDER = ("ok", "started", "bye", "out", "no_data")

Slots = Dict[str, int]
Placed = List[Tuple[str, Optional[Candidate]]]


class UnknownWeek(Exception):
    def __init__(self, week: int):
        super().__init__(f"There are no projections for week {week}.")


# Choosing

def fits(positions: Iterable[str], slots: Slots) -> bool:
    """Whether players at these positions can all start at once."""
    count = Counter(positions)
    spare = sum(max(0, count[position] - slots[position]) for position in FLEX)
    return max(0, count["QB"] - slots["QB"]) + max(0, spare - slots["FLEX"]) <= slots["SUPERFLEX"]


def choose(ranked: Iterable[Candidate], slots: Slots) -> List[Candidate]:
    """The best lineup, given the players from best to worst.

    Taking everyone who still fits is enough: a set of players that fits can always be extended with one from any
    larger set that fits, so an early choice never costs a better one later.
    """
    chosen: List[Candidate] = []
    for entry in ranked:
        if fits([other.player.position for other in (*chosen, entry)], slots):
            chosen.append(entry)
    return chosen


def arrange(chosen: Sequence[Candidate], slots: Slots) -> Placed:
    """Gives everyone a slot. The latest games go to FLEX, where more players can still replace someone."""
    def best_first(entries):
        return sorted(entries, key=lambda entry: -_value(entry))

    placed: Dict[str, List[Candidate]] = {}
    spare: Dict[str, List[Candidate]] = {}
    for position in ("QB", *FLEX):
        entries = [entry for entry in best_first(chosen) if entry.player.position == position]
        entries.sort(key=lambda entry: entry.game.kickoff)
        placed[position], spare[position] = entries[:slots[position]], entries[slots[position]:]
    flex = best_first(entry for position in FLEX for entry in spare[position])
    flex.sort(key=lambda entry: entry.game.kickoff)
    placed["FLEX"] = flex[:slots["FLEX"]]
    placed["SUPERFLEX"] = spare["QB"] + flex[slots["FLEX"]:]
    out: Placed = []
    for slot in SLOTS:
        entries = best_first(placed[slot])
        out += [(slot, entry) for entry in entries] + [(slot, None)] * (slots[slot] - len(entries))
    return out


def _value(entry: Candidate) -> float:
    return float("-inf") if entry.points is None else entry.points


def _ranked(able: Iterable[Candidate], season: int, scoring: str,
            value: Callable[[Candidate], float] = _value) -> List[Candidate]:
    """In the order of `make_pick`: players who have been playing first."""
    return sorted(able, key=lambda entry: (
        entry.idle is not None, -value(entry), -(picks._average(entry, season, scoring) or 0.0), entry.player.player_id,
    ))


# The players in one week

def _stand_in(entry: Candidate, stored: Stored, season: int, week: int, scoring: str) -> Optional[FantasyProjection]:
    """For a past week he sat out. Once a week is over, projections are only kept for players who took the field, so
    going without one would give away that he did not. His latest earlier projection takes its place."""
    # The formula learns from every game there is, also those before last season.
    past = [*stored.older.get(entry.player.player_id, []), *entry.past]
    if not past:
        return None  # nobody can be projected before his first game
    average = _average_before(entry, season, scoring, past)
    earlier = next((stored.projections[key] for number in range(week - 1, 0, -1)
                    if (key := (entry.player.player_id, number)) in stored.projections), None)
    without = earlier.points_without_lines if earlier else average
    with_lines = earlier is not None and earlier.points is not None
    no_lines = earlier.parts["no_lines"] if earlier else {}
    return FantasyProjection(
        player_id=entry.player.player_id, season=season, week=week, scoring=scoring, games=len(entry.season(season)),
        season_average=average, points=earlier.points if with_lines else without, points_without_lines=without,
        parts={"lines": earlier.parts["lines"] if with_lines else no_lines, "no_lines": no_lines},
    )


def _average_before(entry: Candidate, season: int, scoring: str, past: Sequence[FantasyWeek] = ()) -> float:
    """This season's average. Before his first game it is what the formula uses: all his games, the latest counting most."""
    average = picks._average(entry, season, scoring)
    if average is not None:
        return average
    if entry.projection:
        return entry.projection.season_average
    weights = [0.5 ** (age / HALF_LIFE) for age in reversed(range(len(past)))]
    points = [fantasy_points(row, scoring) for row in past]
    return sum(weight * value for weight, value in zip(weights, points)) / sum(weights)


def _load_passers(db: Session, stored: Stored, season: int, week: int) -> Passers:
    teams = {team for player_id, player in stored.players.items() if player.position == "QB"
             for team in (player.team, *(row.team for row in stored.rows[player_id] if row.season == season)) if team}
    return picks._passers(db, season, week, teams) if teams else {}


def _in_week(stored: Stored, calendar: Calendar, week: int, scoring: str, now: datetime, replay: bool,
             passers: Passers) -> Tuple[List[Candidate], bool]:
    """Everyone with status, idleness and points as known before the week, and whether the points use betting lines."""
    entries = picks._candidates(stored, calendar, week, replay)
    for entry in entries:
        if replay and entry.projection is None:
            entry.projection = _stand_in(entry, stored, calendar.season, week, scoring)
        picks._set_status(entry, now, calendar, replay, blind=True)
    able = [entry for entry in entries if entry.status == "ok"]
    for entry in able:
        picks._set_idle(entry, calendar, week, passers)
    with_lines = all(entry.projection.points is not None for entry in able)
    for entry in entries:
        if entry.status in ("ok", "started"):
            entry.points = picks._projected(entry, with_lines)
    return entries, with_lines


# The lineup

def _counted(entry: Candidate, calendar: Calendar, week: int, scoring: str, replay: bool) -> float:
    """What he adds to the total: the points he scored, or before that the projection as shown."""
    if entry.played:
        return fantasy_points(entry.played, scoring)
    if replay or entry.points is None or entry.team in calendar.statistics.get(week, set()):
        return 0.0  # his game is over and he was not in it, or there is nothing to go by
    return picks._round(entry.points)


def _calls(db: Session, placed: Placed, bench: Sequence[Candidate], locked: Set[str], slots: Slots, season: int,
           week: int, scoring: str, replay: bool, with_lines: bool, up_to_date: bool) -> List[dict]:
    """The closest decisions: a starter against the best player on the bench who could legally replace him."""
    chosen = [entry for _, entry in placed if entry]
    close = []
    for slot, starter in placed:
        if starter is None or starter.player.player_id in locked:
            continue
        others = [entry.player.position for entry in chosen if entry is not starter]
        rival = next((entry for entry in bench if fits([*others, entry.player.position], slots)), None)
        # Between someone who has been playing and someone who has not, the projections decided nothing.
        if rival and (rival.idle is None) == (starter.idle is None):
            close.append((starter.points - rival.points, slot, starter, rival))
    close = sorted(close, key=lambda call: call[0])[:MAX_CALLS]

    rates = picks._label_rates(db, scoring) if close else {}
    ranks: dict = {}
    calls = []
    for gap, slot, starter, rival in close:
        pair = [starter, rival]
        label = picks._label(pair)
        sat_out = replay and not (starter.played and rival.played)
        tested = not sat_out and picks._untested(pair, week, replay, up_to_date) is None
        chance = rates.get(label) if label and tested else None
        writer = picks.Writer(db, season, week, scoring, replay, with_lines, pair, ranks)
        if sat_out:  # "faced" and "played at home" would be wrong
            reasons = [writer.scoring_reason(starter, rival) or writer.projection(starter, rival)]
        else:
            reasons = writer.compare(starter, rival)[0][:MAX_REASONS]
        # Whether /pick for these two uses the same figures. It leaves lines out only if one of the two has none, and
        # in a past week it knows who sat out and does not look at who had been playing.
        comparable = (
            with_lines == all(entry.projection.points is not None for entry in pair)
            and all(entry.projection in db for entry in pair)  # stand-ins were never stored
            and not (replay and (sat_out or starter.idle or rival.idle))
        )
        calls.append({
            "slot": slot, "start": starter.player.player_id, "over": rival.player.player_id,
            # What a reader gets from the two projections, as in `would_change`.
            "gap": picks._round(round(starter.points, 1) - round(rival.points, 1)),
            "label": label, "chance": None if chance is None else round(chance), "reasons": reasons,
            "comparable": comparable,
        })
    return calls


def _names(entries: Sequence[Candidate]) -> str:
    return picks._list([entry.player.player_name for entry in entries])


def _idle_notes(ranked: Sequence[Candidate], chosen: Sequence[Candidate], locked: Sequence[Candidate],
                slots: Slots, replay: bool) -> List[str]:
    """Only about idle players who matter: those who start, and those whose projection alone would have been enough."""
    notes = []
    by_points = choose([*locked, *sorted(ranked, key=lambda entry: -entry.points)], slots)
    held_back = [entry for entry in by_points if entry.idle and entry not in chosen]
    if held_back:
        steady = "with a steadier job" if any(entry.lost_job for entry in held_back) else "who have been playing"
        text = picks._list([f"{entry.player.player_name} {entry.idle}" for entry in held_back])
        notes.append(f"{text}, so {'he ranks' if len(held_back) == 1 else 'they rank'} below players {steady}.")
    starting = [entry for entry in chosen if entry.idle]
    if starting:
        text = picks._list([f"{entry.player.player_name} {entry.idle}" for entry in starting])
        one = len(starting) == 1
        check = "" if replay else f", so check that {'he is' if one else 'they are'} playing"
        notes.append(f"{text}, but nobody else fits {'the slot' if one else 'those slots'}{check}.")
    return notes


def _empty_note(placed: Placed, week: int, replay: bool) -> Optional[str]:
    if not any(entry for _, entry in placed):
        return f"None of these players {'was available' if replay else 'can start'} in week {week}."
    empty = [slot.lower() if "FLEX" in slot else slot for slot in SLOTS if (slot, None) in placed]
    if not empty:
        return None
    many = len(empty) > 1 or sum(entry is None for _, entry in placed) > 1
    return f"Nobody else on this roster can fill the {picks._list(empty)} {'slots' if many else 'slot'}."


def _shown(entry: Candidate, season: int, scoring: str, replay: bool) -> dict:
    if replay and entry.status == "ok" and entry.played is None and entry.idle is None:
        entry.note = f"{entry.note}, did not play" if entry.note else "Did not play"
    return picks._describe(entry, season, scoring)


def build(db: Session, player_ids: Sequence[str], week: Optional[int], scoring: str, slots: Slots,
          started: Sequence[str], now: datetime) -> dict:
    with picks._loaded(db):
        projected = db.query(FantasyProjection.season, FantasyProjection.week).distinct().all()
        if not projected:
            raise picks.NotLoaded("There are no projections.")
        season = max(row.season for row in projected)
        calendar = Calendar.load(db, season)
        if week is None:
            week = _this_week(calendar, now)
        if (season, week) not in {tuple(row) for row in projected}:
            raise UnknownWeek(week)
        replay = calendar.is_replay(week, now)
        stored = picks._fetch(db, player_ids, season, week, scoring, every_week=replay, skip_unknown=True)
        passers = _load_passers(db, stored, season, week)
        entries, with_lines = _in_week(stored, calendar, week, scoring, now, replay, passers)

        # A past week is chosen from scratch, and a player whose game is still to come can be moved like anyone else.
        locked = [] if replay else [
            entry for entry in entries
            if entry.player.player_id in started and entry.game and (entry.played or entry.game.kickoff <= now)
        ]
        locked.sort(key=lambda entry: (-_value(entry), entry.player.player_id))
        ranked = _ranked((entry for entry in entries if entry.status == "ok"), season, scoring)
        chosen = choose([*locked, *ranked], slots)
        placed = arrange(chosen, slots)
        bench = [entry for entry in ranked if entry not in chosen]
        rest = _ranked((entry for entry in entries if entry.status != "ok" and entry not in chosen), season, scoring)
        rest.sort(key=lambda entry: BENCH_ORDER.index(entry.status))
        fixed = {entry.player.player_id for entry in locked}

        warning = None if replay else picks._data_warning(calendar, week, now, bool(ranked))
        calls = _calls(db, placed, bench, fixed, slots, season, week, scoring, replay, with_lines, warning is None)
        unknown = [entry for entry in locked if entry in chosen and not entry.played]
        waiting = [entry for entry in unknown if entry.team not in calendar.statistics.get(week, set())]
        absent = [entry for entry in unknown if entry not in waiting]
        misfits = [entry for entry in locked if entry not in chosen]
        notes = [
            _unknown_note(player_ids, stored),
            f"Week {week} is over, but its results are not loaded yet."
            if not replay and calendar.kicked_off(week, now - picks.GAME_LENGTH) else warning,
            f"{_names(misfits)} already started but {'does' if len(misfits) == 1 else 'do'} not fit in these slots."
            if misfits else None,
            *_idle_notes(ranked, chosen, locked, slots, replay),
            _empty_note(placed, week, replay),
            f"The total uses {'the projection' if len(waiting) == 1 else 'projections'} for {_names(waiting)} "
            "until results are loaded." if waiting else None,
            f"{_names(absent)} did not play, so the total counts zero for {'him' if len(absent) == 1 else 'them'}."
            if absent else None,
            _lines_note(ranked, replay) if not with_lines else None,
        ]
        return {
            "season": season, "week": week, "scoring": scoring, "upcoming": not replay,
            "starters": [
                {"slot": slot, "player": _shown(entry, season, scoring, replay) if entry else None,
                 "locked": entry is not None and entry.player.player_id in fixed,
                 # His game is over and he was not in it, so he adds nothing to the total.
                 "absent": entry is not None and (entry.played is None if replay else entry in absent)}
                for slot, entry in placed
            ],
            "bench": [_shown(entry, season, scoring, replay) for entry in [*bench, *rest]],
            "total": picks._round(sum(_counted(entry, calendar, week, scoring, replay) for entry in chosen), 2)
            if chosen else None,
            "calls": calls,
            "notice": _joined(notes),
        }


def _unknown_note(player_ids: Sequence[str], stored: Stored) -> Optional[str]:
    count = len(player_ids) - len(stored.players)
    if not count:
        return None
    return "One player isn't in our data and was left out." if count == 1 else (
        f"{count} players aren't in our data and were left out.")


def _lines_note(ranked: Sequence[Candidate], replay: bool) -> str:
    without = sum(entry.projection.points is None for entry in ranked)
    who = "all of these players" if without == len(ranked) else (
        "one of these players" if without == 1 else f"{without} of these players")
    text = f"There is no betting line {'' if replay else 'yet '}for {who}, so no projection here uses betting lines."
    return text if replay else f"{text} They can change once every line is posted."


def _joined(notes: Iterable[Optional[str]]) -> Optional[str]:
    # Without the double period after a name like "Deebo Samuel Sr.".
    return " ".join(note.replace("..", ".") for note in notes if note) or None


def _this_week(calendar: Calendar, now: datetime) -> int:
    """The same week as `picks.current_week`, without asking the database again."""
    if not calendar.games:
        raise picks.NotLoaded("There is no schedule.")
    return min((week for week, games in calendar.games.items() if any(game.kickoff > now for game in games)),
               default=max(calendar.games))


# The report card

def report_card(db: Session, player_ids: Sequence[str], scoring: str, slots: Slots, now: datetime) -> dict:
    """What this builder, the season average and hindsight would have scored with this roster in every finished week.

    All three choose from the same players, so only the ranking differs.
    """
    with picks._loaded(db):
        season = picks._latest_season(db)
        calendar = Calendar.load(db, season)
        finished = sorted(week for week in calendar.games if calendar.is_replay(week, now))
        last = max(finished, default=0)
        stored = picks._fetch(db, player_ids, season, last, scoring, every_week=True, skip_unknown=True)
        passers = _load_passers(db, stored, season, last)

    def scored(entry: Candidate) -> float:
        return fantasy_points(entry.played, scoring) if entry.played else 0.0

    def total(ranked: Sequence[Candidate]) -> float:
        return sum(map(scored, choose(ranked, slots)))

    weeks = []
    for week in finished:
        entries, _ = _in_week(stored, calendar, week, scoring, now, True, passers)
        able = [entry for entry in entries if entry.status == "ok"]
        if able:
            weeks.append({
                "week": week,
                "formula": total(_ranked(able, season, scoring)),
                "average": total(_ranked(able, season, scoring, lambda entry: _average_before(entry, season, scoring))),
                # An empty slot is better than someone who lost points.
                "best": total(sorted((entry for entry in able if scored(entry) > 0), key=scored, reverse=True)),
            })
    leads = [row["formula"] - row["average"] for row in weeks]
    lines = ("formula", "average", "best")
    return {
        "season": season, "scoring": scoring,
        "weeks": [{"week": row["week"], **{line: picks._round(row[line], 2) for line in lines}} for row in weeks],
        "totals": {
            **{line: picks._round(sum(row[line] for row in weeks), 2) for line in lines},
            "weeks": len(weeks),
            "ahead": sum(lead > picks.SAME for lead in leads),
            "behind": sum(lead < -picks.SAME for lead in leads),
            "level": sum(abs(lead) <= picks.SAME for lead in leads),
        } if weeks else None,
        "notice": _card_notice(calendar, finished, [row["week"] for row in weeks], now, _unknown_note(player_ids, stored)),
    }


def _card_notice(calendar: Calendar, finished: Sequence[int], shown: Sequence[int], now: datetime,
                 unknown: Optional[str]) -> Optional[str]:
    if not finished:
        return _joined([unknown, f"No week of the {calendar.season} season is finished yet."])
    if not shown:
        return _joined([unknown, "None of these players was available in a finished week."])
    late = calendar.overdue_before(max(calendar.games) + 1, now)
    left_out = [week for week in finished if week not in shown]
    return _joined([
        unknown,
        f"Results of {picks._weeks(late)} are missing, so {'that week is' if len(late) == 1 else 'those weeks are'} "
        "left out." if late else None,
        f"None of these players was available in {picks._weeks(left_out)}." if left_out else None,
        "Nobody had an average for this season before week 1, so earlier seasons stand in for it."
        if shown[0] == 1 else None,
    ])

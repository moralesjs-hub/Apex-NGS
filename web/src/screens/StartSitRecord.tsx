import { formatResults, LABELS, type GradedPick, type TrackRecord } from "../fantasy";
import { span } from "./StartSitPick";
import css from "./StartSit.module.css";

const percent = (value: number) => `${Math.round(value)}%`;
/** The two rules can be less than a point apart, which whole numbers would hide or double. */
const exact = (value: number) => `${value.toFixed(1)}%`;
const count = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;

interface Props { record: TrackRecord; season: number | null | undefined; week: number | null | undefined }

/** When the first of this site's own picks gets a grade. */
export function firstGrade({ picks, waiting }: TrackRecord, season: Props["season"], week: Props["week"]): string {
  const open = picks.filter((p) => p.right === null && p.season === season && (!week || p.week >= week)).map((p) => p.week);
  const first = open.length > 0 ? Math.min(...open) : week;
  const when = first ? `once week ${first} is over and the data is updated` : "once a week with picks is over and the data is updated";
  return waiting > 0
    ? `No picks from this site have been graded yet. ${count(waiting, "pick")} ${waiting === 1 ? "is" : "are"} waiting, and the first will be graded ${when}.`
    : `No picks from this site have been graded yet. The first will be graded ${when}.`;
}

export function StartSitRecord({ record, season, week }: Props) {
  const rates = LABELS.flatMap((label) => {
    const rate = record.accuracy.labels[label];
    return rate === null || rate === undefined ? [] : [`${label} ${percent(rate)}`];
  });
  const { accuracy: a, graded, formula_right, average_right, waiting, picks } = record;
  return (
    <details className={`panel ${css.record}`}>
      <summary>How often is this right?</summary>
      <div className={css.recordBody}>
        <section aria-labelledby="record-tests">
          <h3 id="record-tests">In tests</h3>
          <p>
            We ran the formula on games from the {span(a.seasons)} and checked how often its choice outscored the other player. Past
            results don't guarantee this week's.
          </p>
          <table className={css.tests}>
            <thead><tr><td /><th scope="col">This formula</th><th scope="col">Starting the higher average</th></tr></thead>
            <tbody>
              <tr>
                <th scope="row">All pairs <span className="muted">{a.pairs.toLocaleString()} tested</span></th>
                <td>{exact(a.formula)}</td><td>{exact(a.average)}</td>
              </tr>
              <tr>
                <th scope="row">
                  Close calls <span className="muted">Averages within 3 points, {a.close_pairs.toLocaleString()} tested</span>
                </th>
                <td>{exact(a.formula_close)}</td><td>{exact(a.average_close)}</td>
              </tr>
            </tbody>
          </table>
          {rates.length > 0 && <p>Right by label: {rates.join(", ")}.</p>}
        </section>
        <section aria-labelledby="record-site">
          <h3 id="record-site">Picks made here</h3>
          {graded === 0 ? (
            <p>{firstGrade(record, season, week)}</p>
          ) : (
            <p>
              {count(graded, "pick")} graded so far, each against the runner-up. The formula was right on {formula_right}, and starting the higher average would have been
              right on {average_right}.{waiting > 0 && ` ${waiting} more ${waiting === 1 ? "is" : "are"} waiting for games to finish.`}
            </p>
          )}
          {graded > 0 && (
            <ul className={css.graded}>
              {picks.filter((p) => p.right !== null).map((p, i) => <Graded key={i} pick={p} />)}
            </ul>
          )}
        </section>
      </div>
    </details>
  );
}

function Graded({ pick: p }: { pick: GradedPick }) {
  return (
    <li>
      <span>{p.pick} over {p.over}</span>
      <b>{p.right ? "Right" : "Wrong"}</b>
      <span className="muted">
        Week {p.week}, {p.season}. {p.label}.
        {p.pick_points !== null && p.over_points !== null && ` ${formatResults(p.pick_points, p.over_points).join(" to ")}.`}
      </span>
    </li>
  );
}

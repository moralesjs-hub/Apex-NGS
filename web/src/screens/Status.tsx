import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { request, useQuarterbacks, useReceivers, useSeasons, useStatsWeek, useStatus } from "../api";
import { localTime, useFantasyStatus } from "../fantasy";
import { useSeason } from "../state";
import { DevHint } from "../ui/Message";
import css from "./Status.module.css";

const HEALTH_TIMEOUT_MS = 5_000;

export function Status() {
  const season = useSeason();
  const week = useStatsWeek();
  const seasons = useSeasons();
  const fantasy = useFantasyStatus();
  const receivers = useReceivers(season);
  const quarterbacks = useQuarterbacks(season);
  const { default: newest, in_progress: playing, updated_at: updated } = seasons.data ?? {};

  return (
    <>
      <header>
        <h1>Data status</h1>
        <p className="lede">How current the numbers on this site are.</p>
      </header>

      <dl className={`panel ${css.list}`}>
        <Row label="Player stats">
          <Updated at={updated} />
          {week !== null && (
            <p className="muted">
              {season}, through week {week}{season === newest && playing && ". Some games of that week are still to come"}.
            </p>
          )}
        </Row>
        <Row label="Fantasy projections">
          {fantasy.isPending ? "Loading" : fantasy.isError && !fantasy.data ? "Couldn't be loaded" : <Updated at={fantasy.data?.updated_at} />}
        </Row>
        <Row label={`Receivers and tight ends in ${season}`}>{count(receivers)}</Row>
        <Row label={`Quarterbacks in ${season}`}>{count(quarterbacks)}</Row>
        <Row label="Seasons">{seasons.data?.seasons.join(", ")}</Row>
      </dl>

      <details className={css.technical}>
        <summary>Technical details</summary>
        <Technical />
      </details>
    </>
  );
}

function Updated({ at }: { at: string | null | undefined }) {
  return at ? <>Updated <time dateTime={at}>{localTime(at)}</time></> : <>Not known</>;
}

/** For whoever runs the site. */
function Technical() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => request<{ status: string }>("/health", {}, HEALTH_TIMEOUT_MS),
    staleTime: 0,
    retry: false,
  });
  const status = useStatus();
  const checking = health.isFetching || status.isFetching;
  const checkedAt = Math.max(health.dataUpdatedAt, health.errorUpdatedAt);
  const s = status.data;

  return (
    <div className="panel">
      <dl>
        <Row label="API">
          {health.isError ? <>Not reachable. {health.error.message}</> : health.isPending ? "Checking" : "Reachable"}
        </Row>
        {s ? (
          <>
            <Row label="Gemini key">
              {s.gemini_configured ? "Set" : (
                <>
                  Not set
                  <p className="muted">
                    Reports are written by built-in rules, and search is off.
                    <DevHint>Add <code>GEMINI_API_KEY</code> to <code>.env</code> and restart the API.</DevHint>
                  </p>
                </>
              )}
            </Row>
            <Row label="Searchable reports">
              <ul className={css.seasons}>
                {s.seasons.map((year) => <li key={year}>{s.indexed_dossiers[String(year)] ?? 0} from {year}</li>)}
              </ul>
            </Row>
            <Row label="Writing model">{s.primary_model}</Row>
            <Row label="Fallback writing model">{s.fallback_model}</Row>
            <Row label="Embedding model">gemini-embedding-001, 768 dimensions</Row>
          </>
        ) : (
          <Row label="AI features">{status.isError ? `Couldn't be loaded. ${status.error.message}` : "Checking"}</Row>
        )}
        <Row label="API docs"><a className={css.link} href="/docs">Open the API docs</a></Row>
      </dl>
      <div className={`row ${css.again}`}>
        <button type="button" className="button" disabled={checking} onClick={() => { void health.refetch(); void status.refetch(); }}>
          Check again
        </button>
        {checkedAt > 0 && (
          <span className="muted" role="status">
            {checking ? "Checking" : `Last checked at ${new Date(checkedAt).toLocaleTimeString()}`}
          </span>
        )}
      </div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className={css.row}><dt>{label}</dt><dd>{children}</dd></div>;
}

/** The previous season's list stays cached during a switch, but its count would be wrong under the new year. */
function count(query: { data: unknown[] | undefined; isError: boolean; isPlaceholderData: boolean }) {
  if (query.isError && !query.data) return "Couldn't be loaded";
  return query.data && !query.isPlaceholderData ? query.data.length : "Loading";
}

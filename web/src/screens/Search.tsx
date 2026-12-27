import { keepPreviousData, useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import {
  ApiError, postJson, useQuarterbacks, useReceivers, useStatus,
  type SearchMatch, type SearchResponse,
} from "../api";
import { useSeason, useUrlState } from "../state";
import { DevHint, Message } from "../ui/Message";
import { Prose } from "../ui/Prose";
import { ScreenLink } from "../ui/ScreenLink";
import css from "./Search.module.css";

const PRESETS = [
  { label: "Vertical burner", query: "Explosive vertical burner who beats press coverage" },
  { label: "Elite slot separator", query: "High-volume slot technician with elite separation" },
  { label: "Quick-trigger quarterback", query: "Quick-trigger quarterback immune to blitz pressure" },
  { label: "Deep-ball gunslinger", query: "Aggressive downfield passer who holds the ball in the pocket" },
];

const LIMIT = 6;
const SEARCH_TIMEOUT_MS = 30_000;
const INDEX_TIMEOUT_MS = 180_000;
const INDEX_KEY = ["batch-index"];

const reports = (n: number) => `${n} ${n === 1 ? "report" : "reports"}`;

export function Search() {
  const season = useSeason();
  const { get, set } = useUrlState();
  const query = (get("q") ?? "").trim();
  const status = useStatus();
  const client = useQueryClient();

  const canIndex = status.data?.can_index === true;
  const hasKey = status.data?.gemini_configured === true;
  const off = status.data !== undefined && !hasKey;
  // Not every season has reports. Without any for the one on screen, search the newest that has some.
  const counts = status.data?.indexed_dossiers ?? {};
  const withReports = Object.keys(counts).map(Number).filter((year) => counts[String(year)]);
  const searched = withReports.includes(season) ? season : Math.max(...withReports, 0);
  const indexed = counts[String(searched)] ?? 0;

  const search = useQuery({
    queryKey: ["search", query, searched],
    queryFn: () =>
      postJson<SearchResponse>("/api/analytics/semantic-search", { query, limit: LIMIT, season: searched }, SEARCH_TIMEOUT_MS),
    enabled: hasKey && indexed > 0 && query !== "",
    placeholderData: keepPreviousData,
    // Each try can take 30 seconds and uses Gemini quota, so the user decides whether to repeat it.
    retry: false,
  });

  const index = useMutation({
    mutationKey: INDEX_KEY,
    mutationFn: (year: number) =>
      postJson<{ indexed_count: number }>(`/api/scout/batch-index?season=${year}`, undefined, INDEX_TIMEOUT_MS),
    // Also after a failure: players finished before it are kept.
    onSettled: () =>
      Promise.all(["status", "search", "dossier"].map((key) => client.invalidateQueries({ queryKey: [key] }))),
  });
  const indexing = useIsMutating({ mutationKey: INDEX_KEY }) > 0;

  const run = (text: string) => {
    const next = text.trim();
    if (next === query) {
      if (search.isEnabled) void search.refetch();
    } else set({ q: next });
  };

  return (
    <div className={css.screen}>
      <header>
        <h1>Search scouting reports</h1>
        {!off && <p className="lede">Describe a kind of player in your own words to find reports with a similar meaning.</p>}
      </header>

      {hasKey && (
        <section className={`panel ${css.controls}`} aria-label="Search controls">
          <SearchForm query={query} busy={search.isFetching} onSubmit={run} />
          <div className={css.presets} role="group" aria-label="Example searches">
            {PRESETS.map((p) => (
              <button key={p.label} type="button" className="button" aria-pressed={p.query === query} onClick={() => run(p.query)}>
                {p.label}
              </button>
            ))}
          </div>
          {canIndex && (
            <div className={css.index}>
              <p className="muted" id="index-help">
                Indexing makes the 6 most-targeted receivers and the 4 highest-rated quarterbacks of {season} searchable. It
                replaces any report already saved for them.
              </p>
              <button
                type="button" className="button" aria-describedby="index-help"
                disabled={indexing} data-busy={indexing || undefined}
                onClick={() => index.mutate(season)}
              >
                {indexing ? "Indexing players" : "Index top players"}
              </button>
            </div>
          )}
          <div role="status" className={css.outcome}>
            {indexing ? (
              <p>Indexing players. This can take up to 3 minutes.</p>
            ) : index.isSuccess ? (
              <p>
                {index.data.indexed_count > 0
                  ? `Indexed ${index.data.indexed_count} ${index.data.indexed_count === 1 ? "player" : "players"} for ${index.variables}.`
                  : `No players were indexed for ${index.variables}. Check that GEMINI_API_KEY is valid and has quota left.`}
              </p>
            ) : index.isError ? (
              <p className={css.error}>
                Indexing did not finish. {index.error.message}
                {index.error instanceof ApiError && index.error.status === 0 && " Players finished before then are kept."}
              </p>
            ) : null}
          </div>
        </section>
      )}

      {hasKey && indexed > 0 && searched !== season && (
        <p>No {season} reports yet, so this searches the {indexed === 1 ? "only one" : indexed} from {searched}.</p>
      )}
      {status.isPending ? (
        <Message title="Loading" busy />
      ) : !status.data ? (
        <Message title="Search didn't load" onRetry={() => void status.refetch()}>{status.error?.message}</Message>
      ) : !hasKey ? (
        <Message title="Search is off right now.">
          You can still look players up by name in <ScreenLink path="/receivers">Receivers</ScreenLink> and <ScreenLink path="/quarterbacks">Quarterbacks</ScreenLink>.
          <DevHint>To turn it on, add <code>GEMINI_API_KEY</code> to <code>.env</code> and restart the API.</DevHint>
        </Message>
      ) : indexed === 0 ? (
        !indexing && (
          <Message title="No reports to search yet">
            {canIndex ? (
              <>
                Use “Index top players” above to add the first ones{query && ", and your search will run"}. Reports you write
                on a player’s screen are added too.
              </>
            ) : (
              "Write a scouting report on a player’s screen, and you can find it here."
            )}
          </Message>
        )
      ) : query === "" ? (
        searched === season && <p className="muted">{reports(indexed)} from {season} ready to search.</p>
      ) : (
        <>
          {search.isError ? (
            // 400 means that Gemini gave no answer, and the API words it for developers.
            search.error instanceof ApiError && search.error.status === 400 ? (
              <Message title="The search didn't work" onRetry={() => void search.refetch()}>
                Try again in a minute.
                <DevHint>Gemini gave no answer. Check that the key is valid and has quota left.</DevHint>
              </Message>
            ) : (
              <Message title={search.error.message} onRetry={() => void search.refetch()}>The search didn't finish.</Message>
            )
          ) : (
            !search.data && <Message title="Searching" busy />
          )}
          {/* Results from an earlier try stay when a repeat fails. */}
          {search.data && <Results data={search.data} season={searched} stale={search.isPlaceholderData} />}
        </>
      )}
    </div>
  );
}

interface FormProps { query: string; busy: boolean; onSubmit: (text: string) => void }

function SearchForm({ query, busy, onSubmit }: FormProps) {
  const [text, setText] = useState(query);
  // Follow the URL when an example or the back button changes it. A key would do it too, but would drop focus.
  const [shown, setShown] = useState(query);
  if (query !== shown) {
    setShown(query);
    setText(query);
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) onSubmit(text);
  };
  return (
    <form role="search" className={css.form} onSubmit={submit}>
      <label htmlFor="report-search">Kind of player</label>
      <input
        id="report-search" type="search" className="input" value={text} autoComplete="off"
        placeholder="For example, a deep receiver who beats man coverage" onChange={(e) => setText(e.target.value)}
      />
      <button type="submit" className="button primary">{busy ? "Searching" : "Search"}</button>
    </form>
  );
}

interface Destination { name: string; path: string; extra: Record<string, string> }

function Results({ data, season, stale }: { data: SearchResponse; season: number; stale: boolean }) {
  const receivers = useReceivers(season).data;
  const quarterbacks = useQuarterbacks(season).data;
  const onScreen = useSeason();
  // The player may have no figures in the season on screen, so open the one the report is about.
  const inSeason: Record<string, string> = season === onScreen ? {} : { season: String(season) };

  const screenFor = (id: string): Destination | null => {
    if (receivers?.some((p) => p.player_id === id)) return { name: "Receivers", path: "/receivers", extra: { ...inSeason, wr: id } };
    if (quarterbacks?.some((p) => p.player_id === id)) return { name: "Quarterbacks", path: "/quarterbacks", extra: { ...inSeason, qb: id } };
    return null;
  };

  if (data.results.length === 0 && !stale)
    return <Message title="No matches">Searched {reports(data.total_indexed)} from {season}. Try describing the player another way.</Message>;

  return (
    <section className={css.results} aria-label="Results" aria-busy={stale}>
      <p className="muted" role="status">
        {stale ? "Searching" : `Searched ${reports(data.total_indexed)} from ${season}. A match of 1 means the same meaning, 0 means unrelated.`}
      </p>
      <ol className={`panel ${css.list}`} data-stale={stale || undefined}>
        {data.results.map((m) => <Result key={`${m.player_id} ${m.season}`} match={m} screen={screenFor(m.player_id)} />)}
      </ol>
    </section>
  );
}

function Result({ match, screen }: { match: SearchMatch; screen: Destination | null }) {
  const share = Math.min(Math.max(match.similarity_score, 0), 1);
  return (
    <li className={css.result}>
      <div className={css.who}>
        <h2>{match.player_name}</h2>
        <div>
          <p>{match.similarity_score.toFixed(2)} match</p>
          <div className={css.bar} aria-hidden="true"><div style={{ width: `${share * 100}%` }} /></div>
        </div>
        {screen && (
          <ScreenLink className={css.open} path={screen.path} extra={screen.extra}>
            Open in {screen.name}<span className="sr-only">: {match.player_name}</span>
          </ScreenLink>
        )}
      </div>
      <Prose text={match.dossier} level={3} lines={6} about={`the report on ${match.player_name}`} />
    </li>
  );
}

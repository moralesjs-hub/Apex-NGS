import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { request, useQuarterbacks, useReceivers, useSeasons, useStatus } from "../api";
import { useSeason } from "../state";
import { Message } from "../ui/Message";
import css from "./Status.module.css";

const HEALTH_TIMEOUT_MS = 5_000;

export function Status() {
  const season = useSeason();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => request<{ status: string }>("/health", {}, HEALTH_TIMEOUT_MS),
    staleTime: 0,
    retry: false,
  });
  const status = useStatus();
  const seasons = useSeasons();
  const receivers = useReceivers(season);
  const quarterbacks = useQuarterbacks(season);

  const all = [health, status, seasons, receivers, quarterbacks];
  const checking = all.some((q) => q.isFetching);
  const checkedAt = Math.max(health.dataUpdatedAt, health.errorUpdatedAt);
  const s = status.data;

  return (
    <>
      <header className={css.head}>
        <div>
          <h1>Status</h1>
          <p className="lede">What is running, loaded and configured.</p>
        </div>
        <div className="row">
          {checkedAt > 0 && (
            <span className="muted" role="status">
              {checking ? "Checking" : `Last checked at ${new Date(checkedAt).toLocaleTimeString()}`}
            </span>
          )}
          <button type="button" className="button" disabled={checking} onClick={() => all.forEach((q) => void q.refetch())}>
            Check again
          </button>
        </div>
      </header>

      <dl className={`panel ${css.list}`}>
        <Row label="API">
          {health.isError ? <>Not reachable. {health.error.message}</> : health.isPending ? "Checking" : "Reachable"}
        </Row>
        <Row label={`Receivers in ${season}`}>{count(receivers)}</Row>
        <Row label={`Quarterbacks in ${season}`}>{count(quarterbacks)}</Row>
        {s && (
          <>
            <Row label="Loaded seasons">{s.seasons.join(", ") || "None"}</Row>
            <Row label="Searchable reports">
              <ul className={css.seasons}>
                {s.seasons.map((year) => <li key={year}>{s.indexed_dossiers[String(year)] ?? 0} from {year}</li>)}
              </ul>
            </Row>
            <Row label="Gemini key">
              {s.gemini_configured ? "Set" : (
                <>
                  Not set
                  <p className="muted">
                    Reports are written by built-in rules, and search is off. Add <code>GEMINI_API_KEY</code> to{" "}
                    <code>.env</code> and restart the API.
                  </p>
                </>
              )}
            </Row>
            <Row label="Writing model">{s.primary_model}</Row>
            <Row label="Fallback writing model">{s.fallback_model}</Row>
          </>
        )}
        <Row label="Embedding model">gemini-embedding-001, 768 dimensions</Row>
        <Row label="API docs"><a className={css.link} href="/docs">Open the API docs</a></Row>
      </dl>

      {!s && (status.isError ? (
        <Message title={status.error.message} onRetry={() => void status.refetch()}>
          Seasons, reports and models could not be loaded.
        </Message>
      ) : (
        <Message title="Loading seasons, reports and models" busy />
      ))}
    </>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className={css.row}><dt>{label}</dt><dd>{children}</dd></div>;
}

/** The previous season's list stays cached during a switch, but its count would be wrong under the new year. */
function count(query: { data: unknown[] | undefined; isError: boolean; isPlaceholderData: boolean }) {
  if (query.isError && !query.data) return "Could not be loaded";
  return query.data && !query.isPlaceholderData ? query.data.length : "Loading";
}

import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, postJson, request, useStatus, writeDossierKey, type GeneratedDossier, type Player, type SavedDossier } from "../api";
import css from "./Dossier.module.css";
import { Message } from "./Message";
import { PdfExport } from "./PdfExport";
import { Prose } from "./Prose";

export interface DossierProps { player: Player; kind: "receiver" | "qb"; season: number }

const WRITE_TIMEOUT_MS = 90_000;

/** Remounts per player and season, so nothing from one player can show under another. */
export function Dossier(props: DossierProps) {
  return <Report key={`${props.kind} ${props.player.player_id} ${props.season}`} {...props} />;
}

function Report({ player, kind, season }: DossierProps) {
  const id = player.player_id;
  const client = useQueryClient();
  const status = useStatus();
  const savedKey = ["dossier", id, season];
  const writeKey = writeDossierKey(kind, id, season);

  const saved = useQuery({
    queryKey: savedKey,
    queryFn: () => request<SavedDossier>(`/api/scout/dossier/${encodeURIComponent(id)}?season=${season}`),
  });

  const { mutate } = useMutation({
    mutationKey: writeKey,
    mutationFn: () =>
      postJson<GeneratedDossier>(`/api/scout/${kind}/${encodeURIComponent(id)}?season=${season}`, undefined, WRITE_TIMEOUT_MS),
    onSuccess: async ({ dossier, indexed, can_rewrite }) => {
      // A slower read of the old report must not overwrite the new one.
      await client.cancelQueries({ queryKey: savedKey });
      client.setQueryData<SavedDossier>(savedKey, { player_id: id, season, dossier, indexed, can_rewrite });
      void client.invalidateQueries({ queryKey: ["status"] });
      void client.invalidateQueries({ queryKey: ["search"] });
    },
  });
  // Read from the shared cache, so coming back to a player still shows the writing in progress.
  const write = useMutationState({
    filters: { mutationKey: writeKey, exact: true },
    select: (m) => ({ status: m.state.status, error: m.state.error }),
  }).at(-1);
  const writing = write?.status === "pending";

  const text = saved.data?.dossier;

  return (
    <section className={css.dossier} aria-label={`Scouting report for ${player.player_name}`}>
      {saved.isPending ? (
        <Message title="Loading the saved report" busy />
      ) : saved.isError && !saved.data ? (
        <Message title={saved.error.message} onRetry={() => void saved.refetch()}>The saved report could not be loaded.</Message>
      ) : text ? (
        <>
          {/* The page has a title already. */}
          <Prose text={text.replace(/^### Tactical Scouting Dossier:.*\n+/, "")} level={4} lines={12} about="the scouting report" />
          {!saved.data.indexed && !writing && <p className={css.note}>{notSearchable(status.data?.ai_configured, saved.data.can_rewrite)}</p>}
        </>
      ) : (
        !writing && <p className="muted">No report has been written for {season} yet.</p>
      )}

      <div role="status">
        {writing && <p className="muted">Writing the report. This can take up to 90 seconds.</p>}
      </div>
      {write?.status === "error" && (
        <p role="alert" className="error">
          The report was not received. {write.error?.message}
          {write.error instanceof ApiError && write.error.status === 0 && " If the API finishes it later, it will be saved."}
        </p>
      )}

      <div className="row">
        {saved.data && (writing || saved.data.can_rewrite) && (
          <button type="button" className="button" disabled={writing} onClick={() => mutate()}>
            {writing ? "Writing" : text ? "Write again" : "Write scouting report"}
          </button>
        )}
        {kind === "receiver" && <PdfExport playerId={id} season={season} />}
      </div>
    </section>
  );
}

function notSearchable(aiConfigured: boolean | undefined, canRewrite: boolean) {
  if (aiConfigured === false)
    return "Saved, but not searchable, because AI is off on this site. Reports are then written by built-in rules.";
  if (aiConfigured)
    return `Saved, but not searchable, because it could not be added to the search index.${canRewrite ? " Write it again to retry." : ""}`;
  return "Saved, but not searchable.";
}

import { useIsMutating, useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import { downloadPdf, writeDossierKey } from "../api";
import css from "./PdfExport.module.css";

interface Props { playerId: string; season: number }

/** Not a plain link, because then a refusal would replace the whole app with the server's raw answer. */
export function PdfExport({ playerId, season }: Props) {
  const client = useQueryClient();
  const exportKey = ["export-pdf", playerId, season];
  const writeKey = writeDossierKey("receiver", playerId, season);

  const { mutate } = useMutation({
    mutationKey: exportKey,
    mutationFn: () => downloadPdf(playerId, season),
    // An export writes and saves a report when there is none. It can also have done so before it failed.
    onSettled: () => {
      for (const queryKey of [["dossier", playerId, season], ["status"], ["search"]]) void client.invalidateQueries({ queryKey });
    },
  });
  // Read from the shared cache, so coming back to a player still shows the export in progress.
  const last = useMutationState({
    filters: { mutationKey: exportKey, exact: true },
    select: (m) => ({ status: m.state.status, error: m.state.error }),
  }).at(-1);
  const exporting = last?.status === "pending";
  // Exporting now would write the same report a second time, and each one is paid for.
  const writing = useIsMutating({ mutationKey: writeKey, exact: true }) > 0;

  // Asks the cache itself, because a double click is faster than the next render.
  const start = () => {
    if ([exportKey, writeKey].every((mutationKey) => client.isMutating({ mutationKey, exact: true }) === 0)) mutate();
  };

  return (
    <div className={css.export}>
      {/* `disabled` would take the keyboard focus away. */}
      <button type="button" className="button" aria-disabled={exporting || writing} onClick={start}>
        {exporting ? "Preparing PDF" : writing ? "Writing the report" : "Export PDF report"}
      </button>
      <span role="status" className="sr-only">{exporting && "Preparing the PDF. This can take up to 2 minutes."}</span>
      {last?.status === "error" && <p role="alert" className={css.error}>The PDF was not made. {last.error?.message}</p>}
    </div>
  );
}

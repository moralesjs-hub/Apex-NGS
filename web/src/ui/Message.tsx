import type { ReactNode } from "react";

interface Props { title: string; children?: ReactNode; busy?: boolean; onRetry?: () => void }

/** Loading, empty and error states. Say what happened, then what to do. */
export function Message({ title, children, busy, onRetry }: Props) {
  return (
    <div className="message" role={busy ? "status" : "alert"} aria-busy={busy}>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {onRetry && <button type="button" className="button" onClick={onRetry}>Try again</button>}
    </div>
  );
}

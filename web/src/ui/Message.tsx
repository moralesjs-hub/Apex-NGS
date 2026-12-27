import type { ReactNode } from "react";

/** How to fix it, for whoever runs the site on their own machine. Visitors never see it. The README has it too. */
export const DevHint = ({ children }: { children: ReactNode }) => (import.meta.env.DEV ? <> {children}</> : null);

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

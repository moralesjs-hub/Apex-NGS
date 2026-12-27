import type { ReactNode } from "react";

interface Props { label: ReactNode; value: string; note?: string }

/** One labelled figure. Put several inside <dl className="stats">. */
export function Stat({ label, value, note }: Props) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>{value}{note && <small>{note}</small>}</dd>
    </div>
  );
}

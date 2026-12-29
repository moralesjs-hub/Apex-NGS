import { POSITION_GROUPS } from "../positions";
import css from "./PositionNav.module.css";
import { ScreenLink } from "./ScreenLink";

/** Goes between the positions, in their groups. `own` is what each page last had in its address. */
export function PositionNav({ own }: { own: Record<string, Record<string, string>> }) {
  return (
    <nav className={css.root} aria-label="Positions" data-tour="position-nav">
      {POSITION_GROUPS.map((group) => (
        <div key={group.label} className={css.group} role="group" aria-label={group.label}>
          <span className={css.label} aria-hidden="true">{group.label}</span>
          {group.positions.map((p) => (
            <ScreenLink key={p.path} path={p.path} extra={own[p.path]} state={{ chosen: true }} aria-label={`${p.short}, ${p.label.toLowerCase()}`} title={p.label}>
              {p.short}
            </ScreenLink>
          ))}
        </div>
      ))}
    </nav>
  );
}

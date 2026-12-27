import css from "./OddsBar.module.css";
import type { Odds } from "./types";
import { oddsText } from "./words";

/** How the throw can end, as one bar: yellow for the offense, blue for the defense. `rest` leaves out the name of the first part, where it is said above. */
export function OddsBar({ odds, rest = false }: { odds: Odds; rest?: boolean }) {
  const text = oddsText(odds);
  return (
    <div className={css.odds}>
      <div className={css.bar} aria-hidden="true">
        <i style={{ flexGrow: odds.caught }} /><i style={{ flexGrow: odds.incomplete }} /><i style={{ flexGrow: odds.picked }} />
      </div>
      <p data-rest={rest || undefined}>
        {!rest && <span data-part="caught">{text.caught} caught</span>}
        <span data-part="incomplete">{text.incomplete} incomplete</span>
        <span data-part="picked">{text.picked} picked</span>
      </p>
    </div>
  );
}

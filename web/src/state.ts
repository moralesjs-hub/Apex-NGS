import { createContext, useCallback, useContext, useState } from "react";
import { UNSAFE_NavigationContext, useLocation, useNavigate, useSearchParams, type Location } from "react-router";
import { POSITIONS } from "./positions";

/** The season on screen. App only renders screens once it is known. */
export const SeasonContext = createContext<number | null>(null);

export function useSeason(): number {
  const season = useContext(SeasonContext);
  if (season === null) throw new Error("useSeason must be used inside a screen");
  return season;
}

/** What a link to another screen keeps. */
const CARRIED = ["season", "wr", "qb"];

/** Returns a function that reads the real address. The other hooks only know the screen that is up, which lags behind while the next one downloads. */
export function useAddressNow(): () => Location {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  // The router's history has the address, but the router's types hide it here.
  return useCallback(() => (navigator as typeof navigator & { location: Location }).location, [navigator]);
}

/**
 * Screen state lives in the URL, so any view can be bookmarked or sent.
 * Shared keys: `season`, `wr` and `qb` (selected player ids). Those three follow the user between screens.
 *
 * After a menu click the address changes at once, but the old screen stays up until the next one has downloaded.
 * What it still writes must not undo the click: shared keys go to the next screen, and its own are dropped.
 *
 * A write replaces the current history step. With `push` it adds one, so Back undoes it. That is for a pick the visitor makes,
 * never for typing, settings or automatic writes. On the way to another screen it still replaces: the click was the step.
 */
export function useUrlState() {
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const addressNow = useAddressNow();
  const set = useCallback(
    (changes: Record<string, string | number | null>, { push = false } = {}) => {
      const { pathname, search } = addressNow();
      const leaving = pathname !== location.pathname;
      const writes = Object.entries(changes).filter(([key]) => !leaving || CARRIED.includes(key));
      if (writes.length === 0) return;
      const next = new URLSearchParams(search);
      for (const [key, value] of writes) {
        if (value === null || value === "") next.delete(key);
        else next.set(key, String(value));
      }
      void navigate({ pathname, search: next.toString() }, { replace: !push || leaving, preventScrollReset: true });
    },
    // The whole location, so an effect that writes runs again when a visitor turns back to the screen they were leaving.
    [navigate, addressNow, location],
  );
  return { get: (key: string) => params.get(key), set };
}

/** Keys that only their own screen understands. Its menu link brings them back; links to other screens never hold them. */
const OWN: Record<string, string[]> = {
  ...Object.fromEntries(POSITIONS.filter((p) => p.urlKey === "player").map((p) => [p.path, ["player"]])),
  "/teams": ["team"],
  "/this-week": ["week", "team"],
  "/history": ["team", "player", "stat", "year", "vs"],
  "/simulator": ["play", "route", "depth", "side", "cover", "rush", "pressure", "time", "round"],
  "/start-sit": ["p", "week", "scoring"],
  "/lineup": ["roster", "slots", "started", "week", "scoring", "example"],
};

/** What each screen in OWN last had in its URL, for its menu link. Lasts until the page is reloaded. */
export function useOwnParams(path: string): Record<string, Record<string, string>> {
  const [params] = useSearchParams();
  const [own, setOwn] = useState<Record<string, Record<string, string>>>({});
  const now = OWN[path] && Object.fromEntries(OWN[path].flatMap((key) => (params.get(key) ? [[key, params.get(key)!]] : [])));
  if (now && JSON.stringify(now) !== JSON.stringify(own[path])) setOwn({ ...own, [path]: now });
  return own;
}

/** A link to another screen that keeps the season and selected players of `search`, the query of an address. Home, History and This week take none. */
export function screenLink(search: string, path: string, extra: Record<string, string> = {}): string {
  if (path === "/") return path;
  const now = new URLSearchParams(search);
  const next = new URLSearchParams();
  if (path !== "/history" && path !== "/this-week") {
    for (const key of CARRIED) {
      const value = now.get(key);
      if (value) next.set(key, value);
    }
  }
  for (const [key, value] of Object.entries(extra)) next.set(key, value);
  const query = next.toString();
  return query ? `${path}?${query}` : path;
}

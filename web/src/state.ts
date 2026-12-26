import { createContext, useCallback, useContext, useState } from "react";
import { useLocation, useSearchParams } from "react-router";

/** The season on screen. App only renders screens once it is known. */
export const SeasonContext = createContext<number | null>(null);

export function useSeason(): number {
  const season = useContext(SeasonContext);
  if (season === null) throw new Error("useSeason must be used inside a screen");
  return season;
}

/**
 * Screen state lives in the URL, so any view can be bookmarked or sent.
 * Shared keys: `season`, `wr` and `qb` (selected player ids). Those three follow the user between screens.
 */
export function useUrlState() {
  const [params, setParams] = useSearchParams();
  const set = useCallback(
    (changes: Record<string, string | number | null>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(changes)) {
            if (value === null || value === "") next.delete(key);
            else next.set(key, String(value));
          }
          return next;
        },
        { replace: true, preventScrollReset: true },
      ),
    [setParams],
  );
  return { get: (key: string) => params.get(key), set };
}

const CARRIED = ["season", "wr", "qb"];

/** Keys that only their own screen understands. Its menu link brings them back; links to other screens never hold them. */
const OWN: Record<string, string[]> = { "/start-sit": ["p", "week", "scoring"] };

/** What each screen in OWN last had in its URL, for `useScreenLink`. Lasts until the page is reloaded. */
export function useOwnParams(path: string): Record<string, Record<string, string>> {
  const [params] = useSearchParams();
  const [own, setOwn] = useState<Record<string, Record<string, string>>>({});
  const now = OWN[path] && Object.fromEntries(OWN[path].flatMap((key) => (params.get(key) ? [[key, params.get(key)!]] : [])));
  if (now && JSON.stringify(now) !== JSON.stringify(own[path])) setOwn({ ...own, [path]: now });
  return own;
}

/** Returns a function that builds a link to another screen, keeping the season and selected players. */
export function useScreenLink() {
  const { search } = useLocation();
  return (path: string, extra: Record<string, string> = {}) => {
    const now = new URLSearchParams(search);
    const next = new URLSearchParams();
    for (const key of CARRIED) {
      const value = now.get(key);
      if (value) next.set(key, value);
    }
    for (const [key, value] of Object.entries(extra)) next.set(key, value);
    const query = next.toString();
    return query ? `${path}?${query}` : path;
  };
}

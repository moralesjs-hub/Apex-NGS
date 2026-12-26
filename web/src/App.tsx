import { type ComponentType, lazy, type ReactNode, Suspense, useEffect, useRef } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router";
import { useSeasons } from "./api";
import { SeasonContext, useOwnParams, useScreenLink, useUrlState } from "./state";
import { StartSit } from "./screens/StartSit";
import { Message } from "./ui/Message";

/** Start/Sit is what most visitors open, so it comes with the page. Every other screen is its own download. That can fail when the site was updated since this page loaded, and a reload fixes that. */
const screen = (load: () => Promise<ComponentType>) =>
  lazy(() =>
    load().then(
      (Screen) => ({ default: Screen }),
      () => ({ default: () => <Message title="This screen didn't load" onRetry={() => window.location.reload()} /> }),
    ),
  );
const Compare = screen(async () => (await import("./screens/Compare")).Compare);
const Coverage = screen(async () => (await import("./screens/Coverage")).Coverage);
const Quarterbacks = screen(async () => (await import("./screens/Quarterbacks")).Quarterbacks);
const Receivers = screen(async () => (await import("./screens/Receivers")).Receivers);
const Search = screen(async () => (await import("./screens/Search")).Search);
const Status = screen(async () => (await import("./screens/Status")).Status);

/** `ownData` screens don't use the Next Gen Stats seasons: no season switch, and no waiting for them. */
const SCREENS: { path: string; label: string; element: ReactNode; ownData?: boolean }[] = [
  { path: "/start-sit", label: "Start/Sit", element: <StartSit />, ownData: true },
  { path: "/", label: "Receivers", element: <Receivers /> },
  { path: "/quarterbacks", label: "Quarterbacks", element: <Quarterbacks /> },
  { path: "/compare", label: "Compare", element: <Compare /> },
  { path: "/coverage", label: "Coverage", element: <Coverage /> },
  { path: "/search", label: "Search", element: <Search /> },
  { path: "/status", label: "Status", element: <Status /> },
];

export function App() {
  const seasons = useSeasons();
  const { get, set } = useUrlState();
  const link = useScreenLink();
  const { pathname } = useLocation();
  const nav = useRef<HTMLElement>(null);
  const path = pathname.replace(/\/+$/, "") || "/";
  const own = useOwnParams(path);
  const current = SCREENS.find((s) => s.path === path);
  const title = current?.label ?? "Not found";

  // On a phone the menu scrolls sideways, so bring the current screen's tab into view.
  useEffect(() => {
    const tab = nav.current?.querySelector<HTMLElement>("[aria-current]");
    if (tab && nav.current) nav.current.scrollLeft = tab.offsetLeft - (nav.current.clientWidth - tab.offsetWidth) / 2;
    document.title = `${title} | Apex-NGS`;
  }, [pathname, title]);

  const loaded = seasons.data?.seasons ?? [];
  const asked = Number(get("season"));
  const season = loaded.includes(asked) ? asked : (seasons.data?.default ?? null);

  return (
    <>
      <header className="topbar">
        <NavLink to={link("/")} className="brand" aria-label="Apex-NGS home">Apex-NGS</NavLink>
        <nav aria-label="Screens" ref={nav}>
          {SCREENS.map((s) => (
            <NavLink key={s.path} to={link(s.path, own[s.path])} end>{s.label}</NavLink>
          ))}
        </nav>
        {season !== null && !current?.ownData && (
          <div className="segmented" role="group" aria-label="Season">
            {loaded.map((year) => (
              <button key={year} type="button" aria-pressed={year === season} onClick={() => set({ season: year })}>
                {year}
              </button>
            ))}
          </div>
        )}
      </header>
      <main>
        {/* The menu keeps the old screen up while the next one downloads, so this only shows on a first visit. */}
        <Suspense fallback={<Message title="Loading" busy />}>
          {current?.ownData ? (
            current.element
          ) : seasons.isPending ? (
            <Message title="Loading seasons" busy />
          ) : seasons.isError && !seasons.data ? (
            <Message title={seasons.error.message} onRetry={() => void seasons.refetch()}>
              Start the API with <code>uvicorn src.api.main:app --port 8000</code>, then try again.
            </Message>
          ) : season === null ? (
            <Message title="No data loaded yet" onRetry={() => void seasons.refetch()}>
              Load it with <code>python -m src.ingestion.ngs_loader</code>, then check again.
            </Message>
          ) : (
            <SeasonContext value={season}>
              <Routes>
                {SCREENS.map((s) => <Route key={s.path} path={s.path} element={s.element} />)}
                <Route path="*" element={<Message title="There is no page here">Pick a screen from the menu above.</Message>} />
              </Routes>
            </SeasonContext>
          )}
        </Suspense>
      </main>
    </>
  );
}

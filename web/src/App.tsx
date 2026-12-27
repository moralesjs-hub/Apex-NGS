import { type ComponentType, lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Route, Routes, useLocation, useNavigationType } from "react-router";
import { useSeasons } from "./api";
import { SeasonContext, useOwnParams, useUrlState } from "./state";
import { StartSit } from "./screens/StartSit";
import { Message } from "./ui/Message";
import { ScreenLink } from "./ui/ScreenLink";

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
const Lineup = screen(async () => (await import("./screens/Lineup")).Lineup);
const Quarterbacks = screen(async () => (await import("./screens/Quarterbacks")).Quarterbacks);
const Receivers = screen(async () => (await import("./screens/Receivers")).Receivers);
const Search = screen(async () => (await import("./screens/Search")).Search);
const Status = screen(async () => (await import("./screens/Status")).Status);

/** `ownData` screens don't use the Next Gen Stats seasons: no season switch, and no waiting for them. */
interface Screen { path: string; label: string; element: ReactNode; ownData?: boolean }
/** The two entries in the top menu. Each opens on the screen last used there, or on its first one. */
const SECTIONS: { label: string; screens: Screen[] }[] = [
  {
    label: "Fantasy",
    screens: [
      { path: "/start-sit", label: "Start/Sit", element: <StartSit />, ownData: true },
      { path: "/lineup", label: "Lineup", element: <Lineup />, ownData: true },
    ],
  },
  {
    label: "Stats",
    screens: [
      { path: "/", label: "Receivers", element: <Receivers /> },
      { path: "/quarterbacks", label: "Quarterbacks", element: <Quarterbacks /> },
      { path: "/compare", label: "Compare", element: <Compare /> },
      { path: "/coverage", label: "Coverage", element: <Coverage /> },
      { path: "/search", label: "Search", element: <Search /> },
    ],
  },
];
/** Linked from the foot of every page instead of the menu. */
const STATUS: Screen = { path: "/status", label: "Status", element: <Status /> };
const SCREENS = [...SECTIONS.flatMap((s) => s.screens), STATUS];

export function App() {
  const seasons = useSeasons();
  const { get, set } = useUrlState();
  const { pathname } = useLocation();
  const nav = useRef<HTMLElement>(null);
  // The router ignores capitals and a slash at the end, so the menu does too.
  const path = pathname.replace(/\/+$/, "").toLowerCase() || "/";
  const own = useOwnParams(path);
  const current = SCREENS.find((s) => s.path === path);
  const section = SECTIONS.find((s) => s.screens.some((screen) => screen.path === path));
  const [last, setLast] = useState<Record<string, string>>({});
  if (section && last[section.label] !== path) setLast({ ...last, [section.label]: path });
  const title = current?.label ?? "Not found";

  // On a very narrow screen the second row scrolls sideways, so bring the current screen's tab into view.
  useEffect(() => {
    const tab = nav.current?.querySelector<HTMLElement>("[aria-current]");
    if (tab && nav.current) {
      nav.current.scrollLeft = tab.offsetLeft - nav.current.offsetLeft - (nav.current.clientWidth - tab.offsetWidth) / 2;
    }
    document.title = `${title} | Apex-NGS`;
  }, [pathname, title]);

  // Another page starts at its top. Back and forward keep the place the browser remembers.
  const type = useNavigationType();
  const shown = useRef(path);
  useLayoutEffect(() => {
    if (shown.current !== path && type !== "POP") window.scrollTo(0, 0);
    shown.current = path;
  }, [path, type]);

  const loaded = seasons.data?.seasons ?? [];
  const asked = Number(get("season"));
  const season = loaded.includes(asked) ? asked : (seasons.data?.default ?? null);

  return (
    <>
      <header className="topbar">
        <ScreenLink path="/" className="brand" aria-label="Apex-NGS home">Apex-NGS</ScreenLink>
        <nav aria-label="Sections">
          {SECTIONS.map((s) => {
            const to = last[s.label] ?? s.screens[0]!.path;
            return <ScreenLink key={s.label} path={to} extra={own[to]} aria-current="true">{s.label}</ScreenLink>;
          })}
        </nav>
        {season !== null && !current?.ownData && (
          <select className="input season" aria-label="Season" value={season} onChange={(e) => set({ season: e.target.value })}>
            {loaded.map((year) => <option key={year}>{year}</option>)}
          </select>
        )}
      </header>
      {section && (
        <nav className="subnav" aria-label="Screens" ref={nav}>
          {section.screens.map((s) => (
            <ScreenLink key={s.path} path={s.path} extra={own[s.path]}>{s.label}</ScreenLink>
          ))}
        </nav>
      )}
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
                <Route path="*" element={<><h1 className="sr-only">Page not found</h1><Message title="There is no page here">Pick a screen from the menu above.</Message></>} />
              </Routes>
            </SeasonContext>
          )}
        </Suspense>
      </main>
      <footer className="foot"><ScreenLink path={STATUS.path}>Data status</ScreenLink></footer>
    </>
  );
}

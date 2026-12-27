import { type ComponentType, lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigationType } from "react-router";
import { ApiError, useSeasons } from "./api";
import { PageTitle } from "./PageTitle";
import { SeasonContext, useOwnParams, useUrlState } from "./state";
import { GoLong, GoLongGate } from "./goLong/GoLong";
import { canSave, isFinished, today } from "./goLong/goLong";
import { Receivers } from "./screens/Receivers";
import { DevHint, Message } from "./ui/Message";
import { ScreenLink } from "./ui/ScreenLink";

/** The site opens on Receivers, so it comes with the page. Every other screen is its own download. That can fail when the site was updated since this page loaded, and a reload fixes that. */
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
const Search = screen(async () => (await import("./screens/Search")).Search);
const StartSit = screen(async () => (await import("./screens/StartSit")).StartSit);
const Status = screen(async () => (await import("./screens/Status")).Status);

/** `ownData` screens don't use the Next Gen Stats seasons: no season switch, and no waiting for them. */
interface Screen { path: string; label: string; element: ReactNode; ownData?: boolean }
/** The two entries in the top menu. Each opens on the screen last used there, or on its first one. */
const SECTIONS: { label: string; screens: Screen[] }[] = [
  {
    label: "Stats",
    screens: [
      { path: "/receivers", label: "Receivers", element: <Receivers /> },
      { path: "/quarterbacks", label: "Quarterbacks", element: <Quarterbacks /> },
      { path: "/compare", label: "Compare", element: <Compare /> },
      { path: "/coverage", label: "Coverage", element: <Coverage /> },
      { path: "/search", label: "Search", element: <Search /> },
      { path: "/go-long", label: "Go Long", element: <GoLong />, ownData: true },
    ],
  },
  {
    label: "Fantasy helper",
    screens: [
      { path: "/start-sit", label: "Start/Sit", element: <StartSit />, ownData: true },
      { path: "/lineup", label: "Lineup", element: <Lineup />, ownData: true },
    ],
  },
];
/** Linked from the foot of every page instead of the menu. */
const STATUS: Screen = { path: "/status", label: "Data status", element: <Status /> };
const SCREENS = [...SECTIONS.flatMap((s) => s.screens), STATUS];
/** Where the site opens. */
const FIRST = "/receivers";
/** Receivers used to be at "/", so an address there with any of these is an older link to it. Others, such as the ones social sites add to links, are not. */
const OLD_KEYS = ["season", "wr", "qb", "q", "team", "min", "sort", "dir"];

/** Everyone plays the day's Go Long before the site opens, and then has the page that the address asked for. */
export function App() {
  const [open, setOpen] = useState(() => isFinished(today()) || !canSave());
  return open ? <Site /> : <GoLongGate onEnter={() => setOpen(true)} />;
}

function Site() {
  const seasons = useSeasons();
  const { get, set } = useUrlState();
  const { pathname, search } = useLocation();
  const nav = useRef<HTMLElement>(null);
  // The router ignores capitals and a slash at the end, so the menu does too.
  const path = pathname.replace(/\/+$/, "").toLowerCase() || "/";
  const own = useOwnParams(path);
  const current = SCREENS.find((s) => s.path === path);
  const section = SECTIONS.find((s) => s.screens.some((screen) => screen.path === path));
  const [last, setLast] = useState<Record<string, string>>({});
  if (section && last[section.label] !== path) setLast({ ...last, [section.label]: path });

  // On a very narrow screen the second row scrolls sideways, so bring the current screen's tab into view.
  useEffect(() => {
    const tab = nav.current?.querySelector<HTMLElement>("[aria-current]");
    if (tab && nav.current) {
      nav.current.scrollLeft = tab.offsetLeft - nav.current.offsetLeft - (nav.current.clientWidth - tab.offsetWidth) / 2;
    }
  }, [pathname]);

  // Another page starts at its top. Back and forward keep the place the browser remembers.
  const type = useNavigationType();
  const shown = useRef(path);
  useLayoutEffect(() => {
    if (shown.current !== path && type !== "POP") window.scrollTo(0, 0);
    shown.current = path;
  }, [path, type]);

  const loaded = seasons.data?.seasons ?? [];
  const asked = get("season");
  const season = loaded.includes(Number(asked)) ? Number(asked) : (seasons.data?.default ?? null);
  // A link can ask for a season that isn't here. The address then gets the one on screen, and the reason stays until the season or page changes.
  const missing = asked && season !== null && season !== Number(asked) && current && !current.ownData ? asked : null;
  const [replaced, setReplaced] = useState<{ asked: string; view: string } | null>(null);
  const view = `${path} ${season}`;
  if (missing ? replaced?.asked !== missing || replaced.view !== view : replaced && replaced.view !== view) {
    setReplaced(missing ? { asked: missing, view } : null);
  }
  useEffect(() => {
    if (missing) set({ season });
  }, [missing, season, set]);

  if (path === "/") {
    const query = new URLSearchParams(search);
    return <Navigate replace to={OLD_KEYS.some((key) => query.has(key)) ? `/receivers${search}` : FIRST} />;
  }

  return (
    <>
      <PageTitle path={path} label={current?.label ?? "Not found"} season={season} />
      <header className="topbar">
        <ScreenLink path={FIRST} className="brand" aria-label="Apex-NGS home">Apex-NGS</ScreenLink>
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
        {replaced && (
          <p className="muted">{/^\d{4}$/.test(replaced.asked) ? `The ${replaced.asked}` : "That"} season isn't available, so this shows {season}.</p>
        )}
        {/* The menu keeps the old screen up while the next one downloads, so this only shows on a first visit. */}
        <Suspense fallback={<Message title="Loading" busy />}>
          {current?.ownData ? (
            current.element
          ) : seasons.isPending ? (
            <Message title="Loading seasons" busy />
          ) : seasons.isError && !seasons.data ? (
            <Message
              title={seasons.error instanceof ApiError && seasons.error.status === 0 ? seasons.error.message : "The stats didn't load"}
              onRetry={() => void seasons.refetch()}
            >
              Try again in a minute.
              <DevHint>To start the API, run <code>uvicorn src.api.main:app --port 8000</code>.</DevHint>
            </Message>
          ) : season === null ? (
            <Message title="The stats aren't loaded yet" onRetry={() => void seasons.refetch()}>
              Try again in a few minutes.
              <DevHint>To load them, run <code>python -m src.ingestion.ngs_loader</code>.</DevHint>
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

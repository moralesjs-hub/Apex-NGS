import { ChartNoAxesColumn, Gamepad2, House, type LucideIcon, Trophy, Zap } from "lucide-react";
import { type ComponentType, lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { matchRoutes, Navigate, Route, Routes, useLocation, useNavigationType } from "react-router";
import { ApiError, useSeasons } from "./api";
import { PageTitle } from "./PageTitle";
import { POSITIONS } from "./positions";
import { SeasonContext, useOwnParams, useUrlState } from "./state";
import { BlitzLauncher, BlitzProvider } from "./blitz/Blitz";
import { GoLong, GoLongGate } from "./goLong/GoLong";
import { canSave, isFinished, today } from "./goLong/game";
import { Home } from "./screens/Home";
import { DevHint, Message } from "./ui/Message";
import { NameBox } from "./ui/NameBox";
import { PositionNav } from "./ui/PositionNav";
import { ScreenLink } from "./ui/ScreenLink";
import { shouldAutoStartTour } from "./tour/storage";

/** The site opens on Home, so it comes with the page. Every other screen is its own download. That can fail when the site was updated since this page loaded, and a reload fixes that. */
const screen = <P extends object = object>(load: () => Promise<ComponentType<P>>) =>
  lazy((): Promise<{ default: ComponentType<P> }> =>
    load().then(
      (Screen) => ({ default: Screen }),
      () => ({ default: () => <Message title="This screen didn't load" onRetry={() => window.location.reload()} /> }),
    ),
  );
const Compare = screen(async () => (await import("./screens/Compare")).Compare);
const Coverage = screen(async () => (await import("./screens/Coverage")).Coverage);
const History = screen(async () => (await import("./screens/History")).History);
const Lineup = screen(async () => (await import("./screens/Lineup")).Lineup);
const Privacy = screen(async () => (await import("./blitz/Legal")).Privacy);
const Quarterbacks = screen(async () => (await import("./screens/Quarterbacks")).Quarterbacks);
const Specialists = screen(async () => (await import("./screens/Specialists")).Specialists);
const Simulator = screen(async () => (await import("./screens/Simulator")).Simulator);
const Receivers = screen(async () => (await import("./screens/Receivers")).Receivers);
const StartSit = screen(async () => (await import("./screens/StartSit")).StartSit);
const Status = screen(async () => (await import("./screens/Status")).Status);
const Terms = screen(async () => (await import("./blitz/Legal")).Terms);
const Teams = screen(async () => (await import("./screens/Teams")).Teams);
const ThisWeek = screen(async () => (await import("./screens/ThisWeek")).ThisWeek);
const TightEnds = screen(async () => (await import("./screens/Receivers")).TightEnds);
const Tour = lazy(async () => ({ default: (await import("./tour/Tour")).Tour }));

/** `position` screens share the one Players entry in the menu, and PositionNav goes between them. `ownData` screens don't use the Next Gen Stats seasons: no season switch, and no waiting for them. On `game` screens Blitz is off, so nobody can ask it for the answers. `aside` screens are left out of the menu, because other pages lead to them. */
interface Screen { path: string; label: string; element: ReactNode; ownData?: boolean; position?: boolean; game?: boolean; aside?: boolean }
/** The keys start each page afresh. Without them, one position would open with the list of the one before it. */
const HAND_MADE: Record<string, ReactNode> = {
  "/quarterbacks": <Quarterbacks />,
  "/receivers": <Receivers key="wr" />,
  "/tight-ends": <TightEnds key="te" />,
};
/** Where the site opens. */
const HOME = "/";
const BLITZ = "/blitz";
/** The entries in the main menu, at the top or, on a phone, at the bottom. Each opens on the screen last used there, or else on its first one. */
const SECTIONS: { label: string; icon: LucideIcon; screens: Screen[] }[] = [
  { label: "Home", icon: House, screens: [{ path: HOME, label: "Home", element: <Home />, ownData: true }] },
  {
    label: "Stats",
    icon: ChartNoAxesColumn,
    screens: [
      ...POSITIONS.map((p): Screen => ({ path: p.path, label: p.label, element: p.api ? <Specialists key={p.api} position={p.api} /> : HAND_MADE[p.path], position: true })),
      { path: "/teams", label: "Teams", element: <Teams /> },
      { path: "/this-week", label: "This week", element: <ThisWeek />, ownData: true },
      { path: "/history", label: "History", element: <History />, ownData: true },
      { path: "/compare", label: "Compare", element: <Compare /> },
      { path: "/coverage", label: "Coverage", element: <Coverage />, aside: true },
    ],
  },
  {
    label: "Play",
    icon: Gamepad2,
    screens: [
      { path: "/go-long", label: "Go Long", element: <GoLong />, ownData: true, game: true },
      { path: "/simulator", label: "Simulator", element: <Simulator />, ownData: true, game: true },
    ],
  },
  {
    label: "Fantasy Helper",
    icon: Trophy,
    screens: [
      { path: "/start-sit", label: "Start/Sit", element: <StartSit />, ownData: true },
      { path: "/lineup", label: "Lineup", element: <Lineup />, ownData: true },
    ],
  },
  { label: "Blitz", icon: Zap, screens: [{ path: BLITZ, label: "Blitz", element: <h1 className="sr-only">Blitz</h1>, ownData: true }] },
];
/** Linked from the foot of every page instead of the menu. */
const FOOT: Screen[] = [
  { path: "/status", label: "Data status", element: <Status />, ownData: true },
  { path: "/privacy", label: "Privacy", element: <Privacy />, ownData: true },
  { path: "/terms", label: "Terms", element: <Terms />, ownData: true },
];
const SCREENS = [...SECTIONS.flatMap((s) => s.screens), ...FOOT];
/** The entry that stands for all positions in the second row of the menu. */
const PLAYERS = "Players";
/** Receivers used to be at "/", so an address there with any of these is an older link to it. Others, such as the ones social sites add to links, are not. */
const OLD_KEYS = ["season", "wr", "qb", "q", "team", "min", "sort", "dir"];

const SITS_OUT = "Blitz sits out while you play";
const NOT_FOUND = <header><h1>Page not found</h1><p className="lede">There is no page here. Pick a screen from the menu.</p></header>;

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
  // The router ignores capitals, percent codes and a slash at the end. It says which screen an address is, so that Blitz can't be on in a game.
  const path = matchRoutes(SCREENS, pathname)?.[0]?.route.path ?? pathname;
  const own = useOwnParams(path);
  const current = SCREENS.find((s) => s.path === path);
  const section = SECTIONS.find((s) => s.screens.some((screen) => screen.path === path));
  const [last, setLast] = useState<Record<string, string>>({});
  const tab = current?.position ? PLAYERS : section?.label;
  // The section reopens on this screen, and Players on this position.
  if (section && tab && !current?.aside && (last[section.label] !== path || last[tab] !== path)) setLast({ ...last, [section.label]: path, [tab]: path });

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
  const usesSeason = current !== undefined && (!current.ownData || path === "/status");
  // A link can ask for a season that isn't here. The address then gets the one on screen, and the reason stays until the season or page changes.
  const missing = asked && season !== null && season !== Number(asked) && usesSeason ? asked : null;
  const [replaced, setReplaced] = useState<{ asked: string; view: string } | null>(null);
  const view = `${path} ${season}`;
  if (missing ? replaced?.asked !== missing || replaced.view !== view : replaced && replaced.view !== view) {
    setReplaced(missing ? { asked: missing, view } : null);
  }
  useEffect(() => {
    if (missing) set({ season });
  }, [missing, season, set]);

  const picksSeason = season !== null && usesSeason;
  const [tourStep, setTourStep] = useState<number | null>(null);
  const tourOpener = useRef<HTMLButtonElement>(null);
  const tourChecked = useRef(false);

  // Auto-start once on the visitor's first landing on Home after Go Long. Shared links keep their page and offer the tour on the next visit to Home.
  useEffect(() => {
    if (tourChecked.current || path !== HOME || search) return;
    tourChecked.current = true;
    if (shouldAutoStartTour()) setTourStep(0);
  }, [path, search]);

  // Said for a moment to whoever taps the Blitz tab during a game.
  const [saysWhy, setSaysWhy] = useState(false);
  useEffect(() => {
    if (!saysWhy) return;
    const timer = setTimeout(() => setSaysWhy(false), 4000);
    return () => clearTimeout(timer);
  }, [saysWhy]);

  if (path === HOME) {
    const query = new URLSearchParams(search);
    if (OLD_KEYS.some((key) => query.has(key))) return <Navigate replace to={`/receivers${search}`} />;
  }

  const game = Boolean(current?.game);
  const players = last[PLAYERS] ?? POSITIONS[0]!.path;

  return (
    <BlitzProvider off={game} page={path}>
      <PageTitle path={path} label={current?.label ?? "Not found"} season={season} />
      <p className="why" role="status">{game && saysWhy && SITS_OUT}</p>
      <a className="skip-link" href="#main">Skip to main content</a>
      <header className="topbar">
        <ScreenLink path={HOME} className="brand" aria-label="Apex home"><img src="/favicon.svg" width="24" height="24" alt="" />Apex</ScreenLink>
        <nav aria-label="Sections">
          {SECTIONS.map((s) => {
            const to = last[s.label] ?? s.screens[0]!.path;
            const name = <><s.icon size={18} strokeWidth={1.75} aria-hidden="true" />{s.label}</>;
            const active = section?.label === s.label;
            if (game && to === BLITZ) {
              return (
                <span
                  key={s.label}
                  className="off"
                  role="link"
                  aria-disabled="true"
                  tabIndex={0}
                  title={SITS_OUT}
                  onClick={() => setSaysWhy(true)}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSaysWhy(true); } }}
                >
                  {name}
                </span>
              );
            }
            return <ScreenLink key={s.label} path={to} extra={own[to]} className={({ isActive }) => (isActive || active ? "active" : undefined)} aria-current={active ? "true" : undefined}>{name}</ScreenLink>;
          })}
        </nav>
        <NameBox />
        {picksSeason && (
          <select className="input season" aria-label="Season" value={season} onChange={(e) => set({ season: e.target.value })}>
            {loaded.map((year) => <option key={year}>{year}</option>)}
          </select>
        )}
      </header>
      {section && section.screens.length > 1 && (
        <nav className="subnav" aria-label="Screens" ref={nav}>
          {section.screens.some((s) => s.position) && <ScreenLink path={players} extra={own[players]}>{PLAYERS}</ScreenLink>}
          {section.screens.filter((s) => !s.position && !s.aside).map((s) => (
            <ScreenLink key={s.path} path={s.path} extra={own[s.path]}>{s.label}</ScreenLink>
          ))}
        </nav>
      )}
      <main id="main" data-page={path === BLITZ ? "chat" : undefined}>
        {current?.position && <PositionNav own={own} />}
        {replaced && (
          <p className="muted">{/^\d{4}$/.test(replaced.asked) ? `The ${replaced.asked}` : "That"} season isn't available, so this shows {season}.</p>
        )}
        {/* The menu keeps the old screen up while the next one downloads, so this only shows on a first visit. */}
        <Suspense fallback={<Message title="Loading" busy />}>
          {!current ? (
            NOT_FOUND
          ) : current.ownData ? (
            path === "/status" && season !== null ? <SeasonContext value={season}>{current.element}</SeasonContext> : current.element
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
                <Route path="*" element={NOT_FOUND} />
              </Routes>
            </SeasonContext>
          )}
        </Suspense>
      </main>
      {path !== BLITZ && (
        <footer className="foot">
          {FOOT.map((s) => <ScreenLink key={s.path} path={s.path}>{s.label}</ScreenLink>)}
          <button ref={tourOpener} data-tour-opener="" type="button" onClick={() => setTourStep(0)}>Take the tour</button>
          <a href="https://github.com/nflverse/nflverse-data">Data from nflverse, CC BY 4.0</a>
        </footer>
      )}
      {!game && path !== BLITZ && <BlitzLauncher />}
      {tourStep !== null && (
        <Suspense fallback={null}>
          <Tour stepIndex={tourStep} onStep={setTourStep} onClose={() => setTourStep(null)} opener={tourOpener.current} />
        </Suspense>
      )}
    </BlitzProvider>
  );
}

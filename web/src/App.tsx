import { type ReactNode, useEffect, useRef } from "react";
import { NavLink, Route, Routes, useLocation } from "react-router";
import { useSeasons } from "./api";
import { SeasonContext, useScreenLink, useUrlState } from "./state";
import { Compare } from "./screens/Compare";
import { Coverage } from "./screens/Coverage";
import { Quarterbacks } from "./screens/Quarterbacks";
import { Receivers } from "./screens/Receivers";
import { Search } from "./screens/Search";
import { StartSit } from "./screens/StartSit";
import { Status } from "./screens/Status";
import { Message } from "./ui/Message";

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
  const current = SCREENS.find((s) => s.path === (pathname.replace(/\/+$/, "") || "/"));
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
            <NavLink key={s.path} to={link(s.path)} end>{s.label}</NavLink>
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
      </main>
    </>
  );
}

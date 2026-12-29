export const TOUR_KEY = "apex-ngs.tour";
export const TOUR_VERSION = 1;

interface SavedTour {
  version: number;
  done: boolean;
}

/** True when localStorage is writable and has no finished tour recorded. Blocked storage returns false so the tour never repeats on every visit. */
export function shouldAutoStartTour(): boolean {
  try {
    const probe = `${TOUR_KEY}.probe`;
    window.localStorage.setItem(probe, "1");
    window.localStorage.removeItem(probe);
    const raw = window.localStorage.getItem(TOUR_KEY);
    if (!raw) return true;
    const parsed = JSON.parse(raw) as Partial<SavedTour> | null;
    return !(parsed && parsed.version === TOUR_VERSION && parsed.done === true);
  } catch {
    return false;
  }
}

export function markTourDone(): void {
  try {
    const payload: SavedTour = { version: TOUR_VERSION, done: true };
    window.localStorage.setItem(TOUR_KEY, JSON.stringify(payload));
  } catch {
    // Storage blocked or full; skip quietly.
  }
}
